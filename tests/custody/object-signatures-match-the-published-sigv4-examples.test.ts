// SPDX-License-Identifier: AGPL-3.0-only
//
// Custody's SigV4 signer against Amazon's own published examples (the S3
// "Signature Calculations for the Authorization Header" and "Authenticating
// Requests: Using Query Parameters" pages), not against the store stand-in,
// which shares the signer and so could share its mistake. Each example's
// credential, request and expected signature are copied from those pages.

import { expect, it } from 'vitest';
import {
  EMPTY_PAYLOAD,
  signedHeaders,
  signTransfer,
  transferSignature,
} from '../../packages/core-custody/src/object-signature.ts';

const EXAMPLE = {
  endpoint: 'https://examplebucket.s3.amazonaws.com',
  bucket: 'examplebucket',
  region: 'us-east-1',
  accessKeyId: 'AKIAIOSFODNN7EXAMPLE',
  secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
};
const AT = new Date('2013-05-24T00:00:00Z');
const HOST = 'examplebucket.s3.amazonaws.com';

const signatureIn = (authorization: string | undefined): string =>
  /Signature=([0-9a-f]{64})$/u.exec(authorization ?? '')?.[1] ?? '';

it('a GET of an object with a range header signs as the published example', () => {
  const headers = signedHeaders(EXAMPLE, {
    method: 'GET',
    host: HOST,
    path: '/test.txt',
    query: [],
    headers: { range: 'bytes=0-9' },
    payloadHash: EMPTY_PAYLOAD,
    at: AT,
  });
  expect(headers['x-amz-date']).toBe('20130524T000000Z');
  expect(headers['authorization']).toBe(
    'AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request, ' +
      'SignedHeaders=host;range;x-amz-content-sha256;x-amz-date, ' +
      'Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41',
  );
});

it('a query whose value is empty signs as the published lifecycle example', () => {
  const headers = signedHeaders(EXAMPLE, {
    method: 'GET',
    host: HOST,
    path: '/',
    query: [['lifecycle', '']],
    headers: {},
    payloadHash: EMPTY_PAYLOAD,
    at: AT,
  });
  expect(signatureIn(headers['authorization'])).toBe(
    'fea454ca298b7da1c68078a5d1bdbfbbe0d65c699e0f91ac7a200a0136783543',
  );
});

it('a query of several parameters is signed sorted, as the published list example', () => {
  const headers = signedHeaders(EXAMPLE, {
    method: 'GET',
    host: HOST,
    path: '/',
    query: [
      ['prefix', 'J'],
      ['max-keys', '2'],
    ],
    headers: {},
    payloadHash: EMPTY_PAYLOAD,
    at: AT,
  });
  expect(signatureIn(headers['authorization'])).toBe(
    '34b48302e7b5fa45bde8084f4b7868a86f0a534bc59db6670ed5711ef69dc6f7',
  );
});

it('a presigned GET signs as the published query-parameter example', () => {
  const url = new URL(
    'https://examplebucket.s3.amazonaws.com/test.txt?X-Amz-Algorithm=AWS4-HMAC-SHA256' +
      '&X-Amz-Credential=AKIAIOSFODNN7EXAMPLE%2F20130524%2Fus-east-1%2Fs3%2Faws4_request' +
      '&X-Amz-Date=20130524T000000Z&X-Amz-Expires=86400&X-Amz-SignedHeaders=host',
  );
  expect(transferSignature(EXAMPLE, 'GET', url)).toBe(
    'aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404',
  );
});

it('a presigned part URL names the key id and never the secret', () => {
  const url = signTransfer(EXAMPLE, {
    method: 'PUT',
    key: 'a/b',
    query: { partNumber: '1', uploadId: 'u' },
    at: AT,
    lifeSeconds: 60,
  });
  expect(new URL(url).searchParams.get('X-Amz-Credential')).toBe(
    'AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request',
  );
  expect(url).not.toContain(EXAMPLE.secretAccessKey);
  expect(url).not.toContain(encodeURIComponent(EXAMPLE.secretAccessKey));
});
