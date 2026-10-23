import { existsSync, readFileSync } from 'node:fs';
import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { newProject, output, prompted, run } from './helpers';

// TCP for programs built for WASI (docs/runtime.md#sockets): a C program
// over wasi-compat (tools/wasi-compat/test/socket-check.c) and a Rust one
// over the playground's std (tools/rust-wasi/test), each reaching what
// listens in the project and listening for it.
const C_CHECK = new URL('../../../target/wasi-compat/socket-check.wasm', import.meta.url);
const RUST_CHECK = new URL('../../../target/rust-wasi/std-check.wasm', import.meta.url);
// tokio's networking and reqwest with the toolchain's crate patches
// (tools/rust-wasi/test-async).
const ASYNC_CHECK = new URL('../../../target/rust-wasi/async-check.wasm', import.meta.url);

async function upload(page: Page, from: URL, to: string): Promise<void> {
  const bytes = readFileSync(from).toString('base64');
  await page.evaluate(
    ([path, data]) =>
      window.playground.files.write(
        path,
        Uint8Array.from(atob(data), (c) => c.charCodeAt(0)),
      ),
    [to, bytes] as const,
  );
}

// Starts `line` in the background (its input not the terminal's, which a
// background page program would take from the shell) and waits for
// `ready` in what follows, and the prompt the shell draws again after it
// (which `run` would otherwise count as its own).
async function background(page: Page, line: string, ready: string): Promise<void> {
  const before = (await output(page)).length;
  await page.evaluate(
    (text) => window.playground.sessions.get(1).node.input(`${text} < /dev/null &\n`),
    line,
  );
  await expect
    .poll(
      async () => {
        const after = (await output(page)).slice(before);
        const at = after.indexOf(ready);
        return at >= 0 && after.slice(at).trimEnd().endsWith('$');
      },
      { timeout: 60_000 },
    )
    .toBe(true)
    .catch(async (error) => {
      console.log('TAIL>>>' + (await output(page)).slice(-1200));
      throw error;
    });
}

test("a C program listens, connects, and reaches the project's servers and they it", async ({
  page,
}) => {
  test.skip(!existsSync(C_CHECK), 'python3 -I tools/wasi-compat/test.py first');
  test.setTimeout(300_000);
  await newProject(page, 'empty');
  await prompted(page, 1);
  await upload(page, C_CHECK, '/work/socket-check.wasm');

  const self = await run(page, './socket-check.wasm');
  expect(self).not.toContain('FAILED');
  for (const name of [
    'bind',
    'getsockname',
    'connect',
    'poll a listener',
    'accept',
    'recv',
    'read',
    'poll times out',
    'end of stream',
    'connection refused',
    'getaddrinfo localhost',
    'getaddrinfo unknown',
    'udp bind',
    'udp sendto',
    'udp recvfrom',
    'udp connect',
    'udp send',
    'udp recv',
    'udp SO_TYPE',
  ])
    expect(self).toContain(`ok ${name}`);

  // A Node.js server (the exec frame's port), reached by the C client.
  await background(
    page,
    `node -e "require('http').createServer((q, r) => r.end('hello from node')).listen(8124, () => console.log('serving', 8000 + 124))"`,
    'serving 8124',
  );
  const fromNode = await run(page, './socket-check.wasm get 8124');
  expect(fromNode).toContain('status HTTP/1.1 200 OK');
  expect(fromNode).toContain('body hello from node');

  // The C server, reached by a node in the same worker (its neighbor).
  await background(page, './socket-check.wasm serve 8125', 'listening 8125');
  const fromElixir = await run(
    page,
    `elixir -e ':inets.start(); {:ok, {{_, 200, _}, _, body}} = :httpc.request(~c"http://localhost:8125/"); IO.puts(body)'`,
  );
  expect(fromElixir).toContain('hello from C');

  // The C server, reached by a Node.js process (through the page).
  await background(page, './socket-check.wasm serve 8126', 'listening 8126');
  const fromScript = await run(
    page,
    `node -e "fetch('http://localhost:8126/').then((r) => r.text()).then(console.log)"`,
  );
  expect(fromScript).toContain('hello from C');
});

