// Wireless M-Bus link-layer header (EN 13757-4) of a telegram that starts at
// the L-field and has its DLL CRCs removed, as the receiver sends it.

export interface Frame {
  mode: 'T1' | 'C1';
  format: 'A' | 'B';
  rssi: number;
  hex: string;
}

export interface Header {
  id: string;
  manufacturer: string;
  version: number;
  type: number;
  typeName: string;
  ci: number;
  // true/false for standard application headers, null when not known
  // (manufacturer-specific CI fields).
  encrypted: boolean | null;
}

// EN 13757-3 device types.
const DEVICE_TYPES: Record<number, string> = {
  0x00: 'Other',
  0x01: 'Oil',
  0x02: 'Electricity',
  0x03: 'Gas',
  0x04: 'Heat',
  0x05: 'Steam',
  0x06: 'Warm water',
  0x07: 'Water',
  0x08: 'Heat cost allocator',
  0x09: 'Compressed air',
  0x0a: 'Cooling (outlet)',
  0x0b: 'Cooling (inlet)',
  0x0c: 'Heat (inlet)',
  0x0d: 'Heat/cooling',
  0x0e: 'Bus/system',
  0x15: 'Hot water',
  0x16: 'Cold water',
  0x17: 'Dual water',
  0x18: 'Pressure',
  0x19: 'A/D converter',
  0x1a: 'Smoke detector',
  0x1b: 'Room sensor',
  0x1c: 'Gas detector',
  0x25: 'Remote controller',
  0x28: 'Waste water',
  0x31: 'Communication controller',
  0x32: 'Unidirectional repeater',
  0x33: 'Bidirectional repeater',
  0x36: 'Radio converter (system side)',
  0x37: 'Radio converter (meter side)',
};

function manufacturerCode(m: number): string {
  return String.fromCharCode(((m >> 10) & 0x1f) + 64, ((m >> 5) & 0x1f) + 64, (m & 0x1f) + 64);
}

// Security mode from the TPL configuration field (bits 8-12); 0 = none.
function securityMode(cfg: number): number {
  return (cfg >> 8) & 0x1f;
}

// A long transport header (CI 0x72) carries the meter's own address, which
// wmbusmeters uses as the meter id; the link-layer address then belongs to
// the radio module or converter.
export function parseHeader(hex: string): Header | null {
  const b = Buffer.from(hex, 'hex');
  if (b.length < 11) return null;
  const ci = b[10];
  const long = ci === 0x72 && b.length >= 23;
  // Link layer: L C M(2) ID(4) ver type. Long TPL header: CI ID(4) M(2) ver type.
  const [idAt, mfctAt, versionAt] = long ? [11, 15, 17] : [4, 2, 8];
  let encrypted: boolean | null = null;
  if (long) encrypted = securityMode(b.readUInt16LE(21)) !== 0;
  else if (ci === 0x7a && b.length >= 15) encrypted = securityMode(b.readUInt16LE(13)) !== 0;
  else if (ci === 0x78) encrypted = false;
  else if (ci === 0x8d) encrypted = true;
  const type = b[versionAt + 1];
  return {
    id: Buffer.from(b.subarray(idAt, idAt + 4)).reverse().toString('hex'),
    manufacturer: manufacturerCode(b.readUInt16LE(mfctAt)),
    version: b[versionAt],
    type,
    typeName: DEVICE_TYPES[type] ?? `0x${type.toString(16).padStart(2, '0')}`,
    ci,
    encrypted,
  };
}

// Line in the rtl_wmbus format that wmbusmeters reads with stdin:rtlwmbus.
export function toRtlWmbus(frame: Frame, id: string, now: Date): string {
  const ts = now.toISOString().slice(0, 19).replace('T', ' ');
  return `${frame.mode};1;1;${ts}.000;${frame.rssi};${frame.rssi};${id};0x${frame.hex}\n`;
}
