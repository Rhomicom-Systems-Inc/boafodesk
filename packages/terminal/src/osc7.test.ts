import { describe, expect, it } from 'vitest';
import { Osc7Tracker, parseOsc7 } from './osc7';

describe('parseOsc7', () => {
  it('parses host and path', () => {
    expect(parseOsc7('file://mac.local/Users/me/src')).toEqual({
      host: 'mac.local',
      path: '/Users/me/src',
    });
  });

  it('accepts an empty host', () => {
    expect(parseOsc7('file:///tmp')).toEqual({ host: '', path: '/tmp' });
  });

  it('decodes percent-encoding, including UTF-8', () => {
    expect(parseOsc7('file://h/Users/me/My%20Docs/caf%C3%A9')).toEqual({
      host: 'h',
      path: '/Users/me/My Docs/café',
    });
  });

  it('turns a Windows drive path into a drive path', () => {
    expect(parseOsc7('file://host/C:/Users/me')).toEqual({ host: 'host', path: 'C:/Users/me' });
    expect(parseOsc7('file://host/D:')).toEqual({ host: 'host', path: 'D:' });
  });

  it('rejects other schemes, missing paths and bad encoding', () => {
    expect(parseOsc7('http://host/path')).toBeNull();
    expect(parseOsc7('file://host')).toBeNull();
    expect(parseOsc7('file://host/%E0%A4%A')).toBeNull();
    expect(parseOsc7('file://host/a%00b')).toBeNull();
  });
});

describe('Osc7Tracker', () => {
  it('reads a report ended by BEL or by ST', () => {
    const tracker = new Osc7Tracker();
    tracker.push('out\x1b]7;file://h/one\x07more');
    expect(tracker.cwd).toBe('/one');
    tracker.push('\x1b]7;file://h/two\x1b\\');
    expect(tracker.cwd).toBe('/two');
  });

  it('keeps the last report when a chunk holds several', () => {
    const tracker = new Osc7Tracker();
    tracker.push('\x1b]7;file://h/a\x07 x \x1b]7;file://h/b\x07');
    expect(tracker.cwd).toBe('/b');
  });

  it('completes a report split across chunks', () => {
    const tracker = new Osc7Tracker();
    tracker.push('abc\x1b]7;file://h/My%20');
    expect(tracker.cwd).toBeNull();
    tracker.push('Dir\x07');
    expect(tracker.cwd).toBe('/My Dir');
  });

  it('completes a report whose start is split', () => {
    const tracker = new Osc7Tracker();
    tracker.push('abc\x1b]');
    tracker.push('7;file://h/x\x07');
    expect(tracker.cwd).toBe('/x');
  });

  it('ignores other sequences and malformed reports', () => {
    const tracker = new Osc7Tracker();
    tracker.push('\x1b]0;title\x07\x1b]7;nonsense\x07');
    expect(tracker.cwd).toBeNull();
  });

  it('drops an unterminated report that grows too long', () => {
    const tracker = new Osc7Tracker();
    tracker.push(`\x1b]7;file://h/${'a'.repeat(20000)}`);
    tracker.push('\x07');
    expect(tracker.cwd).toBeNull();
  });
});
