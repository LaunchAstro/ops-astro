// SPDX-License-Identifier: AGPL-3.0-only
//
// The media store's XML, read by custody's closed reader: an S3 document in
// the small dialect S3 answers with is read to its fields, and everything
// outside that dialect or outside the call's schema is refused whole, never
// read in part. Each refused case is the same well-formed answer changed in
// one way, so the change alone is what refuses it.

import { expect, it } from 'vitest';
import {
  abortDays,
  abortedUpload,
  MOST_CONTROL_BYTES,
  openedUpload,
  type StoreAnswer,
} from '../../packages/core-custody/src/object-answers.ts';
import { errorCode, readXml } from '../../packages/core-custody/src/object-xml.ts';

const NAMESPACE = 'http://s3.amazonaws.com/doc/2006-03-01/';
const BUCKET = 'review-media';
const KEY = 'a/b/c/d';
const FIELDS = `<Bucket>${BUCKET}</Bucket><Key>${KEY}</Key><UploadId>up_one</UploadId>`;

const initiated = (inner = FIELDS): string =>
  `<?xml version="1.0" encoding="UTF-8"?>\n<InitiateMultipartUploadResult xmlns="${NAMESPACE}">${inner}</InitiateMultipartUploadResult>`;

const answer = (body: string | Uint8Array, status = 200): StoreAnswer => ({
  status,
  contentLength: undefined,
  contentRange: undefined,
  etag: undefined,
  bytes: typeof body === 'string' ? new TextEncoder().encode(body) : body,
});

const opened = (body: string | Uint8Array): ReturnType<typeof openedUpload> =>
  openedUpload(answer(body), BUCKET, KEY);

it('an answer in the dialect is read to its fields, references decoded', () => {
  expect(opened(initiated())).toEqual({ value: 'up_one' });
  expect(opened(initiated(FIELDS.replace('up_one', 'up&#x5F;one')))).toEqual({ value: 'up_one' });
  expect(
    opened(`<InitiateMultipartUploadResult>${FIELDS}</InitiateMultipartUploadResult>`),
  ).toEqual({
    value: 'up_one',
  });
});

it.each([
  ['an unclosed document', initiated().slice(0, -10)],
  ['a DTD declaring an entity', `<!DOCTYPE x [<!ENTITY e "up">]>${initiated()}`],
  [
    'an external entity',
    initiated().replace(
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<!DOCTYPE x SYSTEM "file:///etc/passwd">',
    ),
  ],
  ['CDATA', initiated(FIELDS.replace('up_one', '<![CDATA[up]]>'))],
  ['a comment', initiated(`<!-- c -->${FIELDS}`)],
  ['a processing instruction', initiated(`<?go now?>${FIELDS}`)],
  ['an unknown entity', initiated(FIELDS.replace('up_one', 'up&nbsp;one'))],
  ['a bare ampersand', initiated(FIELDS.replace('up_one', 'up&one'))],
  ['a reference to a character XML forbids', initiated(FIELDS.replace('up_one', 'up&#0;one'))],
  ['a field repeated', initiated(`${FIELDS}<UploadId>b</UploadId>`)],
  ['a field the schema does not name', initiated(`${FIELDS}<Origin>x</Origin>`)],
  ['a required field missing', initiated(`<Bucket>${BUCKET}</Bucket><Key>${KEY}</Key>`)],
  [
    'another attribute',
    initiated().replace(`xmlns="${NAMESPACE}"`, `xmlns="${NAMESPACE}" bucket="x"`),
  ],
  ['another namespace', initiated().replace(NAMESPACE, 'http://example.com/')],
  ['an attribute on a field', initiated(FIELDS.replace('<Key>', '<Key a="b">'))],
  ['a prefixed name', initiated(FIELDS.replaceAll('UploadId>', 's3:UploadId>'))],
  ['a second root after the first', `${initiated()}<InitiateMultipartUploadResult/>`],
  ['text after the root', `${initiated()}x`],
  ['text beside fields', initiated(`x${FIELDS}`)],
  ['a field holding an element', initiated(FIELDS.replace('up_one', '<b>up</b>'))],
  ['another bucket', initiated(FIELDS.replace(BUCKET, 'other-bucket'))],
  ['another key', initiated(FIELDS.replace(`<Key>${KEY}`, '<Key>a/b/c/e'))],
  ['another root', initiated().replaceAll('InitiateMultipartUploadResult', 'ListPartsResult')],
  ['an error document', `<Error><Code>InternalError</Code><Message>m</Message></Error>`],
])('an answer with %s is malformed', (_name, body) => {
  expect(opened(body)).toBe('malformed');
});

it('bytes that are not UTF-8, a character XML forbids and an answer past its limit are malformed', () => {
  const [before = '', after = ''] = initiated().split('up_one');
  const notUtf8 = Buffer.concat([
    Buffer.from(`${before}up_`),
    Buffer.from([0xff, 0xfe]),
    Buffer.from(after),
  ]);
  expect(opened(new Uint8Array(notUtf8))).toBe('malformed');
  expect(opened(initiated(FIELDS.replace('up_one', 'up\u0001one')))).toBe('malformed');
  const padded = initiated(FIELDS).replace('?>\n', `?>${' '.repeat(MOST_CONTROL_BYTES)}`);
  expect(opened(padded)).toBe('malformed');
});

const textOf = (bytes: Uint8Array): string | undefined => readXml(bytes, 1_024)?.text;
const encoded = (text: string): Uint8Array => new TextEncoder().encode(text);

