import { expect, test } from './fixtures';
import { newProject, prompted, readText, run, writeText } from './helpers';

test('gleam makes a project, fetches its packages from Hex, and runs it and its tests on the node', async ({
  page,
}) => {
  test.setTimeout(600_000);
  await newProject(page, 'empty');
  await prompted(page, 1);
  expect(await run(page, 'gleam --version')).toContain('gleam 1.19.2');
  expect(await run(page, 'gleam new hello')).toContain('successfully created');
  await run(page, 'cd hello');
  // gleam_stdlib and gleeunit from Hex (playground-fetch), compiled to
  // Erlang, then to BEAM by an escript on the node.
  const ran = await run(page, 'gleam run');
  expect(ran).toMatch(/Downloaded \d+ packages?/);
  expect(ran).toContain('Compiled in');
  expect(ran).toContain('Hello from hello!');
  // A change, and its tests.
  const source = await readText(page, '/work/hello/src/hello.gleam');
  await writeText(
    page,
    '/work/hello/src/hello.gleam',
    source.replace('"Hello from hello!"', 'int.to_string(6 * 7)') +
      '\npub fn double(x: Int) -> Int {\n  x * 2\n}\n',
  );
  await writeText(
    page,
    '/work/hello/src/hello.gleam',
    'import gleam/int\n' + (await readText(page, '/work/hello/src/hello.gleam')),
  );
  expect(await run(page, 'gleam run')).toMatch(/^42$/m);
  await writeText(
    page,
    '/work/hello/test/hello_test.gleam',
    (await readText(page, '/work/hello/test/hello_test.gleam')) +
      '\npub fn double_test() {\n  assert hello.double(21) == 42\n}\n',
  );
  await writeText(
    page,
    '/work/hello/test/hello_test.gleam',
    'import hello\n' + (await readText(page, '/work/hello/test/hello_test.gleam')),
  );
  expect(await run(page, 'gleam test')).toMatch(/2 passed|passed, no failures/);
  // The formatter, in WebAssembly alone.
  await writeText(page, '/work/hello/src/ugly.gleam', 'pub fn f(  ) {1}\n');
  await run(page, 'gleam format');
  expect(await readText(page, '/work/hello/src/ugly.gleam')).toBe('pub fn f() {\n  1\n}\n');
});
