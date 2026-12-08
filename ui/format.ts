import { unitFor } from '../src/units.js';
import type { Decoded, Variant } from './api.js';

// wmbusmeters fields that describe the telegram, not the reading.
const META = new Set(['_', 'media', 'meter', 'driver', 'name', 'id', 'device', 'timestamp', 'rssi_dbm']);

export interface Reading {
  field: string;
  value: number | string;
  unit: string;
}

export function readings(decoded: Decoded | null | undefined): Reading[] {
  if (!decoded) return [];
  const media = String(decoded.media ?? '');
  return Object.entries(decoded)
    .filter(([k, v]) => !META.has(k) && (typeof v === 'number' || typeof v === 'string'))
    .map(([field, value]) => ({ field, value: value as number | string, unit: unitFor(field, media)?.unit ?? '' }));
}

// The value shown in tables: the first total_* number, else the first number.
export function primary(decoded: Decoded | null | undefined): Reading | null {
  const numeric = readings(decoded).filter((r) => typeof r.value === 'number');
  return numeric.find((r) => r.field.startsWith('total_')) ?? numeric[0] ?? null;
}

export function showReading(r: Reading | null): string {
  return r ? `${r.value}${r.unit ? ` ${r.unit}` : ''}` : '';
}

export function ago(iso: string | null | undefined, now: number): string {
  if (!iso) return 'never';
  const s = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

// "T1 · C1": every radio mode a meter's variants were heard on.
export function modes(variants: Variant[]): string {
  return [...new Set(variants.flatMap((v) => v.modes))].sort().join(' · ');
}

export function payload(encrypted: boolean | null): string {
  return encrypted === null ? 'unknown' : encrypted ? 'encrypted' : 'open';
}

export function interval(s: number | null): string {
  if (s === null) return '';
  return s < 120 ? `${s}s` : `${Math.round(s / 60)}m`;
}

export function secondsSince(iso: string | null | undefined, now: number): number {
  return iso ? (now - Date.parse(iso)) / 1000 : Infinity;
}

// A meter is late when it has been silent for 3 of its usual intervals.
export function isLate(lastSeen: string, intervalS: number | null, now: number): boolean {
  return intervalS !== null && secondsSince(lastSeen, now) > 3 * intervalS;
}
