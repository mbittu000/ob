import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

const ROOT = process.cwd();
const OUT_DIR = path.resolve(ROOT, "..", "dist");
const OUT_ZIP = path.join(OUT_DIR, "onsync.zip");
const FILES = ["main.js", "manifest.json", "styles.css"];

for (const file of FILES) {
  if (!fs.existsSync(path.join(ROOT, file))) {
    console.error(`Missing required build file: ${file}. Run "npm run build" first.`);
    process.exit(1);
  }
}

fs.mkdirSync(OUT_DIR, { recursive: true });

// Build a standard PKZIP archive with DEFLATE compression using Node built-ins.
const crcTable = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) {
    c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  crcTable[n] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

const localParts = [];
const centralParts = [];
let offset = 0;

for (const file of FILES) {
  const raw = fs.readFileSync(path.join(ROOT, file));
  const compressed = zlib.deflateRawSync(raw);
  const crc = crc32(raw);
  const entryName = Buffer.from(`onsync/${file}`, "utf8");

  const localHeader = Buffer.alloc(30);
  localHeader.writeUInt32LE(0x04034b50, 0); // Local file header signature
  localHeader.writeUInt16LE(20, 4); // Version needed (2.0)
  localHeader.writeUInt16LE(0x0800, 6); // UTF-8 flag
  localHeader.writeUInt16LE(8, 8); // Compression: Deflate
  localHeader.writeUInt16LE(0, 10); // Mod time
  localHeader.writeUInt16LE(0x5421, 12); // Mod date
  localHeader.writeUInt32LE(crc, 14);
  localHeader.writeUInt32LE(compressed.length, 18);
  localHeader.writeUInt32LE(raw.length, 22);
  localHeader.writeUInt16LE(entryName.length, 26);
  localHeader.writeUInt16LE(0, 28); // Extra len

  localParts.push(localHeader, entryName, compressed);

  const centralHeader = Buffer.alloc(46);
  centralHeader.writeUInt32LE(0x02014b50, 0); // Central directory signature
  centralHeader.writeUInt16LE(20, 4); // Version made by
  centralHeader.writeUInt16LE(20, 6); // Version needed
  centralHeader.writeUInt16LE(0x0800, 8); // UTF-8 flag
  centralHeader.writeUInt16LE(8, 10); // Compression: Deflate
  centralHeader.writeUInt16LE(0, 12); // Mod time
  centralHeader.writeUInt16LE(0x5421, 14); // Mod date
  centralHeader.writeUInt32LE(crc, 16);
  centralHeader.writeUInt32LE(compressed.length, 20);
  centralHeader.writeUInt32LE(raw.length, 24);
  centralHeader.writeUInt16LE(entryName.length, 28);
  centralHeader.writeUInt16LE(0, 30); // Extra len
  centralHeader.writeUInt16LE(0, 32); // Comment len
  centralHeader.writeUInt16LE(0, 34); // Disk start
  centralHeader.writeUInt16LE(0, 36); // Internal attrs
  centralHeader.writeUInt32LE(0, 38); // External attrs
  centralHeader.writeUInt32LE(offset, 42); // Local header offset

  centralParts.push(centralHeader, entryName);
  offset += localHeader.length + entryName.length + compressed.length;
}

const centralDir = Buffer.concat(centralParts);
const eocd = Buffer.alloc(22);
eocd.writeUInt32LE(0x06054b50, 0); // End of central directory signature
eocd.writeUInt16LE(0, 4); // Disk number
eocd.writeUInt16LE(0, 6); // Central dir start disk
eocd.writeUInt16LE(FILES.length, 8);
eocd.writeUInt16LE(FILES.length, 10);
eocd.writeUInt32LE(centralDir.length, 12);
eocd.writeUInt32LE(offset, 16);
eocd.writeUInt16LE(0, 20); // Comment len

const archive = Buffer.concat([...localParts, centralDir, eocd]);
fs.writeFileSync(OUT_ZIP, archive);

console.log(`Created ${OUT_ZIP} (${(archive.length / 1024).toFixed(1)} KB)`);
