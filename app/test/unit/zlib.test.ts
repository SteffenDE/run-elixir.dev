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
