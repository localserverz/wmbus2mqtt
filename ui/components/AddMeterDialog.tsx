import { useLocation } from 'preact-iso';
import { useEffect, useState } from 'preact/hooks';
import { type Analysis, type Heard, api, reloadMeters } from '../api.js';
import { payload, readings } from '../format.js';
import { AnalysisResult, DriverInput, useBusy } from './forms.js';

export function AddMeterDialog({ meter, onClose }: { meter: Heard; onClose: () => void }) {
  const { route } = useLocation();
  const [name, setName] = useState('');
  const [driver, setDriver] = useState(meter.driver ?? '');
  const [key, setKey] = useState('');
  const [analysis, setAnalysis] = useState<Analysis | null>(null);
  const { busy, error, run } = useBusy();
  // Dual-mode meters: an open stream plus an encrypted one under the same ID.
  const encryptedModes = [...new Set(meter.variants.filter((v) => v.encrypted).flatMap((v) => v.modes))];
  const dual = encryptedModes.length > 0 && meter.variants.some((v) => v.encrypted === false);

  // Ask wmbusmeters for a driver when the listen decoder had none (encrypted meters).
  useEffect(() => {
    if (meter.driver) return;
    void run(async () => {
      const result = await api<Analysis>('analyze', { method: 'POST', body: { id: meter.id } });
      if (result.autoDriver) setDriver((d) => d || result.autoDriver!);
    });
  }, [meter.id]);

  const test = () =>
    run(async () => setAnalysis(await api<Analysis>('analyze', { method: 'POST', body: { id: meter.id, driver, key } })));

  const add = () =>
    run(async () => {
      await api('meters', { method: 'POST', body: { id: meter.id, name, driver, key: key || undefined } });
      await reloadMeters();
      onClose();
      route(`/meters/${meter.id}`);
    });

  return (
    <div class="modal modal-open" role="dialog">
      <div class="modal-box">
        <h3 class="text-lg font-semibold">
          Add {meter.manufacturer} {meter.typeName} {meter.id}
        </h3>
        {meter.decoded && (
          <p class="text-sm opacity-70 mt-1">
            {readings(meter.decoded)
              .slice(0, 4)
              .map((r) => `${r.field} ${r.value}${r.unit && ` ${r.unit}`}`)
              .join(' · ')}
          </p>
        )}
        <fieldset class="fieldset">
          <legend class="fieldset-legend">Name (MQTT topic)</legend>
          <input
            class="input w-full"
            value={name}
            onInput={(e) => setName(e.currentTarget.value)}
            placeholder="water_kitchen"
          />
          <legend class="fieldset-legend">Driver</legend>
          <DriverInput value={driver} onInput={setDriver} />
          <legend class="fieldset-legend">
            AES key{' '}
            {dual
              ? `(optional: only for the encrypted ${encryptedModes.join('/')} telegrams)`
              : meter.encrypted === false
                ? '(not needed)'
                : '(32 hex characters)'}
          </legend>
          <input class="input w-full font-mono" value={key} onInput={(e) => setKey(e.currentTarget.value.trim())} />
        </fieldset>
        {dual && (
          <p class="text-sm opacity-70 mt-1">
            This meter sends{' '}
            {meter.variants
              .map((v) => `${v.modes.join('/')} ${payload(v.encrypted)}${v.driver ? ` (${v.driver})` : ''}`)
              .join(' and ')}{' '}
            telegrams. The driver decides which ones are decoded.
          </p>
        )}
        {analysis && <AnalysisResult analysis={analysis} />}
        {error && <div class="alert alert-error mt-3">{error}</div>}
        <div class="modal-action">
          <button class="btn" onClick={test} disabled={busy}>
            Test
          </button>
          <button class="btn btn-primary" onClick={add} disabled={busy || !name.trim() || !driver}>
            Add
          </button>
          <button class="btn btn-ghost" onClick={onClose}>
            Cancel
          </button>
        </div>
      </div>
      <div class="modal-backdrop" onClick={onClose} />
    </div>
  );
}
