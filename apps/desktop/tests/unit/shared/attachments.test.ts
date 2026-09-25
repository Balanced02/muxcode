// shared/attachments (ARCHITECTURE §4 conversations.saveAttachment): the name and size rules main, the mock and the composer share.
import { describe, expect, it } from 'vitest';
import {
  ATTACHMENT_NAME_MAX_BYTES, MAX_ATTACHMENT_BYTES, attachmentFileName, attachmentLabel, attachmentTooLargeMessage, sanitizeAttachmentName,
} from '@shared/attachments';

describe('sanitizeAttachmentName', () => {
  it('keeps an ordinary name, with spaces folded to one dash so the @-mention needs no quotes', () => {
    expect(sanitizeAttachmentName('diagram.png', 'image/png')).toBe('diagram.png');
    expect(sanitizeAttachmentName('Screenshot 2026-09-24 at 10.00.00.png')).toBe('Screenshot-2026-09-24-at-10.00.00.png');
    expect(sanitizeAttachmentName('Café  menu (v2).JPG')).toBe('Café-menu-v2.jpg');
  });

  it('takes the last path segment of either separator and never yields a dot file or a leading dash', () => {
    expect(sanitizeAttachmentName('/Users/alex/Desktop/a.png')).toBe('a.png');
    expect(sanitizeAttachmentName('C:\\temp\\b.png')).toBe('b.png');
    expect(sanitizeAttachmentName('.bashrc')).toBe('bashrc');
    expect(sanitizeAttachmentName('...hidden.txt')).toBe('hidden.txt');
    expect(sanitizeAttachmentName('--help.md')).toBe('help.md');
  });

  it('adds an extension from the MIME type when the name has none, and names the nameless', () => {
    expect(sanitizeAttachmentName('image', 'image/png')).toBe('image.png');
    expect(sanitizeAttachmentName('', 'image/webp')).toBe('image.webp');
    expect(sanitizeAttachmentName('', '')).toBe('attachment');
    expect(sanitizeAttachmentName(undefined, 42)).toBe('attachment');
    expect(sanitizeAttachmentName('photo', 'image/jpeg; charset=binary')).toBe('photo.jpg');
    expect(sanitizeAttachmentName('notes.verylongextension', 'text/plain')).toBe('notes.txt');
  });

  it('caps the name at 100 bytes of UTF-8 on a code-point boundary, extension kept', () => {
    const name = sanitizeAttachmentName(`${'画'.repeat(80)}.png`, 'image/png');
    expect(name.endsWith('.png')).toBe(true);
    expect(new TextEncoder().encode(name).length).toBeLessThanOrEqual(ATTACHMENT_NAME_MAX_BYTES);
    expect(name).toBe(`${'画'.repeat(32)}.png`);   // 32 × 3 bytes + ".png" = 100
  });
});

describe('attachmentFileName / attachmentTooLargeMessage', () => {
  it('prefixes 16 hex characters of the content hash', () => {
    expect(attachmentFileName('ABCDEF0123456789ffff', 'x.png')).toBe('abcdef0123456789-x.png');
  });

  it('says how large the file is and what the limit is', () => {
    expect(MAX_ATTACHMENT_BYTES).toBe(25 * 1024 * 1024);
    expect(attachmentTooLargeMessage('movie.mov', 40 * 1024 * 1024)).toBe('“movie.mov” is 40.0 MB. Attachments can be at most 25 MB.');
    expect(attachmentTooLargeMessage('', 30 * 1024 * 1024)).toBe('This file is 30.0 MB. Attachments can be at most 25 MB.');
  });
});

describe('attachmentLabel', () => {
  it('shows a saved attachment by the name it was dropped with, without the content-hash prefix', () => {
    const saved = `/Users/alex/.muxcode/attachments/conv-1/${attachmentFileName('4ff6ab670a58c1429e', 'pixel.png')}`;
    expect(saved.endsWith('/4ff6ab670a58c142-pixel.png')).toBe(true);
    expect(attachmentLabel(saved)).toBe('pixel.png');
    expect(attachmentLabel('/Users/alex/.muxcode/attachments/3f2a9c1e-0000-4000-8000-000000000001/0123456789abcdef-Screenshot-1.png'))
      .toBe('Screenshot-1.png');
  });

  it('is the plain basename for any other path, including a hash-like name outside the attachments folder', () => {
    expect(attachmentLabel('/Users/alex/Desktop/0123456789abcdef-notes.md')).toBe('0123456789abcdef-notes.md');
    expect(attachmentLabel('src/schedule.ts')).toBe('schedule.ts');
    expect(attachmentLabel('/Users/alex/.muxcode/attachments/conv-1/not-a-hash.png')).toBe('not-a-hash.png');
    expect(attachmentLabel('/Users/alex/.muxcode/attachments/conv-1/nested/0123456789abcdef-x.png')).toBe('0123456789abcdef-x.png');
  });
});
