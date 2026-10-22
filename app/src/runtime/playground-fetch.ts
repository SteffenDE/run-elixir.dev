// `playground-fetch METHOD URL`: one HTTP request by the worker's fetch(),
// for programs built for WASI, which have no sockets (gleam.wasm's HTTP
// client, tools/gleam/patches). It reads the request's headers (`name:
// value` lines), an empty line and its body to the end of its input, and
// writes the response's status, headers, an empty line and its body.
//
// Hex's repository (repo.hex.pm sends no CORS headers) goes through the
// site's proxy at /hex/, else a public mirror that sends them, as the
// nodes' Hex does (project/lib/hex.ts); Hex's API sends them. Gleam
// checks the registry's signature and each tarball's checksum itself.
// Other hosts are fetched as they are, so CORS decides.
import { writeAll, type Program } from './processes';
import type { Descriptor } from './wasi/descriptors';

const MIRROR = 'https://hexpm.upyun.com';
const REPOSITORY = /^\/(names|versions|public_key|(packages|tarballs)\/[^/]+)$/;
const encoder = new TextEncoder();

// The site's proxy, if it has one (a site without one answers its page,
// HTML, for /hex/).
let repository: Promise<string> | null = null;
function repositoryBase(origin: string): Promise<string> {
  repository ??= fetch(`${origin}/hex/public_key`, { method: 'HEAD' }).then(
    (response) =>
      response.ok && !response.headers.get('content-type')?.startsWith('text/html')
        ? `${origin}/hex`
        : MIRROR,
    () => MIRROR,
  );
  return repository;
}

// Where `url` is fetched from here.
async function route(url: URL, origin: string): Promise<string> {
  if (url.hostname === 'repo.hex.pm' && REPOSITORY.test(url.pathname))
    return `${await repositoryBase(origin)}${url.pathname}${url.search}`;
  return url.href;
}

// The whole of a pipe's input.
async function readAll(entry: Descriptor): Promise<Uint8Array<ArrayBuffer>> {
  const pipe = entry.pipe;
  if (!pipe) return new Uint8Array(0);
  const parts: Uint8Array[] = [];
  for (;;) {
    const bytes = pipe.read(65536);
    if (!bytes) await pipe.changed();
    else if (!bytes.length) break;
    else parts.push(bytes);
  }
  const out = new Uint8Array(parts.reduce((n, part) => n + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

// Without a body a content-type says nothing, but asks for a preflight,
// which hex.pm's API does not answer (it sends CORS headers on GETs only).
const bodiless = (method: string) => method === 'GET' || method === 'HEAD';

// Headers a page's fetch() may not set, which the browser sets itself.
const FORBIDDEN = new Set([
  'host',
  'connection',
  'content-length',
  'accept-encoding',
  'user-agent',
]);

export function fetchProgram(origin: string, fetcher: typeof fetch = fetch): Program {
  return async (child, { args, stdio: [input, output, errors] }) => {
    const fail = async (message: string) => {
      await writeAll(errors, encoder.encode(`playground-fetch: ${message}\n`), child, null);
      return 1;
    };
    const [method, address] = args;
    if (!method || !address) return fail('usage: playground-fetch METHOD URL');
    let url: URL;
    try {
      url = new URL(address);
    } catch {
      return fail(`${address}: not a URL`);
    }
    const request = await readAll(input);
    let end = 0;
    for (; end + 1 < request.length; end++)
      if (request[end] === 10 && (end === 0 || request[end - 1] === 10)) break;
    const head = new TextDecoder().decode(request.subarray(0, end));
    const body = request.slice(end + 1);
    const headers = new Headers();
    for (const line of head.split('\n')) {
      const at = line.indexOf(':');
      const name = line.slice(0, at).trim();
      const lower = name.toLowerCase();
      if (at <= 0 || FORBIDDEN.has(lower)) continue;
      if (lower === 'content-type' && bodiless(method)) continue;
      headers.append(name, line.slice(at + 1).trim());
    }
    const response = await fetcher(await route(url, origin), {
      method,
      headers,
      body: bodiless(method) ? undefined : body,
    }).catch((error: Error) => error);
    if (response instanceof Error) return fail(`${method} ${url.href}: ${response.message}`);
    const bytes = new Uint8Array(await response.arrayBuffer());
    // The body as it was sent: fetch() has decoded it.
    const lines = [String(response.status)];
    response.headers.forEach((value, name) => {
      if (name !== 'content-encoding' && name !== 'content-length') lines.push(`${name}: ${value}`);
    });
    lines.push(`content-length: ${bytes.length}`);
    if (!(await writeAll(output, encoder.encode(`${lines.join('\n')}\n\n`), child, null)))
      return 141;
    if (!(await writeAll(output, bytes, child, null))) return 141;
    return 0;
  };
}
