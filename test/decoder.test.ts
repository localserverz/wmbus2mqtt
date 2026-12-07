import { execFileSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { Decoder, analyze, listDrivers } from '../src/decoder.js';
import { parseHeader, toRtlWmbus } from '../src/telegram.js';
import { TELEGRAMS } from './telegrams.js';

// Needs the wmbusmeters binary; runs inside the Docker build.
const binary = process.env.WMBUS2MQTT_WMBUSMETERS ?? 'wmbusmeters';
const available = (() => {
  try {
    execFileSync(binary, ['--version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

describe.skipIf(!available)('wmbusmeters integration', () => {
  it('decodes a configured meter from an rtlwmbus line', async () => {
    const decoder = new Decoder(binary, mkdtempSync(join(tmpdir(), 'wmbus2mqtt-')));
    const telegram = new Promise<Record<string, unknown>>((resolve) => decoder.once('telegram', resolve));
    decoder.start([{ name: 'hca', id: '02021253', driver: 'fhkvdataiii' }]);
    await new Promise((resolve) => decoder.once('state', resolve));
    const frame = { mode: 'T1' as const, format: 'A' as const, rssi: -87, hex: TELEGRAMS.hcaPlain };
    decoder.write(toRtlWmbus(frame, parseHeader(frame.hex)!.id, new Date('2026-12-07T18:20:15Z')));
    const result = await telegram;
    decoder.stop();
    expect(result).toMatchObject({
      id: '02021253',
      name: 'hca',
      current_hca: 486,
      temp_room_c: 24.37,
      rssi_dbm: -87,
      timestamp: '2026-12-07T18:20:15Z',
    });
  });

  it('suggests a driver and reports encryption without a key', async () => {
    const result = await analyze(binary, TELEGRAMS.hcaEncrypted);
    expect(result).toMatchObject({ autoDriver: 'fhkvdataiv', encrypted: true, decryptFailed: false });
    expect(result.decoded).toMatchObject({ id: '02012624' });
  });

  it('detects a wrong key', async () => {
    const result = await analyze(binary, TELEGRAMS.hcaEncrypted, 'fhkvdataiv', '00112233445566778899AABBCCDDEEFF');
    expect(result.decryptFailed).toBe(true);
  });

  it('decodes an unencrypted telegram with the auto driver', async () => {
    const result = await analyze(binary, TELEGRAMS.smokeDetector);
    expect(result).toMatchObject({ autoDriver: 'tsd2', encrypted: false, decryptFailed: false });
    expect(result.decoded).toMatchObject({ status: 'OK' });
  });

  it('lists drivers', async () => {
    expect(await listDrivers(binary)).toEqual(expect.arrayContaining(['auto', 'fhkvdataiii', 'tsd2']));
  });
});
