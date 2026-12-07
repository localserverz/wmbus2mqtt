import { describe, expect, it } from 'vitest';
import { parseHeader, toRtlWmbus } from '../src/telegram.js';
import { TELEGRAMS } from './telegrams.js';

describe('parseHeader', () => {
  it('reads the link-layer address of a short-header telegram', () => {
    expect(parseHeader(TELEGRAMS.hcaEncrypted)).toEqual({
      id: '02012624',
      manufacturer: 'TCH',
      version: 0x94,
      type: 0x08,
      typeName: 'Heat cost allocator',
      ci: 0x7a,
      encrypted: true,
    });
  });

  it('uses the meter address from a long transport header', () => {
    expect(parseHeader(TELEGRAMS.waterLongHeader)).toMatchObject({
      id: '40112055',
      manufacturer: 'WEH',
      version: 0xfe,
      type: 0x07,
      typeName: 'Water',
      ci: 0x72,
      encrypted: true,
    });
  });

  it('reports unknown encryption for manufacturer-specific CI fields', () => {
    expect(parseHeader(TELEGRAMS.smokeDetector)).toMatchObject({
      id: '71842619',
      manufacturer: 'TCH',
      ci: 0xa0,
      encrypted: null,
      typeName: '0xf0',
    });
  });

  it('rejects telegrams shorter than the link-layer header', () => {
    expect(parseHeader('2944685019')).toBeNull();
  });
});

describe('toRtlWmbus', () => {
  it('formats a line that wmbusmeters stdin:rtlwmbus accepts', () => {
    const line = toRtlWmbus(
      { mode: 'T1', format: 'A', rssi: -45, hex: 'abcd' },
      '71842619',
      new Date('2026-12-07T18:20:15.123Z'),
    );
    expect(line).toBe('T1;1;1;2026-12-07 18:20:15.000;-45;-45;71842619;0xabcd\n');
  });
});