test("a Rust program's std connects to the project's servers and serves them", async ({ page }) => {
  test.skip(
    !existsSync(RUST_CHECK) || !existsSync(C_CHECK) || !existsSync(ASYNC_CHECK),
    'python3 -I tools/rust-wasi/test.py and tools/wasi-compat/test.py first',
  );
  test.setTimeout(300_000);
  await newProject(page, 'empty');
  await prompted(page, 1);
  await upload(page, RUST_CHECK, '/work/std-check.wasm');
  await upload(page, C_CHECK, '/work/socket-check.wasm');
  await upload(page, ASYNC_CHECK, '/work/async-check.wasm');

  // tokio's server and client of its own, and reqwest to it: HTTP, and
  // HTTPS with rustls and with native-tls (its certificate checked).
  const tokio = await run(page, './async-check.wasm');
  expect(tokio).not.toContain('FAILED');
  const https = ['', ' untrusted', ' wrong name'].flatMap((check) => [
    `reqwest https${check}`,
    `reqwest https native-tls${check}`,
  ]);
  for (const name of ['tokio bind', 'tokio connect', 'tokio timer', 'reqwest', ...https, 'tar'])
    expect(tokio).toContain(`ok ${name}`);

  // A Node.js server, and a C program's (a neighbor in the same network).
  await background(
    page,
    `node -e "require('http').createServer((q, r) => r.end('hello from node')).listen(8134, () => console.log('serving', 8000 + 134))"`,
    'serving 8134',
  );
  const fromNode = await run(page, './std-check.wasm get 8134');
  expect(fromNode).toContain('status HTTP/1.1 200 OK');
  expect(fromNode).toContain('body hello from node');
  const fromReqwest = await run(page, './async-check.wasm get http://localhost:8134/');
  expect(fromReqwest).toContain('status 200');
  expect(fromReqwest).toContain('body hello from node');
  await background(page, './socket-check.wasm serve 8135', 'listening 8135');
  expect(await run(page, './std-check.wasm get 8135')).toContain('body hello from C');

  // The Rust server, reached by a node and by a Node.js process.
  await background(page, './std-check.wasm serve 8136', 'listening 8136');
  expect(
    await run(
      page,
      `elixir -e ':inets.start(); {:ok, {{_, 200, _}, _, body}} = :httpc.request(~c"http://localhost:8136/"); IO.puts(body)'`,
    ),
  ).toContain('hello from Rust');
  expect(
    await run(
      page,
      `node -e "fetch('http://localhost:8136/').then((r) => r.text()).then(console.log)"`,
    ),
  ).toContain('hello from Rust');
});

test("C and Rust programs answer datagrams, and names go to the page's DNS", async ({ page }) => {
  test.skip(
    !existsSync(RUST_CHECK) || !existsSync(C_CHECK),
    'python3 -I tools/rust-wasi/test.py and tools/wasi-compat/test.py first',
  );
  test.setTimeout(300_000);
  await newProject(page, 'empty');
  await prompted(page, 1);
  await upload(page, RUST_CHECK, '/work/std-check.wasm');
  await upload(page, C_CHECK, '/work/socket-check.wasm');
  await background(page, './socket-check.wasm udp-echo 9101', 'echoing 9101');
  await background(page, './std-check.wasm udp-echo 9102', 'echoing 9102');
  // A node (the same worker's) sends to each and hears the answer.
  const echoed = await run(
    page,
    `elixir -e '{:ok, s} = :gen_udp.open(0, [:binary, active: false]); ` +
      `for p <- [9101, 9102] do :ok = :gen_udp.send(s, {127, 0, 0, 1}, p, "ping #{p}"); ` +
      `{:ok, {_, ^p, data}} = :gen_udp.recv(s, 0, 5000); IO.puts(data) end'`,
  );
  expect(echoed).toContain('PING 9101');
  expect(echoed).toContain('PING 9102');
  // Without Tailscale the page's DNS knows no other name, at once.
  const started = Date.now();
  expect(await run(page, './std-check.wasm lookup example.com')).toContain('no address');
  expect(Date.now() - started).toBeLessThan(5000);
  expect(await run(page, './std-check.wasm lookup localhost')).toContain('address 127.0.0.1');
});
