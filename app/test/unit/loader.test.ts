import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';
import { createLoader } from '../../src/runtime/nodejs/loader';
import { createPath } from '../../src/runtime/nodejs/path';

let dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
  dirs = [];
});

// A directory of `files` (by their path in it), and a loader whose
// builtin module is node:module's createRequire, the loader's own.
function project(files: Record<string, string>) {
  const root = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'loader-')));
  dirs.push(root);
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(join(root, name, '..'), { recursive: true });
    fs.writeFileSync(join(root, name), text);
  }
  const loader = createLoader({
    fs: fs as never,
    path: createPath(() => root),
    builtin: (name) => (name === 'module' ? { createRequire: loader.createRequire } : undefined),
    builtins: ['module'],
    env: {},
  });
  return { root, loader };
}

// A package whose require and import entries say which they are.
const DUAL = {
  'node_modules/dual/package.json': JSON.stringify({
    name: 'dual',
    exports: { import: './esm.mjs', require: './cjs.cjs' },
  }),
  'node_modules/dual/esm.mjs': "export const kind = 'import';",
  'node_modules/dual/cjs.cjs': "exports.kind = 'require';",
};

describe("an ES module's require", () => {
  test("createRequire's takes the package's require entry", async () => {
    const { root, loader } = project({
      ...DUAL,
      'main.mjs': `import { createRequire } from 'module';
        import { kind as imported } from 'dual';
        const require = createRequire(import.meta.url);
        export const kinds = [imported, require('dual').kind];`,
    });
    await loader.runMain(`${root}/main.mjs`);
    expect((loader.cache[`${root}/main.mjs`].exports as { kinds: string[] }).kinds).toEqual([
      'import',
      'require',
    ]);
  });

  test("createRequire's resolves from its own directory", async () => {
    const { root, loader } = project({
      'other/node_modules/there/index.js': "module.exports = 'there';",
      'main.mjs': `import { createRequire } from 'module';
        const require = createRequire(new URL('./other/x.js', import.meta.url));
        export const there = require('there');`,
    });
    await loader.runMain(`${root}/main.mjs`);
    expect((loader.cache[`${root}/main.mjs`].exports as { there: string }).there).toBe('there');
  });

  test('is not there unless it declares one, as in Node', async () => {
    const { root, loader } = project({
      ...DUAL,
      'main.mjs': `export const kind = typeof require;
        export const call = () => require('dual');`,
    });
    await loader.runMain(`${root}/main.mjs`);
    const exports = loader.cache[`${root}/main.mjs`].exports as { kind: string; call(): unknown };
    expect(exports.kind).toBe('undefined');
    expect(() => exports.call()).toThrow(ReferenceError);
  });

  test("TypeScript's import x = require() is the loader's", async () => {
    const { root, loader } = project({
      'plain.cjs': "exports.kind = 'plain';",
      'main.mts': `import plain = require('./plain.cjs');
        export const kind: string = plain.kind;`,
    });
    await loader.runMain(`${root}/main.mts`);
    expect((loader.cache[`${root}/main.mts`].exports as { kind: string }).kind).toBe('plain');
  });
});
