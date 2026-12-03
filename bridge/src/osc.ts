// Minimal OSC 1.0 codec: enough for the Mixing Station Remote Script (no bundles on send).

export type OscArg = number | string | boolean | null | Uint8Array;
export type OscMessage = { address: string; args: OscArg[] };

const pad4 = (n: number): number => (n + 3) & ~3;

function encodeString(s: string): Buffer {
  const raw = Buffer.from(s, 'utf8');
  const out = Buffer.alloc(pad4(raw.length + 1));
  raw.copy(out);
  return out;
}

export function encode(address: string, args: OscArg[] = []): Buffer {
  let tags = ',';
  const parts: Buffer[] = [];
  for (const a of args) {
    if (typeof a === 'string') {
      tags += 's'; parts.push(encodeString(a));
    } else if (typeof a === 'boolean') {
      tags += a ? 'T' : 'F';
    } else if (a === null) {
      tags += 'N';
    } else if (a instanceof Uint8Array) {
      tags += 'b';
      const b = Buffer.alloc(4 + pad4(a.length));
      b.writeInt32BE(a.length, 0); Buffer.from(a).copy(b, 4);
      parts.push(b);
    } else if (Number.isInteger(a) && a >= -2147483648 && a <= 2147483647) {
      tags += 'i';
      const b = Buffer.alloc(4); b.writeInt32BE(a, 0); parts.push(b);
    } else {
      tags += 'f';
      const b = Buffer.alloc(4); b.writeFloatBE(a, 0); parts.push(b);
    }
  }
  return Buffer.concat([encodeString(address), encodeString(tags), ...parts]);
}

function readString(buf: Buffer, offset: number): [string, number] {
  let end = offset;
  while (end < buf.length && buf[end] !== 0) end++;
  return [buf.toString('utf8', offset, end), pad4(end + 1)];
}

export function decode(buf: Buffer): OscMessage[] {
  if (buf.toString('utf8', 0, 8) === '#bundle\0') {
    const out: OscMessage[] = [];
    let o = 16; // "#bundle\0" + 8-byte timetag
    while (o + 4 <= buf.length) {
      const size = buf.readInt32BE(o);
      out.push(...decode(buf.subarray(o + 4, o + 4 + size)));
      o += 4 + size;
    }
    return out;
  }
  let [address, o] = readString(buf, 0);
  if (o >= buf.length) return [{ address, args: [] }];
  let tags: string;
  [tags, o] = readString(buf, o);
  const args: OscArg[] = [];
  for (const t of tags.slice(1)) {
    switch (t) {
      case 'i': args.push(buf.readInt32BE(o)); o += 4; break;
      case 'f': args.push(buf.readFloatBE(o)); o += 4; break;
      case 'd': args.push(buf.readDoubleBE(o)); o += 8; break;
      case 'h': args.push(Number(buf.readBigInt64BE(o))); o += 8; break;
      case 's': { const [s, n] = readString(buf, o); args.push(s); o = n; break; }
      case 'b': { const len = buf.readInt32BE(o); args.push(buf.subarray(o + 4, o + 4 + len)); o += 4 + pad4(len); break; }
      case 'T': args.push(true); break;
      case 'F': args.push(false); break;
      case 'N': args.push(null); break;
      case 'I': args.push(Infinity); break;
      default: throw new Error(`Unsupported OSC type tag: ${t}`);
    }
  }
  return [{ address, args }];
}

// ------------------------------------------------------------------ long texts
// macOS refuses UDP datagrams over net.inet.udp.maxdgram (9216 bytes). A message whose only argument is a text longer
// than PART_BYTES travels as PART_ADDRESS messages (address, id, part, parts, text) in both directions; the receiver
// joins them and handles the result as one message to that address. The Remote Script's osc_server.py does the same.
export const PART_ADDRESS = '/tm/part';
const PART_BYTES = 8000;
const PARTS_MAX = 256;
let partIds = 0;

/** Pieces of at most maxBytes in UTF-8, never splitting a character. */
function splitText(text: string, maxBytes: number): string[] {
  const pieces: string[] = [];
  let cur = '', size = 0;
  for (const c of text) {
    const n = Buffer.byteLength(c);
    if (size + n > maxBytes) { pieces.push(cur); cur = ''; size = 0; }
    cur += c; size += n;
  }
  pieces.push(cur);
  return pieces;
}

/** The datagrams for one message: itself, or its parts when its one text argument is too long for a datagram. */
export function encodeDatagrams(address: string, args: OscArg[] = []): Buffer[] {
  const [text] = args;
  if (args.length !== 1 || typeof text !== 'string' || Buffer.byteLength(text) <= PART_BYTES) return [encode(address, args)];
  const pieces = splitText(text, PART_BYTES);
  const id = partIds = (partIds + 1) % 1_000_000;
  return pieces.map((p, i) => encode(PART_ADDRESS, [address, id, i, pieces.length, p]));
}

/** Rejoins parts: accept() returns a message ready to handle, or null while parts are still missing. One long
 *  message is joined at a time; parts of a newer one drop an unfinished older one. */
export class PartJoiner {
  private joining: { id: number; address: string; got: (string | undefined)[] } | null = null;

  accept(m: OscMessage): OscMessage | null {
    if (m.address !== PART_ADDRESS) return m;
    const [address, id, i, n, text] = [String(m.args[0]), Number(m.args[1]), Number(m.args[2]), Number(m.args[3]), String(m.args[4] ?? '')];
    if (!(Number.isInteger(n) && Number.isInteger(i) && n > 0 && n <= PARTS_MAX && i >= 0 && i < n)) return null;
    if (!this.joining || this.joining.id !== id || this.joining.got.length !== n) this.joining = { id, address, got: new Array(n).fill(undefined) };
    const got = this.joining.got;
    got[i] = text;
    if (got.some(x => x === undefined)) return null;
    this.joining = null;
    return { address, args: [got.join('')] };
  }
}
