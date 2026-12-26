// SPDX-License-Identifier: AGPL-3.0-only
//
// What custody's own process writes to a media store's socket, request by
// request: the method, the path, every header by name in its order, and the
// body. Custody's sender is a parameter of the code that signs (#4003, the
// hosted media gate has another one), and this holds custody's own process to
// the pinned socket it has always used: any other sender adds headers of its
// own or keeps the connection. The date and the signature change with the
// clock, so only their form is held here; that the store accepts them is
// `a-media-store-call-is-built-signed-and-sent-by-custody-alone.test.ts`.

import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { startCustody, type ProcessCustody } from '../../packages/core-custody/src/custody.ts';
import { storeEntry, uuidKey, within } from './object-store-fake.ts';
import { BUCKET, NAMESPACE, xml } from './object-store-server.ts';

interface Written {
  readonly line: string;
  readonly headers: readonly string[];
  readonly body: string;
}

const written: Written[] = [];
const key = uuidKey();
const uploadId = 'up_on_the_wire';
const folder = mkdtempSync(join(tmpdir(), 'custody-wire-'));
let server: Server;
let custody: ProcessCustody;
let host = '';

const LISTED = xml(
  'ListPartsResult',
  `<Bucket>${BUCKET}</Bucket><Key>${key}</Key><UploadId>${uploadId}</UploadId><IsTruncated>false</IsTruncated><Part><PartNumber>1</PartNumber><ETag>"part-one"</ETag><Size>5</Size></Part>`,
);

/** Header names and values in the order they came, the clock's own values by their form. */
const headersOf = (raw: readonly string[]): string[] =>
  Array.from({ length: raw.length / 2 }, (_, at) => {
    const value = (raw[2 * at + 1] ?? '')
      .replace(host, 'HOST')
      .replace(/^\d{8}T\d{6}Z$/u, 'DATE')
      .replace(/Credential=(\w+)\/\d{8}\//u, 'Credential=$1/DAY/')
      .replace(/Signature=[0-9a-f]{64}$/u, 'Signature=HEX');
    return `${raw[2 * at] ?? ''}: ${value}`;
  });

beforeAll(async () => {
  server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      written.push({
        line: `${request.method ?? ''} ${request.url ?? ''}`,
        headers: headersOf(request.rawHeaders),
        body: Buffer.concat(chunks).toString('utf8'),
      });
      const isList = request.method === 'GET' && (request.url ?? '').includes('max-parts');
      response.writeHead(isList ? 200 : 500);
      response.end(isList ? LISTED : '');
    });
  });
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });
  host = `127.0.0.1:${(server.address() as AddressInfo).port}`;
  const credentialsFile = join(folder, 'credentials.json');
  writeFileSync(
    credentialsFile,
    JSON.stringify([storeEntry('media_store', 'a-made-up-secret-half')]),
    {
      mode: 0o600,
    },
  );
  custody = await startCustody({
    credentialsFile,
    destinations: [{ key: 'media_store', origin: `http://${host}`, post: false }],
  });
});

afterAll(async () => {
  await custody?.stop();
  await new Promise<void>((resolve) => {
    server.close(() => resolve());
  });
  rmSync(folder, { recursive: true, force: true });
});

const EMPTY = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
const signed = (names: string): string =>
  `authorization: AWS4-HMAC-SHA256 Credential=MEDIAKEYID00000000001/DAY/auto/s3/aws4_request, SignedHeaders=${names}, Signature=HEX`;
const PLAIN = [
  `x-amz-content-sha256: ${EMPTY}`,
  'x-amz-date: DATE',
  signed('host;x-amz-content-sha256;x-amz-date'),
  'Host: HOST',
  'Connection: close',
];
const list = {
  line: `GET /${BUCKET}/${key}?max-parts=1000&uploadId=${uploadId}`,
  headers: PLAIN,
  body: '',
};

/** The margin custody reads past each side of a range is the secret's, not the wire's. */
const RANGE = /^range: bytes=0-\d+$/u;

it.each<[string, Record<string, unknown>, readonly Written[]]>([
  [
    'open',
    { key },
    [
      {
        line: `POST /${BUCKET}/${key}?uploads=`,
        headers: [...PLAIN, 'Content-Length: 0'],
        body: '',
      },
    ],
  ],
  ['list', { key, uploadId }, [list]],
  [
    'complete',
    { key, uploadId, parts: [1] },
    [
      list,
      {
        line: `POST /${BUCKET}/${key}?uploadId=${uploadId}`,
        headers: [
          'content-type: application/xml',
          'x-amz-content-sha256: 84ce13e5ba6d727ebe446e42b2a3452066b2e561375a58465677b688864e812e',
          'x-amz-date: DATE',
          signed('content-type;host;x-amz-content-sha256;x-amz-date'),
          'content-length: 209',
          'Host: HOST',
          'Connection: close',
        ],
        body: `<?xml version="1.0" encoding="UTF-8"?><CompleteMultipartUpload xmlns="${NAMESPACE}"><Part><PartNumber>1</PartNumber><ETag>&quot;part-one&quot;</ETag></Part></CompleteMultipartUpload>`,
      },
    ],
  ],
  [
    'abort',
    { key, uploadId },
    [{ line: `DELETE /${BUCKET}/${key}?uploadId=${uploadId}`, headers: PLAIN, body: '' }],
  ],
  ['remove', { key }, [{ line: `DELETE /${BUCKET}/${key}`, headers: PLAIN, body: '' }]],
  ['head', { key }, [{ line: `HEAD /${BUCKET}/${key}`, headers: PLAIN, body: '' }]],
  [
    'range',
    { key, from: 0, length: 16 },
    [
      {
        line: `GET /${BUCKET}/${key}`,
        headers: [
          'range: bytes=0-MARGIN',
          `x-amz-content-sha256: ${EMPTY}`,
          'x-amz-date: DATE',
          signed('host;range;x-amz-content-sha256;x-amz-date'),
          'Host: HOST',
          'Connection: close',
        ],
        body: '',
      },
    ],
  ],
  ['locate', {}, [{ line: `GET /${BUCKET}?location=`, headers: PLAIN, body: '' }]],
  ['lifecycle', {}, [{ line: `GET /${BUCKET}?lifecycle=`, headers: PLAIN, body: '' }]],
])('%s is written as it always was', async (op, operands, expected) => {
  const before = written.length;
  await custody.object('media_store', op, operands, within(5_000));
  const seen = written.slice(before).map(({ line, headers, body }) => ({
    line,
    headers: headers.map((header) => header.replace(RANGE, 'range: bytes=0-MARGIN')),
    body,
  }));
  expect(seen).toEqual(expected);
});

it('sign_part and sign_read write nothing', async () => {
  const before = written.length;
  const part = { key, uploadId, partNumber: 1, lifeSeconds: 60 };
  expect(await custody.object('media_store', 'sign_part', part, within(5_000))).toMatchObject({
    kind: 'answer',
  });
  const read = { key, lifeSeconds: 60 };
  expect(await custody.object('media_store', 'sign_read', read, within(5_000))).toMatchObject({
    kind: 'answer',
  });
  expect(written.length).toBe(before);
});
