import { describe, expect, test } from 'vitest';
import { createUtil } from '../../src/runtime/nodejs/util';

const util = createUtil(() => {});

describe('inspect', () => {
  test('shows what inspect.custom returns, a value inspected', () => {
    const custom = util.inspect.custom;
    expect(util.inspect({ x: { [custom]: () => ({ y: [1, 2] }) } })).toBe('{ x: { y: [ 1, 2 ] } }');
    expect(util.inspect({ x: { [custom]: () => 42 } })).toBe('{ x: 42 }');
    expect(util.inspect({ [custom]: () => 'text' })).toBe('text');
  });

  test("an array's holes", () => {
    // oxlint-disable-next-line no-sparse-arrays -- the holes.
    expect(util.inspect([1, , 3])).toBe('[ 1, <1 empty item>, 3 ]');
    // oxlint-disable-next-line no-sparse-arrays -- the holes.
    expect(util.inspect([, , , 1])).toBe('[ <3 empty items>, 1 ]');
    expect(util.inspect(new Array(5))).toBe('[ <5 empty items> ]');
    expect(util.inspect(Array.from({ length: 101 }, (_, i) => i))).toMatch(
      / 99,\s+\.\.\. 1 more item\n/,
    );
  });
});

describe('promisify', () => {
  test('resolves the first value a callback is given', async () => {
    const f = (_a: unknown, done: (e: unknown, ...v: unknown[]) => void) => done(null, 1, 2);
    expect(await util.promisify(f as never)(0)).toBe(1);
  });
});
