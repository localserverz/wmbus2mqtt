import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { envOverrides, loadConfig, saveMeters, saveSettings } from '../src/config.js';

function tempConfig(content?: string): string {
  const path = join(mkdtempSync(join(tmpdir(), 'wmbus2mqtt-')), 'configuration.yaml');
  if (content !== undefined) writeFileSync(path, content);
  return path;
}

describe('loadConfig', () => {
  it('creates a default file when none exists', () => {
    const path = tempConfig();
    const config = loadConfig(path, {});
    expect(config.serial.port).toBe('/dev/ttyACM0');
    expect(config.mqtt.base_topic).toBe('wmbus2mqtt');
    expect(config.frontend.port).toBe(8080);
    expect(readFileSync(path, 'utf8')).toContain('base_topic: wmbus2mqtt');
  });

  it('applies WMBUS2MQTT_* overrides with type coercion and ignores non-config vars', () => {
    const config = loadConfig(tempConfig('mqtt:\n  server: mqtt://a:1883\n'), {
      WMBUS2MQTT_MQTT_SERVER: 'mqtt://b:1883',
      WMBUS2MQTT_MQTT_BASE_TOPIC: 'wmbus',
      WMBUS2MQTT_MQTT_PASSWORD: '123456',
      WMBUS2MQTT_FRONTEND_PORT: '9000',
      WMBUS2MQTT_FRONTEND_AUTH_TOKEN: 'secret-token',
      WMBUS2MQTT_HOMEASSISTANT_ENABLED: 'false',
      WMBUS2MQTT_LOG_LEVEL: 'debug',
      WMBUS2MQTT_DATA: '/tmp/data',
    });
    expect(config.mqtt).toMatchObject({ server: 'mqtt://b:1883', base_topic: 'wmbus', password: '123456' });
    expect(config.frontend).toEqual({ port: 9000, auth_token: 'secret-token' });
    expect(config.homeassistant.enabled).toBe(false);
  });

  it('rejects an invalid meter', () => {
    const path = tempConfig('meters:\n  - { id: "123", name: x, driver: auto }\n');
    expect(() => loadConfig(path, {})).toThrow(/id must be 8 digits/);
  });

  it('validates meter names using friendly_name rules', () => {
    const valid = tempConfig(
      'meters:\n  - { id: "02021253", name: "  Kitchen Water  ", driver: auto }\n  - { id: "02021254", name: "ground_floor/kitchen/water 2", driver: auto }\n',
    );
    expect(loadConfig(valid, {}).meters.map((m) => m.name)).toEqual(['Kitchen Water', 'ground_floor/kitchen/water 2']);

    for (const [bad, pattern] of [
      ['""', /must not be empty/],
      ['"   "', /must not be empty/],
      ['"/kitchen"', /start or end with \//],
      ['"kitchen/"', /start or end with \//],
      ['"kitchen/+"', /MQTT wildcard/],
      ['"kitchen#1"', /MQTT wildcard/],
      ['"kitchen\\u0007"', /control characters/],
      ['"kitchen\\u009f"', /control characters/],
    ] as const) {
      const p = tempConfig(`meters:\n  - { id: "02021253", name: ${bad}, driver: auto }\n`);
      expect(() => loadConfig(p, {})).toThrow(pattern);
    }
  });
});

describe('saveMeters', () => {
  it('replaces the meter list and keeps comments', () => {
    const path = tempConfig('# my settings\nmqtt:\n  server: mqtt://a:1883 # broker\n');
    saveMeters(path, [{ id: '02021253', name: 'hca', driver: 'fhkvdataiii' }]);
    const text = readFileSync(path, 'utf8');
    expect(text).toContain('# my settings');
    expect(text).toContain('# broker');
    expect(loadConfig(path, {}).meters).toEqual([{ id: '02021253', name: 'hca', driver: 'fhkvdataiii' }]);
  });
});

describe('saveSettings', () => {
  it('writes settings, keeps comments and meters, and skips env-overridden keys', () => {
    const path = tempConfig(
      '# my settings\nserial:\n  port: /dev/ttyUSB0 # stick\nmqtt:\n  password: old\nmeters:\n  - { id: "02021253", name: hca, driver: fhkvdataiii }\n',
    );
    const env = { WMBUS2MQTT_SERIAL_PORT: '/tmp/ttyACM0' };
    const { meters, ...settings } = loadConfig(path, env);
    settings.serial.port = '/dev/other';
    settings.mqtt.base_topic = 'wmbus';
    settings.mqtt.password = undefined;
    saveSettings(path, settings, envOverrides(env));

    const text = readFileSync(path, 'utf8');
    expect(text).toContain('# my settings');
    expect(text).toContain('port: /dev/ttyUSB0 # stick');
    expect(text).not.toContain('password');
    const saved = loadConfig(path, {});
    expect(saved.mqtt.base_topic).toBe('wmbus');
    expect(saved.meters).toEqual(meters);
  });

  it('lists env overrides as section.key', () => {
    expect(envOverrides({ WMBUS2MQTT_MQTT_BASE_TOPIC: 'x', WMBUS2MQTT_LOG_LEVEL: 'debug', OTHER: 'y' })).toEqual([
      'mqtt.base_topic',
    ]);
  });
});
