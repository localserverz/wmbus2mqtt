import { describe, expect, it, vi } from 'vitest';
import { log } from '../src/log.js';

describe('log', () => {
  it('buffers entries at or above the level and streams them', () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const seen: string[] = [];
    log.on('entry', (e) => seen.push(e.msg));
    log.setLevel('info');
    log.debug('hidden');
    log.info('shown');
    log.setLevel('debug');
    log.debug('now shown');
    const msgs = log.entries().map((e) => e.msg);
    expect(msgs).toContain('shown');
    expect(msgs).toContain('now shown');
    expect(msgs).not.toContain('hidden');
    expect(seen).toEqual(['shown', 'now shown']);
    expect(() => log.setLevel('verbose')).toThrow(/level must be/);
  });

  it('keeps the last 1000 entries', () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    for (let i = 0; i < 1100; i++) log.info(`line ${i}`);
    const entries = log.entries();
    expect(entries).toHaveLength(1000);
    expect(entries.at(-1)!.msg).toBe('line 1099');
  });
});
