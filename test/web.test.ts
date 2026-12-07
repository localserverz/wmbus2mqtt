import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Bridge } from '../src/bridge.js';
import { loadConfig } from '../src/config.js';
import { buildWeb } from '../src/web.js';

let app: FastifyInstance | null = null;
let bridge: Bridge | null = null;

async function setup(yaml = '') {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  const dir = mkdtempSync(join(tmpdir(), 'wmbus2mqtt-web-'));
  const uiDir = mkdtempSync(join(tmpdir(), 'wmbus2mqtt-ui-'));
  writeFileSync(join(uiDir, 'index.html'), '<!doctype html><title>wmbus2mqtt</title>');
  const path = join(dir, 'configuration.yaml');
  writeFileSync(path, yaml);
  bridge = new Bridge(loadConfig(path, {}), path, dir, join(dir, 'no-wmbusmeters'));
  app = await buildWeb(bridge, uiDir);
  await app.ready();
  return { app, bridge };
}

afterEach(async () => {
  await app?.close();
  app = null;
  await bridge?.stop();
  bridge = null;
});

describe('frontend auth_token', () => {
  it('allows unauthenticated access when auth_token is unset', async () => {
    const { app } = await setup();
    const res = await app.inject({ method: 'GET', url: '/api/status' });
    expect(res.statusCode).toBe(200);
  });

  it('serves static SPA shell without auth, and protects /api/* with Bearer or query token', async () => {
    const { app } = await setup('frontend:\n  auth_token: my-secret\n');

    expect((await app.inject({ method: 'GET', url: '/' })).statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: '/meters/12345678' })).statusCode).toBe(200);

    expect((await app.inject({ method: 'GET', url: '/api/status' })).statusCode).toBe(401);
    expect(
      (await app.inject({ method: 'GET', url: '/api/status', headers: { authorization: 'Bearer wrong' } })).statusCode,
    ).toBe(401);

    expect(
      (await app.inject({ method: 'GET', url: '/api/status', headers: { authorization: 'Bearer my-secret' } }))
        .statusCode,
    ).toBe(200);
    expect((await app.inject({ method: 'GET', url: '/api/status?token=my-secret' })).statusCode).toBe(200);
  });

  it('closes unauthorized WebSocket connections with 4401 and accepts valid ?token=', async () => {
    const { app, bridge } = await setup('frontend:\n  auth_token: my-secret\n');

    const badClose = new Promise<number>((resolve) => {
      void app.injectWS('/api/ws', {}, { onInit: (ws) => ws.on('close', (code) => resolve(code)) });
    });
    expect(await badClose).toBe(4401);

    const ws = await app.injectWS('/api/ws?token=my-secret');
    const message = new Promise<any>((resolve) => ws.once('message', (raw) => resolve(JSON.parse(String(raw)))));
    bridge.emit('status', bridge.status());
    expect((await message).type).toBe('status');
    ws.terminate();
  });
});
