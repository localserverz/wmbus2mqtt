// Home Assistant MQTT discovery built from the fields a meter actually reports.
// wmbusmeters encodes the unit in the field name suffix (total_m3, temp_room_c).

import type { Meter } from './config.js';
import { unitFor } from './units.js';

export interface DiscoveryMessage {
  topic: string;
  payload: Record<string, unknown>;
}

// Home Assistant only accepts total/total_increasing for these device classes.
const TOTAL_CLASSES = new Set(['energy', 'water', 'gas', 'volume']);

// Fields wmbusmeters adds to every telegram that are not meter readings.
const META_FIELDS = new Set(['_', 'media', 'driver', 'name', 'id', 'device']);

function title(field: string): string {
  if (field === 'timestamp') return 'Last seen';
  const words = field.replace(/_(m3|l|m3h|lh|kwh|mj|gj|kw|w|c|v|a|h|d|s|bar|rh|pct|dbm)$/, '');
  return words.charAt(0).toUpperCase() + words.slice(1).replace(/_/g, ' ');
}

export function buildDiscovery(
  meter: Meter,
  decoded: Record<string, unknown>,
  manufacturer: string | undefined,
  baseTopic: string,
  discoveryTopic: string,
): DiscoveryMessage[] {
  const media = String(decoded.media ?? '');
  const nodeId = `wmbus2mqtt_${meter.id}`;
  const objectIdPrefix = meter.name.replace(/[\s/]+/g, '_').toLowerCase();
  const device = {
    identifiers: [nodeId],
    name: meter.name,
    manufacturer,
    model: `${meter.driver} (${media})`,
    serial_number: meter.id,
  };
  const messages: DiscoveryMessage[] = [];
  for (const [field, value] of Object.entries(decoded)) {
    if (META_FIELDS.has(field) || (typeof value !== 'number' && typeof value !== 'string')) continue;
    const unit = typeof value === 'number' ? unitFor(field, media) : null;
    const diagnostic = field === 'rssi_dbm' || typeof value === 'string';
    const payload: Record<string, unknown> = {
      name: title(field),
      unique_id: `${nodeId}_${field}`,
      object_id: `${objectIdPrefix}_${field}`,
      state_topic: `${baseTopic}/${meter.name}`,
      value_template: `{{ value_json.${field} }}`,
      availability_topic: `${baseTopic}/bridge/state`,
      device,
    };
    if (unit) payload.unit_of_measurement = unit.unit;
    if (unit?.deviceClass) payload.device_class = unit.deviceClass;
    if (field === 'timestamp') payload.device_class = 'timestamp';
    if (typeof value === 'number' && field !== 'rssi_dbm')
      payload.state_class = field.startsWith('total_')
        ? 'total_increasing'
        : TOTAL_CLASSES.has(unit?.deviceClass ?? '')
          ? 'total'
          : 'measurement';
    if (diagnostic) payload.entity_category = 'diagnostic';
    messages.push({ topic: `${discoveryTopic}/sensor/${nodeId}/${field}/config`, payload });
  }
  return messages;
}
