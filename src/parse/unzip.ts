import { inflateSync } from "fflate";

/** A small archive can unpack to far more than the object has memory for. */
const MAX_UNPACKED = 32 * 1024 * 1024;

export class ZipTooLarge extends Error {}

const END = 0x06054b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;

const damaged = (): never => {
  throw new Error("This is not a zip file that can be read.");
};

/**
 * The .csv and .txt files in a zip, without the hidden files archivers add.
 * Throws if it is not a zip, names a file twice, unpacks to more than 32 MiB,
 * or holds a file that is not the length and checksum its header gives, so
 * that none is cut short unnoticed. Zip64 and encryption are not read.
 */
export function unzip(bytes: Uint8Array): { name: string; bytes: Uint8Array }[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u16 = (at: number) => view.getUint16(at, true);
  const u32 = (at: number) => view.getUint32(at, true);

  // The end record is last, followed only by a comment of at most 64 KiB.
  let end = bytes.length - 22;
  while (end >= 0 && end >= bytes.length - 22 - 0xffff && u32(end) !== END) end--;
  if (end < 0 || u32(end) !== END) damaged();

  const count = u16(end + 10);
  let at = u32(end + 16);
  if (at + u32(end + 12) !== end) damaged();

  const files = new Map<string, Uint8Array>();
  let total = 0;
  for (let i = 0; i < count; i++) {
    if (u32(at) !== CENTRAL) damaged();
    const [flags, method, checksum] = [u16(at + 8), u16(at + 10), u32(at + 16)];
    const [packed, size, local] = [u32(at + 20), u32(at + 24), u32(at + 42)];
    const nameLength = u16(at + 28);
    const name = new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + nameLength));
    at += 46 + nameLength + u16(at + 30) + u16(at + 32);
    if (!/\.(csv|txt)$/i.test(name) || /(^|\/)(\.|__MACOSX\/)/.test(name)) continue;

    // The second of the two would silently replace the first.
    if (files.has(name) || flags & 1) damaged();
    total += Math.max(packed, size);
    if (total > MAX_UNPACKED) throw new ZipTooLarge();
    if (u32(local) !== LOCAL) damaged();
    const start = local + 30 + u16(local + 26) + u16(local + 28);
    const data = bytes.subarray(start, start + packed);
    if (data.length !== packed || (method !== 0 && method !== 8)) damaged();
    // One byte to spare, so that a longer entry shows itself.
    const content = method === 0 ? data.slice() : inflateSync(data, { out: new Uint8Array(size + 1) });
    if (content.length !== size || crc32(content) !== checksum) damaged();
    files.set(name, content);
  }
  if (at !== end) damaged();
  return [...files].map(([name, content]) => ({ name, bytes: content }));
}

const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, i) => {
  let crc = i;
  for (let bit = 0; bit < 8; bit++) crc = crc & 1 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1;
  return crc;
});

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) crc = CRC_TABLE[(crc ^ bytes[i]!) & 0xff]! ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}
