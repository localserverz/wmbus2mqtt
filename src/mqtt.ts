import { EventEmitter } from 'node:events';
import mqtt, { type MqttClient } from 'mqtt';
import type { Config } from './config.js';

export interface MqttStatus {
  server: string;
  connected: boolean;
  error: string | null;
  published: number;
  lastPublishAt: string | null;
  // Last payload on Home Assistant's status topic ('online' / 'offline'), or
  // null when HA has not been seen.
  haStatus: string | null;
}

// Turns client errors into messages that say what to fix.
function describeError(message: string, server: string): string {
  if (/ECONNREFUSED/.test(message)) return `Broker refused the connection at ${server}: is it running?`;
  if (/ENOTFOUND|EAI_AGAIN/.test(message)) return `Broker host in ${server} not found: check mqtt.server`;
  if (/ETIMEDOUT|EHOSTUNREACH/.test(message)) return `Broker at ${server} unreachable: ${message}`;
  if (/Not authorized|Bad username or password/i.test(message))
    return `Broker rejected the login (${message}): check mqtt.user and mqtt.password`;
  return message;
}

// Broker connection. Publishes `<base>/bridge/state` online/offline (retained,
// with a last will) and watches Home Assistant's status topic.
// Emits 'status' (MqttStatus) and 'ha-online' when HA comes online.
export class Mqtt extends EventEmitter {
  readonly status: MqttStatus;
  private client: MqttClient | null = null;

  constructor(
    private cfg: Config['mqtt'],
    private haStatusTopic: string | null,
  ) {
    super();
    this.status = {
      server: cfg.server,
      connected: false,
      error: null,
      published: 0,
      lastPublishAt: null,
      haStatus: null,
    };
  }

  get connected(): boolean {
    return this.status.connected;
  }

  get stateTopic(): string {
    return `${this.cfg.base_topic}/bridge/state`;
  }

  connect(): void {
    const client = mqtt.connect(this.cfg.server, {
      username: this.cfg.user,
      password: this.cfg.password,
      reconnectPeriod: 5000,
      will: { topic: this.stateTopic, payload: Buffer.from('offline'), retain: true, qos: 1 },
    });
    this.client = client;
    client.on('connect', () => {
      client.publish(this.stateTopic, 'online', { retain: true, qos: 1 });
      if (this.haStatusTopic) client.subscribe(this.haStatusTopic);
      this.update({ connected: true, error: null });
    });
    client.on('message', (topic, payload) => {
      if (topic !== this.haStatusTopic) return;
      const haStatus = payload.toString();
      this.update({ haStatus });
      if (haStatus === 'online') this.emit('ha-online');
    });
    client.on('close', () => this.update({ connected: false }));
    client.on('error', (err) =>
      this.update({ connected: false, error: describeError(err.message, this.cfg.server) }),
    );
  }

  // Applies new settings by closing the connection and connecting again.
  async reconfigure(cfg: Config['mqtt'], haStatusTopic: string | null): Promise<void> {
    await this.close();
    this.cfg = cfg;
    this.haStatusTopic = haStatusTopic;
    this.update({ server: cfg.server, connected: false, error: null, haStatus: null });
    this.connect();
  }

  publish(topic: string, payload: string | object, retain = false): void {
    if (!this.client) return;
    const body = typeof payload === 'string' ? payload : JSON.stringify(payload);
    this.client.publish(topic, body, { retain, qos: 0 });
    if (!this.connected) return; // queued by the client until it reconnects
    this.status.published++;
    this.status.lastPublishAt = new Date().toISOString();
  }

  // Deletes every retained message under `filter` (an MQTT wildcard topic).
  async clearRetained(filter: string): Promise<void> {
    const client = this.client;
    if (!client || !this.connected) return;
    const topics = new Set<string>();
    const onMessage = (topic: string, payload: Buffer, packet: { retain: boolean }) => {
      if (packet.retain && payload.length) topics.add(topic);
    };
    client.on('message', onMessage);
    await client.subscribeAsync(filter);
    await new Promise((resolve) => setTimeout(resolve, 1000));
    await client.unsubscribeAsync(filter);
    client.off('message', onMessage);
    for (const topic of topics) client.publish(topic, '', { retain: true, qos: 1 });
  }

  async close(): Promise<void> {
    const client = this.client;
    if (!client) return;
    this.client = null;
    if (this.connected) await client.publishAsync(this.stateTopic, 'offline', { retain: true, qos: 1 });
    client.removeAllListeners();
    client.on('error', () => {}); // ignore errors from the old connection
    await client.endAsync(true);
  }

  private update(change: Partial<MqttStatus>): void {
    const changed = Object.entries(change).some(([k, v]) => this.status[k as keyof MqttStatus] !== v);
    if (!changed) return;
    Object.assign(this.status, change);
    this.emit('status', this.status);
  }
}
