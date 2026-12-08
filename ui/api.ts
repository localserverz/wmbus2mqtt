import { useEffect, useState } from 'preact/hooks';

export interface DecoderStatus {
  state: 'running' | 'stopped' | 'crashed';
  written: number;
  decoded: number;
  lastWriteAt: string | null;
  lastDecodeAt: string | null;
}

export interface Status {
  version: string;
  wmbusmeters: string | null;
  dataDir: string;
  adapter: {
    port: string;
    connected: boolean;
    error: string | null;
    hello: { fw: string; radio: string; radio_ok: boolean; partnum: number; version: number; freq_hz: number } | null;
    stats: { ok: number; crc_err: number; dec_err: number; overflow: number; timeout: number; dropped: number; uptime_s: number } | null;
    frames: number;
    lastFrameAt: string | null;
    framesPerMin: number;
  };
  mqtt: {
    server: string;
    connected: boolean;
    error: string | null;
    published: number;
    lastPublishAt: string | null;
    haStatus: string | null;
  };
  decoders: { main: DecoderStatus; listen: DecoderStatus };
  homeassistant: { enabled: boolean; discoveryTopics: number };
  meters: { configured: number; heard: number };
}

export type Decoded = Record<string, unknown>;

// One telegram stream of a meter, by device type.
export interface Variant {
  type: number;
  typeName: string;
  modes: ('T1' | 'C1')[];
  encrypted: boolean | null;
  driver: string | null;
}

export interface Heard {
  id: string;
  manufacturer: string;
  version: number;
  type: number;
  typeName: string;
  ci: number;
  encrypted: boolean | null;
  mode: 'T1' | 'C1';
  variants: Variant[];
  rssi: number;
  count: number;
  count15m: number;
  count60m: number;
  intervalS: number | null;
  firstSeen: string;
  lastSeen: string;
  lastHex: string;
  driver: string | null;
  decoded: Decoded | null;
}

export interface Meter {
  id: string;
  name: string;
  driver: string;
  hasKey: boolean;
}

export interface FrameRecord {
  ts: string;
  mode: 'T1' | 'C1';
  rssi: number;
  hex: string;
}

export interface MeterDetail extends Meter {
  topic: string;
  heard: Heard | null;
  frames: FrameRecord[];
  discovery: string[];
}

export interface Analysis {
  autoDriver: string | null;
  usedDriver: string | null;
  encrypted: boolean;
  decryptFailed: boolean;
  decoded: Decoded | null;
  output: string;
}

export interface LogEntry {
  ts: string;
  level: 'debug' | 'info' | 'warn' | 'error';
  msg: string;
}

export interface SettingsResponse {
  settings: {
    serial: { port: string };
    mqtt: { server: string; user?: string; base_topic: string; hasPassword: boolean };
    homeassistant: { enabled: boolean; discovery_topic: string };
    frontend: { port: number; hasAuthToken: boolean };
  };
  overrides: string[];
}

const TOKEN_KEY = 'wmbus2mqtt-token';
const WS_UNAUTHORIZED = 4401;

export function getAuthToken(): string {
  return localStorage.getItem(TOKEN_KEY) ?? '';
}

export function setAuthToken(token: string): void {
  if (token) localStorage.setItem(TOKEN_KEY, token);
  else localStorage.removeItem(TOKEN_KEY);
}

export async function api<T>(path: string, init?: { method: string; body?: unknown }): Promise<T> {
  const token = getAuthToken();
  const headers: Record<string, string> = {};
  if (init?.body) headers['content-type'] = 'application/json';
  if (token) headers.authorization = `Bearer ${token}`;
  const res = await fetch(`/api/${path}`, {
    method: init?.method ?? 'GET',
    headers,
    body: init?.body ? JSON.stringify(init.body) : undefined,
  });
  if (res.status === 401) {
    setAuthToken('');
    set({ connected: false, authRequired: true, authError: Boolean(token) });
    throw new Error('Unauthorized');
  }
  const data = await res.json();
  if (!res.ok) throw new Error(data.error ?? res.statusText);
  return data;
}

// Live state, fed by the WebSocket. Components read it with useLive().
interface Live {
  connected: boolean;
  authRequired: boolean;
  authError: boolean;
  status: Status | null;
  heard: Record<string, Heard>;
  meters: Meter[];
  logs: LogEntry[];
}

const LOG_KEEP = 1000;
let live: Live = {
  connected: false,
  authRequired: false,
  authError: false,
  status: null,
  heard: {},
  meters: [],
  logs: [],
};
let activeSocket: WebSocket | null = null;
const listeners = new Set<() => void>();

function set(change: Partial<Live>): void {
  live = { ...live, ...change };
  for (const l of listeners) l();
}

export async function reloadMeters(): Promise<void> {
  set({ meters: await api<Meter[]>('meters') });
}

async function loadAll(): Promise<void> {
  const [status, heard, logs] = await Promise.all([
    api<Status>('status'),
    api<Heard[]>('heard'),
    api<{ entries: LogEntry[] }>('logs'),
  ]);
  set({
    connected: true,
    authRequired: false,
    authError: false,
    status,
    heard: Object.fromEntries(heard.map((m) => [m.id, m])),
    logs: logs.entries,
  });
  await reloadMeters();
}

function connect(): void {
  const token = getAuthToken();
  const query = token ? `?token=${encodeURIComponent(token)}` : '';
  const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/ws${query}`);
  activeSocket = ws;
  ws.onopen = () => {
    void loadAll().catch(() => {});
  };
  ws.onmessage = (event) => {
    const { type, data } = JSON.parse(event.data);
    if (type === 'status') {
      // The configured meter count changes when another tab adds or removes one.
      if (live.status && data.meters.configured !== live.status.meters.configured) void reloadMeters().catch(() => {});
      set({ status: data });
    } else if (type === 'heard') set({ heard: { ...live.heard, [data.id]: data } });
    else if (type === 'log') set({ logs: [...live.logs.slice(-(LOG_KEEP - 1)), data] });
  };
  ws.onclose = (event) => {
    if (activeSocket !== ws) return;
    activeSocket = null;
    if (event.code === WS_UNAUTHORIZED) {
      // If Settings just saved a new token, reconnect with it instead of prompting.
      const current = getAuthToken();
      if (current && current !== token) {
        connect();
        return;
      }
      setAuthToken('');
      set({ connected: false, authRequired: true, authError: Boolean(token) });
      return;
    }
    set({ connected: false });
    setTimeout(connect, 3000);
  };
}
connect();

export function loginWithToken(token: string): void {
  setAuthToken(token.trim());
  set({ authRequired: false, authError: false });
  activeSocket?.close();
  activeSocket = null;
  connect();
}

export function useLive(): Live {
  const [state, setState] = useState(live);
  useEffect(() => {
    const listener = () => setState(live);
    listeners.add(listener);
    setState(live);
    return () => void listeners.delete(listener);
  }, []);
  return state;
}

// Re-renders every `ms` so "x ago" labels and health states stay current.
export function useNow(ms = 5000): number {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [ms]);
  return now;
}
