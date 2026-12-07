import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Bridge } from '../src/bridge.js';
import { loadConfig } from '../src/config.js';

// Not started: no serial port, broker or wmbusmeters process is needed.
function makeBridge() {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  const dir = mkdtempSync(join(tmpdir(), 'wmbus2mqtt-'));
  const path = join(dir, 'configuration.yaml');
  writeFileSync(
    path,
    'meters:\n  - { id: "02021253", name: hca, driver: fhkvdataiii }\n  - { id: "02021254", name: hca2, driver: fhkvdataiii, key: 00112233445566778899AABBCCDDEEFF }\n',
  );
  const config = loadConfig(path, {});
  return { bridge: new Bridge(config, path, dir, join(dir, 'no-wmbusmeters')), path };
}

let bridge: Bridge;
afterEach(() => bridge?.stop());

describe('Bridge.updateMeter', () => {
  it('renames a meter and keeps its key unless cleared', async () => {
    const made = makeBridge();
    bridge = made.bridge;
    await bridge.updateMeter('02021254', { name: 'kitchen' });
    expect(loadConfig(made.path, {}).meters[1]).toMatchObject({ name: 'kitchen', key: '00112233445566778899AABBCCDDEEFF' });
    await bridge.updateMeter('02021254', { clearKey: true });
    expect(loadConfig(made.path, {}).meters[1].key).toBeUndefined();
  });

  it('rejects a name another meter uses', async () => {
    bridge = makeBridge().bridge;
    await expect(bridge.updateMeter('02021254', { name: 'hca' })).rejects.toThrow(/already used/);
  });

  it('rejects an unknown meter', async () => {
    bridge = makeBridge().bridge;
    await expect(bridge.updateMeter('99999999', { name: 'x' })).rejects.toThrow(/not found/);
  });
});

describe('Bridge.applySettings', () => {
  it('sets, preserves, and clears frontend.auth_token without leaking it', async () => {
    const made = makeBridge();
    bridge = made.bridge;
    expect(bridge.settings().settings.frontend).toEqual({ port: 8080, hasAuthToken: false });

    await bridge.applySettings({ frontend: { auth_token: 'top-secret' } });
    expect(bridge.authToken).toBe('top-secret');
    expect(bridge.settings().settings.frontend).toEqual({ port: 8080, hasAuthToken: true });
    expect(JSON.stringify(bridge.status())).not.toContain('top-secret');

    // Omitting auth_token preserves the stored value.
    await bridge.applySettings({ frontend: { port: 8080 } });
    expect(bridge.authToken).toBe('top-secret');

    // Empty string clears auth_token.
    await bridge.applySettings({ frontend: { auth_token: '' } });
    expect(bridge.authToken).toBeUndefined();
    expect(bridge.settings().settings.frontend.hasAuthToken).toBe(false);
  });
});
