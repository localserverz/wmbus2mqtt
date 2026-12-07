import { EventEmitter } from 'node:events';

export const LEVELS = ['debug', 'info', 'warn', 'error'] as const;
export type Level = (typeof LEVELS)[number];

export interface LogEntry {
  ts: string;
  level: Level;
  msg: string;
}

const BUFFER_SIZE = 1000;

// Writes to stdout and keeps the last BUFFER_SIZE entries for the web UI.
// Emits 'entry' (LogEntry).
class Log extends EventEmitter {
  level: Level = process.env.WMBUS2MQTT_LOG_LEVEL === 'debug' ? 'debug' : 'info';
  private readonly buffer: LogEntry[] = [];

  debug = (msg: string) => this.write('debug', msg);
  info = (msg: string) => this.write('info', msg);
  warn = (msg: string) => this.write('warn', msg);
  error = (msg: string) => this.write('error', msg);

  entries(): LogEntry[] {
    return [...this.buffer];
  }

  setLevel(level: string): void {
    if (!LEVELS.includes(level as Level)) throw new Error(`level must be one of ${LEVELS.join(', ')}`);
    this.level = level as Level;
  }

  private write(level: Level, msg: string): void {
    if (LEVELS.indexOf(level) < LEVELS.indexOf(this.level)) return;
    const entry = { ts: new Date().toISOString(), level, msg };
    console.log(`${entry.ts} ${level} ${msg}`);
    this.buffer.push(entry);
    if (this.buffer.length > BUFFER_SIZE) this.buffer.shift();
    this.emit('entry', entry);
  }
}

export const log = new Log();
