import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import YAML from 'yaml';
import { z } from 'zod';

const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f\ufdd0-\ufdef]/;

const FriendlyName = z
  .string()
  .trim()
  .min(1, 'name must not be empty')
  .refine((s) => !s.startsWith('/') && !s.endsWith('/'), 'name must not start or end with /')
  .refine((s) => !CONTROL_CHARS.test(s), 'name must not contain control characters')
  .refine((s) => !s.includes('#') && !s.includes('+'), 'MQTT wildcard (+ and #) not allowed in name');

export const MeterSchema = z.object({
  id: z.string().regex(/^\d{8}$/, 'id must be 8 digits'),
  name: FriendlyName,
  driver: z.string().min(1),
  key: z
    .string()
    .regex(/^[0-9A-Fa-f]{32}$/, 'key must be 32 hex characters')
    .optional(),
});
export type Meter = z.infer<typeof MeterSchema>;

const bool = z.union([z.boolean(), z.enum(['true', 'false']).transform((v) => v === 'true')]);

const ConfigSchema = z.object({
  serial: z.object({ port: z.string().default('/dev/ttyACM0') }).prefault({}),
  mqtt: z
    .object({
      server: z.string().default('mqtt://localhost:1883'),
      user: z.string().optional(),
      password: z.coerce.string().optional(),
      base_topic: z.string().default('wmbus2mqtt'),
    })
    .prefault({}),
  homeassistant: z
    .object({
      enabled: bool.default(true),
      discovery_topic: z.string().default('homeassistant'),
    })
    .prefault({}),
  frontend: z
    .object({
      port: z.coerce.number().int().default(8080),
      auth_token: z.coerce.string().min(1).optional(),
    })
    .prefault({}),
  meters: z.array(MeterSchema).default([]),
});
export type Config = z.infer<typeof ConfigSchema>;

// Everything except the meter list, as edited on the Settings page.
export const SettingsSchema = ConfigSchema.omit({ meters: true });
export type Settings = z.infer<typeof SettingsSchema>;

const ENV_PREFIX = 'WMBUS2MQTT_';
const SECTIONS = new Set(Object.keys(SettingsSchema.shape));

// WMBUS2MQTT_<SECTION>_<KEY>=value overrides a setting, e.g.
// WMBUS2MQTT_MQTT_BASE_TOPIC=wmbus. Overrides are not written back.
// Returns the overridden settings as "section.key".
function applyEnv(raw: Record<string, any>, env: NodeJS.ProcessEnv): string[] {
  const keys: string[] = [];
  for (const [name, value] of Object.entries(env)) {
    if (!name.startsWith(ENV_PREFIX) || value === undefined) continue;
    const rest = name.slice(ENV_PREFIX.length).toLowerCase();
    const split = rest.indexOf('_');
    if (split < 0) continue;
    const section = rest.slice(0, split);
    if (!SECTIONS.has(section)) continue;
    const key = rest.slice(split + 1);
    raw[section] ??= {};
    raw[section][key] = value;
    keys.push(`${section}.${key}`);
  }
  return keys;
}

// Settings set by WMBUS2MQTT_* variables, as "section.key".
export function envOverrides(env: NodeJS.ProcessEnv = process.env): string[] {
  return applyEnv({}, env);
}

export function loadConfig(path: string, env: NodeJS.ProcessEnv = process.env): Config {
  if (!existsSync(path)) writeFileSync(path, YAML.stringify(ConfigSchema.parse({})));
  const raw = YAML.parse(readFileSync(path, 'utf8')) ?? {};
  applyEnv(raw, env);
  const result = ConfigSchema.safeParse(raw);
  if (!result.success) throw new Error(`Invalid ${path}:\n${z.prettifyError(result.error)}`);
  return result.data;
}

// Rewrites only the meters list, keeping the rest of the file and its comments.
export function saveMeters(path: string, meters: Meter[]): void {
  const doc = YAML.parseDocument(readFileSync(path, 'utf8'));
  doc.set('meters', meters);
  writeFileSync(path, doc.toString());
}

// Writes the settings into the file, keeping comments. Keys listed in `skip`
// ("section.key", set by environment variables) are left as they are.
export function saveSettings(path: string, settings: Settings, skip: string[] = []): void {
  const doc = YAML.parseDocument(readFileSync(path, 'utf8'));
  for (const [section, values] of Object.entries(settings))
    for (const [key, value] of Object.entries(values)) {
      if (skip.includes(`${section}.${key}`)) continue;
      if (value === undefined) doc.deleteIn([section, key]);
      else doc.setIn([section, key], value);
    }
  writeFileSync(path, doc.toString());
}
