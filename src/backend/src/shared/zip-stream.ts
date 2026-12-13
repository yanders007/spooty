import * as fs from 'fs';
import { Writable } from 'stream';

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32Update(crc: number, buf: Buffer): number {
  let c = (crc ^ 0xffffffff) >>> 0;
  for (let i = 0; i < buf.length; i++) {
    c = (CRC32_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8)) >>> 0;
  }
  return (c ^ 0xffffffff) >>> 0;
}

async function writeChunk(stream: Writable, chunk: Buffer): Promise<void> {
  if (!stream.write(chunk)) {
    await new Promise<void>((resolve, reject) => {
      const onDrain = () => {
        cleanup();
        resolve();
      };
      const onError = (err: Error) => {
        cleanup();
        reject(err);
      };
      const cleanup = () => {
        stream.off('drain', onDrain);
        stream.off('error', onError);
      };
      stream.once('drain', onDrain);
      stream.once('error', onError);
    });
  }
}

export interface ZipEntryInput {
  filePath: string;
  entryName: string;
}

interface CentralDirRecord {
  nameBuf: Buffer;
  crc32: number;
  size: number;
  offset: number;
}

/**
 * Écrit une archive ZIP en streaming (méthode STORE = 0, idéale pour MP3/audio déjà compressés).
 * Consomme un minimum de RAM et de CPU (un seul fichier lu à la fois, sans bufferisation globale).
 */
export async function streamFilesAsZip(
  out: Writable,
  entries: ZipEntryInput[],
): Promise<void> {
  let offset = 0;
  const records: CentralDirRecord[] = [];
  const flags = 0x0808; // bit 3 = data descriptor, bit 11 = UTF-8 filename

  for (const entry of entries) {
    if (!fs.existsSync(entry.filePath)) continue;
    const nameBuf = Buffer.from(entry.entryName, 'utf8');
    const localHeaderOffset = offset;

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(flags, 6);
    localHeader.writeUInt16LE(0, 8);
    localHeader.writeUInt16LE(0, 10);
    localHeader.writeUInt16LE(0x5421, 12);
    localHeader.writeUInt32LE(0, 14);
    localHeader.writeUInt32LE(0, 18);
    localHeader.writeUInt32LE(0, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    await writeChunk(out, localHeader);
    await writeChunk(out, nameBuf);
    offset += 30 + nameBuf.length;

    let crc = 0;
    let size = 0;
    const readStream = fs.createReadStream(entry.filePath);
    for await (const chunk of readStream) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      crc = crc32Update(crc, buf);
      size += buf.length;
      await writeChunk(out, buf);
    }
    offset += size;

    const descriptor = Buffer.alloc(16);
    descriptor.writeUInt32LE(0x08074b50, 0);
    descriptor.writeUInt32LE(crc >>> 0, 4);
    descriptor.writeUInt32LE(size >>> 0, 8);
    descriptor.writeUInt32LE(size >>> 0, 12);
    await writeChunk(out, descriptor);
    offset += 16;

    records.push({
      nameBuf,
      crc32: crc >>> 0,
      size: size >>> 0,
      offset: localHeaderOffset,
    });
  }

  const cdOffset = offset;
  let cdSize = 0;
  for (const rec of records) {
    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(flags, 8);
    cd.writeUInt16LE(0, 10);
    cd.writeUInt16LE(0, 12);
    cd.writeUInt16LE(0x5421, 14);
    cd.writeUInt32LE(rec.crc32, 16);
    cd.writeUInt32LE(rec.size, 20);
    cd.writeUInt32LE(rec.size, 24);
    cd.writeUInt16LE(rec.nameBuf.length, 28);
    cd.writeUInt16LE(0, 30);
    cd.writeUInt16LE(0, 32);
    cd.writeUInt16LE(0, 34);
    cd.writeUInt16LE(0, 36);
    cd.writeUInt32LE(0, 38);
    cd.writeUInt32LE(rec.offset >>> 0, 42);

    await writeChunk(out, cd);
    await writeChunk(out, rec.nameBuf);
    cdSize += 46 + rec.nameBuf.length;
  }

  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(records.length, 8);
  eocd.writeUInt16LE(records.length, 10);
  eocd.writeUInt32LE(cdSize >>> 0, 12);
  eocd.writeUInt32LE(cdOffset >>> 0, 16);
  eocd.writeUInt16LE(0, 20);
  await writeChunk(out, eocd);
  out.end();
}
