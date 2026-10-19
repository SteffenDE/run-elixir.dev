// Calls between the apex and a project's origin (site.ts), through a
// hidden frame of the other origin: registry.html on the apex keeps the
// projects' list for a project's page, storage.html on a project's origin
// deletes its stores for the apex. Both are the same site, so neither's
// storage is partitioned in the other's frame. A frame answers only the
// origins it lets in, each call on a port of its own. A channel is a port
// the frame keeps talking on (tailscale.html: its status, a connection).
type Handler = (caller: string, ...args: never[]) => unknown;
type ChannelHandler = (caller: string, port: MessagePort, ...args: never[]) => void;

const READY = 'playground-frame-ready';
const CALL = 'playground-frame-call';
const OPEN = 'playground-frame-open';

// The page's frames, by URL: loaded once, and kept (a registry frame holds
// its project's lock for as long as the page lives).
const frames = new Map<string, Promise<Window>>();

function frame(url: string): Promise<Window> {
  let loading = frames.get(url);
  if (!loading) {
    loading = new Promise((resolve, reject) => {
      const element = document.createElement('iframe');
      element.src = url;
      element.hidden = true;
      element.setAttribute('aria-hidden', 'true');
      const origin = new URL(url).origin;
      const timer = setTimeout(() => reject(new Error(`${url}: no answer`)), 20000);
      const ready = (event: MessageEvent) => {
        if (event.origin !== origin || event.source !== element.contentWindow) return;
        if (event.data?.kind !== READY) return;
        window.removeEventListener('message', ready);
        clearTimeout(timer);
        resolve(element.contentWindow!);
      };
      window.addEventListener('message', ready);
      document.body.append(element);
    });
    frames.set(url, loading);
    loading.catch(() => frames.delete(url));
  }
  return loading;
}

// Call `method` in the frame at `url`; its answer, or its error thrown.
export async function call<T>(url: string, method: string, ...args: unknown[]): Promise<T> {
  const target = await frame(url);
  const channel = new MessageChannel();
  const answer = new Promise<T>((resolve, reject) => {
    channel.port1.onmessage = ({ data }) => {
      channel.port1.close();
      if (data.ok) resolve(data.value as T);
      else reject(new Error(data.error));
    };
  });
  target.postMessage({ kind: CALL, method, args }, new URL(url).origin, [channel.port2]);
  return answer;
}

// Open channel `method` of the frame at `url`: a port the frame's handler
// keeps. One it does not let in says { kind: 'refused' } and closes.
export async function open(url: string, method: string, ...args: unknown[]): Promise<MessagePort> {
  const target = await frame(url);
  const channel = new MessageChannel();
  target.postMessage({ kind: OPEN, method, args }, new URL(url).origin, [channel.port2]);
  return channel.port1;
}

// In a frame page: answer calls from the origins `allowed` names (each
// handler is given the caller's origin first), and tell the parent it may
// call. `channels`' handlers are given the caller's port next.
export function serve(
  allowed: (origin: string) => boolean,
  handlers: Record<string, Handler>,
  channels: Record<string, ChannelHandler> = {},
) {
  window.addEventListener('message', (event) => {
    const port = event.ports[0];
    if (event.data?.kind === OPEN && port) {
      const handler = channels[event.data.method];
      if (!allowed(event.origin) || !handler) {
        port.postMessage({ kind: 'refused' });
        port.close();
      } else handler(event.origin, port, ...(event.data.args as never[]));
      return;
    }
    if (event.data?.kind !== CALL || !port) return;
    const handler = handlers[event.data.method];
    if (!allowed(event.origin) || !handler) {
      port.postMessage({ ok: false, error: 'not allowed' });
      return;
    }
    Promise.resolve()
      .then(() => handler(event.origin, ...(event.data.args as never[])))
      .then(
        (value) => port.postMessage({ ok: true, value }),
        (error: Error) => port.postMessage({ ok: false, error: error.message }),
      );
  });
  // The message says nothing but that this page loaded.
  window.parent.postMessage({ kind: READY }, '*');
}
