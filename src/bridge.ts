import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Adapter } from './adapter.js';
import {
  type Config,
  type Meter,
  MeterSchema,
  SettingsSchema,
  envOverrides,
  saveMeters,
  saveSettings,
} from './config.js';
import {
  type AnalyzeResult,
  Decoder,
  type MeterFile,
  analyze,
  driverTypes,
  listDrivers,
  wmbusmetersVersion,
} from './decoder.js';
import { buildDiscovery } from './discovery.js';
import { HeardMeters } from './listen.js';
import { log } from './log.js';
import { Mqtt } from './mqtt.js';
import { type Frame, parseHeader, toRtlWmbus } from './telegram.js';

export const VERSION: string = JSON.parse(
  readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
).version;

const LISTEN_METER: MeterFile = { name: 'listen', id: '*', driver: 'auto' };
const STATUS_PUSH_MS = 5000;

export interface MeterUpdate {
  name?: string;
  driver?: string;
  key?: string;
  clearKey?: boolean;
}

// Routes frames from the receiver to two wmbusmeters processes: `main` decodes
// configured meters for MQTT, `listen` tries every other meter for the LISTEN
// view. Emits 'status' and 'heard' for the web UI.
export class Bridge extends EventEmitter {
  readonly heard = new HeardMeters();
  private readonly adapter: Adapter;
  private readonly mqtt: Mqtt;
  private readonly main: Decoder;
  private readonly listen: Decoder;
  // Discovery topics published per meter id since the last (re)announce.
  private readonly discovered = new Map<string, Set<string>>();
  private readonly overrides = envOverrides();
  private drivers: string[] | null = null;
  private readonly driverTypeCache = new Map<string, string[]>();
  private wmbusmeters: string | null = null;
  private frameTimes: number[] = [];
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly config: Config,
    private readonly configPath: string,
    private readonly dataDir: string,
    private readonly binary: string,
  ) {
    super();
    this.adapter = new Adapter(config.serial.port);
    this.mqtt = new Mqtt(config.mqtt, this.haStatusTopic());
    this.main = new Decoder(binary, join(dataDir, 'wmbusmeters', 'main'));
    this.listen = new Decoder(binary, join(dataDir, 'wmbusmeters', 'listen'));
  }

  start(): void {
    this.adapter.on('frame', (frame: Frame) => this.onFrame(frame));
    this.adapter.on('log', (line: string) => log.debug(`receiver: ${line}`));
    this.adapter.on('status', () => this.statusChanged());
    this.mqtt.on('status', ({ error }) => {
      if (error) log.warn(`mqtt: ${error}`);
      this.statusChanged();
    });
    this.mqtt.on('ha-online', () => {
      log.info('Home Assistant online, announcing meters again');
      this.discovered.clear();
    });
    this.main.on('telegram', (t, type) => this.onReading(t, type));
    this.listen.on('telegram', (t, type) => this.heard.onDecoded(t, type));
    for (const [name, decoder] of [['main', this.main], ['listen', this.listen]] as const) {
      decoder.on('state', (state) => {
        log.info(`decoder ${name}: ${state}`);
        this.statusChanged();
      });
      decoder.on('log', (line: string) => log.debug(`wmbusmeters ${name}: ${line}`));
    }
    this.heard.on('update', (meter) => this.emit('heard', meter));
    // Counters change with every frame; the UI gets them every few seconds.
    this.timer = setInterval(() => this.emit('status', this.status()), STATUS_PUSH_MS);

    wmbusmetersVersion(this.binary).then(
      (v) => (this.wmbusmeters = v),
      (err) => log.warn(`wmbusmeters --version: ${err.message}`),
    );
    this.mqtt.connect();
    this.main.start(this.meterFiles());
    this.listen.start([LISTEN_METER]);
    this.adapter.start();
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.adapter.stop();
    this.main.stop();
    this.listen.stop();
    await this.mqtt.close();
  }

  status() {
    const now = Date.now();
    this.frameTimes = this.frameTimes.filter((t) => now - t < 60_000);
    return {
      version: VERSION,
      wmbusmeters: this.wmbusmeters,
      dataDir: this.dataDir,
      adapter: { ...this.adapter.status, framesPerMin: this.frameTimes.length },
      mqtt: this.mqtt.status,
      decoders: { main: this.main.status, listen: this.listen.status },
      homeassistant: {
        enabled: this.config.homeassistant.enabled,
        discoveryTopics: [...this.discovered.values()].reduce((n, s) => n + s.size, 0),
      },
      meters: { configured: this.config.meters.length, heard: this.heard.list(now).length },
    };
  }

  // Configured meters, without their keys.
  meters() {
    return this.config.meters.map(({ key, ...m }) => ({ ...m, hasKey: Boolean(key) }));
  }

  meter(id: string) {
    const meter = this.meters().find((m) => m.id === id);
    if (!meter) throw new Error(`meter ${id} not found`);
    return {
      ...meter,
      topic: `${this.config.mqtt.base_topic}/${meter.name}`,
      heard: this.heard.get(id) ?? null,
      frames: this.heard.frames(id),
      discovery: [...(this.discovered.get(id) ?? [])].sort(),
    };
  }

  addMeter(input: unknown) {
    const meter = this.validateMeter(input);
    if (this.config.meters.some((m) => m.id === meter.id)) throw new Error(`meter ${meter.id} already added`);
    this.config.meters.push(meter);
    this.metersChanged();
    log.info(`added meter ${meter.name} (${meter.id}, ${meter.driver})`);
  }

  async updateMeter(id: string, change: MeterUpdate): Promise<void> {
    const old = this.config.meters.find((m) => m.id === id);
    if (!old) throw new Error(`meter ${id} not found`);
    const next = this.validateMeter({
      id,
      name: change.name || old.name,
      driver: change.driver || old.driver,
      key: change.clearKey ? undefined : change.key || old.key,
    });
    if (next.name !== old.name) await this.clearMeterTopics(old);
    this.discovered.delete(id);
    this.config.meters = this.config.meters.map((m) => (m === old ? next : m));
    this.metersChanged();
    log.info(`updated meter ${next.name} (${id}, ${next.driver})`);
  }

  async removeMeter(id: string): Promise<void> {
    const meter = this.config.meters.find((m) => m.id === id);
    if (!meter) throw new Error(`meter ${id} not found`);
    this.config.meters = this.config.meters.filter((m) => m !== meter);
    this.metersChanged();
    await this.clearMeterTopics(meter);
    log.info(`removed meter ${meter.name} (${id})`);
  }

  async analyze(id: string, driver?: string, key?: string): Promise<AnalyzeResult> {
    const heard = this.heard.get(id);
    if (!heard) throw new Error(`meter ${id} has not been heard yet`);
    // A configured meter's stored key is used when none is given.
    key ??= this.config.meters.find((m) => m.id === id)?.key;
    const frames = this.heard.frames(id);
    let hex = heard.lastHex;
    const types = driver ? await driverTypes(this.binary, driver, this.driverTypeCache) : [];
    if (types.length) {
      const match = frames.find((f) => {
        const h = parseHeader(f.hex);
        return h !== null && types.includes(h.type.toString(16).padStart(2, '0'));
      });
      if (match) hex = match.hex;
    } else if (key) {
      const encrypted = frames.find((f) => parseHeader(f.hex)?.encrypted === true);
      if (encrypted) hex = encrypted.hex;
    } else {
      // Dual-mode meters send both encrypted and non-encrypted telegrams;
      // avoid encrypted frames when auto-detecting without a key.
      const nonEncrypted = frames.find((f) => parseHeader(f.hex)?.encrypted !== true);
      if (nonEncrypted) hex = nonEncrypted.hex;
    }
    return analyze(this.binary, hex, driver, key);
  }

  async listDrivers(): Promise<string[]> {
    this.drivers ??= await listDrivers(this.binary);
    return this.drivers;
  }

  get authToken(): string | undefined {
    return this.config.frontend.auth_token;
  }

  // Settings without the meter list. Secrets are replaced by boolean flags.
  settings() {
    const { meters, mqtt, frontend, ...rest } = this.config;
    const { password, ...mqttRest } = mqtt;
    const { auth_token, ...frontendRest } = frontend;
    return {
      settings: {
        ...rest,
        mqtt: { ...mqttRest, hasPassword: Boolean(password) },
        frontend: { ...frontendRest, hasAuthToken: Boolean(auth_token) },
      },
      overrides: this.overrides,
    };
  }

  // Validates, saves and applies new settings. Omitted secrets keep the stored
  // value; an empty string removes them. Returns whether the container must
  // restart for every change to apply.
  async applySettings(input: any): Promise<{ restartRequired: boolean }> {
    const { meters, ...current } = this.config;
    const merged: any = {};
    for (const section of Object.keys(current) as (keyof typeof current)[])
      merged[section] = { ...current[section], ...input?.[section] };
    if (input?.mqtt?.password === undefined) merged.mqtt.password = current.mqtt.password;
    if (input?.frontend?.auth_token === undefined) merged.frontend.auth_token = current.frontend.auth_token;
    for (const key of ['user', 'password']) if (merged.mqtt[key] === '') merged.mqtt[key] = undefined;
    if (merged.frontend.auth_token === '') merged.frontend.auth_token = undefined;
    // Env overrides win; they are shown read-only in the UI.
    for (const o of this.overrides) {
      const [section, key] = o.split('.');
      if (merged[section]) merged[section][key] = (current as any)[section]?.[key];
    }
    const parsed = SettingsSchema.safeParse(merged);
    if (!parsed.success) throw new Error(parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
    const next = parsed.data;
    saveSettings(this.configPath, next, this.overrides);

    const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
    const mqttChanged = !same(next.mqtt, current.mqtt);
    const haChanged = !same(next.homeassistant, current.homeassistant);
    const portChanged = next.serial.port !== current.serial.port;
    const authChanged = next.frontend.auth_token !== current.frontend.auth_token;
    const restartRequired = next.frontend.port !== current.frontend.port;
    Object.assign(this.config, next);
    log.info('settings saved');

    if (mqttChanged || haChanged) {
      this.discovered.clear();
      await this.mqtt.reconfigure(this.config.mqtt, this.haStatusTopic());
    }
    if (portChanged) this.adapter.setPort(this.config.serial.port);
    if (authChanged) this.emit('auth');
    this.statusChanged();
    return { restartRequired };
  }

  private haStatusTopic(): string | null {
    const ha = this.config.homeassistant;
    return ha.enabled ? `${ha.discovery_topic}/status` : null;
  }

  private validateMeter(input: unknown): Meter {
    const parsed = MeterSchema.safeParse(input);
    if (!parsed.success) throw new Error(parsed.error.issues.map((i) => i.message).join('; '));
    const meter = parsed.data;
    if (this.config.meters.some((m) => m.name === meter.name && m.id !== meter.id))
      throw new Error(`name ${meter.name} already used`);
    return meter;
  }

  // Deletes a meter's retained state and its Home Assistant discovery.
  private async clearMeterTopics(meter: Meter): Promise<void> {
    this.discovered.delete(meter.id);
    this.mqtt.publish(`${this.config.mqtt.base_topic}/${meter.name}`, '', true);
    await this.mqtt.clearRetained(
      `${this.config.homeassistant.discovery_topic}/sensor/wmbus2mqtt_${meter.id}/+/config`,
    );
  }

  private meterFiles(): MeterFile[] {
    return this.config.meters.map((m) => ({ ...m, heardTypes: this.heard.types(m.id) }));
  }

  private metersChanged(): void {
    saveMeters(this.configPath, this.config.meters);
    this.main.restart(this.meterFiles());
    this.statusChanged();
  }

  private onFrame(frame: Frame): void {
    const header = parseHeader(frame.hex);
    if (!header) return;
    const now = new Date();
    this.frameTimes.push(now.getTime());
    const prevTypes = this.heard.types(header.id).length;
    this.heard.onFrame(frame, header, now);
    const configured = this.config.meters.some((m) => m.id === header.id);
    // Restart main when a configured meter is observed sending multiple device
    // types so its meter file can narrow id= to its driver's T= list.
    if (configured && prevTypes >= 1 && this.heard.types(header.id).length > prevTypes) {
      this.main.restart(this.meterFiles());
    }
    (configured ? this.main : this.listen).write(toRtlWmbus(frame, header.id, now));
  }

  private onReading(telegram: Record<string, unknown>, type?: number): void {
    const meter = this.config.meters.find((m) => m.id === telegram.id);
    if (!meter) return;
    const { _, device, name, ...reading } = telegram;
    if (this.config.homeassistant.enabled) this.publishDiscovery(meter, reading);
    this.mqtt.publish(`${this.config.mqtt.base_topic}/${meter.name}`, reading, true);
    this.heard.onDecoded(telegram, type);
  }

  // Publishes discovery for fields not announced yet.
  private publishDiscovery(meter: Meter, reading: Record<string, unknown>): void {
    const known = this.discovered.get(meter.id) ?? new Set<string>();
    this.discovered.set(meter.id, known);
    const messages = buildDiscovery(
      meter,
      reading,
      this.heard.get(meter.id)?.manufacturer,
      this.config.mqtt.base_topic,
      this.config.homeassistant.discovery_topic,
    );
    for (const { topic, payload } of messages) {
      if (known.has(topic)) continue;
      known.add(topic);
      this.mqtt.publish(topic, payload, true);
    }
  }

  // Real state changes go to MQTT (bridge/info, retained) and the UI.
  private statusChanged(): void {
    const status = this.status();
    this.mqtt.publish(`${this.config.mqtt.base_topic}/bridge/info`, status, true);
    this.emit('status', status);
  }
}
