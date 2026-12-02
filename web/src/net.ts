// WebSocket link to the bridge: reconnects on its own, and a missing pong counts as a lost connection.
import type { ToBridge, ToTablet } from './protocol.ts';
import { apply, setNet } from './store.ts';

const PING_MS = 1000;
const DEAD_MS = 2500;

let ws: WebSocket | null = null;
let lastPong = 0;
let retry = 500;
let pingTimer = 0;
let lostHandlers: (() => void)[] = [];

/** Called whenever the link drops, so open touches can be ended locally. */
export const onLost = (fn: () => void): void => { lostHandlers.push(fn); };

export function send(msg: ToBridge): void {
  if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
}

function drop(): void {
  setNet('offline');
  for (const fn of lostHandlers) fn();
}

export function connect(): void {
  const url = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`;
  const sock = new WebSocket(url);
  ws = sock;
  setNet('connecting');
  sock.onopen = () => {
    retry = 500;
    lastPong = performance.now();
    setNet('online');
  };
  sock.onmessage = ev => {
    let msg: ToTablet;
    try { msg = JSON.parse(String(ev.data)) as ToTablet; } catch { return; }
    if (msg.t === 'pong') lastPong = performance.now();
    apply(msg);
  };
  sock.onclose = () => {
    if (ws !== sock) return;
    ws = null;
    drop();
    setTimeout(connect, retry);
    retry = Math.min(3000, retry * 1.6);
  };
  sock.onerror = () => sock.close();
}

export function startHeartbeat(): void {
  clearInterval(pingTimer);
  pingTimer = window.setInterval(() => {
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    send({ t: 'ping', ts: Date.now() });
    if (performance.now() - lastPong > DEAD_MS) {
      const dead = ws;
      ws = null;
      dead.close();
      drop();
      setTimeout(connect, 300);
    }
  }, PING_MS);
}
