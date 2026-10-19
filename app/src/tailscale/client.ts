// Tailscale for the site's pages (docs/tailscale.md): the apex's shared
// worker (worker.ts), which the apex's own pages reach directly, and a
// project's page (or the temporary IEx's) through the apex's
// tailscale.html frame. That frame lets such a page follow the node's
// status, dismiss the setup hint, allow or refuse its project the
// tailnet, open connections and ask DNS through the node once allowed, and
// share its ports in the tailnet; signing in and out, the exit node and
// the control server are the apex's Tailscale page's (TailscalePage).
//
// Only on a project domain: elsewhere (no domain, or Safari's one-origin
// fallback, site.ts) a project's code runs on the origin that would keep
// the node's keys.
import { create } from 'zustand';
import { permissionsOf, useLive } from '@/live/lib/store';
import { failure, NXDOMAIN, questionName } from '@/runtime/dns';
import type { Connection, Outbound, Reply as UdpReply, UdpRoute } from '@/runtime/host/node';
import type { Tunnel } from '@/runtime/https';
import { trace } from '@/runtime/trace';
import { BUILD, RUNTIME } from '@/shared/lib/build';
import { call, open } from '@/shared/lib/frames';
import {
  apexUrl,
  iexOrigin,
  liveOrigin,
  onDomain,
  previewSite,
  projectOrigin,
} from '@/shared/lib/site';
import type { Action, Exposure, Piece, Proto, Reply, Request, Status } from './protocol';

// The setup hint (TailscaleDialog) was dismissed: in the apex's storage,
// so it shows once in this browser, whichever project needed it.
export const HINT = 'playground-tailscale-hint';
// Which projects (their origins) may use the tailnet, { origin: boolean },
// in the apex's storage: the frame checks it, the apex's page shows it.
export const CONSENT = 'playground-tailscale-projects';

export function consents(): Record<string, boolean> {
  try {
    return JSON.parse(localStorage.getItem(CONSENT) ?? '{}') as Record<string, boolean>;
  } catch {
    return {};
  }
}

export function setConsent(origin: string, allowed: boolean | null): void {
  const all = consents();
  if (allowed === null) delete all[origin];
  else all[origin] = allowed;
  localStorage.setItem(CONSENT, JSON.stringify(all));
}

// A port of this project's shared in the tailnet: being shared, shared,
// or why not.
export interface Shared {
  state: 'sharing' | 'shared' | 'failed';
  error?: string;
}

interface TailscaleState {
  // The node's status; null where Tailscale is not offered.
  status: Status | null;
  hintDismissed: boolean;
  // A request the browser would not make (its URL), while Tailscale is
  // not set up and the hint was not dismissed: TailscaleDialog shows it.
  blocked: string | null;
  // Whether this project may use the tailnet: true, false, or null (not
  // asked yet).
  consent: boolean | null;
  // What a connection waiting for the user's answer is to (ConsentDialog).
  asking: string | null;
  // This project's ports shared in the tailnet.
  shared: Record<number, Shared>;
}

export const useTailscale = create<TailscaleState>(() => ({
  status: null,
  hintDismissed: true,
  blocked: null,
  consent: null,
  asking: null,
  shared: {},
}));

export const tailscaleOffered = () => onDomain() && !liveOrigin() && !previewSite();
// This page runs a project (its own origin's, or the temporary IEx's):
// Tailscale through the apex's frame. Else it is the apex's own.
export const runsProject = () => projectOrigin() !== null || iexOrigin();
const FRAME = () => apexUrl('/tailscale.html');

// The apex's shared worker, said hello to (in an apex page: this one, or
// the tailscale.html frame).
export function workerPort(): MessagePort {
  const worker = new SharedWorker(`${BUILD}tailscale.js`, {
    type: 'module',
    name: 'playground-tailscale',
  });
  worker.port.postMessage({ kind: 'hello', wasm: `${RUNTIME}tailscale.wasm` } satisfies Request);
  return worker.port;
}

let page: MessagePort | null = null;
let connecting: Promise<void> | null = null;
const pending = new Map<number, { resolve(value?: string[]): void; reject(error: Error): void }>();
let nextAction = 0;

