// Files dropped or pasted into the composer become attachment chips (DESIGN §4 Composer "Drag-to-upload"). A file from disk (Finder,
// the file picker) is attached by its absolute path (preload pathForFile). One with no path — an image dragged out of a web page, a
// pasted screenshot — is saved first (conversations.saveAttachment, into MuxCode's own attachments folder) and attached by the path
// main returns. Anything over 25 MB is refused here, before its bytes cross IPC, with the same message main would give.

import { MAX_ATTACHMENT_BYTES, attachmentTooLargeMessage } from '@shared/attachments';
import type { PromptAttachment } from '@shared/models';
import { api, errorMessage } from '../../lib/api';

export interface AttachmentFailure {
  name: string;
  message: string;
}

export interface ResolvedAttachments {
  /** In the order the files came, the failed ones left out. */
  added: PromptAttachment[];
  failed: AttachmentFailure[];
}

const kindOf = (file: File): PromptAttachment['kind'] => (file.type.startsWith('image/') ? 'image' : 'file');

async function bytesOf(file: File): Promise<Uint8Array> {
  if (typeof file.arrayBuffer === 'function') return new Uint8Array(await file.arrayBuffer());
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer));
    reader.onerror = () => reject(reader.error ?? new Error('Could not read the file'));
    reader.readAsArrayBuffer(file);
  });
}

/** Each file as an attachment: its path on disk, else the path saveAttachment wrote it to. Never throws. */
export async function resolveAttachments(conversationId: string, files: readonly File[]): Promise<ResolvedAttachments> {
  const results = await Promise.all(files.map(async (file): Promise<PromptAttachment | AttachmentFailure> => {
    const name = file.name || 'Pasted image';
    const onDisk = api.pathForFile(file);
    if (onDisk) return { path: onDisk, kind: kindOf(file) };
    if (file.size > MAX_ATTACHMENT_BYTES) return { name, message: attachmentTooLargeMessage(file.name, file.size) };
    try {
      const data = await bytesOf(file);
      const path = await api.conversations.saveAttachment(conversationId, { name: file.name, type: file.type, data });
      return { path, kind: kindOf(file) };
    } catch (err) {
      return { name, message: errorMessage(err) };
    }
  }));
  const added: PromptAttachment[] = [];
  const failed: AttachmentFailure[] = [];
  for (const r of results) {
    if ('path' in r) added.push(r);
    else failed.push(r);
  }
  return { added, failed };
}
