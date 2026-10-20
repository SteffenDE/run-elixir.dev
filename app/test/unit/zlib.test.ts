import * as node from 'node:zlib';
import { describe, expect, test } from 'vitest';
import { createZlib } from '../../src/runtime/nodejs/zlib';

const zlib = createZlib();

// What `f` throws: its code and message.
function thrown(f: () => unknown) {
  try {
    f();
  } catch (error) {
    return `${(error as { code: string }).code} ${(error as Error).message}`;
  }
  return 'nothing';
}

describe('a stream', () => {
  test('flush gives what is written so far, then calls back', async () => {
    for (const kind of [[], [node.constants.Z_SYNC_FLUSH]]) {
      const gzip = zlib.createGzip();
      gzip.write('abc');
      const out = await new Promise<Buffer>((resolve) =>
        (gzip.flush as (...a: unknown[]) => void)(...kind, () => resolve(gzip.read())),
      );
      const inflated = node.inflateRawSync(out.subarray(10), {
        finishFlush: node.constants.Z_SYNC_FLUSH,
      });
      expect(inflated.toString()).toBe('abc');
    }
  });
});

test('a stream is made by its class too', () => {
  const gzip = new zlib.Gzip();
  expect(gzip).toBeInstanceOf(zlib.Gzip);
  expect(zlib.createGunzip()).toBeInstanceOf(zlib.Gunzip);
  expect(zlib.createGunzip()).not.toBeInstanceOf(zlib.Gzip);
  expect(gzip.constructor.name).toBe('Gzip');
});

describe('gunzip', () => {
  const two = Buffer.concat([node.gzipSync('hello '), node.gzipSync('world')]);

  test('reads each of concatenated members', async () => {
    expect(zlib.gunzipSync(two).toString()).toBe('hello world');
    expect(zlib.unzipSync(two).toString()).toBe('hello world');
    const result = await new Promise((resolve) =>
      zlib.gunzip(two, (_error, out) => resolve(out?.toString())),
    );
    expect(result).toBe('hello world');
  });

  test('ignores what follows a zero byte, not other bytes', () => {
    expect(zlib.gunzipSync(Buffer.concat([two, Buffer.alloc(4)])).toString()).toBe('hello world');
    expect(thrown(() => zlib.gunzipSync(Buffer.concat([two, Buffer.from('garbage')])))).toBe(
      'Z_DATA_ERROR incorrect header check',
    );
  });
});
