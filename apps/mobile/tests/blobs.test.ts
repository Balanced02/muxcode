// Blob refs: what a `muxblob://` ref becomes on the phone, and what must never become one.

import { describe, expect, it } from 'vitest';

import { blobRef } from '@protocol/blobs';

import { BlobCache, blobDigest, dataUri, imageMediaType, imageUri, isBase64 } from '@mobile/session/blobs';

const SHA = 'a'.repeat(64);
const REF = blobRef(SHA);

describe('refs', () => {
  it('reads a digest out of a ref, and nothing out of anything else', () => {
    expect(REF).toBe(`muxblob://${SHA}`);
    expect(blobDigest(REF)).toBe(SHA);
    expect(blobDigest(`muxblob://${'A'.repeat(64)}`)).toBeUndefined();   // the wire form is lower case
    expect(blobDigest('muxcode-image://tool/'.concat(SHA, '.png'))).toBeUndefined();
    expect(blobDigest('https://example.com/a.png')).toBeUndefined();
    expect(blobDigest(undefined)).toBeUndefined();
  });
});

describe('data URIs', () => {
  it('accepts an image media type and refuses anything that could carry a second URI', () => {
    expect(imageMediaType('image/png')).toBe('image/png');
    expect(imageMediaType(' IMAGE/JPEG ')).toBe('image/jpeg');
    expect(imageMediaType('image/png;base64,x')).toBeUndefined();
    expect(imageMediaType('image/svg+xml')).toBe('image/svg+xml');
    expect(imageMediaType('text/html')).toBeUndefined();
    expect(imageMediaType('image/png\nx')).toBeUndefined();
    expect(imageMediaType(42)).toBeUndefined();
  });

  it('accepts base64 and refuses what is not', () => {
    expect(isBase64('aGk=')).toBe(true);
    expect(isBase64('')).toBe(true);
    expect(isBase64('aGk')).toBe(false);          // an unpadded length is a truncated blob
    expect(isBase64('aG k=')).toBe(false);
    expect(isBase64('<svg/>')).toBe(false);
  });

  it('builds the URI only when both halves are what they claim', () => {
    expect(dataUri('image/png', 'aGk=')).toBe('data:image/png;base64,aGk=');
    expect(dataUri('text/html', 'aGk=')).toBeUndefined();
    expect(dataUri('image/png', '<script>')).toBeUndefined();
  });
});

describe('imageUri', () => {
  it('passes a data: image through, so a fake Mac renders', () => {
    expect(imageUri('data:image/png;base64,aGk=')).toBe('data:image/png;base64,aGk=');
  });

  it('never fetches a URL a transcript chose', () => {
    expect(imageUri('https://example.com/a.png')).toBeUndefined();
    expect(imageUri('file:///Users/alex/a.png')).toBeUndefined();
    expect(imageUri('muxcode-image://tool/'.concat(SHA, '.png'))).toBeUndefined();
  });

  it('is undefined for a ref whose bytes have not arrived, and a URI once they have', () => {
    expect(imageUri(REF)).toBeUndefined();
    expect(imageUri(REF, { mediaType: 'image/png', base64: 'aGk=' })).toBe('data:image/png;base64,aGk=');
  });
});

describe('BlobCache', () => {
  const blob = (bytes: number) => ({ mediaType: 'image/jpeg', base64: 'a'.repeat(bytes) });

  it('keys by digest and counts bytes, not entries', () => {
    const cache = new BlobCache(100);
    cache.set('one', blob(40));
    cache.set('two', blob(40));
    expect(cache.size).toBe(80);
    expect(cache.get('one')?.base64.length).toBe(40);
  });

  it('evicts the least recently used, and a read counts as a use', () => {
    const cache = new BlobCache(100);
    cache.set('one', blob(40));
    cache.set('two', blob(40));
    cache.get('one');                              // 'two' is now the oldest
    cache.set('three', blob(40));
    expect(cache.has('two')).toBe(false);
    expect(cache.has('one')).toBe(true);
    expect(cache.has('three')).toBe(true);
  });

  it('keeps a blob larger than the whole budget rather than evicting it and everything else', () => {
    const cache = new BlobCache(100);
    cache.set('one', blob(40));
    cache.set('huge', blob(400));
    expect(cache.has('huge')).toBe(true);
    expect(cache.has('one')).toBe(false);
  });

  it('replacing an entry does not double-count its bytes', () => {
    const cache = new BlobCache(1_000);
    cache.set('one', blob(40));
    cache.set('one', blob(40));
    expect(cache.size).toBe(40);
  });
});
