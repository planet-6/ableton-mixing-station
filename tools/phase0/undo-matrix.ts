// Repeats each undo-grouping mode several times with an unrelated undo step (pan) in between,
// so a merged step cannot be confused with the previous run.
import { LiveClient } from '../../bridge/src/live-client.ts';

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const live = new LiveClient();
await live.open();
const t = process.argv[2] ?? 't0';
const get = async (p: string) => Number((await live.request('/tm/param/get', [t, p])).args[2]);
type Mode = 'nothing' | 'gesture' | 'undo step' | 'gesture + undo step';
const modes: Mode[] = ['nothing', 'gesture', 'undo step', 'gesture + undo step'];
const spacing = Number(process.argv[3] ?? 40);
const result: Record<string, string[]> = {};
for (let round = 0; round < 3; round++) {
  for (const mode of round % 2 ? [...modes].reverse() : modes) {
    const pan0 = await get('pan');
    live.send('/tm/param/set', [t, 'pan', pan0 > 0 ? pan0 - 0.1 : pan0 + 0.1]); // separator step
    await sleep(600);
    const v0 = await get('vol');
    if (mode.includes('undo step')) live.send('/tm/song/call', ['begin_undo_step']);
    if (mode.includes('gesture')) live.send('/tm/param/begin_gesture', [t, 'vol']);
    for (let i = 1; i <= 30; i++) { live.send('/tm/param/set', [t, 'vol', v0 - i * 0.005]); await sleep(spacing); }
    if (mode.includes('gesture')) live.send('/tm/param/end_gesture', [t, 'vol']);
    if (mode.includes('undo step')) live.send('/tm/song/call', ['end_undo_step']);
    await sleep(600);
    const v1 = await get('vol');
    await live.request('/tm/song/call', ['undo']);
    await sleep(400);
    const v2 = await get('vol');
    const panAfter = await get('pan');
    const reverted = Math.round((v2 - v1) / 0.005);
    const panUndone = Math.abs(panAfter - pan0) < 1e-3;
    (result[mode] ??= []).push(`${reverted}/30${panUndone ? ' +pan' : ''}`);
    live.send('/tm/param/set', [t, 'vol', 0.83]);
    live.send('/tm/param/set', [t, 'pan', 0]);
    await sleep(600);
  }
}
console.log(`moves spaced ${spacing} ms; one undo reverted:`);
console.table(result);
live.close();
