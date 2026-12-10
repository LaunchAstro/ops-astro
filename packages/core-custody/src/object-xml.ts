// SPDX-License-Identifier: AGPL-3.0-only
//
// The media store's control answers, read by a closed schema (custody's
// process loads it, so it imports nothing). S3 answers its multipart and
// bucket calls in a small XML dialect; this reads only that dialect, and only
// the shape each call's schema names, refusing everything else whole.
//
// The bytes are decoded as strict UTF-8. An optional declaration may come
// first (`version="1.0"`, `encoding="UTF-8"` or none), then exactly one root
// element and nothing after it but white space. Markup is lexed before any
// reference is read: start, end and empty-element tags, and text. A name is
// letters and digits with no prefix. The one attribute admitted is the S3
// namespace on the root. Text decodes the five named references and
// character references to a valid XML character, and nothing else: a DTD,
// CDATA, a comment, any other processing instruction, an unknown reference or
// a character XML does not allow refuses the answer. Depth, size and the count
// of each repeated element are bounded, a scalar may not repeat, and text
// beside child elements is refused. An `Error` root matches no success schema.

/** The S3 namespace, the only attribute a root may carry. */
const NAMESPACE = 'http://s3.amazonaws.com/doc/2006-03-01/';
const MOST_DEPTH = 4;
const MOST_ELEMENTS = 8_192;

