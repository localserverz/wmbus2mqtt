// Units from wmbusmeters field-name suffixes (total_m3, temp_room_c). Used by
// discovery and by the web UI, so this module has no Node imports.

export interface Unit {
  unit: string;
  deviceClass?: string;
}

const VOLUME_CLASS: Record<string, string> = {
  water: 'water',
  'warm water': 'water',
  'cold water': 'water',
  'hot water': 'water',
  gas: 'gas',
};

export function unitFor(field: string, media: string): Unit | null {
  const suffix = field.slice(field.lastIndexOf('_') + 1);
  switch (suffix) {
    case 'm3':
      return { unit: 'm³', deviceClass: VOLUME_CLASS[media] ?? 'volume' };
    case 'l':
      return { unit: 'L', deviceClass: VOLUME_CLASS[media] === 'water' ? 'water' : 'volume' };
    case 'm3h':
      return { unit: 'm³/h', deviceClass: 'volume_flow_rate' };
    case 'lh':
      return { unit: 'L/h', deviceClass: 'volume_flow_rate' };
    case 'kwh':
      return { unit: 'kWh', deviceClass: 'energy' };
    case 'mj':
      return { unit: 'MJ', deviceClass: 'energy' };
    case 'gj':
      return { unit: 'GJ', deviceClass: 'energy' };
    case 'kw':
      return { unit: 'kW', deviceClass: 'power' };
    case 'w':
      return { unit: 'W', deviceClass: 'power' };
    case 'c':
      return { unit: '°C', deviceClass: 'temperature' };
    case 'v':
      return { unit: 'V', deviceClass: 'voltage' };
    case 'a':
      return { unit: 'A', deviceClass: 'current' };
    case 'h':
      return { unit: 'h', deviceClass: 'duration' };
    case 'd':
      return { unit: 'd', deviceClass: 'duration' };
    case 's':
      return { unit: 's', deviceClass: 'duration' };
    case 'bar':
      return { unit: 'bar', deviceClass: 'pressure' };
    case 'rh':
      return { unit: '%', deviceClass: 'humidity' };
    case 'pct':
      return { unit: '%' };
    case 'dbm':
      return { unit: 'dBm', deviceClass: 'signal_strength' };
    default:
      return null;
  }
}
