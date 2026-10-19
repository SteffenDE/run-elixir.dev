// tailscale.html, on the apex: this browser's Tailscale node (the apex's
// shared worker, tailscale/worker.ts) for a project's page on its own
// origin, or the temporary IEx's (tailscale/client.ts). A page there may
// follow the node's status, dismiss the setup hint, allow or refuse its
// project the tailnet, and, once allowed, open connections and ask DNS
// through the node; and share its ports in the tailnet. Signing in and
// out, and the rest, are the apex's Tailscale page's. Not where the
// frame's storage is partitioned (Safari: the apex's would not be this
// one's).
import { serve } from '@/shared/lib/frames';
import { apexPartitioned, iexOf, loadSite, projectOf } from '@/shared/lib/site';
import { consents, HINT, setConsent, workerPort } from '@/tailscale/client';
import type { Proto, Reply, Request } from '@/tailscale/protocol';

await loadSite();

let worker: MessagePort | null = null;
// The pages following the status, with their origins.
const followers = new Map<MessagePort, string>();
let last: Reply | null = null;
// DNS queries the worker has yet to answer, by id.
const queries = new Map<
  number,
  { resolve(answer: Uint8Array): void; reject(error: Error): void }
>();
let nextQuery = 0;

function node(): MessagePort {
  if (!worker) {
    worker = workerPort();
    worker.onmessage = ({ data }: MessageEvent<Reply>) => {
      if (data.kind === 'dns') {
        const waiter = queries.get(data.id);
        queries.delete(data.id);
        if (data.answer) waiter?.resolve(data.answer);
        else waiter?.reject(new Error(data.error ?? 'no answer'));
      }
      if (data.kind !== 'status') return;
      last = data;
      for (const port of followers.keys()) port.postMessage(data);
    };
  }
  return worker;
}

const dismissed = () => {
  try {
    return localStorage.getItem(HINT) === '1';
  } catch {
    return false;
  }
};

// Whether `origin`'s project may use the tailnet: true, false, or null
// (not asked yet).
const consentOf = (origin: string): boolean | null => consents()[origin] ?? null;

const tell = (port: MessagePort, origin: string) => {
  port.postMessage({ kind: 'hint', dismissed: dismissed() });
  port.postMessage({ kind: 'consent', allowed: consentOf(origin) });
};

// The apex's page changed what projects may (or the hint): each follower
// hears its own again.
addEventListener('storage', () => {
  for (const [port, origin] of followers) tell(port, origin);
});

serve(
  (origin) => (projectOf(origin) !== null || iexOf(origin)) && !apexPartitioned(),
  {
    dismissHint: () => localStorage.setItem(HINT, '1'),
    consent: (origin, allowed: boolean) => setConsent(origin, allowed === true),
    dns: (origin, query: Uint8Array) => {
      if (consentOf(origin) !== true) throw new Error('not allowed for this project');
      if (!(query instanceof Uint8Array)) throw new Error('not a DNS message');
      const id = ++nextQuery;
      const answer = new Promise<Uint8Array>((resolve, reject) =>
        queries.set(id, { resolve, reject }),
      );
      node().postMessage({ kind: 'dns', id, query } satisfies Request);
      return answer;
    },
  },
  {
    status: (origin, port) => {
      node();
      followers.set(port, origin);
      tell(port, origin);
      if (last) port.postMessage(last);
    },
    dial: (origin, port, host: string, to: number, proto: Proto) => {
      const refuse = (message: string) => {
        port.postMessage({ kind: 'error', message });
        port.close();
      };
      if (consentOf(origin) !== true) return refuse('not allowed for this project');
      if (
        typeof host !== 'string' ||
        !Number.isInteger(to) ||
        to < 1 ||
        to > 65535 ||
        !['tcp', 'udp'].includes(proto)
      )
        return refuse('bad address');
      node().postMessage({ kind: 'dial', host, port: to, proto } satisfies Request, [port]);
    },
    expose: (_origin, port, to: number) => {
      if (!Number.isInteger(to) || to < 1 || to > 65535) {
        port.postMessage({ kind: 'error', message: 'bad port' });
        return port.close();
      }
      node().postMessage({ kind: 'expose', port: to } satisfies Request, [port]);
    },
  },
);
