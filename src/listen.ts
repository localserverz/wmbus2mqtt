import { EventEmitter } from 'node:events';
import type { Frame, Header } from './telegram.js';

const HISTORY = 20;
const HOUR_MS = 3600_000;
const EXPIRE_MS = 24 * HOUR_MS;

export interface FrameRecord {
  ts: string;
  mode: Frame['mode'];
  rssi: number;
  hex: string;
}

// One telegram stream of a meter, keyed by device type. Dual-mode Techem
// meters send an open T1 stream and an encrypted C1 stream under one ID.
export interface Variant {
  type: number;
  typeName: string;
  modes: Frame['mode'][];
  encrypted: boolean | null;
  driver: string | null;
}

export interface HeardMeter extends Header {
  mode: Frame['mode'];
  variants: Variant[];
  rssi: number;
  count: number;
  count15m: number;
  count60m: number;
  // Median time between telegrams in the last hour, in seconds.
  intervalS: number | null;
  firstSeen: string;
  lastSeen: string;
  lastHex: string;
  // Driver wmbusmeters picked for an unconfigured meter, and its last output.
  driver: string | null;
  decoded: Record<string, unknown> | null;
}

interface Entry {
  meter: HeardMeter;
  frames: FrameRecord[]; // newest first
  times: { t: number; mode: Frame['mode'] }[]; // receive times in the last hour
  variants: Map<number, Variant>; // by device type
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

// Every meter the receiver has heard in the last 24 h. Emits 'update' (HeardMeter).
export class HeardMeters extends EventEmitter {
  private readonly meters = new Map<string, Entry>();

  list(now = Date.now()): HeardMeter[] {
    return [...this.meters.values()].map((e) => this.refresh(e, now));
  }

  get(id: string, now = Date.now()): HeardMeter | undefined {
    const entry = this.meters.get(id);
    return entry && this.refresh(entry, now);
  }

  frames(id: string): FrameRecord[] {
    return this.meters.get(id)?.frames ?? [];
  }

  types(id: string): number[] {
    return [...(this.meters.get(id)?.variants.keys() ?? [])];
  }

  onFrame(frame: Frame, header: Header, now: Date): void {
    const seen = now.toISOString();
    const t = now.getTime();
    this.expire(t);
    const prev = this.meters.get(header.id);
    // Keep encryption status sticky as false once an open telegram is heard:
    // dual-mode Techem meters alternate encrypted C1 and unencrypted T1 frames.
    const encrypted = prev?.meter.encrypted === false ? false : header.encrypted;
    const variants = new Map(prev?.variants);
    const old = variants.get(header.type);
    variants.set(header.type, {
      type: header.type,
      typeName: header.typeName,
      modes: old?.modes.includes(frame.mode) ? old.modes : [...(old?.modes ?? []), frame.mode].sort(),
      // A decoded manufacturer-specific frame (null) stays known as open.
      encrypted: header.encrypted ?? (old?.encrypted === false ? false : null),
      driver: old?.driver ?? null,
    });
    const meter: HeardMeter = {
      ...header,
      encrypted,
      mode: frame.mode,
      variants: [...variants.values()].sort((a, b) => a.type - b.type),
      rssi: frame.rssi,
      count: (prev?.meter.count ?? 0) + 1,
      count15m: 0,
      count60m: 0,
      intervalS: null,
      firstSeen: prev?.meter.firstSeen ?? seen,
      lastSeen: seen,
      lastHex: frame.hex,
      driver: prev?.meter.driver ?? null,
      decoded: prev?.meter.decoded ?? null,
    };
    const record = { ts: seen, mode: frame.mode, rssi: frame.rssi, hex: frame.hex };
    const entry: Entry = {
      meter,
      frames: [record, ...(prev?.frames ?? [])].slice(0, HISTORY),
      times: [...(prev?.times ?? []), { t, mode: frame.mode }],
      variants,
    };
    this.meters.set(header.id, entry);
    this.emit('update', this.refresh(entry, t));
  }

  // `type` is the device type of the decoded telegram, when known.
  onDecoded(decoded: Record<string, unknown>, type?: number): void {
    const entry = this.meters.get(String(decoded.id));
    if (!entry) return;
    const { meter } = entry;
    meter.driver = typeof decoded.driver === 'string' ? decoded.driver : meter.driver;
    meter.decoded = decoded;
    meter.encrypted = false;
    const variant = type === undefined ? undefined : entry.variants.get(type);
    if (variant) {
      variant.driver = typeof decoded.driver === 'string' ? decoded.driver : variant.driver;
      if (variant.encrypted === null) variant.encrypted = false;
    }
    this.emit('update', this.refresh(entry, Date.now()));
  }

  // Updates the time-window counters of an entry and returns its meter.
  private refresh(entry: Entry, now: number): HeardMeter {
    entry.times = entry.times.filter(({ t }) => now - t < HOUR_MS);
    const { meter, times } = entry;
    meter.count60m = times.length;
    meter.count15m = times.filter(({ t }) => now - t < HOUR_MS / 4).length;
    // Gaps are measured per mode: Techem meters send a T1 and a C1 telegram
    // shortly after each other, which is not their interval.
    const gaps: number[] = [];
    for (const mode of ['T1', 'C1'] as const) {
      const ts = times.filter((x) => x.mode === mode).map((x) => x.t);
      for (let i = 1; i < ts.length; i++) gaps.push((ts[i] - ts[i - 1]) / 1000);
    }
    const m = median(gaps.filter((s) => s >= 2));
    meter.intervalS = m === null ? null : Math.round(m);
    return meter;
  }

  private expire(now: number): void {
    for (const [id, entry] of this.meters)
      if (now - Date.parse(entry.meter.lastSeen) > EXPIRE_MS) this.meters.delete(id);
  }
}