type FrameMessage =
  | Reply
  | { kind: 'hint'; dismissed: boolean }
  | { kind: 'consent'; allowed: boolean | null };

// Follow the node's status (once per page).
export function connectTailscale(): Promise<void> {
  if (!tailscaleOffered()) return Promise.resolve();
  connecting ??= (async () => {
    if (runsProject()) {
      page = await open(FRAME(), 'status');
    } else {
      page = workerPort();
      useTailscale.setState({ hintDismissed: hintDismissedHere() });
      // For a bug hunt: the node's last log lines.
      Object.assign(window, { tailscale: { logs } });
    }
    page.onmessage = ({ data }: MessageEvent<FrameMessage>) => {
      if (data.kind === 'status') useTailscale.setState({ status: data.status });
      else if (data.kind === 'hint') useTailscale.setState({ hintDismissed: data.dismissed });
      else if (data.kind === 'consent') {
        useTailscale.setState({ consent: data.allowed });
        if (data.allowed !== null) answered(data.allowed);
      } else if (data.kind === 'done' || data.kind === 'logs') {
        const waiter = pending.get(data.id);
        pending.delete(data.id);
        if (data.kind === 'logs') waiter?.resolve(data.lines);
        else if (data.error) waiter?.reject(new Error(data.error));
        else waiter?.resolve();
      }
    };
  })();
  return connecting;
}

function hintDismissedHere(): boolean {
  try {
    return localStorage.getItem(HINT) === '1';
  } catch {
    return false;
  }
}

// On the apex: sign in or out, pick an exit node, set the control server.
export async function act(action: Action): Promise<void> {
  await connectTailscale();
  if (!page || runsProject()) throw new Error('Tailscale is set up on the apex');
  const id = ++nextAction;
  const done = new Promise<void>((resolve, reject) =>
    pending.set(id, { resolve: () => resolve(), reject }),
  );
  page.postMessage({ kind: 'act', id, action } satisfies Request);
  return done;
}

// The node's last log lines (on the apex).
async function logs(): Promise<string[]> {
  await connectTailscale();
  const id = ++nextAction;
  const lines = new Promise<string[]>((resolve, reject) =>
    pending.set(id, { resolve: (value) => resolve(value ?? []), reject }),
  );
  page!.postMessage({ kind: 'logs', id } satisfies Request);
  return lines;
}

// The hint, dismissed for good (TailscaleDialog).
export function dismissHint(): void {
  useTailscale.setState({ blocked: null, hintDismissed: true });
  if (runsProject()) void call(FRAME(), 'dismissHint').catch(() => {});
  else
    try {
      localStorage.setItem(HINT, '1');
    } catch {
      // Not kept: it shows again in another page.
    }
}

// The node could not reach `what` (a URL, a name, an address) without
// Tailscale: with it not set up, the hint shows, once.
export function tailscaleBlocked(what: string): void {
  if (!runsProject()) return;
  const { status, hintDismissed, blocked } = useTailscale.getState();
  if (status?.state === 'off' && !hintDismissed && !blocked)
    useTailscale.setState({ blocked: what });
}

// Connections waiting for the user's answer (ConsentDialog).
let waiting: ((allowed: boolean) => void)[] = [];

function answered(allowed: boolean): void {
  useTailscale.setState({ asking: null });
  for (const resolve of waiting.splice(0)) resolve(allowed);
}

// Whether this project may use the tailnet: at once once the user said,
// else when they say (ConsentDialog asks, `what` being what the project's
// code reaches for).
function mayUse(what: string): boolean | Promise<boolean> {
  const { consent, asking } = useTailscale.getState();
  if (consent !== null) return consent;
  if (asking === null) useTailscale.setState({ asking: what });
  return new Promise((resolve) => waiting.push(resolve));
}

// The user's answer (ConsentDialog, the Tailscale menu), kept by the apex.
export function decide(allowed: boolean): void {
  useTailscale.setState({ consent: allowed });
  answered(allowed);
  void call(FRAME(), 'consent', allowed).catch(() => {});
}