it('the reader decodes only the five named references and valid character references in any text', () => {
  expect(textOf(encoded('<a>&lt;&gt;&amp;&quot;&apos;&#65;&#x42;</a>'))).toBe(`<>&"'AB`);
  for (const text of ['x&nbsp;y', 'x&y', 'x&amp', 'x&#0;y', 'x&#xD800;y', 'x\u0001y', 'x\uFFFEy']) {
    expect(textOf(encoded(`<a>${text}</a>`))).toBeUndefined();
  }
  const notUtf8 = Buffer.concat([
    Buffer.from('<a>x'),
    Buffer.from([0xff, 0xfe]),
    Buffer.from('y</a>'),
  ]);
  expect(textOf(new Uint8Array(notUtf8))).toBeUndefined();
});

it('nesting deeper than any answer has is refused', () => {
  expect(readXml(new TextEncoder().encode('<a><b><c><d>x</d></c></b></a>'), 1_024)).toBeDefined();
  expect(
    readXml(new TextEncoder().encode('<a><b><c><d><e>x</e></d></c></b></a>'), 1_024),
  ).toBeUndefined();
});

it('a status other than success is no success, whatever its document', () => {
  expect(openedUpload(answer(initiated(), 201), BUCKET, KEY)).toBe('status');
  expect(openedUpload(answer(initiated(), 500), BUCKET, KEY)).toBe('status');
});

const codeOf = (body: string): string | undefined =>
  errorCode(new TextEncoder().encode(body), 1_024);

it("an error document's code is read only from a well-formed error of leaves", () => {
  expect(codeOf('<Error><Code>NoSuchUpload</Code><Message>m</Message></Error>')).toBe(
    'NoSuchUpload',
  );
  expect(codeOf('<Error><Code>NoSuchUpload</Code><Code>NoSuchKey</Code></Error>')).toBeUndefined();
  expect(codeOf('<Error><Code><b>NoSuchUpload</b></Code></Error>')).toBeUndefined();
  expect(codeOf('<Error><Code>No Such</Code></Error>')).toBeUndefined();
  expect(codeOf('<Result><Code>NoSuchUpload</Code></Result>')).toBeUndefined();
});

it('only XML white space separates markup, never a wider space', () => {
  expect(opened(initiated(`\t\r\n ${FIELDS}\n`))).toEqual({ value: 'up_one' });
  expect(opened(initiated(` ${FIELDS}`))).toBe('malformed');
  expect(opened(`${initiated()} `)).toBe('malformed');
  expect(readXml(encoded('<a />'), 1_024)).toBeUndefined();
  expect(readXml(encoded(' <a/>'), 1_024)).toBeUndefined();
});

it('the declaration names xml in lower case; only the encoding may vary', () => {
  const declared = (declaration: string): string =>
    initiated().replace('<?xml version="1.0" encoding="UTF-8"?>', declaration);
  expect(opened(declared('<?xml version="1.0" encoding="utf-8"?>'))).toEqual({ value: 'up_one' });
  expect(opened(declared("<?xml version='1.0'?>"))).toEqual({ value: 'up_one' });
  expect(opened(declared('<?XML version="1.0"?>'))).toBe('malformed');
  expect(opened(declared('<?xml VERSION="1.0"?>'))).toBe('malformed');
  const none = '<?XML version="1.0"?><Error><Code>NoSuchUpload</Code></Error>';
  expect(abortedUpload(answer(none, 404))).toBe('status');
});

it('a literal ]]> in text is refused', () => {
  expect(textOf(encoded('<a>x]]>y</a>'))).toBeUndefined();
  expect(textOf(encoded('<a>x]]&gt;y</a>'))).toBe('x]]>y');
});

it('line ends are made line feeds before references are read', () => {
  expect(textOf(encoded('<a>x\r\ny\rz&#13;</a>'))).toBe('x\ny\nz\r');
});

it('character references with leading zeros read as XML reads them', () => {
  expect(textOf(encoded('<a>&#00000065;&#x0000042;</a>'))).toBe('AB');
  expect(textOf(encoded('<a>&#0000;</a>'))).toBeUndefined();
});

it('an element read by its schema holds no text of its own', () => {
  const lifecycle = (inner: string): StoreAnswer =>
    answer(`<LifecycleConfiguration xmlns="${NAMESPACE}">${inner}</LifecycleConfiguration>`);
  expect(abortDays(lifecycle('\n  '))).toEqual({ value: null });
  expect(abortDays(lifecycle('unlisted-store-text'))).toBe('malformed');
  expect(abortDays(lifecycle('&#32;'))).toBe('malformed');
  expect(
    opened(
      initiated(`${FIELDS}`).replace(
        '</InitiateMultipartUploadResult>',
        'x</InitiateMultipartUploadResult>',
      ),
    ),
  ).toBe('malformed');
});

it('a document past the element count is refused', () => {
  const children = (count: number): Uint8Array => encoded(`<a>${'<b/>'.repeat(count)}</a>`);
  expect(readXml(children(8_191), 65_536)?.children).toHaveLength(8_191);
  expect(readXml(children(8_192), 65_536)).toBeUndefined();
});

it('the reader itself refuses text beside child elements, whatever schema reads it', () => {
  expect(readXml(encoded('<a>\n <b/>\t</a>'), 1_024)?.children).toHaveLength(1);
  expect(readXml(encoded('<a>x<b/></a>'), 1_024)).toBeUndefined();
  expect(readXml(encoded('<a><b/>&#32;</a>'), 1_024)).toBeUndefined();
});
