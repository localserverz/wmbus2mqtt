import type { ComponentChildren } from 'preact';
import { type Status, useLive, useNow } from '../api.js';
import { ago } from '../format.js';
import { BADGE, type Health, decoderHealth, haHealth, mqttHealth, receiverHealth } from '../health.js';

const LABEL = { ok: 'OK', warn: 'Attention', error: 'Problem', off: 'Off' };

function Stage({ title, health, children }: { title: string; health: Health; children: ComponentChildren }) {
  return (
    <div class="card card-border bg-base-100 flex-1 min-w-56">
      <div class="card-body gap-2">
        <div class="flex items-center justify-between">
          <h2 class="card-title text-base">{title}</h2>
          <span class={`badge ${BADGE[health.level]}`}>{LABEL[health.level]}</span>
        </div>
        <p class={`text-sm ${health.level === 'error' ? 'text-error' : 'opacity-70'}`}>{health.message}</p>
        <dl class="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-sm">{children}</dl>
      </div>
    </div>
  );
}

function Row({ label, value }: { label: string; value: ComponentChildren }) {
  return (
    <>
      <dt class="opacity-60">{label}</dt>
      <dd class="text-right tabular-nums">{value}</dd>
    </>
  );
}

const Arrow = () => <div class="hidden xl:flex items-center text-2xl opacity-40">→</div>;

function Pipeline({ s, now }: { s: Status; now: number }) {
  const { adapter: a, decoders: d, mqtt: m } = s;
  const crcRate = a.stats && a.stats.ok + a.stats.crc_err > 0 ? (100 * a.stats.crc_err) / (a.stats.ok + a.stats.crc_err) : null;
  return (
    <div class="flex flex-col xl:flex-row gap-3">
      <Stage title="Receiver" health={receiverHealth(s, now)}>
        <Row label="Port" value={a.port} />
        <Row label="Firmware" value={a.hello?.fw ?? '–'} />
        <Row label="Telegrams/min" value={a.framesPerMin} />
        <Row label="Last telegram" value={ago(a.lastFrameAt, now)} />
        <Row label="CRC errors" value={crcRate === null ? '–' : `${crcRate.toFixed(1)} %`} />
      </Stage>
      <Arrow />
      <Stage title="Decoder" health={decoderHealth(s, now)}>
        <Row label="wmbusmeters" value={s.wmbusmeters ?? '–'} />
        <Row label="Configured in/out" value={`${d.main.written} / ${d.main.decoded}`} />
        <Row label="Listen in/out" value={`${d.listen.written} / ${d.listen.decoded}`} />
        <Row label="Last decoded" value={ago(d.main.lastDecodeAt, now)} />
      </Stage>
      <Arrow />
      <Stage title="MQTT" health={mqttHealth(s, now)}>
        <Row label="Broker" value={<span class="break-all">{m.server}</span>} />
        <Row label="Published" value={m.published} />
        <Row label="Last publish" value={ago(m.lastPublishAt, now)} />
      </Stage>
      <Arrow />
      <Stage title="Home Assistant" health={haHealth(s)}>
        <Row label="HA status" value={m.haStatus ?? 'not seen'} />
        <Row label="Entities announced" value={s.homeassistant.discoveryTopics} />
      </Stage>
    </div>
  );
}

export function Dashboard() {
  const { status } = useLive();
  const now = useNow();
  if (!status) return <span class="loading loading-spinner" />;
  return (
    <div class="flex flex-col gap-6">
      <h1 class="text-2xl font-semibold">Dashboard</h1>
      <Pipeline s={status} now={now} />
      <div class="stats stats-vertical sm:stats-horizontal bg-base-100 border border-base-300">
        <div class="stat">
          <div class="stat-title">Meters configured</div>
          <div class="stat-value">{status.meters.configured}</div>
          <div class="stat-desc">
            <a class="link" href="/meters">
              Show meters
            </a>
          </div>
        </div>
        <div class="stat">
          <div class="stat-title">Meters heard (24 h)</div>
          <div class="stat-value">{status.meters.heard}</div>
          <div class="stat-desc">
            <a class="link" href="/listen">
              Listen
            </a>
          </div>
        </div>
        <div class="stat">
          <div class="stat-title">Telegrams since start</div>
          <div class="stat-value">{status.adapter.frames}</div>
          <div class="stat-desc">{status.adapter.framesPerMin} in the last minute</div>
        </div>
      </div>
    </div>
  );
}
