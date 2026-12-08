import { useState } from 'preact/hooks';
import { type Heard, useLive, useNow } from '../api.js';
import { AddMeterDialog } from '../components/AddMeterDialog.js';
import { type Reading, ago, interval, modes, payload, primary, readings, showReading } from '../format.js';

type SortKey = 'id' | 'manufacturer' | 'typeName' | 'rssi' | 'count60m' | 'lastSeen';

const COLUMNS: { key: SortKey | null; label: string }[] = [
  { key: 'id', label: 'ID' },
  { key: 'manufacturer', label: 'Manufacturer' },
  { key: 'typeName', label: 'Type' },
  { key: null, label: 'Mode' },
  { key: null, label: 'Payload' },
  { key: null, label: 'Driver' },
  { key: null, label: 'Value' },
  { key: 'rssi', label: 'RSSI' },
  { key: 'count60m', label: '15m / 60m' },
  { key: null, label: 'Interval' },
  { key: 'lastSeen', label: 'Last seen' },
];

function parseNumber(text: string): number | null {
  const n = Number(text.trim().replace(',', '.'));
  return text.trim() && Number.isFinite(n) ? n : null;
}

// The decoded field within `tolerance` of `target`, if any.
function match(m: Heard, target: number, tolerance: number): Reading | null {
  return (
    readings(m.decoded).find((r) => typeof r.value === 'number' && Math.abs(r.value - target) <= tolerance) ?? null
  );
}

function PayloadBadge({ encrypted, label }: { encrypted: boolean | null; label?: string }) {
  const text = label ? `${label} ${payload(encrypted)}` : payload(encrypted);
  if (encrypted === null) return <span class="badge badge-ghost badge-sm">{text}</span>;
  return encrypted ? (
    <span class="badge badge-warning badge-soft badge-sm">{text}</span>
  ) : (
    <span class="badge badge-success badge-soft badge-sm">{text}</span>
  );
}

// One badge per variant; labelled with its modes when a meter has several.
function Payload({ m }: { m: Heard }) {
  if (m.variants.length < 2) return <PayloadBadge encrypted={m.encrypted} />;
  return (
    <div class="flex flex-wrap gap-1">
      {m.variants.map((v) => (
        <PayloadBadge key={v.type} encrypted={v.encrypted} label={v.modes.join('/')} />
      ))}
    </div>
  );
}

export function Listen() {
  const { heard, meters } = useLive();
  const now = useNow();
  const [value, setValue] = useState('');
  const [tolerance, setTolerance] = useState('0.05');
  const [text, setText] = useState('');
  const [includeConfigured, setIncludeConfigured] = useState(false);
  const [sort, setSort] = useState<{ key: SortKey; desc: boolean }>({ key: 'id', desc: false });
  const [adding, setAdding] = useState<Heard | null>(null);

  const configured = new Set(meters.map((m) => m.id));
  const target = parseNumber(value);
  const tol = parseNumber(tolerance) ?? 0;
  const needle = text.trim().toLowerCase();

  const all = Object.values(heard).filter((m) => includeConfigured || !configured.has(m.id));
  const rows = all
    .map((m) => ({ m, hit: target === null ? null : match(m, target, tol) }))
    .filter(({ m, hit }) => {
      if (target !== null && !hit) return false;
      if (!needle) return true;
      return [m.id, m.manufacturer, m.driver ?? ''].some((s) => s.toLowerCase().includes(needle));
    })
    .sort((a, b) => {
      const x = a.m[sort.key];
      const y = b.m[sort.key];
      const order = typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y));
      return sort.desc ? -order : order;
    });
  const encryptedCount = all.filter((m) => !m.decoded).length;

  const toggleSort = (key: SortKey) =>
    setSort((s) => ({ key, desc: s.key === key ? !s.desc : key === 'rssi' || key === 'count60m' || key === 'lastSeen' }));

  return (
    <div class="flex flex-col gap-4">
      <h1 class="text-2xl font-semibold">Listen</h1>
      <p class="opacity-70 text-sm">
        Every meter the receiver heard in the last 24 hours. To find yours, type the reading shown on its display.
      </p>

      <div class="flex flex-wrap items-end gap-3 bg-base-100 border border-base-300 rounded-box p-3 sticky top-0 z-10">
        <label class="flex flex-col gap-1">
          <span class="text-xs opacity-70">Reading on the meter</span>
          <input class="input input-sm w-36" inputMode="decimal" value={value} onInput={(e) => setValue(e.currentTarget.value)} placeholder="e.g. 123,45" />
        </label>
        <label class="flex flex-col gap-1">
          <span class="text-xs opacity-70">± tolerance</span>
          <input class="input input-sm w-24" inputMode="decimal" value={tolerance} onInput={(e) => setTolerance(e.currentTarget.value)} />
        </label>
        <label class="flex flex-col gap-1">
          <span class="text-xs opacity-70">ID, manufacturer or driver</span>
          <input class="input input-sm w-52" value={text} onInput={(e) => setText(e.currentTarget.value)} />
        </label>
        <label class="label text-sm gap-2 pb-1.5">
          <input type="checkbox" class="checkbox checkbox-sm" checked={includeConfigured} onChange={(e) => setIncludeConfigured(e.currentTarget.checked)} />
          Include configured meters
        </label>
        <button class="btn btn-sm btn-ghost" onClick={() => { setValue(''); setText(''); }}>
          Clear
        </button>
        <span class="ml-auto text-sm opacity-70 pb-1.5">
          {rows.length} / {all.length} meters
        </span>
      </div>
      {target !== null && encryptedCount > 0 && (
        <div class="text-sm opacity-70">
          {encryptedCount} meters can't be searched because their telegrams are encrypted or not decoded yet.
        </div>
      )}

      <div class="overflow-x-auto bg-base-100 border border-base-300 rounded-box">
        <table class="table table-sm">
          <thead>
            <tr>
              {COLUMNS.map((c) => (
                <th key={c.label}>
                  {c.key ? (
                    <button class="cursor-pointer" onClick={() => toggleSort(c.key!)}>
                      {c.label}
                      {sort.key === c.key && (sort.desc ? ' ▾' : ' ▴')}
                    </button>
                  ) : (
                    c.label
                  )}
                </th>
              ))}
              <th />
            </tr>
          </thead>
          <tbody>
            {rows.map(({ m, hit }) => (
              <tr key={m.id} class={hit ? 'bg-success/10' : ''}>
                <td class="font-mono">
                  {configured.has(m.id) ? <a class="link" href={`/meters/${m.id}`}>{m.id}</a> : m.id}
                </td>
                <td>{m.manufacturer}</td>
                <td>{m.typeName}</td>
                <td class="whitespace-nowrap">{modes(m.variants)}</td>
                <td>
                  <Payload m={m} />
                </td>
                <td>{m.driver ?? ''}</td>
                <td class="tabular-nums" title={hit?.field ?? primary(m.decoded)?.field}>
                  {showReading(hit ?? primary(m.decoded))}
                  {hit && <span class="text-xs opacity-60 ml-1">{hit.field}</span>}
                </td>
                <td class="tabular-nums">{m.rssi}</td>
                <td class="tabular-nums">
                  {m.count15m} / {m.count60m}
                </td>
                <td class="tabular-nums">{interval(m.intervalS)}</td>
                <td>{ago(m.lastSeen, now)}</td>
                <td>
                  {!configured.has(m.id) && (
                    <button class="btn btn-xs btn-primary" onClick={() => setAdding(m)}>
                      Add
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {adding && <AddMeterDialog meter={adding} onClose={() => setAdding(null)} />}
    </div>
  );
}