// The host of this page's live session chose no tailnet while a guest who
// may type into its terminals or edit its files (who runs code here) is
// in, and one is.
export function offForGuests(): boolean {
  const { role, people, tailnetOff } = useLive.getState();
  if (role !== 'host' || !tailnetOff) return false;
  return people.some((person) => {
    if (person.host || person.waiting) return false;
    const may = permissionsOf(person.id);
    return may.terminal || may.edit;
  });
}

// Whether the node would take the tailnet to `host` (a name or an
// address): this page runs a project, the device runs and has an exit
// node or `host` is the tailnet's, and it is not off for a live session's
// guests.
function routable(host: string): boolean {
  const { status } = useTailscale.getState();
  return (
    runsProject() &&
    status?.state === 'Running' &&
    (!!status.exitNode || inTailnet(host, status)) &&
    !offForGuests()
  );
}

// The tailnet to `host`: false, or whether this project may (once the user
// says, if they have not).
function route(host: string): boolean | Promise<boolean> {
  return routable(host) && mayUse(host);
}

// https.ts's tunnel: a TCP connection to `host` through the tailnet, over
// which the node does TLS, when the node takes the tailnet there; else
// null (fetch).
export function tailnetTunnel(host: string, port: number): Promise<Tunnel | null> | null {
  const way = route(host);
  if (way === false) return null;
  return Promise.resolve(way)
    .then((may) => (may ? dial(host, port, 'tcp') : null))
    .catch((error: Error) => {
      throw Object.assign(error, { code: ERRNO_NAMES[errno(error.message)] });
    });
}

// How a dial that failed reads as an errno (host/node.ts's refuse), and as
// a POSIX name (the HTTPS gateway's error line).
export function errno(message: string): number {
  if (/refused/i.test(message)) return -14;
  if (/timeout|deadline|timed out/i.test(message)) return -73;
  if (/not connected|not running|not allowed/i.test(message)) return -40;
  return -23;
}
export const ERRNO_NAMES: Record<number, string> = {
  [-14]: 'econnrefused',
  [-23]: 'ehostunreach',
  [-40]: 'enetunreach',
  [-73]: 'etimedout',
};

const target = (address: string, port: number) =>
  address.includes(':') ? `[${address}]:${port}` : `${address}:${port}`;

// The node's TCP connections to other hosts (host/node.ts's outbound):
// through the tailnet when the node takes it there; else unreachable
// (ENETUNREACH), and the setup hint.
export const tailnetOutbound: Outbound = (connection, { address, port }) => {
  const way = route(address);
  if (way === false) {
    tailscaleBlocked(target(address, port));
    return connection.refuse(-40);
  }
  let closed = false;
  connection.onclose = () => (closed = true);
  Promise.resolve(way)
    .then((may) =>
      may ? dial(address, port, 'tcp') : Promise.reject(new Error('not allowed for this project')),
    )
    .then(
      (tunnel) => {
        if (closed) return tunnel.close();
        connection.dialed(tunnel.local);
        pipe(connection, tunnel);
      },
      (error: Error) => {
        if (!closed) connection.refuse(errno(error.message));
      },
    );
};

function pipe(connection: Connection, tunnel: Tunnel): void {
  connection.ondata = (bytes) => tunnel.write(bytes);
  connection.onend = () => tunnel.end();
  connection.onclose = () => tunnel.close();
  tunnel.ondata = (bytes) => connection.write(bytes);
  tunnel.onend = () => connection.end();
}

// A UDP session through the tailnet stays this long after its last
// datagram either way.
const UDP_IDLE = 120_000;

