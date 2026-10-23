import { existsSync, readFileSync } from 'node:fs';
import { expect, test } from './fixtures';
import { newProject, prompted, run } from './helpers';

// A Rust program built with the playground's toolchain (tools/rust-wasi:
// std::process and the rest over the `processes` imports), run from the
// project's files as cargo would leave it (docs/rust.md).
const CHECK = new URL('../../../target/rust-wasi/std-check.wasm', import.meta.url);

test("a Rust program's std starts processes, pipes their streams and waits for them", async ({
  page,
}) => {
  test.skip(!existsSync(CHECK), 'python3 -I tools/rust-wasi/test.py first');
  await newProject(page, 'empty');
  await prompted(page, 1);
  const bytes = readFileSync(CHECK).toString('base64');
  await page.evaluate(
    ([path, data]) =>
      window.playground.files.write(
        path,
        Uint8Array.from(atob(data), (c) => c.charCodeAt(0)),
      ),
    ['/work/std-check.wasm', bytes] as const,
  );
  const out = await run(page, './std-check.wasm');
  expect(out).not.toContain('FAILED');
  for (const name of [
    'starts in PWD',
    'status',
    'output',
    'large output on both',
    'stdin and stdout piped',
    'a pipeline',
    'try_wait and kill',
    'working directory and environment',
    'no such program',
    'temp_dir, permissions and locks',
    'tcp listener and connection',
    'tcp refused',
    'lookup',
    'udp',
  ])
    expect(out).toContain(`ok ${name}`);
});
