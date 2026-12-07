import { EventEmitter } from 'node:events';
import { ReadlineParser } from '@serialport/parser-readline';
import { SerialPort } from 'serialport';
import type { Frame } from './telegram.js';

export interface Hello {
  fw: string;
  radio: string;
  radio_ok: boolean;
  partnum: number;
  version: number;
  freq_hz: number;
}

export interface Stats {
  ok: number;
  crc_err: number;
  dec_err: number;
  overflow: number;
  timeout: number;
  dropped: number;
  uptime_s: number;
}

export interface AdapterStatus {
  port: string;
  connected: boolean;
  error: string | null;
  hello: Hello | null;
  stats: Stats | null;
  frames: number;
  lastFrameAt: string | null;
}

const RECONNECT_MS = 5000;

// USB receiver running the esp32-mbus firmware. Emits 'frame' (Frame) and
// 'status' (AdapterStatus).
export class Adapter extends EventEmitter {
  readonly status: AdapterStatus;
  private port: SerialPort | null = null;
  private timer: NodeJS.Timeout | null = null;
  private stopped = false;

  constructor(path: string) {
    super();
    this.status = {
      port: path,
      connected: false,
      error: null,
      hello: null,
      stats: null,
      frames: 0,
      lastFrameAt: null,
    };
  }

  start(): void {
    this.stopped = false;
    this.open();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const port = this.port;
    this.port = null;
    port?.removeAllListeners();
    port?.close(() => {}); // errors if the port is not open; nothing to do then
    this.update({ connected: false, error: null, hello: null, stats: null });
  }

  // Switches to another serial port.
  setPort(path: string): void {
    this.stop();
    this.status.port = path;
    this.start();
  }

  private open(): void {
    const port = new SerialPort({ path: this.status.port, baudRate: 115200, autoOpen: false });
    this.port = port;
    port.pipe(new ReadlineParser()).on('data', (line: string) => this.onLine(line.trim()));
    port.on('close', () => this.onClosed(null));
    port.on('error', (err) => this.onClosed(err.message));
    port.open((err) => {
      if (this.port !== port) return port.close(() => {}); // stopped while opening
      if (err) return this.onClosed(err.message);
      this.update({ connected: true, error: null });
      port.write('{"cmd":"hello"}\n');
    });
  }

  private onClosed(error: string | null): void {
    if (this.timer) return;
    this.port?.removeAllListeners();
    this.port = null;
    this.update({ connected: false, error });
    if (this.stopped) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.open();
    }, RECONNECT_MS);
  }

  private onLine(line: string): void {
    if (!line.startsWith('{')) {
      if (line) this.emit('log', line);
      return;
    }
    let msg: any;
    try {
      msg = JSON.parse(line);
    } catch {
      this.emit('log', line);
      return;
    }
    if (msg.type === 'frame') {
      this.status.frames++;
      this.status.lastFrameAt = new Date().toISOString();
      const { mode, format, rssi, hex } = msg;
      this.emit('frame', { mode, format, rssi, hex } satisfies Frame);
    } else if (msg.type === 'hello') {
      const { type, ...hello } = msg;
      this.update({ hello });
    } else if (msg.type === 'stats') {
      const { type, ...stats } = msg;
      this.update({ stats });
    }
  }

  private update(change: Partial<AdapterStatus>): void {
    Object.assign(this.status, change);
    this.emit('status', this.status);
  }
}
