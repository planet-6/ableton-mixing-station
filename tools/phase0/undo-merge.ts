// Repro of P1-1: quick gesture (touch, moves, release in one burst), later a mute tap, then one Undo.
// Prints whether Undo reverted only the mute (good) or the send as well (merged).
// Needs the bridge running and a set with a track named 2-MIDI; restores its send A and mute at the end.
// Usage: node --no-warnings tools/phase0/undo-merge.ts [rounds=3] [ms between gesture and mute tap=1200]
const ws = new WebSocket('ws://localhost:8810/ws');
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
let tracks: Record<string, any> = {};
const vals = new Map<string, number>();
const toasts: string[] = [];
let ready: (() => void) | null = null;
const hello = new Promise<void>(r => { ready = r; });
ws.onmessage = ev => {
  const m = JSON.parse(String(ev.data));
  if (m.t === 'hello') { tracks = m.tracks; for (const t of Object.values(tracks) as any[]) for (const p of [t.vol, t.pan, ...t.sends]) vals.set(p.id, p.v); ready?.(); }
  if (m.t === 'track') tracks[m.track.id] = m.track;
  if (m.t === 'v') vals.set(m.id, m.v);
  if (m.t === 'toast') toasts.push(m.text);
};
await hello;
const tr = (Object.values(tracks) as any[]).find(t => t.name === '2-MIDI');
const sid = tr.sends[0].id;
const s0 = vals.get(sid)!, m0 = tr.mute;
const send = (o: object) => ws.send(JSON.stringify(o));
const rounds = Number(process.argv[2] ?? 3);
let merged = 0;
for (let i = 0; i < rounds; i++) {
  const before = vals.get(sid)!;
  send({ t: 'touch', id: sid }); send({ t: 'move', id: sid, v: before + 0.08 }); send({ t: 'move', id: sid, v: before + 0.15 }); send({ t: 'release', id: sid });
  await sleep(Number(process.argv[3] ?? 1200));
  const after = vals.get(sid)!;
  send({ t: 'track', id: tr.id, prop: 'mute', v: !tracks[tr.id].mute });
  await sleep(600);
  send({ t: 'transport', action: 'undo' });
  await sleep(900);
  const now = vals.get(sid)!;
  const sendReverted = Math.abs(now - after) > 1e-4;
  if (sendReverted) merged++;
  console.log(`round ${i + 1}: send ${before.toFixed(3)} -> ${after.toFixed(3)} -> after undo ${now.toFixed(3)} ${sendReverted ? 'MERGED' : 'ok'}; mute now ${tracks[tr.id].mute}; toast "${toasts.at(-1)}"`);
}
// restore the starting values
send({ t: 'touch', id: sid }); send({ t: 'move', id: sid, v: s0 }); await sleep(30); send({ t: 'release', id: sid });
if (tracks[tr.id].mute !== m0) send({ t: 'track', id: tr.id, prop: 'mute', v: m0 });
await sleep(400);
console.log(`merged ${merged}/${rounds}; restored send ${vals.get(sid)!.toFixed(3)} (start ${s0.toFixed(3)}), mute ${tracks[tr.id].mute} (start ${m0})`);
ws.close();
process.exit(0);
