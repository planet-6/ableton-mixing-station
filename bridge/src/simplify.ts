// "Simplify" from the tablet: Live offers Simplify Envelope only in the context menu of a time selection in an
// automation lane, and the Live API cannot reach it. So the bridge does what the hand would do on the Mac: bring Live
// to the front, right-click where the mouse is (over the selection the user just made), type the item's name in the
// menu and press Return. Needs Accessibility permission for the process running the bridge (Terminal or node).
import { execFile } from 'node:child_process';

const SCRIPT = String.raw`
ObjC.import('AppKit');
ObjC.import('CoreGraphics');
const se = Application('System Events');
const live = se.processes.whose({ name: 'Live' });
if (!live.length) throw new Error('NO_LIVE');
live[0].frontmost = true;
delay(0.25);
const loc = $.NSEvent.mouseLocation;
const h = $.NSScreen.screens.objectAtIndex(0).frame.size.height;
const pt = $.CGPointMake(loc.x, h - loc.y);
for (const type of [$.kCGEventRightMouseDown, $.kCGEventRightMouseUp]) {
  $.CGEventPost($.kCGHIDEventTap, $.CGEventCreateMouseEvent($(), type, pt, $.kCGMouseButtonRight));
  delay(0.05);
}
delay(0.35);
// Click the item by its name when macOS exposes the open menu; typing the whole name makes Live jump letter by letter
// (to Snap to Grid). The fallback types "s" once: Simplify Envelope is the first item starting with S in that menu.
let picked = 'typed';
try {
  for (const m of live[0].menus()) {
    const items = m.menuItems.whose({ name: 'Simplify Envelope' })();
    if (items.length) { items[0].click(); picked = 'clicked'; break; }
  }
} catch (e) { /* menu not exposed: fall back to the keyboard */ }
if (picked === 'typed') {
  se.keystroke('s');
  delay(0.12);
  se.keyCode(36);
}
picked;
`;

export function simplifyEnvelope(): Promise<string> {
  return new Promise(resolve => {
    execFile('osascript', ['-l', 'JavaScript', '-e', SCRIPT], { timeout: 5000 }, (err, out, stderr) => {
      if (!err) {
        console.log(`[simplify] ${out.trim()}`); // "clicked" (found by name) or "typed" (keyboard fallback)
        resolve('Simplify Envelope sent to Live. If nothing changed, select part of an automation lane in Live and keep the mouse over it.');
        return;
      }
      const text = `${stderr} ${err.message}`;
      if (/NO_LIVE/.test(text)) resolve('Live is not running on the computer.');
      else if (/assistive|not allowed|1002|-1719|-25211/i.test(text)) {
        resolve('The Mac blocked it. Allow Terminal (or node) in System Settings > Privacy & Security > Accessibility, then try again.');
      } else resolve('Simplify did not run on the computer.');
      console.warn('[simplify]', text.trim());
    });
  });
}
