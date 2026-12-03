// WebSocket link to the bridge: reconnects on its own, and a missing pong counts as a lost connection.
import type { LatencyStats, ToBridge, ToTablet } from './protocol.ts';
import { apply, setNet } from './store.ts';
import { EchoTimer, Samples } from './latency.ts';

const PING_MS = 1000;
const PING_FAST_MS = 250; // while Settings shows the latency
const DEAD_MS = 2500;

let ws: WebSocket | null = null;
let lastPong = 0;
let retry = 500;
let pingTimer = 0;
let pingMs = PING_MS;

/** Settings > Latency: this screen's round trip to the bridge, a move until Live's value arrives here, and the
 *  bridge's own measurements (to Live and back, a move until Live answers), as the last pong brought them. */
export const latency = {
  ws: new Samples(),
  echo: new EchoTimer(),
  live: null as LatencyStats | null,
  liveEcho: null as LatencyStats | null,
};
let lostHandlers: (() => void)[] = [];

/** Called whenever the link drops, so open touches can be ended locally. */
export const onLost = (fn: () => void): void => { lostHandlers.push(fn); };

export function send(msg: ToBridge): void {
  if (!ws || ws.readyState !== WebSocket.OPEN) return;
  if (msg.t === 'move') latency.echo.moved(msg.id, performance.now());
  ws.send(JSON.stringify(msg));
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
    if (msg.t === 'pong') {
      lastPong = performance.now();
      latency.ws.add(lastPong - msg.ts);
      latency.live = msg.live ?? null;
      latency.liveEcho = msg.echo ?? null;
    } else if (msg.t === 'v') latency.echo.answered(msg.id, performance.now());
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

/** Pings four times a second while the latency is on screen, once a second otherwise. */
export function setPingFast(fast: boolean): void {
  const ms = fast ? PING_FAST_MS : PING_MS;
  if (ms !== pingMs) { pingMs = ms; startHeartbeat(); }
}

export function startHeartbeat(): void {
  clearInterval(pingTimer);
  pingTimer = window.setInterval(() => {
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    send({ t: 'ping', ts: performance.now() });
    if (performance.now() - lastPong > DEAD_MS) {
      const dead = ws;
      ws = null;
      dead.close();
      drop();
      setTimeout(connect, 300);
    }
  }, pingMs);
}
