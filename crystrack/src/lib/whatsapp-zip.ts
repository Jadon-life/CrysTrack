// Minimal zip reader for WhatsApp exports (server-only, node:zlib).
//
// WhatsApp "Export chat" with media produces a zip: _chat.txt plus media
// files. CrysTrack is ₦0 and pointer-only for materials, so this reader
// extracts ONLY the .txt chat text and returns the other entries' NAMES
// as material placeholders. Media bytes are never decompressed, stored,
// or sent anywhere. Guards: entry count, uncompressed text size (zip
// bomb), and path traversal in entry names.
import { inflateRawSync } from 'node:zlib';

export interface WhatsAppZipResult {
  text: string;
  chatFileName: string;
  /** Non-text entry names (media/files) — pointers only. */
  materialNames: string[];
}

const MAX_ENTRIES = 500;
const MAX_TEXT_BYTES = 12 * 1024 * 1024; // ~12MB of chat text is far past 999+

export function isZipBuffer(buf: Buffer): boolean {
  return buf.length > 4 && buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04;
}

interface CentralEntry {
  name: string;
  method: number;
  compressedSize: number;
  uncompressedSize: number;
  localOffset: number;
}

function readCentralDirectory(buf: Buffer): CentralEntry[] {
  // End of central directory record: scan back from the end (comment ≤64k).
  let eocd = -1;
  const floor = Math.max(0, buf.length - 22 - 65536);
  for (let i = buf.length - 22; i >= floor; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('That zip file could not be read. Export the chat again and retry.');
  const count = buf.readUInt16LE(eocd + 10);
  if (count > MAX_ENTRIES) throw new Error('That zip has too many files. Export without media instead.');
  let offset = buf.readUInt32LE(eocd + 16);
  const entries: CentralEntry[] = [];
  for (let n = 0; n < count; n++) {
    if (offset + 46 > buf.length || buf.readUInt32LE(offset) !== 0x02014b50) {
      throw new Error('That zip file could not be read. Export the chat again and retry.');
    }
    const method = buf.readUInt16LE(offset + 10);
    const compressedSize = buf.readUInt32LE(offset + 20);
    const uncompressedSize = buf.readUInt32LE(offset + 24);
    const nameLen = buf.readUInt16LE(offset + 28);
    const extraLen = buf.readUInt16LE(offset + 30);
    const commentLen = buf.readUInt16LE(offset + 32);
    const localOffset = buf.readUInt32LE(offset + 42);
    const name = buf.toString('utf8', offset + 46, offset + 46 + nameLen);
    entries.push({ name, method, compressedSize, uncompressedSize, localOffset });
    offset += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

function extractEntry(buf: Buffer, entry: CentralEntry): Buffer {
  const { localOffset } = entry;
  if (localOffset + 30 > buf.length || buf.readUInt32LE(localOffset) !== 0x04034b50) {
    throw new Error('That zip file could not be read. Export the chat again and retry.');
  }
  const nameLen = buf.readUInt16LE(localOffset + 26);
  const extraLen = buf.readUInt16LE(localOffset + 28);
  const dataStart = localOffset + 30 + nameLen + extraLen;
  const data = buf.subarray(dataStart, dataStart + entry.compressedSize);
  if (entry.method === 0) return Buffer.from(data);
  if (entry.method === 8) {
    return inflateRawSync(data, { maxOutputLength: MAX_TEXT_BYTES });
  }
  throw new Error('That zip uses a compression CrysTrack cannot read. Export without media (.txt) instead.');
}

export function readWhatsAppZip(buf: Buffer): WhatsAppZipResult {
  const entries = readCentralDirectory(buf).filter((e) => !e.name.endsWith('/'));
  const safeName = (name: string) => name.replace(/\\/g, '/').split('/').pop() ?? name;
  const textEntries = entries.filter((e) => /\.txt$/i.test(e.name));
  if (textEntries.length === 0) {
    throw new Error('No chat .txt found inside that zip. Export the chat (without media is fine) and retry.');
  }
  // Prefer WhatsApp's own _chat.txt; otherwise the largest .txt.
  const chat =
    textEntries.find((e) => safeName(e.name).toLowerCase() === '_chat.txt') ??
    [...textEntries].sort((a, b) => b.uncompressedSize - a.uncompressedSize)[0];
  if (chat.uncompressedSize > MAX_TEXT_BYTES) {
    throw new Error('That chat export is too large to digest in one go. Export a shorter period.');
  }
  const text = extractEntry(buf, chat).toString('utf8');
  const materialNames = entries
    .filter((e) => e !== chat)
    .map((e) => safeName(e.name))
    .filter(Boolean)
    .slice(0, 200);
  return { text, chatFileName: safeName(chat.name), materialNames };
}