/** XML's own white space: four characters, never JavaScript's wider set. */
const SPACE = /^[ \t\r\n]*/u;
const BLANK = /^[ \t\r\n]*$/u;
/** Lower-case `xml`, as XML reserves it; only the encoding's name may vary in case. */
const DECLARATION =
  /^<\?xml[ \t\r\n]+version[ \t\r\n]*=[ \t\r\n]*(["'])1\.0\1(?:[ \t\r\n]+encoding[ \t\r\n]*=[ \t\r\n]*(["'])[Uu][Tt][Ff]-8\2)?[ \t\r\n]*\?>/u;
const START =
  /^<([A-Za-z][A-Za-z0-9]{0,63})((?:[ \t\r\n]+[A-Za-z][A-Za-z0-9]{0,63}[ \t\r\n]*=[ \t\r\n]*(?:"[^"<&]*"|'[^'<&]*'))*)[ \t\r\n]*(\/?)>/u;
const ATTRIBUTE = /([A-Za-z][A-Za-z0-9]{0,63})[ \t\r\n]*=[ \t\r\n]*(?:"([^"<&]*)"|'([^'<&]*)')/gu;
const END = /^<\/([A-Za-z][A-Za-z0-9]{0,63})[ \t\r\n]*>/u;
/** Characters XML 1.0 forbids anywhere in a document. */
const FORBIDDEN = /[^\t\n\r\u{20}-\u{D7FF}\u{E000}-\u{FFFD}\u{10000}-\u{10FFFF}]/u;
/** A reference: leading zeros are allowed, as XML allows them, before at most seven digits. */
const REFERENCE = /&(?:(lt|gt|amp|quot|apos)|#0*([0-9]{1,7})|#x0*([0-9A-Fa-f]{1,6}));/gu;
const NAMED: Readonly<Record<string, string>> = {
  lt: '<',
  gt: '>',
  amp: '&',
  quot: '"',
  apos: "'",
};

/**
 * One element as read: its name, its decoded text, and its child elements in
 * order. `blank` is whether its text as written was only XML white space, as
 * an element holding fields must be (a reference is text, never white space).
 */
export interface XmlElement {
  readonly name: string;
  readonly text: string;
  readonly blank: boolean;
  readonly children: readonly XmlElement[];
}

const allowedCode = (code: number): boolean =>
  code === 0x9 ||
  code === 0xa ||
  code === 0xd ||
  (code >= 0x20 && code <= 0xd7ff) ||
  (code >= 0xe000 && code <= 0xfffd) ||
  (code >= 0x1_00_00 && code <= 0x10_ff_ff);

/** Text with its references decoded, or undefined when any `&` is not one this reader takes. */
function decoded(raw: string): string | undefined {
  let bad = false;
  const text = raw.replaceAll(REFERENCE, (_whole, name?: string, dec?: string, hexa?: string) => {
    if (name !== undefined) return NAMED[name] ?? '';
    const code = dec === undefined ? Number.parseInt(hexa ?? '', 16) : Number(dec);
    if (!allowedCode(code)) {
      bad = true;
      return '';
    }
    return String.fromCodePoint(code);
  });
  return bad || raw.replaceAll(REFERENCE, '').includes('&') ? undefined : text;
}

/** The root's attributes, admitted only as the one namespace declaration. */
function attributesAllowed(raw: string, root: boolean): boolean {
  const found = [...raw.matchAll(ATTRIBUTE)];
  if (found.length === 0) return true;
  return (
    root &&
    found.length === 1 &&
    found[0]?.[1] === 'xmlns' &&
    (found[0][2] ?? found[0][3]) === NAMESPACE
  );
}

interface Open {
  readonly name: string;
  text: string;
  blank: boolean;
  readonly children: XmlElement[];
}

/** The document as text: within its limit, strict UTF-8, no character XML forbids, line ends made `\n` as XML makes them. */
function sourceOf(bytes: Uint8Array, mostBytes: number): string | undefined {
  if (bytes.byteLength > mostBytes) return undefined;
  try {
    const source = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    return FORBIDDEN.test(source) ? undefined : source.replaceAll(/\r\n?/gu, '\n');
  } catch {
    return undefined;
  }
}

/** Puts a finished element in its parent; with no parent, it is the root and is returned. */
function placed(stack: readonly Open[], element: XmlElement): XmlElement | undefined {
  const parent = stack.at(-1);
  if (parent === undefined) return element;
  parent.children.push(element);
  return undefined;
}

/** The document's one root element, or undefined when anything in it is outside this dialect. */
export function readXml(bytes: Uint8Array, mostBytes: number): XmlElement | undefined {
  const source = sourceOf(bytes, mostBytes);
  if (source === undefined) return undefined;
  const declared = DECLARATION.exec(source);
  const body = declared === null ? source : source.slice(declared[0].length);
  let rest = body.slice(SPACE.exec(body)?.[0].length ?? 0);
  const stack: Open[] = [];
  let root: XmlElement | undefined;
  let count = 0;
  while (rest !== '') {
    if (root !== undefined) return BLANK.test(rest) ? root : undefined;
    const at = rest.indexOf('<');
    if (at !== 0) {
      const open = stack.at(-1);
      const raw = at === -1 ? rest : rest.slice(0, at);
      // A literal `]]>` is never character data.
      const text = open === undefined || raw.includes(']]>') ? undefined : decoded(raw);
      if (open === undefined || text === undefined) return undefined;
      open.text += text;
      open.blank &&= BLANK.test(raw);
      rest = at === -1 ? '' : rest.slice(at);
      continue;
    }
    const end = END.exec(rest);
    if (end !== null) {
      const open = stack.pop();
      if (open === undefined || open.name !== end[1]) return undefined;
      const closed = closedElement(open);
      if (closed === undefined) return undefined;
      root = placed(stack, closed);
      rest = rest.slice(end[0].length);
      continue;
    }
    const start = START.exec(rest);
    count += 1;
    if (start === null || count > MOST_ELEMENTS || stack.length >= MOST_DEPTH) return undefined;
    if (!attributesAllowed(start[2] ?? '', stack.length === 0)) return undefined;
    const opened: Open = { name: start[1] ?? '', text: '', blank: true, children: [] };
    rest = rest.slice(start[0].length);
    if (start[3] === '/') root = placed(stack, { ...opened, children: [] });
    else stack.push(opened);
  }
  return stack.length === 0 ? root : undefined;
}

/** An element whose text is only XML white space beside its children, which is then dropped. */
function closedElement(open: Open): XmlElement | undefined {
  const { name, text, blank, children } = open;
  if (children.length === 0) return { name, text, blank, children: [] };
  return blank ? { name, text: '', blank, children } : undefined;
}

/** A leaf's text by its pattern, or a nested element by its own schema. */
export type Field =
  | { readonly text: RegExp; readonly required?: true; readonly most?: number }
  | { readonly node: Schema; readonly required?: true; readonly most?: number };

/** The children an element may hold: each by name, every other name refused. */
export type Schema = Readonly<Record<string, Field>>;

/** A read element: each child once (or a list where its field repeats), leaves as text. */
export interface Shaped {
  readonly [name: string]: string | Shaped | readonly (string | Shaped)[];
}

/** An element read by its schema, or undefined when a child is unknown, missing, repeated or malformed. */
export function shapedBy(element: XmlElement, schema: Schema): Shaped | undefined {
  if (!element.blank) return undefined;
  const out: Record<string, string | Shaped | (string | Shaped)[]> = Object.create(null) as Record<
    string,
    string | Shaped | (string | Shaped)[]
  >;
  for (const child of element.children) {
    if (!Object.hasOwn(schema, child.name)) return undefined;
    const field = schema[child.name] as Field;
    const value = 'text' in field ? leafOf(child, field.text) : shapedBy(child, field.node);
    if (value === undefined) return undefined;
    const most = field.most ?? 1;
    const held = out[child.name];
    if (most === 1) {
      if (held !== undefined) return undefined;
      out[child.name] = value;
    } else {
      const list = (held ?? []) as (string | Shaped)[];
      if (list.length >= most) return undefined;
      list.push(value);
      out[child.name] = list;
    }
  }
  for (const [name, field] of Object.entries(schema)) {
    if (field.required === true && out[name] === undefined) return undefined;
  }
  return out;
}

const leafOf = (element: XmlElement, pattern: RegExp): string | undefined =>
  element.children.length === 0 && pattern.test(element.text) ? element.text : undefined;

/** A root of this name read by its schema; any other root, `Error` included, is undefined. */
export function rootShaped(
  bytes: Uint8Array,
  mostBytes: number,
  name: string,
  schema: Schema,
): Shaped | undefined {
  const root = readXml(bytes, mostBytes);
  return root?.name === name ? shapedBy(root, schema) : undefined;
}

/** An S3 error document's code, or undefined when the answer is not one. */
export function errorCode(bytes: Uint8Array, mostBytes: number): string | undefined {
  const root = readXml(bytes, mostBytes);
  if (root?.name !== 'Error' || !root.blank) return undefined;
  const codes = root.children.filter((child) => child.name === 'Code');
  const leaves = root.children.every((child) => child.children.length === 0);
  const code = codes[0]?.text ?? '';
  return codes.length === 1 && leaves && /^[A-Za-z]{1,64}$/u.test(code) ? code : undefined;
}
