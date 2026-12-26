// SPDX-License-Identifier: AGPL-3.0-only
//
// A local S3-shaped media store on loopback. It answers the multipart, object
// and bucket calls as S3 does, and checks each request as S3 does: a
// header-signed call by its recomputed `authorization` and its payload hash,
// a presigned part or read by its recomputed signature and life. A test may
// replace any one answer with a hostile one (`answerNext`), or hold every
// answer (`hold`), to see what custody does with it. It listens on 127.0.0.1
// only.

import { createHash, randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { createServer as createTlsServer, type Server as TlsServer } from 'node:https';
import type { AddressInfo } from 'node:net';
import { SIGNATURE } from '../../packages/core-custody/src/object-signature.ts';
import { answer, bodyOf, errorDocument, etagOf, rangeAnswer, xml } from './object-store-answers.ts';
import {
  BUCKET,
  headerSignedBy,
  KEY_ID,
  presignedBy,
  type StoreKey,
} from './object-store-signing.ts';

export { errorDocument, NAMESPACE, xml } from './object-store-answers.ts';
export { BUCKET, KEY_ID } from './object-store-signing.ts';

/** An answer the store sends in place of its own, once. */
export interface Hostile {
  readonly status: number;
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: string | Uint8Array;
  /** Milliseconds to wait before answering. */
  readonly delayMs?: number;
  /** Stop listening once this answer is sent: any later call cannot connect. */
  readonly stop?: boolean;
}

export interface Seen {
  readonly method: string;
  readonly path: string;
  readonly query: string;
  readonly headers: Readonly<Record<string, string | string[] | undefined>>;
}

/** The name an HTTPS store goes by, which must resolve to this machine, and its certificate. */
export interface StoreTls {
  readonly name: string;
  readonly key: string;
  readonly cert: string;
}

interface Upload {
  readonly key: string;
  readonly parts: Map<number, { readonly bytes: Uint8Array; readonly etag: string }>;
}

/** One request as the store's own handlers read it. */
interface Call {
  readonly method: string;
  readonly url: URL;
  readonly key: string;
  readonly body: Uint8Array;
  readonly range: string;
  readonly response: ServerResponse;
}

export class ObjectStore {
  readonly seen: Seen[] = [];
  readonly objects: Map<string, Uint8Array> = new Map();
  /** The lifecycle document the bucket answers, or undefined for none. */
  lifecycle: string | undefined;
  location = 'oc';
  origin = '';
  private readonly uploads = new Map<string, Upload>();
  private readonly hostile: { when: (seen: Seen) => boolean; answer: Hostile }[] = [];
  private readonly held: ServerResponse[] = [];
  private holding = false;
  private readonly server: Server | TlsServer;
  private readonly credential: StoreKey;

  private readonly tls: StoreTls | undefined;

  /** Plain HTTP, or HTTPS under a made-up name with a test's own certificate. */
  constructor(secret: string, tls?: StoreTls) {
    this.credential = { region: 'auto', accessKeyId: KEY_ID, secretAccessKey: secret };
    this.tls = tls;
    const take = (request: IncomingMessage, response: ServerResponse): void => {
      void this.take(request, response);
    };
    this.server = tls === undefined ? createServer(take) : createTlsServer(tls, take);
  }

  async listen(): Promise<string> {
    await new Promise<void>((resolve) => {
      this.server.listen(0, '127.0.0.1', resolve);
    });
    const { port } = this.server.address() as AddressInfo;
    this.origin =
      this.tls === undefined ? `http://127.0.0.1:${port}` : `https://${this.tls.name}:${port}`;
    return this.origin;
  }

  /** The next request matching `when` gets `crafted` instead of the store's own. */
  answerNext(when: (seen: Seen) => boolean, crafted: Hostile): void {
    this.hostile.push({ when, answer: crafted });
  }

  /** Hold every answer from now on, unanswered, until `close`. */
  hold(): void {
    this.holding = true;
  }

  async close(): Promise<void> {
    for (const response of this.held) response.destroy();
    this.server.closeAllConnections();
    await new Promise<void>((resolve) => {
      this.server.close(() => resolve());
    });
  }

  private async take(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const body = await bodyOf(request);
    const url = new URL(request.url ?? '/', this.origin);
    const record: Seen = {
      method: request.method ?? '',
      path: url.pathname,
      query: url.search,
      headers: request.headers,
    };
    this.seen.push(record);
    if (this.holding) {
      this.held.push(response);
      return;
    }
    const at = this.hostile.findIndex((entry) => entry.when(record));
    if (at === -1) {
      this.own(request, url, body, response);
      return;
    }
    const crafted = this.hostile.splice(at, 1)[0]?.answer ?? { status: 500 };
    setTimeout(() => {
      if (!response.destroyed)
        answer(response, crafted.status, crafted.body ?? '', { ...crafted.headers });
      if (crafted.stop === true) this.server.close();
    }, crafted.delayMs ?? 0);
  }

  private own(
    request: IncomingMessage,
    url: URL,
    body: Uint8Array,
    response: ServerResponse,
  ): void {
    const method = request.method ?? '';
    const isPresigned = url.searchParams.has(SIGNATURE);
    if (
      isPresigned
        ? !presignedBy(this.credential, this.origin, method, url)
        : !headerSignedBy(this.credential, request, url, body)
    ) {
      answer(response, 403, errorDocument('SignatureDoesNotMatch'));
      return;
    }
    const segments = url.pathname.split('/').slice(1);
    if (segments[0] !== BUCKET) {
      answer(response, 404, errorDocument('NoSuchBucket'));
      return;
    }
    const range = String(request.headers.range ?? '');
    const call: Call = { method, url, key: segments.slice(1).join('/'), body, range, response };
    if (call.key === '') this.bucketCall(call);
    else if (method === 'POST' && url.searchParams.has('uploads')) this.openUpload(call);
    else if (method === 'PUT' && isPresigned) this.putPart(call);
    else if (url.searchParams.has('uploadId')) this.uploadCall(call);
    else this.objectCall(call);
  }

  private bucketCall({ method, url, response }: Call): void {
    if (method === 'GET' && url.searchParams.has('location')) {
      answer(response, 200, xml('LocationConstraint', this.location));
    } else if (method === 'GET' && url.searchParams.has('lifecycle')) {
      const lifecycle = this.lifecycle ?? errorDocument('NoSuchLifecycleConfiguration');
      answer(response, this.lifecycle === undefined ? 404 : 200, lifecycle);
    } else {
      answer(response, 405);
    }
  }

  private openUpload({ key, response }: Call): void {
    const uploadId = `up_${randomBytes(16).toString('base64url')}`;
    this.uploads.set(uploadId, { key, parts: new Map() });
    const inner = `<Bucket>${BUCKET}</Bucket><Key>${key}</Key><UploadId>${uploadId}</UploadId>`;
    answer(response, 200, xml('InitiateMultipartUploadResult', inner));
  }

  private putPart({ key, url, body, response }: Call): void {
    const upload = this.uploads.get(url.searchParams.get('uploadId') ?? '');
    if (upload?.key !== key) {
      answer(response, 404, errorDocument('NoSuchUpload'));
      return;
    }
    const etag = `"${createHash('md5').update(body).digest('hex')}"`;
    upload.parts.set(Number(url.searchParams.get('partNumber')), { bytes: body, etag });
    answer(response, 200, '', { etag });
  }

  private uploadCall(call: Call): void {
    const uploadId = call.url.searchParams.get('uploadId') ?? '';
    const upload = this.uploads.get(uploadId);
    if (upload?.key !== call.key) {
      answer(call.response, 404, errorDocument('NoSuchUpload'));
    } else if (call.method === 'GET') {
      const parts = [...upload.parts.entries()]
        .toSorted(([a], [b]) => a - b)
        .map(
          ([n, part]) =>
            `<Part><PartNumber>${n}</PartNumber><ETag>${part.etag}</ETag><Size>${part.bytes.byteLength}</Size></Part>`,
        )
        .join('');
      const head = `<Bucket>${BUCKET}</Bucket><Key>${call.key}</Key><UploadId>${uploadId}</UploadId>`;
      answer(
        call.response,
        200,
        xml('ListPartsResult', `${head}<IsTruncated>false</IsTruncated>${parts}`),
      );
    } else if (call.method === 'DELETE') {
      this.uploads.delete(uploadId);
      answer(call.response, 204);
    } else {
      this.complete(call, uploadId, upload);
    }
  }

  private complete({ key, body, response }: Call, uploadId: string, upload: Upload): void {
    const asked = [
      ...Buffer.from(body)
        .toString('utf8')
        .matchAll(/<PartNumber>(\d+)<\/PartNumber><ETag>([^<]*)<\/ETag>/gu),
    ];
    const chosen = asked.map(([, n = '', etag = '']) => ({
      part: upload.parts.get(Number(n)),
      etag: etag.replaceAll('&quot;', '"'),
    }));
    if (chosen.length === 0 || chosen.some(({ part, etag }) => part?.etag !== etag)) {
      answer(response, 400, errorDocument('InvalidPart'));
      return;
    }
    this.objects.set(
      key,
      new Uint8Array(Buffer.concat(chosen.map(({ part }) => part?.bytes ?? new Uint8Array()))),
    );
    this.uploads.delete(uploadId);
    answer(
      response,
      200,
      xml(
        'CompleteMultipartUploadResult',
        `<Bucket>${BUCKET}</Bucket><Key>${key}</Key><ETag>"done-1"</ETag>`,
      ),
    );
  }

  private objectCall(call: Call): void {
    const object = this.objects.get(call.key);
    if (call.method === 'DELETE') {
      this.objects.delete(call.key);
      answer(call.response, 204);
    } else if (call.method === 'HEAD') {
      if (object === undefined) answer(call.response, 404);
      else {
        const headers = { 'content-length': String(object.byteLength), etag: etagOf(object) };
        answer(call.response, 200, '', headers);
      }
    } else if (call.method === 'GET') {
      if (object === undefined) answer(call.response, 404, errorDocument('NoSuchKey'));
      else rangeAnswer(call.response, call.range, object);
    } else {
      answer(call.response, 405);
    }
  }
}
