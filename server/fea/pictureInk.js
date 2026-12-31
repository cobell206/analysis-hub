// Bitmap lettering and RGB PNG output for the surface picture.
import { crc32, deflateSync } from 'node:zlib';

function chunk(type, data) {
  const bytes = Buffer.alloc(data.length + 12);
  bytes.writeUInt32BE(data.length);
  bytes.write(type, 4);
  data.copy(bytes, 8);
  bytes.writeUInt32BE(crc32(bytes.subarray(4, -4)), bytes.length - 4);
  return bytes;
}

export function png({ width, height, pixels }) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  const rows = Buffer.alloc(height * (width * 3 + 1));
  for (let y = 0, i = 0, offset = 0; y < height; y++) {
    offset++;
    for (let x = 0; x < width; x++) {
      const rgb = pixels[i++];
      rows[offset++] = rgb >> 16;
      rows[offset++] = rgb >> 8;
      rows[offset++] = rgb;
    }
  }
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header),
    chunk('IDAT', deflateSync(rows, { level: 1 })), chunk('IEND', Buffer.alloc(0))]);
}

// Each row is a five-bit mask, with the high bit on the left.
const glyphs = {
  A: [14,17,17,31,17,17,17], B: [30,17,17,30,17,17,30], C: [14,17,16,16,16,17,14],
  D: [30,17,17,17,17,17,30], E: [31,16,16,30,16,16,31], F: [31,16,16,30,16,16,16],
  G: [14,17,16,23,17,17,15], H: [17,17,17,31,17,17,17], I: [14,4,4,4,4,4,14],
  J: [7,2,2,2,2,18,12], K: [17,18,20,24,20,18,17], L: [16,16,16,16,16,16,31],
  M: [17,27,21,21,17,17,17], N: [17,25,25,21,19,19,17], O: [14,17,17,17,17,17,14],
  P: [30,17,17,30,16,16,16], Q: [14,17,17,17,21,18,13], R: [30,17,17,30,20,18,17],
  S: [15,16,16,14,1,1,30], T: [31,4,4,4,4,4,4], U: [17,17,17,17,17,17,14],
  V: [17,17,17,17,10,10,4], W: [17,17,17,21,21,27,17], X: [17,17,10,4,10,17,17],
  Y: [17,17,10,4,4,4,4], Z: [31,1,2,4,8,16,31], Ø: [15,17,19,21,25,17,30],
  a: [0,0,14,1,15,17,15], b: [16,16,30,17,17,17,30], c: [0,0,15,16,16,16,15],
  d: [1,1,15,17,17,17,15], e: [0,0,14,17,31,16,15], f: [6,8,8,28,8,8,8],
  g: [0,15,17,17,15,1,14], h: [16,16,30,17,17,17,17], i: [4,0,12,4,4,4,14],
  j: [2,0,6,2,2,18,12], k: [16,16,18,20,24,20,18], l: [12,4,4,4,4,4,14],
  m: [0,0,26,21,21,21,21], n: [0,0,30,17,17,17,17], o: [0,0,14,17,17,17,14],
  p: [0,30,17,17,30,16,16], q: [0,15,17,17,15,1,1], r: [0,0,22,25,16,16,16],
  s: [0,0,15,16,14,1,30], t: [8,8,30,8,8,9,6], u: [0,0,17,17,17,19,13],
  v: [0,0,17,17,17,10,4], w: [0,0,17,17,21,21,10], x: [0,0,17,10,4,10,17],
  y: [0,17,17,17,15,1,14], z: [0,0,31,2,4,8,31], ø: [0,0,15,19,21,25,30],
  0: [14,17,19,21,25,17,14], 1: [4,12,4,4,4,4,14], 2: [14,17,1,6,8,16,31],
  3: [30,1,1,14,1,1,30], 4: [2,6,10,18,31,2,2], 5: [31,16,16,30,1,1,30],
  6: [14,16,16,30,17,17,14], 7: [31,1,2,4,8,8,8], 8: [14,17,17,14,17,17,14],
  9: [14,17,17,15,1,1,14], '.': [0,0,0,0,0,6,6], '-': [0,0,0,31,0,0,0],
  '/': [1,1,2,4,8,16,16], '%': [24,25,2,4,8,19,3], '(': [2,4,8,8,8,4,2],
  ')': [8,4,2,2,2,4,8], '+': [0,4,4,31,4,4,0], ':': [0,6,6,0,6,6,0],
  '>': [0,16,8,4,8,16,0], ',': [0,0,0,0,6,2,4], '=': [0,0,31,0,31,0,0], '?': [14,17,1,6,4,0,4], ' ': [],
};

export function rect({ pixels, width, height }, x, y, w, h, colour) {
  const left = Math.max(0, x), right = Math.min(width, x + w);
  if (left >= right) return;
  for (let row = Math.max(0, y); row < Math.min(height, y + h); row++)
    pixels.fill(colour, row * width + left, row * width + right);
}

export function text(image, x, y, value, size = image.size) {
  for (const letter of value) {
    if (x >= image.width) break;
    const rows = glyphs[letter] ?? glyphs['?'];
    for (let row = 0; row < rows.length; row++)
      for (let col = 0; col < 5; col++)
        if (rows[row] & (16 >> col)) rect(image, x + col * size, y + row * size, size, size, image.ink);
    x += 6 * size;
  }
}
