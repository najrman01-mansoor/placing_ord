import { collection, deleteDoc, doc, getDocs, serverTimestamp, writeBatch } from 'firebase/firestore';
import { db } from './firebase';
import type { ClientDocumentRecord } from './types';

export const MAX_UPLOAD_BYTES = 5 * 1024 * 1024; // 5 MB
const CHUNK_CHAR_SIZE = 380_000; // Well below Firestore 1 MiB doc cap
const MAX_CHUNKS = 20;

export function formatFileSize(bytes?: number): string {
  if (!bytes || bytes <= 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function isSafeHttpUrl(url?: string): boolean {
  if (!url) return false;
  return /^https?:\/\/.+/i.test(url.trim());
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const step = 0x8000;
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += step) {
    parts.push(String.fromCharCode(...bytes.subarray(i, i + step)));
  }
  return btoa(parts.join(''));
}

function base64ToUint8Array(base64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(base64);
  const len = binary.length;
  const buffer = new ArrayBuffer(len);
  const bytes = new Uint8Array(buffer);
  for (let i = 0; i < len; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export async function uploadClientDocumentFile(params: {
  id: string;
  title: string;
  description: string;
  file: File;
  active: boolean;
}): Promise<{ chunkCount: number; fileSize: number; fileName: string; mimeType: string }> {
  const { id, title, description, file, active } = params;

  if (file.size <= 0) {
    throw new Error('The selected file is empty.');
  }
  if (file.size > MAX_UPLOAD_BYTES) {
    throw new Error('File is larger than 5 MB. Compress it or share it via an external Google Drive / PDF link instead.');
  }

  const buffer = await file.arrayBuffer();
  const base64 = arrayBufferToBase64(buffer);

  const chunks: string[] = [];
  for (let offset = 0; offset < base64.length; offset += CHUNK_CHAR_SIZE) {
    chunks.push(base64.slice(offset, offset + CHUNK_CHAR_SIZE));
  }

  if (chunks.length > MAX_CHUNKS) {
    throw new Error('File is too large for direct upload. Please use an external link instead.');
  }

  const safeName = file.name.trim().slice(0, 180) || 'document';
  const safeMime = (file.type || 'application/octet-stream').slice(0, 120);

  // Batch write metadata doc + chunks together so existsAfter() in firestore.rules passes atomically
  const batch = writeBatch(db);
  const docRef = doc(db, 'clientDocuments', id);
  batch.set(docRef, {
    title: title.trim().slice(0, 120),
    description: description.trim().slice(0, 240),
    storageType: 'upload',
    fileName: safeName,
    mimeType: safeMime,
    fileSize: file.size,
    chunkCount: chunks.length,
    externalUrl: '',
    active,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });

  chunks.forEach((data, idx) => {
    const chunkRef = doc(db, 'clientDocuments', id, 'chunks', `chunk_${String(idx).padStart(2, '0')}`);
    batch.set(chunkRef, {
      index: idx,
      data,
      createdAt: serverTimestamp(),
    });
  });

  await batch.commit();

  return {
    chunkCount: chunks.length,
    fileSize: file.size,
    fileName: safeName,
    mimeType: safeMime,
  };
}

export async function downloadClientDocument(docItem: ClientDocumentRecord): Promise<void> {
  if (docItem.storageType === 'link') {
    const url = (docItem.externalUrl || '').trim();
    if (!isSafeHttpUrl(url)) {
      throw new Error('This document link is invalid.');
    }
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.target = '_blank';
    anchor.rel = 'noopener noreferrer';
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    return;
  }

  const snap = await getDocs(collection(db, 'clientDocuments', docItem.id, 'chunks'));
  if (snap.empty) {
    throw new Error('Document file data was not found. Please ask the administrator to re-upload it.');
  }

  const sorted = snap.docs
    .map((d) => d.data() as { index: number; data: string })
    .sort((a, b) => a.index - b.index);

  const combinedBase64 = sorted.map((c) => c.data).join('');
  const bytes = base64ToUint8Array(combinedBase64);
  const blob = new Blob([bytes], { type: docItem.mimeType || 'application/octet-stream' });
  const objectUrl = URL.createObjectURL(blob);

  const anchor = document.createElement('a');
  anchor.href = objectUrl;
  anchor.download = docItem.fileName || `${docItem.title.replace(/[^a-zA-Z0-9_\-]/g, '_')}`;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();

  setTimeout(() => URL.revokeObjectURL(objectUrl), 5000);
}

export async function deleteClientDocumentWithChunks(docId: string): Promise<void> {
  const snap = await getDocs(collection(db, 'clientDocuments', docId, 'chunks'));
  const batch = writeBatch(db);
  snap.docs.forEach((d) => batch.delete(d.ref));
  batch.delete(doc(db, 'clientDocuments', docId));
  if (snap.size === 0) {
    await deleteDoc(doc(db, 'clientDocuments', docId));
    return;
  }
  await batch.commit();
}
