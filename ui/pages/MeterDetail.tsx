import { useLocation, useRoute } from 'preact-iso';
import { useEffect, useState } from 'preact/hooks';
import { type Analysis, type MeterDetail as Detail, api, reloadMeters, useLive, useNow } from '../api.js';
import { AnalysisResult, DriverInput, useBusy } from '../components/forms.js';
import { ago, interval, modes, payload, readings } from '../format.js';

const TABS = ['About', 'State', 'Telegrams', 'Settings'] as const;
type Tab = (typeof TABS)[number];

function Field({ label, children }: { label: string; children: preact.ComponentChildren }) {
  return (
    <tr>
      <th class="font-normal opacity-60 w-48">{label}</th>
      <td>{children}</td>
    </tr>
  );
}

function About({ d, now }: { d: Detail; now: number }) {
  const h = d.heard;
  return (
    <table class="table table-sm">
      <tbody>
        <Field label="ID">{d.id}</Field>
        <Field label="Driver">{d.driver}</Field>
        <Field label="AES key">{d.hasKey ? 'set' : 'none'}</Field>
        <Field label="MQTT topic">
          <code>{d.topic}</code>
        </Field>
        {h && (
          <>
            <Field label="Manufacturer">{h.manufacturer}</Field>
            <Field label="Type">
              {h.typeName} (version {h.version})
            </Field>
            <Field label="Mode">
              {h.variants.length < 2 ? (
                modes(h.variants)
              ) : (
                <ul>
                  {h.variants.map((v) => (
                    <li key={v.type}>
                      {[
                        v.modes.join('/'),
                        `${v.typeName} (0x${v.type.toString(16).padStart(2, '0')})`,
                        payload(v.encrypted),
                        v.driver,
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </li>
                  ))}
                </ul>
              )}
            </Field>
            <Field label="RSSI">{h.rssi} dBm</Field>
            <Field label="Telegrams">
              {h.count} since start, {h.count15m} in 15 min, {h.count60m} in 60 min
            </Field>
            <Field label="Interval">{interval(h.intervalS) || '–'}</Field>
            <Field label="First seen">{new Date(h.firstSeen).toLocaleString()}</Field>
            <Field label="Last seen">{ago(h.lastSeen, now)}</Field>
          </>
        )}
        <Field label="Home Assistant entities">
          {d.discovery.length ? (
            <ul class="font-mono text-xs">
              {d.discovery.map((t) => (
                <li key={t}>{t}</li>
              ))}
            </ul>
          ) : (
            'none announced yet'
          )}
        </Field>
      </tbody>
    </table>
  );
}

function State({ d }: { d: Detail }) {
  const decoded = d.heard?.decoded;
  if (!decoded) return <Waiting />;
  return (
    <div class="grid lg:grid-cols-2 gap-4">
      <table class="table table-sm">
        <tbody>
          {readings(decoded).map((r) => (
            <tr key={r.field}>
              <th class="font-normal font-mono text-xs">{r.field}</th>
              <td class="tabular-nums">
                {String(r.value)} {r.unit}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <pre class="bg-base-200 rounded-box p-3 text-xs overflow-auto">{JSON.stringify(decoded, null, 2)}</pre>
    </div>
  );
}

function Waiting() {
  return (
    <div class="alert">
      <span class="loading loading-dots loading-sm" />
      Waiting for the first decoded telegram. Most meters send every few minutes.
    </div>
  );
}

function Telegrams({ d }: { d: Detail }) {
  const [output, setOutput] = useState<string | null>(null);
  const { busy, error, run } = useBusy();
  const analyze = () =>
    run(async () => {
      const result = await api<Analysis>('analyze', { method: 'POST', body: { id: d.id, driver: d.driver } });
      setOutput(result.output);
    });
  return (
    <div class="flex flex-col gap-3">
      <div class="flex items-center gap-3">
        <button class="btn btn-sm" onClick={analyze} disabled={busy || d.frames.length === 0}>
          Analyze the last telegram
        </button>
        <span class="text-sm opacity-70">Runs wmbusmeters --analyze with this meter's driver and key.</span>
      </div>
      {error && <div class="alert alert-error">{error}</div>}
      {output && <pre class="bg-base-200 rounded-box p-3 text-xs overflow-auto max-h-96">{output}</pre>}
      <table class="table table-sm">
        <thead>
          <tr>
            <th>Time</th>
            <th>Mode</th>
            <th>RSSI</th>
            <th>Telegram (hex, without CRCs)</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {d.frames.map((f) => (
            <tr key={f.ts}>
              <td class="whitespace-nowrap">{new Date(f.ts).toLocaleTimeString()}</td>
              <td>{f.mode}</td>
              <td>{f.rssi}</td>
              <td class="font-mono text-xs break-all">{f.hex}</td>
              <td>
                <button class="btn btn-xs btn-ghost" onClick={() => navigator.clipboard.writeText(f.hex)}>
                  Copy
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Settings({ d, reload }: { d: Detail; reload: () => void }) {
  const { route } = useLocation();
  const [name, setName] = useState(d.name);
  const [driver, setDriver] = useState(d.driver);
  const [key, setKey] = useState('');
  const [clearKey, setClearKey] = useState(false);
  const [analysis, setAnalysis] = useState<Analysis | null>(null);
  const [saved, setSaved] = useState(false);
  const { busy, error, run } = useBusy();

  const test = () =>
    run(async () =>
      setAnalysis(await api<Analysis>('analyze', { method: 'POST', body: { id: d.id, driver, key: key || undefined } })),
    );
  const save = () =>
    run(async () => {
      const trimmed = name.trim();
      await api(`meters/${d.id}`, { method: 'PATCH', body: { name: trimmed, driver, key: key || undefined, clearKey } });
      setName(trimmed);
      setKey('');
      setClearKey(false);
      setSaved(true);
      await reloadMeters();
      reload();
    });
  const remove = () =>
    run(async () => {
      if (!confirm(`Remove ${d.name}? Its retained MQTT state and Home Assistant entities are deleted too.`)) return;
      await api(`meters/${d.id}`, { method: 'DELETE' });
      await reloadMeters();
      route('/meters');
    });

  return (
    <div class="max-w-xl">
      <fieldset class="fieldset">
        <legend class="fieldset-legend">Name (MQTT topic)</legend>
        <input class="input w-full" value={name} onInput={(e) => setName(e.currentTarget.value)} />
        {name.trim() !== d.name && (
          <p class="label">The old topic and Home Assistant entities are deleted and created again under the new name.</p>
        )}
        <legend class="fieldset-legend">Driver</legend>
        <DriverInput value={driver} onInput={setDriver} />
        <legend class="fieldset-legend">AES key</legend>
        <input
          class="input w-full font-mono"
          value={key}
          disabled={clearKey}
          placeholder={d.hasKey ? 'Leave empty to keep the current key' : '32 hex characters, if encrypted'}
          onInput={(e) => setKey(e.currentTarget.value.trim())}
        />
        {d.hasKey && (
          <label class="label gap-2">
            <input type="checkbox" class="checkbox checkbox-sm" checked={clearKey} onChange={(e) => setClearKey(e.currentTarget.checked)} />
            Remove the key
          </label>
        )}
      </fieldset>
      {analysis && <AnalysisResult analysis={analysis} />}
      {error && <div class="alert alert-error mt-3">{error}</div>}
      {saved && !error && <div class="alert alert-success mt-3">Saved. The decoder restarted with the new settings.</div>}
      <div class="flex gap-2 mt-4">
        <button class="btn" onClick={test} disabled={busy}>
          Test
        </button>
        <button class="btn btn-primary" onClick={save} disabled={busy || !name.trim() || !driver}>
          Save
        </button>
        <button class="btn btn-error btn-outline ml-auto" onClick={remove} disabled={busy}>
          Remove meter
        </button>
      </div>
    </div>
  );
}

export function MeterDetail() {
  const { params } = useRoute();
  const id = params.id;
  const { heard } = useLive();
  const now = useNow();
  const [detail, setDetail] = useState<Detail | null>(null);
  const [error, setError] = useState('');
  const [tab, setTab] = useState<Tab>('About');
  const live = heard[id];

  const load = () =>
    api<Detail>(`meters/${id}`).then(
      (d) => {
        setDetail(d);
        setError('');
      },
      (err) => setError(err.message),
    );
  // Reload when a new telegram arrives or is decoded.
  useEffect(() => void load(), [id, live?.count, live?.decoded]);

  if (error) return <div class="alert alert-error">{error}</div>;
  if (!detail) return <span class="loading loading-spinner" />;
  const d = { ...detail, heard: live ?? detail.heard };
  return (
    <div class="flex flex-col gap-4">
      <div class="breadcrumbs text-sm">
        <ul>
          <li>
            <a href="/meters">Meters</a>
          </li>
          <li>{d.name}</li>
        </ul>
      </div>
      <h1 class="text-2xl font-semibold">
        {d.name}{' '}
        <span class="text-base font-normal opacity-60">
          {d.heard?.manufacturer} {d.heard?.typeName} {d.id}
        </span>
      </h1>
      <div role="tablist" class="tabs tabs-border">
        {TABS.map((t) => (
          <button key={t} role="tab" class={`tab ${tab === t ? 'tab-active' : ''}`} onClick={() => setTab(t)}>
            {t}
          </button>
        ))}
      </div>
      <div class="bg-base-100 border border-base-300 rounded-box p-4">
        {tab === 'About' && <About d={d} now={now} />}
        {tab === 'State' && <State d={d} />}
        {tab === 'Telegrams' && <Telegrams d={d} />}
        {tab === 'Settings' && <Settings d={d} reload={load} />}
      </div>
    </div>
  );
}
