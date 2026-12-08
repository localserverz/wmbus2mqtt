import { type ChildProcessWithoutNullStreams, execFile, spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const RESTART_MS = 2000;
const MAX_PENDING = 100;

export interface MeterFile {
  name: string;
  id: string;
  driver: string;
  key?: string;
  heardTypes?: number[];
}

export type DecoderState = 'running' | 'stopped' | 'crashed';

export interface DecoderStatus {
  state: DecoderState;
  written: number; // telegrams written to stdin
  decoded: number; // JSON objects read from stdout
  lastWriteAt: string | null;
  lastDecodeAt: string | null;
}

// The child gets TZ=UTC because wmbusmeters reads the rtlwmbus timestamp as local time.
const childEnv = () => ({ ...process.env, TZ: 'UTC' });

// Device type hex codes (e.g. ["80"]) declared in a builtin driver's detect{mvt=...}
// block. Errors and timeouts are not cached so later calls can retry.
export async function driverTypes(
  binary: string,
  driver: string,
  cache?: Map<string, string[]>,
): Promise<string[]> {
  const cached = cache?.get(driver);
  if (cached) return cached;
  if (driver === 'auto' || driver === 'unknown') {
    cache?.set(driver, []);
    return [];
  }
  try {
    const { stdout } = await execFileAsync(binary, [`--printdriver=${driver}`], { timeout: 5000 });
    const detect = stdout.match(/detect\{([^}]*)\}/)?.[1] ?? '';
    const types = [
      ...new Set([...detect.matchAll(/mvt=[^,\s]+,[^,\s]+,([0-9a-fA-F]{2})/g)].map((m) => m[1].toLowerCase())),
    ];
    cache?.set(driver, types);
    return types;
  } catch {
    return [];
  }
}

// One long-running wmbusmeters process that reads rtlwmbus lines on stdin and
// prints one JSON object per decoded telegram. Emits 'telegram' (object),
// 'state' (DecoderState) and 'log' (string).
export class Decoder extends EventEmitter {
  readonly status: DecoderStatus = {
    state: 'stopped',
    written: 0,
    decoded: 0,
    lastWriteAt: null,
    lastDecodeAt: null,
  };
  private child: ChildProcessWithoutNullStreams | null = null;
  private meters: MeterFile[] = [];
  private readonly typeCache = new Map<string, string[]>();
  private pending: string[] = [];
  private stopping = false;
  private launching = false;
  private restartPending = false;

  constructor(
    private readonly binary: string,
    private readonly dir: string,
  ) {
    super();
  }

  start(meters: MeterFile[]): void {
    this.meters = meters;
    this.stopping = false;
    void this.launch();
  }

  // Applies a new meter list by restarting the process.
  restart(meters: MeterFile[]): void {
    this.meters = meters;
    if (this.launching) {
      this.stopping = false;
      return; // launch() sees the updated this.meters and re-runs before spawning
    }
    if (this.restartPending) return; // the pending restart picks up this.meters
    if (!this.child) return this.start(meters);
    this.restartPending = true;
    this.stopping = true;
    this.child.once('close', () => {
      if (!this.restartPending) return;
      this.restartPending = false;
      this.start(this.meters);
    });
    this.kill();
  }

  stop(): void {
    this.stopping = true;
    this.restartPending = false;
    this.pending.length = 0;
    this.kill();
  }

  // A child that failed to spawn has no pid; kill() throws for it, and its
  // 'close' event follows the spawn error anyway.
  private kill(): void {
    if (this.child?.pid !== undefined) this.child.kill();
  }

  write(line: string): void {
    if (this.launching || this.restartPending) {
      if (this.pending.length < MAX_PENDING) this.pending.push(line);
      return;
    }
    if (!this.child || this.stopping) return;
    this.sendToChild(line);
  }

  private sendToChild(line: string): void {
    if (!this.child) return;
    this.child.stdin.write(line);
    this.status.written++;
    this.status.lastWriteAt = new Date().toISOString();
  }

  private async launch(): Promise<void> {
    if (this.launching) return;
    this.launching = true;
    try {
      while (true) {
        const meters = this.meters;
        const typesByDriver = new Map<string, string[]>();
        const multiTypeDrivers = [
          ...new Set(meters.filter((m) => m.id !== '*' && new Set(m.heardTypes).size > 1).map((m) => m.driver)),
        ];
        if (multiTypeDrivers.length > 0) {
          await Promise.all(
            multiTypeDrivers.map(async (d) => {
              typesByDriver.set(d, await driverTypes(this.binary, d, this.typeCache));
            }),
          );
        }
        if (this.stopping) return;
        if (this.meters !== meters) continue;
        this.writeConfig(meters, typesByDriver);
        break;
      }
    } finally {
      this.launching = false;
    }
    this.spawn();
  }

