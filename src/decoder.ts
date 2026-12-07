import { type ChildProcessWithoutNullStreams, execFile, spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const RESTART_MS = 2000;

export interface MeterFile {
  name: string;
  id: string;
  driver: string;
  key?: string;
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
  private stopping = false;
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
    this.writeConfig();
    this.spawn();
  }

  // Applies a new meter list by restarting the process.
  restart(meters: MeterFile[]): void {
    this.meters = meters;
    if (this.restartPending) return; // the pending restart picks up this.meters
    if (!this.child) return this.start(meters);
    this.restartPending = true;
    this.stopping = true;
    this.child.once('close', () => {
      this.restartPending = false;
      this.start(this.meters);
    });
    this.kill();
  }

  stop(): void {
    this.stopping = true;
    this.kill();
  }

  // A child that failed to spawn has no pid; kill() throws for it, and its
  // 'close' event follows the spawn error anyway.
  private kill(): void {
    if (this.child?.pid !== undefined) this.child.kill();
  }

  write(line: string): void {
    if (!this.child) return;
    this.child.stdin.write(line);
    this.status.written++;
    this.status.lastWriteAt = new Date().toISOString();
  }

  private writeConfig(): void {
    const meterDir = join(this.dir, 'wmbusmeters.d');
    rmSync(meterDir, { recursive: true, force: true });
    mkdirSync(meterDir, { recursive: true });
    writeFileSync(
      join(this.dir, 'wmbusmeters.conf'),
      'loglevel=normal\ndevice=stdin:rtlwmbus\nformat=json\n',
    );
    for (const m of this.meters) {
      const file = m.id === '*' ? 'listen' : m.id;
      const safeName = m.name.replace(/[:{}]/g, '_');
      const lines = [`name=${safeName}`, `id=${m.id}`, `driver=${m.driver}`, `key=${m.key ?? 'NOKEY'}`];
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
        this.status.decoded++;
        this.status.lastDecodeAt = new Date().toISOString();
        this.emit('telegram', telegram);
      } catch {
        this.emit('log', line);
      }
    });
    createInterface({ input: child.stderr }).on('line', (line) => this.emit('log', line));
    child.on('spawn', () => this.setState('running'));
    child.on('error', (err) => this.emit('log', `wmbusmeters: ${err.message}`));
    child.on('close', () => {
      if (this.child === child) this.child = null;
      if (this.stopping) return this.setState('stopped');
      this.setState('crashed');
      setTimeout(() => {
        if (!this.stopping && !this.child) this.spawn();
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
