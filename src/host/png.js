import { deflateSync } from 'node:zlib';

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE(crc32(body), body.length + 4);
  return out;
}

/** Encodes RGBA pixels as a PNG, optionally magnified by an integer `scale`. */
export function encodePng(rgba, width, height, scale = 1) {
  if (![width, height, scale].every((n) => Number.isSafeInteger(n) && n > 0)) {
    throw new RangeError('PNG dimensions and scale must be positive integers');
  }
  if (rgba.length !== width * height * 4) throw new RangeError('pixel data does not match PNG dimensions');
  const w = width * scale;
  const h = height * scale;
  if ((w * 4 + 1) * h > 256 * 1024 * 1024) throw new RangeError('scaled PNG exceeds 256 MiB of uncompressed data');
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y += 1) {
    const row = y * (w * 4 + 1) + 1;
    const src = Math.floor(y / scale) * width * 4;
    for (let x = 0; x < w; x += 1) {
      const from = src + Math.floor(x / scale) * 4;
      raw[row + x * 4] = rgba[from];
      raw[row + x * 4 + 1] = rgba[from + 1];
      raw[row + x * 4 + 2] = rgba[from + 2];
      raw[row + x * 4 + 3] = rgba[from + 3];
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(w, 0);
  header.writeUInt32BE(h, 4);
  header.set([8, 6, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}
