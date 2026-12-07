import { useEffect, useState } from 'preact/hooks';
import { type Analysis, api } from '../api.js';
import { readings } from '../format.js';

// Runs an async action, tracking busy state and its error message.
export function useBusy() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError('');
    try {
      await fn();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, run };
}

let drivers: Promise<string[]> | null = null;

export function DriverInput({ value, onInput }: { value: string; onInput: (v: string) => void }) {
  const [list, setList] = useState<string[]>([]);
  useEffect(() => {
    drivers ??= api<string[]>('drivers').catch(() => []);
    void drivers.then(setList);
  }, []);
  return (
    <>
      <input class="input w-full" list="drivers" value={value} onInput={(e) => onInput(e.currentTarget.value)} />
      <datalist id="drivers">
        {list.map((d) => (
          <option value={d} key={d} />
        ))}
      </datalist>
    </>
  );
}

export function AnalysisResult({ analysis }: { analysis: Analysis }) {
  if (analysis.decryptFailed) return <div class="alert alert-error mt-3">Decryption failed: wrong key?</div>;
  if (analysis.encrypted) return <div class="alert alert-warning mt-3">The telegram is encrypted: enter the key.</div>;
  const values = readings(analysis.decoded);
  return (
    <div class="alert alert-success mt-3 block">
      <div>Decoded with {analysis.usedDriver}:</div>
      <div class="font-mono text-xs mt-1 break-all">
        {values.length ? values.map((r) => `${r.field}=${r.value}`).join(', ') : 'no values'}
      </div>
    </div>
  );
}
