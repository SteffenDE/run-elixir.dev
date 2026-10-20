import { describe, expect, test } from 'vitest';
import { unpackBatches } from '../../src/project/lib/programs/npm';

const at = (...locations: string[]) => locations.map((location) => ({ location }));
const names = (batches: { location: string }[][]) =>
  batches.map((batch) => batch.map((p) => p.location));

describe('unpackBatches', () => {
  test('a package and one nested in it are never unpacked together', () => {
    const batches = unpackBatches(
      at('node_modules/a', 'node_modules/b', 'node_modules/a/node_modules/c'),
      6,
    );
    expect(names(batches)).toEqual([
      ['node_modules/a', 'node_modules/b'],
      ['node_modules/a/node_modules/c'],
    ]);
  });

  test('scoped packages are a level, as their names hold a slash', () => {
    const batches = unpackBatches(
      at('node_modules/@s/a', 'node_modules/b', 'node_modules/@s/a/node_modules/@t/c'),
      6,
    );
    expect(names(batches)).toEqual([
      ['node_modules/@s/a', 'node_modules/b'],
      ['node_modules/@s/a/node_modules/@t/c'],
    ]);
  });

  test('a level goes in batches of the size', () => {
    const batches = unpackBatches(at('node_modules/a', 'node_modules/b', 'node_modules/c'), 2);
    expect(names(batches)).toEqual([['node_modules/a', 'node_modules/b'], ['node_modules/c']]);
  });
});