// The node's datagrams to other hosts (host/node.ts's udp), for one node:
// through the tailnet, one connected UDP socket there per port of the
// node's and address it sends to, whose datagrams come back to that port;
// else dropped (and the setup hint).
export function tailnetUdp(): UdpRoute {
  const sessions = new Map<
    string,
    { from: number; tunnel: Promise<Tunnel | null>; timer: ReturnType<typeof setTimeout> }
  >();
  const forget = (key: string) => {
    const session = sessions.get(key);
    if (!session) return;
    sessions.delete(key);
    clearTimeout(session.timer);
    void session.tunnel.then((tunnel) => tunnel?.close());
  };
  const touch = (key: string) => {
    const session = sessions.get(key);
    if (!session) return;
    clearTimeout(session.timer);
    session.timer = setTimeout(() => forget(key), UDP_IDLE);
  };
  const start = (
    key: string,
    way: boolean | Promise<boolean>,
    { from, address, port }: { from: number; address: string; port: number },
    reply: UdpReply,
  ) => {
    const tunnel = Promise.resolve(way)
      .then((may) => (may ? dial(address, port, 'udp') : null))
      .then(
        (opened) => {
          if (!opened) {
            sessions.delete(key);
            return null;
          }
          opened.ondata = (bytes) => {
            touch(key);
            reply(address, port, bytes);
          };
          opened.onend = () => forget(key);
          return opened;
        },
        () => {
          sessions.delete(key);
          return null;
        },
      );
    sessions.set(key, { from, tunnel, timer: setTimeout(() => forget(key), UDP_IDLE) });
  };
  return {
    send: (datagram, reply) => {
      const { from, address, port, bytes } = datagram;
      const way = route(address);
      if (way === false) return tailscaleBlocked(target(address, port));
      const key = `${from} ${address} ${port}`;
      if (!sessions.has(key)) start(key, way, datagram, reply);
      touch(key);
      void sessions.get(key)!.tunnel.then((tunnel) => tunnel?.write(bytes));
    },
    unbound: (port) => {
      for (const [key, session] of sessions) if (session.from === port) forget(key);
    },
  };
}

// The node's DNS (runtime/dns.ts): Tailscale's resolver while the device
// runs and this project may use it; else no such name (as without DNS),
// and the setup hint for it.
export async function tailnetResolve(query: Uint8Array): Promise<Uint8Array> {
  const { status } = useTailscale.getState();
  const name = questionName(query);
  if (runsProject() && status?.state === 'Running' && !offForGuests()) {
    if (await mayUse(name ?? 'a name')) return call<Uint8Array>(FRAME(), 'dns', query);
  } else if (name) tailscaleBlocked(name);
  return failure(query, NXDOMAIN);
}

// 100.64.0.0/10 and fd7a:115c:a1e0::/48, Tailscale's addresses, or a
// MagicDNS name.
function inTailnet(host: string, status: Status): boolean {
  const name = host.toLowerCase().replace(/\.$/, '');
  const v4 = name.match(/^100\.(\d+)\.\d+\.\d+$/);
  if (v4) return (Number(v4[1]) & 0xc0) === 64;
  if (name.replace(/^\[|\]$/g, '').startsWith('fd7a:115c:a1e0:')) return true;
  const suffix = status.magicDNSSuffix?.toLowerCase().replace(/\.$/, '');
  return !!suffix && name.endsWith(`.${suffix}`);
}

async function dial(host: string, port: number, proto: Proto): Promise<Tunnel> {
  let conn: MessagePort;
  if (runsProject()) {
    conn = await open(FRAME(), 'dial', host, port, proto);
  } else {
    await connectTailscale();
    const channel = new MessageChannel();
    page!.postMessage({ kind: 'dial', host, port, proto } satisfies Request, [channel.port2]);
    conn = channel.port1;
  }
  return new Promise((resolve, reject) => {
    const tunnel = carry(conn);
    conn.onmessage = ({ data }: MessageEvent<Piece>) => {
      if (data.kind === 'open') {
        tunnel.local = data.local;
        resolve(tunnel);
      } else if (data.kind === 'error') reject(new Error(data.message));
      else if (data.kind === 'refused') reject(new Error('not allowed'));
      else carried(tunnel, data);
    };
  });
}

