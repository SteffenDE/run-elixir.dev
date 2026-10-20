import { posix } from 'node:path';
import { expect, test } from 'vitest';
import { createPath } from '../../src/runtime/nodejs/path';

const path = createPath(() => '/work');

test('matchesGlob as Node', () => {
  const cases = [
    ['a/b', 'a/**'],
    ['a', 'a/**'],
    ['a/b/c.js', 'a/**/*.js'],
    ['a/c.js', 'a/**/*.js'],
    ['x.js', '[xy].js'],
    ['z.js', '[xy].js'],
    ['z.js', '[!xy].js'],
    ['a.js', '*.{js,ts}'],
    ['a/b', 'a/*'],
    ['a/b/c', 'a/*'],
    ['.a', '*'],
    ['.', '*'],
    ['a/', 'a/**'],
    ['a/.b', 'a/**'],
    ['a/.b', 'a/.*'],
    ['.a/b', '**/b'],
    ['a/b', '**'],
    ['a/x/y/b', 'a/**/b'],
    ['a/b', 'a/**/b'],
    ['ac', 'a{b,{c,d}}'],
    ['ad', 'a{b,{c,d}}e'],
    ['ade', 'a{b,{c,d}}e'],
    ['a{b}', 'a{b}'],
    ['d.js', '[^a-c].js'],
    ['a]', 'a]'],
    ['a[', 'a['],
    ['a/b', 'a/b/'],
    ['a/b/', 'a/b'],
    ['a.b', 'a?b'],
    ['a+b', 'a+b'],
  ];
  for (const [p, glob] of cases)
    expect([p, glob, path.matchesGlob(p, glob)]).toEqual([p, glob, posix.matchesGlob(p, glob)]);
});