  private writeConfig(meters: MeterFile[], typesByDriver: Map<string, string[]>): void {
    const meterDir = join(this.dir, 'wmbusmeters.d');
    rmSync(meterDir, { recursive: true, force: true });
    mkdirSync(meterDir, { recursive: true });
    writeFileSync(
      join(this.dir, 'wmbusmeters.conf'),
      'loglevel=normal\ndevice=stdin:rtlwmbus\nformat=json\n',
    );
    for (const m of meters) {
      const file = m.id === '*' ? 'listen' : m.id;
      const safeName = m.name.replace(/[:{}]/g, '_');
      const seen = [...new Set((m.heardTypes ?? []).map((t) => t.toString(16).padStart(2, '0')))];
      const types = typesByDriver.get(m.driver) ?? [];
      // Only narrow by T= when the meter is known to send multiple device types
      // under one ID and the driver's detect{} block covers a subset of them.
      const narrow =
        m.id !== '*' &&
        seen.length > 1 &&
        types.length > 0 &&
        seen.some((t) => types.includes(t)) &&
        seen.some((t) => !types.includes(t));
      const id = narrow ? types.map((t) => `${m.id}.T=${t}`).join(',') : m.id;
      const lines = [
        `name=${safeName}`,
        `id=${id}`,
        `driver=${m.driver}`,
        `key=${m.key ?? 'NOKEY'}`,
        'identitymode=full',
      ];
      writeFileSync(join(meterDir, file), lines.join('\n') + '\n', { mode: 0o600 });
    }
  }

  private spawn(): void {
    const child = spawn(this.binary, [`--useconfig=${this.dir}`], { env: childEnv() });
    this.child = child;
    child.stdin.on('error', () => {}); // the exit handler reports the failure
    createInterface({ input: child.stdout }).on('line', (line) => {
      if (!line.startsWith('{')) return this.emit('log', line);
      try {
        const telegram = JSON.parse(line);
        // identitymode=full ids look like "02021253.M=TCH.V=94.T=80".
        let type: number | undefined;
        if (typeof telegram.id === 'string') {
          const t = telegram.id.match(/\.T=([0-9a-fA-F]{2})/)?.[1];
          if (t) type = parseInt(t, 16);
          telegram.id = telegram.id.split('.')[0];
        }
        this.status.decoded++;
        this.status.lastDecodeAt = new Date().toISOString();
        this.emit('telegram', telegram, type);
      } catch {
        this.emit('log', line);
      }
    });
    createInterface({ input: child.stderr }).on('line', (line) => this.emit('log', line));
    child.on('spawn', () => {
      this.setState('running');
      if (this.child === child) {
        for (const line of this.pending.splice(0)) this.sendToChild(line);
      }
    });
    child.on('error', (err) => this.emit('log', `wmbusmeters: ${err.message}`));
    child.on('close', () => {
      if (this.child === child) this.child = null;
      if (this.stopping) return this.setState('stopped');
      this.setState('crashed');
      setTimeout(() => {
        if (!this.stopping && !this.child && !this.launching) void this.launch();
      }, RESTART_MS);
    });
  }

  private setState(state: DecoderState): void {
    this.status.state = state;
    this.emit('state', state);
  }
}

export interface AnalyzeResult {
  autoDriver: string | null;
  usedDriver: string | null;
  // Payload is encrypted and no key was given.
  encrypted: boolean;
  // A key was given but decryption failed.
  decryptFailed: boolean;
  decoded: Record<string, unknown> | null;
  output: string;
}

// One-off `wmbusmeters --analyze`, used to suggest a driver and test a key.
export async function analyze(
  binary: string,
  hex: string,
  driver?: string,
  key?: string,
): Promise<AnalyzeResult> {
  const spec = [driver, key].filter(Boolean).join(':');
  const args = [spec ? `--analyze=${spec}` : '--analyze', hex];
  const { stdout } = await execFileAsync(binary, args, { env: childEnv(), timeout: 10000 });
  const field = (label: string) =>
    stdout.match(new RegExp(`^${label}\\s*: (\\S+)`, 'm'))?.[1] ?? null;
  // The decoded JSON is the last top-level {...} block; earlier ones are
  // driver debug output (e.g. "decode(off = 0) {...}").
  const json = [...stdout.matchAll(/^\{\n[\s\S]*?^\}$/gm)].at(-1)?.[0];
  const auto = field('Auto driver');
  return {
    autoDriver: auto === 'not' ? null : auto,
    usedDriver: field('Using driver'),
    encrypted: / encrypted$/m.test(stdout),
    decryptFailed: /failed decryption|decrypt check bytes \(ERROR/.test(stdout),
    decoded: json ? JSON.parse(json) : null,
    output: stdout,
  };
}

// "3.1.1" from the first line of `wmbusmeters --version` ("wmbusmeters: 3.1.1").
export async function wmbusmetersVersion(binary: string): Promise<string> {
  const { stdout } = await execFileAsync(binary, ['--version'], { timeout: 10000 });
  return stdout.split('\n')[0].replace(/^wmbusmeters:\s*/, '').trim();
}

export async function listDrivers(binary: string): Promise<string[]> {
  const { stdout } = await execFileAsync(binary, ['--listdrivers'], { timeout: 10000 });
  return stdout
    .split('\n')
    .map((line) => line.split(/\s+/)[0])
    .filter(Boolean)
    .sort();
}
