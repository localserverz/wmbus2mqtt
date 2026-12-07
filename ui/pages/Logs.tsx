import { useEffect, useState } from 'preact/hooks';
import { type LogEntry, api, useLive } from '../api.js';
import { useBusy } from '../components/forms.js';

const LEVELS = ['debug', 'info', 'warn', 'error'] as const;
const COLOR: Record<LogEntry['level'], string> = {
  debug: 'opacity-60',
  info: '',
  warn: 'text-warning',
  error: 'text-error',
};

export function Logs() {
  const { logs } = useLive();
  const [minLevel, setMinLevel] = useState<LogEntry['level']>('debug');
  const [text, setText] = useState('');
  const [limit, setLimit] = useState(200);
  const [paused, setPaused] = useState<LogEntry[] | null>(null);
  const [clearedAt, setClearedAt] = useState('');
  const [bridgeLevel, setBridgeLevel] = useState('');
  const { error, run } = useBusy();

  useEffect(() => void api<{ level: string }>('logs').then((r) => setBridgeLevel(r.level)), []);

  const changeBridgeLevel = (level: string) =>
    run(async () => {
      await api('loglevel', { method: 'PUT', body: { level } });
      setBridgeLevel(level);
    });

  const needle = text.toLowerCase();
  const shown = (paused ?? logs)
    .filter((e) => e.ts > clearedAt)
    .filter((e) => LEVELS.indexOf(e.level) >= LEVELS.indexOf(minLevel))
    .filter((e) => !needle || e.msg.toLowerCase().includes(needle))
    .slice(-limit)
    .reverse();

  return (
    <div class="flex flex-col gap-4">
      <h1 class="text-2xl font-semibold">Logs</h1>
      <div class="flex flex-wrap items-end gap-3">
        <label class="flex flex-col gap-1">
          <span class="text-xs opacity-70">Show from level</span>
          <select class="select select-sm w-28" value={minLevel} onChange={(e) => setMinLevel(e.currentTarget.value as LogEntry['level'])}>
            {LEVELS.map((l) => (
              <option key={l}>{l}</option>
            ))}
          </select>
        </label>
        <label class="flex flex-col gap-1">
          <span class="text-xs opacity-70">Filter</span>
          <input class="input input-sm w-56" value={text} onInput={(e) => setText(e.currentTarget.value)} />
        </label>
        <label class="flex flex-col gap-1">
          <span class="text-xs opacity-70">Lines</span>
          <select class="select select-sm w-24" value={limit} onChange={(e) => setLimit(Number(e.currentTarget.value))}>
            {[200, 500, 1000].map((n) => (
              <option key={n}>{n}</option>
            ))}
          </select>
        </label>
        <button class="btn btn-sm" onClick={() => setPaused(paused ? null : logs)}>
          {paused ? 'Resume' : 'Pause'}
        </button>
        <button class="btn btn-sm btn-ghost" onClick={() => setClearedAt(new Date().toISOString())}>
          Clear view
        </button>
        <label class="flex flex-col gap-1 ml-auto">
          <span class="text-xs opacity-70">Bridge log level</span>
          <select class="select select-sm w-28" value={bridgeLevel} onChange={(e) => changeBridgeLevel(e.currentTarget.value)}>
            {LEVELS.map((l) => (
              <option key={l}>{l}</option>
            ))}
          </select>
        </label>
      </div>
      {error && <div class="alert alert-error">{error}</div>}
      <p class="text-sm opacity-70">
        Newest first. Level debug adds every receiver line and wmbusmeters output.
      </p>
      <div class="bg-base-100 border border-base-300 rounded-box p-3 font-mono text-xs overflow-x-auto">
        {shown.length === 0 && <div class="opacity-60">No log lines.</div>}
        {shown.map((e, i) => (
          <div key={`${e.ts}-${i}`} class={`whitespace-pre-wrap break-all ${COLOR[e.level]}`}>
            <span class="opacity-60">{new Date(e.ts).toLocaleTimeString()}</span> {e.level.padEnd(5)} {e.msg}
          </div>
        ))}
      </div>
    </div>
  );
}
