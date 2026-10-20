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
});

describe('promisify', () => {
  test('resolves the first value a callback is given', async () => {
    const f = (_a: unknown, done: (e: unknown, ...v: unknown[]) => void) => done(null, 1, 2);
    expect(await util.promisify(f as never)(0)).toBe(1);
  });
});
