import { timingSafeEqual } from 'node:crypto';
import fastifyStatic from '@fastify/static';
import fastifyWebsocket from '@fastify/websocket';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import type { Bridge, MeterUpdate } from './bridge.js';
import { log } from './log.js';

const WS_UNAUTHORIZED = 4401;

function authorized(req: FastifyRequest, expected: string | undefined): boolean {
  if (!expected) return true;
  const header = req.headers.authorization;
  const bearer = header?.startsWith('Bearer ') ? header.slice(7) : null;
  const query = new URL(req.url, 'http://localhost').searchParams.get('token');
  const given = bearer ?? query;
  if (!given) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

async function attempt<T>(reply: FastifyReply, fn: () => Promise<T> | T) {
  try {
    return (await fn()) ?? { ok: true };
  } catch (err) {
    reply.code(400);
    return { error: (err as Error).message };
  }
}

type IdParams = { Params: { id: string } };

export async function buildWeb(bridge: Bridge, uiDir: string): Promise<FastifyInstance> {
  const app = Fastify();
  await app.register(fastifyWebsocket);
  await app.register(fastifyStatic, { root: uiDir });

  // Static files stay open so the SPA can load its login form and the Docker
  // healthcheck can reach /. WebSocket upgrades close with 4401 below so the
  // browser receives a distinct close code.
  app.addHook('onRequest', async (req, reply) => {
    if (req.ws || !req.url.startsWith('/api/')) return;
    if (!authorized(req, bridge.authToken)) return reply.code(401).send({ error: 'Unauthorized' });
  });

  app.get('/api/status', () => bridge.status());
  app.get('/api/heard', () => bridge.heard.list());
  app.get('/api/meters', () => bridge.meters());
  app.get<IdParams>('/api/meters/:id', (req, reply) => attempt(reply, () => bridge.meter(req.params.id)));
  app.get('/api/drivers', (_req, reply) => attempt(reply, () => bridge.listDrivers()));
  app.post('/api/meters', (req, reply) => attempt(reply, () => bridge.addMeter(req.body)));
  app.patch<IdParams & { Body: MeterUpdate }>('/api/meters/:id', (req, reply) =>
    attempt(reply, () => bridge.updateMeter(req.params.id, req.body ?? {})),
  );
  app.delete<IdParams>('/api/meters/:id', (req, reply) => attempt(reply, () => bridge.removeMeter(req.params.id)));
  app.post<{ Body: { id: string; driver?: string; key?: string } }>('/api/analyze', (req, reply) =>
    attempt(reply, () => bridge.analyze(req.body.id, req.body.driver || undefined, req.body.key || undefined)),
  );
  app.get('/api/settings', () => bridge.settings());
  app.put('/api/settings', (req, reply) => attempt(reply, () => bridge.applySettings(req.body)));
  app.get('/api/logs', () => ({ level: log.level, entries: log.entries() }));
  app.put<{ Body: { level: string } }>('/api/loglevel', (req, reply) =>
    attempt(reply, () => log.setLevel(req.body?.level)),
  );

  // Pushes { type: 'status' | 'heard' | 'log', data } as things change.
  app.get('/api/ws', { websocket: true }, (socket, req) => {
    if (!authorized(req, bridge.authToken)) {
      socket.close(WS_UNAUTHORIZED, 'Unauthorized');
      return;
    }
    let authTimer: NodeJS.Timeout | null = null;
    const handlers = {
      status: (data: unknown) => socket.send(JSON.stringify({ type: 'status', data })),
      heard: (data: unknown) => socket.send(JSON.stringify({ type: 'heard', data })),
      auth: () => {
        authTimer = setTimeout(() => {
          if (!authorized(req, bridge.authToken)) socket.close(WS_UNAUTHORIZED, 'Unauthorized');
        }, 100);
      },
    };
    const onLog = (data: unknown) => socket.send(JSON.stringify({ type: 'log', data }));
    bridge.on('status', handlers.status);
    bridge.on('heard', handlers.heard);
    bridge.on('auth', handlers.auth);
    log.on('entry', onLog);
    socket.on('close', () => {
      if (authTimer) clearTimeout(authTimer);
      bridge.off('status', handlers.status);
      bridge.off('heard', handlers.heard);
      bridge.off('auth', handlers.auth);
      log.off('entry', onLog);
    });
  });

  // Client-side routes (/meters/123 etc.) load the single-page app.
  app.setNotFoundHandler((req, reply) => {
    if (req.method !== 'GET' || req.url.startsWith('/api/')) return reply.code(404).send({ error: 'not found' });
    return reply.sendFile('index.html');
  });

  return app;
}

export async function startWeb(bridge: Bridge, port: number, uiDir: string): Promise<() => Promise<void>> {
  const app = await buildWeb(bridge, uiDir);
  await app.listen({ port, host: '0.0.0.0' });
  return () => app.close();
}
