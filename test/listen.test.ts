import { describe, expect, it } from 'vitest';
import { HeardMeters } from '../src/listen.js';
import { type Frame, parseHeader } from '../src/telegram.js';
import { TELEGRAMS } from './telegrams.js';

const frame = (hex: string): Frame => ({ mode: 'T1', format: 'A', rssi: -80, hex });
const at = (minutes: number) => new Date(Date.UTC(2026, 11, 7, 12, 0) + minutes * 60_000);

describe('HeardMeters', () => {
  it('counts telegrams per window and computes the median interval', () => {
    const heard = new HeardMeters();
    const f = frame(TELEGRAMS.hcaPlain);
    const header = parseHeader(f.hex)!;
    for (const m of [0, 4, 4.001, 8, 12, 50, 54]) heard.onFrame(f, header, at(m));

    const meter = heard.get(header.id, at(55).getTime())!;
    expect(meter.count).toBe(7);
    expect(meter.count60m).toBe(7);
    expect(meter.count15m).toBe(2);
    expect(meter.intervalS).toBe(240); // the 0.06 s gap is ignored
    expect(heard.frames(header.id)).toHaveLength(7);
    expect(heard.frames(header.id)[0].ts).toBe(at(54).toISOString());
  });

  it('measures the interval per mode when a meter sends T1 and C1 telegrams', () => {
    const heard = new HeardMeters();
    const t1 = frame(TELEGRAMS.hcaPlain);
    const c1: Frame = { ...t1, mode: 'C1' };
    const header = parseHeader(t1.hex)!;
    for (const m of [0, 4, 8, 12]) {
      heard.onFrame(t1, header, at(m));
      heard.onFrame(c1, header, at(m + 0.5));
    }
    expect(heard.get(header.id, at(13).getTime())!.intervalS).toBe(240);
  });

  it('keeps the last 20 frames', () => {
    const heard = new HeardMeters();
    const f = frame(TELEGRAMS.hcaPlain);
    const header = parseHeader(f.hex)!;
    for (let m = 0; m < 25; m++) heard.onFrame(f, header, at(m));
    expect(heard.frames(header.id)).toHaveLength(20);
  });

  it('drops meters not heard for 24 h', () => {
    const heard = new HeardMeters();
    const hca = frame(TELEGRAMS.hcaPlain);
    const smoke = frame(TELEGRAMS.smokeDetector);
    heard.onFrame(hca, parseHeader(hca.hex)!, at(0));
    heard.onFrame(smoke, parseHeader(smoke.hex)!, at(25 * 60));
    expect(heard.list(at(25 * 60).getTime()).map((m) => m.id)).toEqual([parseHeader(smoke.hex)!.id]);
  });

  it('keeps encrypted=false and tracks device types when a dual-mode meter sends C1 and T1 frames', () => {
    const heard = new HeardMeters();
    const c1Hex = TELEGRAMS.hcaEncrypted.replace('24260102', '53120202');
    const c1: Frame = { mode: 'C1', format: 'A', rssi: -80, hex: c1Hex };
    const t1: Frame = { mode: 'T1', format: 'A', rssi: -80, hex: TELEGRAMS.hcaPlain };

    heard.onFrame(c1, parseHeader(c1.hex)!, at(0));
    expect(heard.get('02021253')!.encrypted).toBe(true);
    expect(heard.types('02021253')).toEqual([0x08]);

    heard.onFrame(t1, parseHeader(t1.hex)!, at(1));
    expect(heard.get('02021253')!.variants).toEqual([
      { type: 0x08, typeName: 'Heat cost allocator', modes: ['C1'], encrypted: true, driver: null },
      { type: 0x80, typeName: '0x80', modes: ['T1'], encrypted: null, driver: null },
    ]);
    heard.onDecoded({ id: '02021253', driver: 'fhkvdataiii', current_hca: 486 }, 0x80);
    expect(heard.get('02021253')!.encrypted).toBe(false);
    expect(heard.types('02021253')).toEqual([0x08, 0x80]);

    // Subsequent encrypted C1 telegram must not flip the meter back to encrypted.
    heard.onFrame(c1, parseHeader(c1.hex)!, at(2));
    expect(heard.get('02021253')!).toMatchObject({ encrypted: false, driver: 'fhkvdataiii' });
    // Each variant keeps its own payload status; the decoded T1 stream stays open.
    heard.onFrame(t1, parseHeader(t1.hex)!, at(3));
    expect(heard.get('02021253')!.variants).toEqual([
      { type: 0x08, typeName: 'Heat cost allocator', modes: ['C1'], encrypted: true, driver: null },
      { type: 0x80, typeName: '0x80', modes: ['T1'], encrypted: false, driver: 'fhkvdataiii' },
    ]);
  });
});
