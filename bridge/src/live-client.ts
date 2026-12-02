// UDP client for the DevicePages Remote Script running inside Live.
import dgram from 'node:dgram';
import { encode, decode } from './osc.ts';
import type { OscArg, OscMessage } from './osc.ts';

export const LIVE_PORT = 11030;
export const REPLY_PORT = 11031;

type Waiter = { resolve: (m: OscMessage) => void; reject: (e: Error) => void; timer: NodeJS.Timeout };

export class LiveClient {
  private sock = dgram.createSocket('udp4');
  private waiters = new Map<string, Waiter[]>();
  private listeners = new Map<string, Set<(m: OscMessage) => void>>();
  onError: (address: string, message: string) => void = (a, m) => console.error(`[live error] ${a}: ${m}`);

  async open(): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      this.sock.once('error', reject);
      this.sock.bind(REPLY_PORT, '127.0.0.1', () => { this.sock.off('error', reject); resolve(); });
    });
    this.sock.on('message', buf => {
      for (const m of decode(buf)) this.dispatch(m);
    });
  }

  close(): void {
    for (const list of this.waiters.values()) for (const w of list) { clearTimeout(w.timer); w.reject(new Error('closed')); }
    this.waiters.clear();
    this.sock.close();
  }

  private dispatch(m: OscMessage): void {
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
    this.sock.send(encode(address, args), LIVE_PORT, '127.0.0.1');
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
