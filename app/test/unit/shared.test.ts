import { Worker } from 'node:worker_threads';
import { afterEach, describe, expect, test } from 'vitest';
import { lockEnded, lockThread, processLock, sharedClient } from '../../src/runtime/wasi/shared';

// files.js, as far as a call goes: each request answered with its op.
const SERVER = `
const { workerData: { doorbell, channel } } = require('node:worker_threads');
const bell = new Int32Array(doorbell);
const control = new Int32Array(channel, 0, 2);
const data = new Uint8Array(channel, 8);
const view = new DataView(channel, 8);
for (;;) {
  const rung = Atomics.load(bell, 0);
  if (Atomics.load(control, 0) === 1) {
    const request = JSON.parse(Buffer.from(data.slice(4, 4 + view.getUint32(0, true))).toString());
    const header = Buffer.from(JSON.stringify({ op: request.op }));
    view.setUint32(0, header.length, true);
    data.set(header, 4);
    Atomics.store(control, 1, 4 + header.length);
    Atomics.store(control, 0, 2);
    Atomics.notify(control, 0);
  }
  Atomics.wait(bell, 0, rung, 50);
}`;

let servers: Worker[] = [];
afterEach(async () => {
  for (const server of servers) await server.terminate();
  servers = [];
});

function serve() {
  const doorbell = new SharedArrayBuffer(4);
  const channel = new SharedArrayBuffer(8 + 4096);
  servers.push(new Worker(SERVER, { eval: true, workerData: { doorbell, channel } }));
  return { doorbell, channel };
}

describe("a process's lock", () => {
  test('held by a thread that was stopped is taken back', () => {
    const { doorbell, channel } = serve();
    const lock = processLock();
    const child = lockThread(lock, 0);
    const grandchild = lockThread(lock, child);
    expect([child, grandchild]).toEqual([1, 2]);
    // The grandchild held it, its call answered, as its parent was stopped.
    Atomics.store(new Int32Array(lock), 0, grandchild + 1);
    Atomics.store(new Int32Array(channel), 0, 2);
    lockEnded(lock, child);
    const call = sharedClient(doorbell, channel, lock, 0);
    expect(call({ op: 'stat' }).answer).toEqual({ op: 'stat' });
    expect(Atomics.load(new Int32Array(lock), 0)).toBe(0);
  });

  test('held by a thread that runs is waited for', async () => {
    const { doorbell, channel } = serve();
    const lock = processLock();
    const child = lockThread(lock, 0);
    Atomics.store(new Int32Array(lock), 0, child + 1);
    const call = sharedClient(doorbell, channel, lock, 0);
    // The child lets go in a while (another thread's call meanwhile waits).
    const releaser = new Worker(
      `const { workerData } = require('node:worker_threads');
       const word = new Int32Array(workerData);
       Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
       Atomics.store(word, 0, 0);
       Atomics.notify(word, 0);`,
      { eval: true, workerData: lock },
    );
    servers.push(releaser);
    const started = performance.now();
    expect(call({ op: 'open' }).answer).toEqual({ op: 'open' });
    expect(performance.now() - started).toBeGreaterThan(50);
  });
});
