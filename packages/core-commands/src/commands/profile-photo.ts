// SPDX-License-Identifier: AGPL-3.0-only
//
// A profile photo is the page's own canvas thumbnail: a 112 pixel square
// baseline JPEG in a data URL. The server checks every header a decoder reads
// (tables, frame, the one scan) and keeps only what draws: Exif (so any
// location), Photoshop and other application blocks and comments, which
// WebKit's canvas writes, are dropped; JFIF and ICC are kept. Bytes after the
// image or an unknown segment refuse it. The entropy-coded data is checked
// only for its escapes and ending, not decoded: a photo that still fails to
// draw is hidden wherever it shows, so the uploader's initials show instead.

const JPEG = 'data:image/jpeg;base64,';

/** What the headers before the scan defined. */
interface Defined {
  readonly quant: Set<number>;
  readonly dc: Set<number>;
  readonly ac: Set<number>;
  /** The frame's component ids, each to its quantisation table. */
  frame?: Map<number, number>;
}

/** Each table in a segment body, walked to its exact end: at least one, no bytes over. */
function tables(body: Buffer, size: (at: number) => number | false): boolean {
  let at = 0;
  while (at < body.length) {
    const next = size(at);
    if (next === false || next <= at) return false;
    at = next;
  }
  return body.length > 0 && at === body.length;
}

// Quantisation: precision 0 or 1 (64 or 128 bytes), table 0 to 3.
const quantised = (body: Buffer, defined: Defined): boolean =>
  tables(body, (at) => {
    const [precision, table] = [(body[at] ?? 0) >> 4, (body[at] ?? 0) & 15];
    defined.quant.add(table);
    return precision <= 1 && table <= 3 && at + 1 + (precision === 1 ? 128 : 64);
  });

/** Canonical codes fit their lengths, the all-ones code of each length left unused. */
function codesFit(counts: Buffer): boolean {
  let code = 0;
  for (let bits = 1; bits <= 16; bits++) {
    code += counts[bits - 1] ?? 0;
    if (code >= 2 ** bits) return false;
    code *= 2;
  }
  return true;
}

// Huffman: class 0 (DC) or 1 (AC), table 0 to 3, 16 counts then 1 to 256
// symbols; a DC symbol is a size category, 15 at most.
const huffman = (body: Buffer, defined: Defined): boolean =>
  tables(body, (at) => {
    const [kind, table] = [(body[at] ?? 0) >> 4, (body[at] ?? 0) & 15];
    const counts = body.subarray(at + 1, at + 17);
    const symbols = counts.length === 16 ? counts.reduce((sum, n) => sum + n, 0) : 0;
    const values = body.subarray(at + 17, at + 17 + symbols);
    (kind === 0 ? defined.dc : defined.ac).add(table);
    return (
      kind <= 1 &&
      table <= 3 &&
      symbols > 0 &&
      symbols <= 256 &&
      codesFit(counts) &&
      (kind === 1 || values.every((value) => value <= 15)) &&
      at + 17 + symbols
    );
  });

// Baseline frame: 8-bit, 112 by 112, one or three distinct components, each
// sampled 1 to 4 each way and naming quantisation table 0 to 3; three
// components share one scan, so their blocks per unit total 10 at most.
function frame(body: Buffer, defined: Defined): boolean {
  const count = body[5] ?? 0;
  if (defined.frame || body.length !== 6 + 3 * count || (count !== 1 && count !== 3)) return false;
  if (body[0] !== 8 || body.readUInt16BE(1) !== 112 || body.readUInt16BE(3) !== 112) return false;
  const components = new Map<number, number>();
  const factors: [number, number][] = [];
  let blocks = 0;
  for (let at = 6; at < body.length; at += 3) {
    const [id, sampling, table] = [body[at] ?? 0, body[at + 1] ?? 0, body[at + 2] ?? 0];
    const [across, down] = [sampling >> 4, sampling & 15];
    if (components.has(id) || across < 1 || across > 4 || down < 1 || down > 4 || table > 3)
      return false;
    components.set(id, table);
    factors.push([across, down]);
    blocks += across * down;
  }
  defined.frame = components;
  // Every component's factors divide the largest: decoders draw no fractional sampling.
  const [wide, tall] = [
    Math.max(...factors.map(([h]) => h)),
    Math.max(...factors.map(([, v]) => v)),
  ];
  const whole = factors.every(([h, v]) => wide % h === 0 && tall % v === 0);
  return whole && (count === 1 || blocks <= 10);
}

// The one scan: every frame component once, with defined tables, and the
// baseline's whole spectrum (0 to 63, no approximation).
function scan(body: Buffer, defined: Defined): boolean {
  const { frame: components } = defined;
  const count = body[0] ?? 0;
  if (!components || count !== components.size || body.length !== 4 + 2 * count) return false;
  if ([...components.values()].some((table) => !defined.quant.has(table))) return false;
  const named = new Set<number>();
  for (let at = 1; at < 1 + 2 * count; at += 2) {
    const [id, ids] = [body[at] ?? 0, body[at + 1] ?? 0];
    if (!components.has(id) || named.has(id)) return false;
    if (!defined.dc.has(ids >> 4) || !defined.ac.has(ids & 15)) return false;
    named.add(id);
  }
  const end = 1 + 2 * count;
  return body[end] === 0 && body[end + 1] === 63 && body[end + 2] === 0;
}

// Entropy-coded data ends with EOI; inside it 0xff is escaped as 0xff00 or is a restart marker.
function entropy(image: Buffer, from: number): boolean {
  for (let i = from; i < image.length - 2; i++) {
    if (image[i] === 0xff && image[++i] !== 0 && ((image[i] ?? 0) & 0xf8) !== 0xd0) return false;
  }
  return image.length - from > 2 && image.readUInt16BE(image.length - 2) === 0xffd9;
}

const DROPPED = (marker: number): boolean =>
  marker === 0xffe1 || (marker >= 0xffe3 && marker <= 0xffef) || marker === 0xfffe;

/** A segment kept as sent once its body has the shape its marker needs. */
function shaped(marker: number, body: Buffer, defined: Defined): boolean {
  if (marker === 0xffc0) return frame(body, defined);
  if (marker === 0xffdb) return quantised(body, defined);
  if (marker === 0xffc4) return huffman(body, defined);
  if (marker === 0xffdd) return body.length === 2;
  return marker === 0xffe0 || marker === 0xffe2;
}

/** The stored photo, or false when the value is not such a thumbnail. */
export function thumbnail(value: unknown): string | false {
  if (typeof value !== 'string' || value.length > 32768 || !value.startsWith(JPEG)) return false;
  const encoded = value.slice(JPEG.length);
  const image = Buffer.from(encoded, 'base64');
  if (image.length < 4 || image.toString('base64') !== encoded || image.readUInt16BE() !== 0xffd8)
    return false;
  const kept: Buffer[] = [image.subarray(0, 2)];
  const defined: Defined = { quant: new Set(), dc: new Set(), ac: new Set() };
  for (let at = 2; at + 4 <= image.length;) {
    const marker = image.readUInt16BE(at);
    const next = at + 2 + image.readUInt16BE(at + 2);
    if (next < at + 4 || next > image.length) return false;
    const body = image.subarray(at + 4, next);
    if (marker === 0xffda) {
      if (!scan(body, defined) || !entropy(image, next)) return false;
      return JPEG + Buffer.concat([...kept, image.subarray(at)]).toString('base64');
    }
    if (shaped(marker, body, defined)) kept.push(image.subarray(at, next));
    else if (!DROPPED(marker)) return false;
    at = next;
  }
  return false;
}
