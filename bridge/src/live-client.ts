// UDP client for the Mixing Station Remote Script running inside Live.
import dgram from 'node:dgram';
import { decode, encodeDatagrams, PartJoiner } from './osc.ts';
import type { OscArg, OscMessage } from './osc.ts';

export const LIVE_PORT = 11030;
export const REPLY_PORT = 11031;
/** Anything still longer is not sent (a long text is already split into parts, see osc.ts). */
const MAX_DATAGRAM = 9000;
const RECV_BUFFER = 4 << 20; // a full sync of a large set arrives as one burst of datagrams

type Waiter = { resolve: (m: OscMessage) => void; reject: (e: Error) => void; timer: NodeJS.Timeout };

export class LiveClient {
  private sock = dgram.createSocket('udp4');
  private waiters = new Map<string, Waiter[]>();
  private listeners = new Map<string, Set<(m: OscMessage) => void>>();
  private parts = new PartJoiner();
  onError: (address: string, message: string) => void = (a, m) => console.error(`[live error] ${a}: ${m}`);

  async open(): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      this.sock.once('error', reject);
      this.sock.bind(REPLY_PORT, '127.0.0.1', () => { this.sock.off('error', reject); resolve(); });
    });
    try { this.sock.setRecvBufferSize(RECV_BUFFER); } catch { /* the system default still works for small sets */ }
    // a failed send must never stop the bridge (an unhandled 'error' event would)
    this.sock.on('error', err => console.warn('[live] udp', err.message));
    this.sock.on('message', buf => {
      try { for (const m of decode(buf)) this.dispatch(m); } catch (err) { console.warn('[live] bad datagram', err); }
    });
  }

  close(): void {
    for (const list of this.waiters.values()) for (const w of list) { clearTimeout(w.timer); w.reject(new Error('closed')); }
    this.waiters.clear();
    this.sock.close();
  }

  private dispatch(part: OscMessage): void {
    const m = this.parts.accept(part);
    if (!m) return;
    if (m.address === '/tm/error' || m.address === '/live/error') {
      const [addr, msg] = m.args.length > 1 ? m.args : ['', m.args[0]];
      this.onError(String(addr), String(msg));
      // a failed request never gets its reply; fail it now instead of waiting for the timeout
      const list = this.waiters.get(String(addr));
      const w = list?.shift();
      if (w) { clearTimeout(w.timer); w.reject(new Error(String(msg))); }
      return;
    }
    const list = this.waiters.get(m.address);
    const w = list?.shift();
    if (w) { clearTimeout(w.timer); w.resolve(m); }
    this.listeners.get(m.address)?.forEach(fn => fn(m));
  }

  send(address: string, args: OscArg[] = []): void {
    for (const buf of encodeDatagrams(address, args)) {
      if (buf.length > MAX_DATAGRAM) { console.warn(`[live] ${address} is ${buf.length} bytes, too long for one datagram; not sent`); return; }
      this.sock.send(buf, LIVE_PORT, '127.0.0.1', err => { if (err) console.warn(`[live] ${address}: ${err.message}`); });
    }
  }

  request(address: string, args: OscArg[] = [], timeoutMs = 2000): Promise<OscMessage> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const list = this.waiters.get(address);
        if (list) { const i = list.indexOf(w); if (i >= 0) list.splice(i, 1); }
        reject(new Error(`timeout waiting for ${address}`));
      }, timeoutMs);
      const w: Waiter = { resolve, reject, timer };
      if (!this.waiters.has(address)) this.waiters.set(address, []);
      this.waiters.get(address)!.push(w);
      this.send(address, args);
    });
  }

  on(address: string, fn: (m: OscMessage) => void): () => void {
    if (!this.listeners.has(address)) this.listeners.set(address, new Set());
    this.listeners.get(address)!.add(fn);
    return () => this.listeners.get(address)?.delete(fn);
  }
}
