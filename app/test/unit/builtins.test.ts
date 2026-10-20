import { EventEmitter } from 'node:events';
import { describe, expect, test } from 'vitest';
import { createBuiltins } from '../../src/runtime/nodejs/builtins';

// The builtin table on fakes: a process whose stderr goes nowhere, and
// the host's timers.
function builtins(options: { tty?: boolean; stdinTty?: boolean } = {}) {
  const process = Object.assign(new EventEmitter(), { stderr: { write() {} } });
  return createBuiltins({
    fs: {},
    fsPromises: {},
    path: { resolve: (p: string) => p },
    process: process as never,
    console: {},
    timers: { setTimeout, setImmediate, setInterval, clearTimeout, clearInterval } as never,
    module: () => ({}),
    env: {},
    tty: options.tty ?? false,
    stdinTty: options.stdinTty ?? false,
    wasi: () => ({}),
    threads: () => ({}),
    net: null,
    runtime: '',
    child: null,
  });
}

describe('querystring', () => {
  type Qs = Record<string, (...args: unknown[]) => unknown>;
  const qs = () => builtins()('querystring') as Qs;

  test('parse gathers a repeated key into an array, on a null prototype', () => {
    const parsed = qs().parse('a=1&a=2&a=3&&b&=x&c=1=2&d+e=f+g%20h') as object;
    expect(Object.getPrototypeOf(parsed)).toBe(null);
    expect({ ...parsed }).toEqual({ a: ['1', '2', '3'], b: '', '': 'x', c: '1=2', 'd e': 'f g h' });
  });

  test('parse takes sep, eq, maxKeys and decodeURIComponent', () => {
    expect({ ...(qs().parse('a:1;b:2;c:3', ';', ':', { maxKeys: 2 }) as object) }).toEqual({
      a: '1',
      b: '2',
    });
    const decode = (s: string) => `[${s}]`;
    expect({
      ...(qs().parse('a+b=%41&c=d', null, null, { decodeURIComponent: decode }) as object),
    }).toEqual({ '[a%20b]': '[%41]', c: 'd' });
  });

  test('parse decodes what decodeURIComponent cannot as bytes', () => {
    expect({ ...(qs().parse('a=%E0%A4%A&b=%zz') as object) }).toEqual({ a: '�%A', b: '%zz' });
  });

  test('stringify repeats an array, and writes primitives only', () => {
    expect(
      qs().stringify({ q: 'a b', l: ['x', 'y'], e: [], n: 1, i: Infinity, b: true, o: {}, s: '' }),
    ).toBe('q=a%20b&l=x&l=y&n=1&i=&b=true&o=&s=');
    expect(
      qs().stringify({ a: 'x y' }, ';', ':', {
        encodeURIComponent: (s: string) => s.toUpperCase(),
      }),
    ).toBe('A:X Y');
    expect(qs().stringify('x')).toBe('');
  });

  test('has the aliases and the escapes', () => {
    const q = qs();
    expect(q.decode).toBe(q.parse);
    expect(q.encode).toBe(q.stringify);
    expect(q.escape('ä b')).toBe('%C3%A4%20b');
    expect(q.unescape('%zz%41+')).toBe('%zzA+');
    expect([...(q.unescapeBuffer('a+%41', true) as Uint8Array)]).toEqual([0x61, 0x20, 0x41]);
  });
});

test("tty.isatty answers stdin's for 0, stdout's and stderr's for 1 and 2", () => {
  const isatty = (options: { tty: boolean; stdinTty: boolean }) =>
    [0, 1, 2, 3].map((builtins(options)('tty') as { isatty(fd: number): boolean }).isatty);
  expect(isatty({ tty: true, stdinTty: false })).toEqual([false, true, true, false]);
  expect(isatty({ tty: false, stdinTty: true })).toEqual([true, false, false, false]);
});

describe('stream/promises', () => {
  type Streams = Record<string, new (options: object) => NodeJS.ReadWriteStream>;
  const pipeline = () =>
    (builtins()('stream/promises') as { pipeline(...args: unknown[]): Promise<void> }).pipeline;

  test('pipeline takes a trailing options object as options, not a stream', async () => {
    const { Readable, Writable } = builtins()('stream') as Streams;
    const written: string[] = [];
    const source = new Readable({
      read(this: { push(chunk: unknown): void }) {
        this.push('a');
        this.push(null);
      },
    });
    const sink = new Writable({
      write(chunk: Buffer, _encoding: string, callback: () => void) {
        written.push(chunk.toString());
        callback();
      },
    });
    await pipeline()(source, sink, { signal: new AbortController().signal });
    expect(written).toEqual(['a']);
  });

  test("pipeline's signal aborts it", async () => {
    const { Readable, PassThrough } = builtins()('stream') as Streams;
    const source = new Readable({ read() {} });
    await expect(
      pipeline()(source, new PassThrough({}), { signal: AbortSignal.abort() }),
    ).rejects.toThrow(/abort/i);
  });
});
