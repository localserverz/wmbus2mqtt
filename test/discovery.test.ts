import { describe, expect, it } from 'vitest';
import { buildDiscovery } from '../src/discovery.js';

// Output of wmbusmeters for the fhkvdataiii telegram in telegrams.ts, as the
// bridge publishes it (without _, device and name).
const reading = {
  media: 'heat cost allocator',
  driver: 'fhkvdataiii',
  id: '02021253',
  current_date: '2026-12-07',
  current_hca: 486,
  previous_date: '2025-12-31',
  previous_hca: 464,
  temp_radiator_c: 47.93,
  temp_room_c: 24.37,
  timestamp: '2026-12-07T18:20:15Z',
  rssi_dbm: -87,
};
const meter = { id: '02021253', name: 'hca_kitchen', driver: 'fhkvdataiii' };

describe('buildDiscovery', () => {
  const messages = buildDiscovery(meter, reading, 'TCH', 'wmbus2mqtt', 'homeassistant');
  const byField = Object.fromEntries(
    messages.map((m) => [m.topic.split('/').at(-2), m.payload]),
  );

  it('announces one sensor per reading field, skipping metadata', () => {
    expect(Object.keys(byField).sort()).toEqual([
      'current_date',
      'current_hca',
      'previous_date',
      'previous_hca',
      'rssi_dbm',
      'temp_radiator_c',
      'temp_room_c',
      'timestamp',
    ]);
    expect(messages[0].topic).toMatch(/^homeassistant\/sensor\/wmbus2mqtt_02021253\/\w+\/config$/);
  });

  it('derives unit and device class from the field suffix', () => {
    expect(byField.temp_room_c).toMatchObject({
      name: 'Temp room',
      unit_of_measurement: '°C',
      device_class: 'temperature',
      state_class: 'measurement',
      state_topic: 'wmbus2mqtt/hca_kitchen',
      value_template: '{{ value_json.temp_room_c }}',
      unique_id: 'wmbus2mqtt_02021253_temp_room_c',
    });
    expect(byField.current_hca).toMatchObject({ state_class: 'measurement' });
    expect(byField.current_hca).not.toHaveProperty('unit_of_measurement');
  });

  it('marks text fields, RSSI and last seen as diagnostic', () => {
    expect(byField.current_date).toMatchObject({ entity_category: 'diagnostic' });
    expect(byField.rssi_dbm).toMatchObject({
      entity_category: 'diagnostic',
      device_class: 'signal_strength',
      unit_of_measurement: 'dBm',
    });
    expect(byField.timestamp).toMatchObject({ name: 'Last seen', device_class: 'timestamp' });
  });

  it('uses total classes for water volume', () => {
    const water = buildDiscovery(
      { id: '40112055', name: 'water', driver: 'weh_07' },
      { media: 'water', total_m3: 12.5, target_m3: 10.1 },
      'WEH',
      'wmbus2mqtt',
      'homeassistant',
    );
    const [total, target] = water.map((m) => m.payload);
    expect(total).toMatchObject({ device_class: 'water', unit_of_measurement: 'm³', state_class: 'total_increasing' });
    expect(target).toMatchObject({ device_class: 'water', state_class: 'total' });
  });

  it('keeps spaces and slashes in state_topic and device.name while normalizing object_id', () => {
    const [msg] = buildDiscovery(
      { id: '40112055', name: 'Ground Floor/Kitchen Water', driver: 'weh_07' },
      { media: 'water', total_m3: 12.5 },
      'WEH',
      'wmbus2mqtt',
      'homeassistant',
    );
    expect(msg.payload).toMatchObject({
      object_id: 'ground_floor_kitchen_water_total_m3',
      state_topic: 'wmbus2mqtt/Ground Floor/Kitchen Water',
      device: { name: 'Ground Floor/Kitchen Water' },
    });
  });
});
