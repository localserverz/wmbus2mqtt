import type { Status } from './api.js';
import { secondsSince } from './format.js';

export type Level = 'ok' | 'warn' | 'error' | 'off';

export interface Health {
  level: Level;
  message: string;
}

// Each stage is green only when data passed through it recently.

export function receiverHealth(s: Status, now: number): Health {
  const a = s.adapter;
  if (!a.connected) return { level: 'error', message: a.error ?? `Receiver not connected on ${a.port}` };
  if (a.hello && !a.hello.radio_ok)
    return { level: 'error', message: 'The firmware runs but found no CC1101 radio: check the board' };
  if (secondsSince(a.lastFrameAt, now) > 120)
    return { level: 'warn', message: 'Connected, but no telegrams in the last 2 minutes' };
  return { level: 'ok', message: `Receiving on ${a.port}` };
}

export function decoderHealth(s: Status, now: number): Health {
  const { main, listen } = s.decoders;
  for (const [name, d] of [['main', main], ['listen', listen]] as const)
    if (d.state !== 'running')
      return { level: 'error', message: `wmbusmeters (${name}) ${d.state}; restarting automatically` };
  if (s.meters.configured === 0)
    return { level: 'warn', message: 'No meters configured: add one on the Listen page' };
  if (secondsSince(main.lastWriteAt, now) > 300)
    return { level: 'warn', message: 'No telegrams from configured meters in the last 5 minutes' };
  if (secondsSince(main.lastDecodeAt, now) > 300)
    return { level: 'warn', message: 'Configured meters are heard but not decoded: check driver and key' };
  return { level: 'ok', message: 'Decoding configured meters' };
}

export function mqttHealth(s: Status, now: number): Health {
  const m = s.mqtt;
  if (!m.connected) return { level: 'error', message: m.error ?? `Not connected to ${m.server}` };
  if (secondsSince(m.lastPublishAt, now) > 300)
    return { level: 'warn', message: 'Connected, but nothing published in the last 5 minutes' };
  return { level: 'ok', message: `Publishing to ${m.server}` };
}

export function haHealth(s: Status): Health {
  if (!s.homeassistant.enabled) return { level: 'off', message: 'Discovery is disabled in Settings' };
  if (!s.mqtt.connected) return { level: 'off', message: 'Waiting for MQTT' };
  if (s.mqtt.haStatus === 'offline') return { level: 'error', message: 'Home Assistant reports offline' };
  if (s.mqtt.haStatus !== 'online')
    return {
      level: 'warn',
      message: 'Home Assistant has not announced itself on its status topic yet; entities are still published',
    };
  if (s.homeassistant.discoveryTopics === 0)
    return { level: 'warn', message: 'Home Assistant online; no meter has been announced yet' };
  return { level: 'ok', message: 'Home Assistant online, entities announced' };
}

export const BADGE: Record<Level, string> = {
  ok: 'badge-success',
  warn: 'badge-warning',
  error: 'badge-error',
  off: 'badge-ghost',
};

export const STATUS: Record<Level, string> = {
  ok: 'status-success',
  warn: 'status-warning',
  error: 'status-error',
  off: 'status-neutral',
};