// A connection's port as a Tunnel: what the page writes goes over it.
function carry(conn: MessagePort): Tunnel {
  return {
    ondata: () => {},
    onend: () => {},
    write: (bytes) => {
      const copy = bytes.slice();
      conn.postMessage({ kind: 'data', bytes: copy } satisfies Piece, [copy.buffer]);
    },
    end: () => conn.postMessage({ kind: 'end' } satisfies Piece),
    close: () => {
      conn.postMessage({ kind: 'close' } satisfies Piece);
      conn.close();
    },
  };
}

// What came over a connection's port, to its Tunnel.
function carried(tunnel: Tunnel, data: Piece): void {
  if (data.kind === 'data') tunnel.ondata(data.bytes);
  else if (data.kind === 'end') tunnel.onend(data.error ?? null);
}

// This project's ports shared in the tailnet, by port: where its inbound
// connections come.
const exposures = new Map<number, MessagePort>();

const setShared = (port: number, shared: Shared | null) =>
  useTailscale.setState((state) => {
    const next = { ...state.shared };
    if (shared) next[port] = shared;
    else delete next[port];
    return { shared: next };
  });

// Share the node's `port` in the tailnet, at the device's own port:
// connections there go to the server the project runs on it
// (connect(port), playground.ts's connectServer).
export async function share(
  port: number,
  connect: (port: number) => Connection | null,
): Promise<void> {
  if (exposures.has(port) || !runsProject()) return;
  setShared(port, { state: 'sharing' });
  const owner = await open(FRAME(), 'expose', port);
  exposures.set(port, owner);
  owner.onmessage = ({ data, ports }: MessageEvent<Exposure | { kind: 'refused' }>) => {
    if (data.kind === 'exposed') setShared(port, { state: 'shared' });
    else if (data.kind === 'error' || data.kind === 'refused') {
      exposures.delete(port);
      setShared(port, {
        state: 'failed',
        error: data.kind === 'error' ? data.message : 'not allowed',
      });
    } else if (data.kind === 'inbound' && ports[0]) inbound(ports[0], connect(port));
  };
}

export function unshare(port: number): void {
  const owner = exposures.get(port);
  exposures.delete(port);
  setShared(port, null);
  if (!owner) return;
  owner.postMessage({ kind: 'unexpose' } satisfies Exposure);
  owner.close();
}

// An inbound connection (its port) to the node's server, or closed if none
// listens now.
function inbound(conn: MessagePort, connection: Connection | null): void {
  trace('net', `tailnet → port ${connection?.port ?? '(none listens)'}`);
  if (!connection) {
    conn.postMessage({ kind: 'close' } satisfies Piece);
    return conn.close();
  }
  conn.postMessage({ kind: 'open' } satisfies Piece);
  const tunnel = carry(conn);
  conn.onmessage = ({ data }: MessageEvent<Piece>) => {
    if (data.kind === 'close') connection.close();
    else carried(tunnel, data);
  };
  pipe(connection, tunnel);
}

// What the node is doing, in a few words, and how it looks: on (it can
// reach the internet), warn (it needs something), off or pending.
export function describe(status: Status): {
  label: string;
  tone: 'on' | 'warn' | 'off' | 'pending';
} {
  const trouble = status.error || status.warnings?.[0];
  if (trouble && status.state !== 'Running') return { label: trouble, tone: 'warn' };
  switch (status.state) {
    case 'off':
      return { label: 'not set up', tone: 'off' };
    case 'NeedsLogin':
      return { label: 'signed out', tone: 'warn' };
    case 'NeedsMachineAuth':
      return { label: 'waiting for approval in the admin console', tone: 'warn' };
    case 'Stopped':
      return { label: 'stopped', tone: 'warn' };
    case 'Running': {
      const exit = status.exitNodes.find((node) => node.id === status.exitNode);
      if (!status.exitNode) return { label: 'connected, no exit node', tone: 'warn' };
      if (exit && !exit.online)
        return { label: `connected, exit node ${exit.name} offline`, tone: 'warn' };
      return { label: `connected through ${exit?.name ?? 'an exit node'}`, tone: 'on' };
    }
    case 'waiting':
      return { label: 'running in another tab of an older version', tone: 'pending' };
    default:
      return { label: 'starting', tone: 'pending' };
  }
}
