import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Bridge } from '../src/bridge.js';
import { loadConfig } from '../src/config.js';
import * as decoderMod from '../src/decoder.js';
import { parseHeader } from '../src/telegram.js';
import { TELEGRAMS } from './telegrams.js';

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

describe('Bridge.analyze', () => {
  it('selects open frames without a key, encrypted frames with a key, and type-matching frames with a driver', async () => {
    bridge = makeBridge().bridge;
    const t1Hex = TELEGRAMS.hcaPlain.replace('53120202', '55120202');
    const c1Hex = TELEGRAMS.hcaEncrypted.replace('24260102', '55120202');
    const t1 = { mode: 'T1' as const, format: 'A' as const, rssi: -80, hex: t1Hex };
    const c1 = { mode: 'C1' as const, format: 'A' as const, rssi: -80, hex: c1Hex };
    bridge.heard.onFrame(t1, parseHeader(t1.hex)!, new Date('2026-12-07T18:20:00Z'));
    bridge.heard.onFrame(c1, parseHeader(c1.hex)!, new Date('2026-12-07T18:20:15Z'));

    const analyzeSpy = vi.spyOn(decoderMod, 'analyze').mockResolvedValue({
      autoDriver: 'fhkvdataiii',
      usedDriver: 'fhkvdataiii',
      encrypted: false,
      decryptFailed: false,
      decoded: null,
      output: '',
    });

    // Without driver or key, lastHex is encrypted C1, so analyze picks the open T1 frame.
    await bridge.analyze('02021255');
    expect(analyzeSpy).toHaveBeenLastCalledWith(expect.any(String), t1Hex, undefined, undefined);

    // When T1 arrives after C1, giving a key without a driver still tests the encrypted C1 frame.
    bridge.heard.onFrame(t1, parseHeader(t1.hex)!, new Date('2026-12-07T18:20:30Z'));
    const key = '00112233445566778899AABBCCDDEEFF';
    await bridge.analyze('02021255', undefined, key);
    expect(analyzeSpy).toHaveBeenLastCalledWith(expect.any(String), c1Hex, undefined, key);

    // With a driver whose detect{} specifies T=80, analyze picks the T1 frame even when C1 arrived last.
    bridge.heard.onFrame(c1, parseHeader(c1.hex)!, new Date('2026-12-07T18:20:45Z'));
    const typesSpy = vi.spyOn(decoderMod, 'driverTypes').mockResolvedValue(['80']);
    await bridge.analyze('02021255', 'fhkvdataiii');
    expect(analyzeSpy).toHaveBeenLastCalledWith(expect.any(String), t1Hex, 'fhkvdataiii', undefined);

    typesSpy.mockRestore();
    analyzeSpy.mockRestore();
  });
});
