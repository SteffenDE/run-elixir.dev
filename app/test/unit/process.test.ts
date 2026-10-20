import { describe, expect, test } from 'vitest';
import { createProcess } from '../../src/runtime/nodejs/process';

// A process whose end is recorded (and stops the code that ends it), with
// `dirs` its directories and `files` its files.
function start(options: { dirs?: string[]; files?: string[] } = {}) {
  const ended: number[] = [];
  let resolveEnd: (code: number) => void = () => {};
  const end = new Promise<number>((resolve) => (resolveEnd = resolve));
  const created = createProcess({
    argv: ['/usr/bin/node'],
    env: {},
    cwd: '/home',
    io: {
      write() {},
      exit(code) {
        ended.push(code);
        resolveEnd(code);
        throw new Error('exited');
      },
    },
    tty: false,
    columns: 80,
    stat: (p) =>
      options.dirs?.includes(p) || options.files?.includes(p)
        ? { isDirectory: () => options.dirs!.includes(p) }
        : undefined,
  });
  const process = created.process as unknown as {
    cwd(): string;
    chdir(dir: string): void;
    exit(code?: number): never;
    exitCode?: number;
    on(event: string, fn: (...args: unknown[]) => void): void;
  };
  return { ...created, process, ended, end };
}

describe('process.chdir', () => {
  test('resolves against the directory it is in', () => {
    const { process } = start({ dirs: ['/home/a', '/home/a/b', '/'] });
    process.chdir('a');
    process.chdir('./b/');
    expect(process.cwd()).toBe('/home/a/b');
    process.chdir('../../..');
    expect(process.cwd()).toBe('/');
  });

  test("fails as Node's does for what is not a directory", () => {
    const { process } = start({ dirs: [], files: ['/home/f'] });
    for (const [dir, code, errno] of [
      ['nope', 'ENOENT', -2],
      ['f', 'ENOTDIR', -20],
    ] as const) {
      let error: (Error & Record<string, unknown>) | undefined;
      try {
        process.chdir(dir);
      } catch (e) {
        error = e as Error & Record<string, unknown>;
      }
      expect(error).toMatchObject({ code, errno, syscall: 'chdir', path: '/home', dest: dir });
      expect(error!.message).toContain(`chdir '/home' -> '${dir}'`);
    }
    expect(process.cwd()).toBe('/home');
  });
});
