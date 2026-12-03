// Latency measurements, shared by the bridge and the tablet: recent samples in ms, and the time from a fader move until
// Live reports the new value (an "echo"). Shown in Settings > Latency.
import type { LatencyStats } from './protocol.ts';

const KEEP = 60;          // most recent samples per measurement
const ECHO_MAX_MS = 400;  // a move Live never answered (the value did not change) is not a sample

export class Samples {
  private xs: number[] = [];

  add(ms: number): void {
    this.xs.push(ms);
    if (this.xs.length > KEEP) this.xs.shift();
  }

  stats(): LatencyStats | null {
    if (!this.xs.length) return null;
    const s = [...this.xs].sort((a, b) => a - b);
    const at = (q: number) => s[Math.min(s.length - 1, Math.floor(q * s.length))];
    return { med: Math.round(at(0.5) * 10) / 10, p95: Math.round(at(0.95) * 10) / 10, n: s.length };
  }
}

/** Times fader moves until Live reports the parameter's new value. */
export class EchoTimer {
  readonly samples = new Samples();
  private sent = new Map<string, number>(); // parameter id -> first move not answered yet

  moved(id: string, now: number): void {
    if (!this.sent.has(id)) this.sent.set(id, now);
  }

  answered(id: string, now: number): void {
    const t = this.sent.get(id);
    if (t === undefined) return;
    this.sent.delete(id);
    if (now - t <= ECHO_MAX_MS) this.samples.add(now - t);
  }
}
