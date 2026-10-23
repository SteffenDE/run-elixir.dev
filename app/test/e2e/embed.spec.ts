// The site embedded by a page of another site (docs/embed.md): the test
// embedder (test/embed/index.html, serve.py --embedder-host) imports
// embed.js from the apex, which frames embed.html, which runs a project
// in its exec frame; the embedder frames the project's preview itself.
import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { PORT } from './helpers';

const EMBEDDER = `http://embedder.localhost:${PORT}/`;
const RUNTIME = { otp: '29.1.2', elixir: '1.20.4' };

declare global {
  interface Window {
    // oxlint-disable-next-line typescript/no-explicit-any -- the page's test hooks.
    embed: any;
    // oxlint-disable-next-line typescript/no-explicit-any
    sandbox: any;
  }
}

// The embedder's page, and a sandbox of `project` in it (window.sandbox);
// how long create() took.
async function embedded(
  page: Page,
  project: object = { template: 'phoenix' },
  extra: object = {},
): Promise<number> {
  await page.goto(EMBEDDER);
  return page.evaluate(
    async ({ runtime, project, extra }) => {
      const { create } = await window.embed.module;
      const started = performance.now();
      window.sandbox = await create({
        runtime,
        project,
        container: document.getElementById('frames'),
        onProgress: (event: unknown) => window.embed.progress.push(event),
        ...extra,
      });
      return performance.now() - started;
    },
    { runtime: RUNTIME, project, extra },
  );
}

// A command's stdout, stderr and status, run without a tty.
function run(page: Page, command: string | string[], options: object = {}) {
  return page.evaluate(
    async ({ command, options }) => {
      const process = window.sandbox.spawn(command, options);
      const out: Uint8Array[] = [];
      const err: Uint8Array[] = [];
      process.onStdout((bytes: Uint8Array) => out.push(bytes));
      process.onStderr((bytes: Uint8Array) => err.push(bytes));
      const code = await process.exited;
      const text = (parts: Uint8Array[]) =>
        parts.map((part) => new TextDecoder().decode(part)).join('');
      return { stdout: text(out), stderr: text(err), code };
    },
    { command, options },
  );
}

// A raw HTTP/1.1 GET over connect(port): the response's text.
function get(page: Page, port: number, path: string, extra = '') {
  return page.evaluate(
    async ({ port, path, extra }) => {
      const stream = await window.sandbox.connect(port);
      const parts: Uint8Array[] = [];
      const done = new Promise<void>((resolve) => {
        stream.ondata = (bytes: Uint8Array) => parts.push(bytes);
        stream.onend = resolve;
        stream.onclose = resolve;
      });
      stream.write(
        `GET ${path} HTTP/1.1\r\nhost: localhost:${port}\r\n${extra}connection: close\r\n\r\n`,
      );
      await done;
      return parts.map((part) => new TextDecoder().decode(part)).join('');
    },
    { port, path, extra },
  );
}

// The text of the preview the embedder frames (#preview), as it answers.
function previewText(page: Page): Promise<string> {
  return page.evaluate(
    () =>
      new Promise<string>((resolve) => {
        const frame = document.getElementById('preview') as HTMLIFrameElement | null;
        if (!frame?.contentWindow) return resolve('');
        const id = Math.random();
        const heard = (event: MessageEvent) => {
          if (event.data?.kind !== 'playground-snapshot' || event.data.id !== id) return;
          removeEventListener('message', heard);
          resolve(event.data.text);
        };
        addEventListener('message', heard);
        frame.contentWindow.postMessage({ kind: 'playground-snapshot', id }, '*');
        setTimeout(() => resolve(''), 2000);
      }),
  );
}

test('an embedder runs a Phoenix project: files, commands, its server raw, its preview', async ({
  page,
  browserName,
}) => {
  const took = await embedded(page);
  console.log(`${browserName}: create() in ${Math.round(took)} ms`);
  const created = await page.evaluate(() => window.sandbox.created);
  expect(created.root).toBe('/work/playground');

  // Files.
  await page.evaluate(() => window.sandbox.fs.write('/work/playground/hello.txt', 'hi there'));
  expect(
    await page.evaluate(async () =>
      new TextDecoder().decode(await window.sandbox.fs.read('/work/playground/hello.txt')),
    ),
  ).toBe('hi there');
  const stat = await page.evaluate(() => window.sandbox.fs.stat('/work/playground/hello.txt'));
  expect(stat).toMatchObject({ type: 'file', size: 8 });
  expect(await page.evaluate(() => window.sandbox.fs.stat('/work/nothing'))).toBeNull();

  // A command, without a tty.
  const echoed = await run(page, 'echo hello from $PWD && cat hello.txt');
  expect(echoed).toMatchObject({ code: 0 });
  expect(echoed.stdout).toContain('hello from /work/playground');
  expect(echoed.stdout).toContain('hi there');
  expect((await run(page, 'exit 3')).code).toBe(3);

  // The server, then a raw GET to it, and its preview framed here.
  const startedAt = Date.now();
  await page.evaluate(() => {
    const server = window.sandbox.spawn('mix phx.server');
    window.embed.server = '';
    const keep = (bytes: Uint8Array) => (window.embed.server += new TextDecoder().decode(bytes));
    server.onStdout(keep);
    server.onStderr(keep);
  });
  await page.waitForFunction(
    () => /Running PlaygroundWeb.Endpoint/.test(window.embed.server),
    null,
    {
      timeout: 240_000,
    },
  );
  console.log(`${browserName}: Phoenix running ${Date.now() - startedAt} ms after spawn`);
  const response = await get(page, 4000, '/');
  expect(response).toMatch(/^HTTP\/1\.1 200/);
  expect(response).toContain('Phoenix Framework');

  const origin = await page.evaluate(() => window.sandbox.previewOrigin(4000));
  expect(origin).toMatch(/^http:\/\/v-[a-z0-9]{10}-4000\.usercontent\.localhost/);
  await page.evaluate((at) => {
    const frame = document.createElement('iframe');
    frame.src = `${at}/`;
    frame.id = 'preview';
    frame.style.width = '800px';
    frame.style.height = '600px';
    document.body.append(frame);
  }, origin);
  // What the preview shows, as its page tells its framer (bridge.ts's
  // snapshot: Playwright's Firefox reaches no frame of another site).
  await expect.poll(() => previewText(page), { timeout: 60_000 }).toContain('Phoenix Framework');
  if (browserName !== 'firefox')
    await expect(page.frameLocator('#preview').getByText('Peace of mind').first()).toBeVisible();
});
