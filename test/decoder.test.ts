import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { Decoder, analyze, driverTypes, listDrivers } from '../src/decoder.js';
import { parseHeader, toRtlWmbus } from '../src/telegram.js';
import { TELEGRAMS } from './telegrams.js';

describe('Decoder config files', () => {
  it('writes meter files named by id, sets identitymode=full, and sanitizes reserved characters in name=', () => {
    const dir = mkdtempSync(join(tmpdir(), 'wmbus2mqtt-'));
    const decoder = new Decoder(join(dir, 'no-wmbusmeters'), dir);
    decoder.start([
      { name: 'Ground Floor/Kitchen: Water {1}', id: '02021253', driver: 'fhkvdataiii' },
      { name: 'listen', id: '*', driver: 'auto' },
    ]);
    decoder.stop();

    expect(readFileSync(join(dir, 'wmbusmeters.d', '02021253'), 'utf8')).toContain(
      'name=Ground Floor/Kitchen_ Water _1_\nid=02021253\ndriver=fhkvdataiii\nkey=NOKEY\nidentitymode=full\n',
    );
    expect(readFileSync(join(dir, 'wmbusmeters.d', 'listen'), 'utf8')).toContain(
      'name=listen\nid=*\ndriver=auto\nkey=NOKEY\nidentitymode=full\n',
    );
  });

  it('does not cache driverTypes failures so later retries can succeed', async () => {
    const cache = new Map<string, string[]>();
    expect(await driverTypes('/nonexistent-wmbusmeters-binary', 'fhkvdataiv', cache)).toEqual([]);
    expect(cache.has('fhkvdataiv')).toBe(false);
  });
});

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

  it('extracts and caches device types for builtin drivers', async () => {
    const cache = new Map<string, string[]>();
    expect(await driverTypes(binary, 'fhkvdataiii', cache)).toEqual(['80']);
    expect(await driverTypes(binary, 'fhkvdataiv', cache)).toEqual(['08']);
    expect(await driverTypes(binary, 'auto', cache)).toEqual([]);
    expect(cache.get('fhkvdataiii')).toEqual(['80']);
  });

  it('decodes open T1 telegrams in listen mode even when an encrypted C1 telegram arrives first', async () => {
    const decoder = new Decoder(binary, mkdtempSync(join(tmpdir(), 'wmbus2mqtt-')));
    let type: number | undefined;
    const telegram = new Promise<Record<string, unknown>>((resolve) =>
      decoder.once('telegram', (t, ty) => {
        type = ty;
        resolve(t);
      }),
    );
    decoder.start([{ name: 'listen', id: '*', driver: 'auto' }]);
    await new Promise((resolve) => decoder.once('state', resolve));
    const c1Hex = TELEGRAMS.hcaEncrypted.replace('24260102', '53120202');
    const c1 = { mode: 'C1' as const, format: 'A' as const, rssi: -80, hex: c1Hex };
    const t1 = { mode: 'T1' as const, format: 'A' as const, rssi: -87, hex: TELEGRAMS.hcaPlain };
    decoder.write(toRtlWmbus(c1, '02021253', new Date('2026-12-07T18:20:00Z')));
    decoder.write(toRtlWmbus(t1, '02021253', new Date('2026-12-07T18:20:15Z')));
    const result = await telegram;
    decoder.stop();
    expect(result).toMatchObject({
      id: '02021253',
      driver: 'fhkvdataiii',
      current_hca: 486,
      temp_room_c: 24.37,
    });
    expect(type).toBe(0x80);
  });

  it('narrows id= by T= only when a meter sends multiple device types and the driver covers a subset', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'wmbus2mqtt-'));
    const decoder = new Decoder(binary, dir);
    const decoded: Record<string, unknown>[] = [];
    decoder.on('telegram', (t) => decoded.push(t));
    decoder.start([
      // Dual-mode meter (0x08 + 0x80): narrowed to T=08 so 0x80 frames are ignored by fhkvdataiv.
      { name: 'dual', id: '02021253', driver: 'fhkvdataiv', heardTypes: [0x08, 0x80] },
      // Single-type meter with forced driver (0x07 vs kamwater's 0x06/0x16): kept unfiltered.
      { name: 'forced_single', id: '40112055', driver: 'kamwater', heardTypes: [0x07] },
      // Multi-type meter whose heard types do not overlap forced driver's detect{}: kept unfiltered.
      { name: 'forced_multi', id: '71842619', driver: 'kamwater', heardTypes: [0x07, 0x37] },
    ]);
    await new Promise((resolve) => decoder.once('state', resolve));

    expect(readFileSync(join(dir, 'wmbusmeters.d', '02021253'), 'utf8')).toContain('id=02021253.T=08\n');
    expect(readFileSync(join(dir, 'wmbusmeters.d', '40112055'), 'utf8')).toContain('id=40112055\n');
    expect(readFileSync(join(dir, 'wmbusmeters.d', '71842619'), 'utf8')).toContain('id=71842619\n');

    const t1 = { mode: 'T1' as const, format: 'A' as const, rssi: -87, hex: TELEGRAMS.hcaPlain };
    decoder.write(toRtlWmbus(t1, '02021253', new Date('2026-12-07T18:20:15Z')));
    await new Promise((resolve) => setTimeout(resolve, 300));
    decoder.stop();
    // fhkvdataiv must not emit a bogus {"status":"OK"} reading on the T1 (0x80) frame.
    expect(decoded).toEqual([]);
  });
});
