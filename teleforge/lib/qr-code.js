"use strict";
/*
 * Small QR code generator for short Telegram links.
 * Byte mode, error correction level L, versions 1 to 6 (up to 134 bytes).
 * Nothing leaves the server; the SVG can be placed in the install panel.
 */

const BLOCKS = {
  1: [[19, 7]],
  2: [[34, 10]],
  3: [[55, 15]],
  4: [[80, 20]],
  5: [[108, 26]],
  6: [[68, 18], [68, 18]]
};
const ALIGNMENT = {
  1: [],
  2: [6, 18],
  3: [6, 22],
  4: [6, 26],
  5: [6, 30],
  6: [6, 34]
};
const CAPACITY = { 1: 17, 2: 32, 3: 53, 4: 78, 5: 106, 6: 134 };
const MAX_BYTES = CAPACITY[6];

const GF_EXP = new Array(512);
const GF_LOG = new Array(256);
(() => {
  let value = 1;
  for (let index = 0; index < 255; index += 1) {
    GF_EXP[index] = value;
    GF_LOG[value] = index;
    value <<= 1;
    if (value & 0x100) value ^= 0x11d;
  }
  for (let index = 255; index < 512; index += 1) GF_EXP[index] = GF_EXP[index - 255];
})();

function gfMultiply(a, b) {
  if (!a || !b) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function reedSolomonDivisor(degree) {
  const result = new Array(degree).fill(0);
  result[degree - 1] = 1;
  let root = 1;
  for (let i = 0; i < degree; i += 1) {
    for (let j = 0; j < degree; j += 1) {
      result[j] = gfMultiply(result[j], root);
      if (j + 1 < degree) result[j] ^= result[j + 1];
    }
    root = gfMultiply(root, 2);
  }
  return result;
}

function reedSolomonRemainder(data, divisor) {
  const result = new Array(divisor.length).fill(0);
  for (const byte of data) {
    const factor = byte ^ result.shift();
    result.push(0);
    divisor.forEach((coef, index) => {
      result[index] ^= gfMultiply(coef, factor);
    });
  }
  return result;
}

function encodeData(text, version) {
  const blocks = BLOCKS[version];
  const dataCodewords = blocks.reduce((sum, block) => sum + block[0], 0);
  const capacityBits = dataCodewords * 8;
  const bytes = Buffer.from(text, "utf8");
  const bits = [];
  const pushBits = (value, length) => {
    for (let i = length - 1; i >= 0; i -= 1) bits.push((value >>> i) & 1);
  };
  pushBits(0x4, 4);
  pushBits(bytes.length, 8);
  for (const byte of bytes) pushBits(byte, 8);
  for (let i = 0; i < 4 && bits.length < capacityBits; i += 1) bits.push(0);
  while (bits.length % 8) bits.push(0);
  const data = [];
  for (let i = 0; i < bits.length; i += 8) {
    let value = 0;
    for (let j = 0; j < 8; j += 1) value = (value << 1) | bits[i + j];
    data.push(value);
  }
  let pad = true;
  while (data.length < dataCodewords) {
    data.push(pad ? 0xec : 0x11);
    pad = !pad;
  }
  const dataBlocks = [];
  const ecBlocks = [];
  let offset = 0;
  for (const [dataCount, ecCount] of blocks) {
    const chunk = data.slice(offset, offset + dataCount);
    offset += dataCount;
    dataBlocks.push(chunk);
    ecBlocks.push(reedSolomonRemainder(chunk, reedSolomonDivisor(ecCount)));
  }
  const output = [];
  const maxData = Math.max(...blocks.map((block) => block[0]));
  const maxEc = Math.max(...blocks.map((block) => block[1]));
  for (let i = 0; i < maxData; i += 1) {
    for (const block of dataBlocks) {
      if (i < block.length) output.push(block[i]);
    }
  }
  for (let i = 0; i < maxEc; i += 1) {
    for (const block of ecBlocks) {
      if (i < block.length) output.push(block[i]);
    }
  }
  return output;
}

function formatBits() {
  /* Level L uses format bits 01, mask 0. */
  const data = 0b01000;
  let remainder = data;
  for (let i = 0; i < 10; i += 1) remainder = (remainder << 1) ^ ((remainder >>> 9) * 0x537);
  return ((data << 10) | remainder) ^ 0x5412;
}

function buildMatrix(text) {
  const bytes = Buffer.byteLength(text, "utf8");
  if (!bytes || bytes > MAX_BYTES) throw new Error(`QR text must be between 1 and ${MAX_BYTES} bytes.`);
  const version = Object.keys(BLOCKS).map(Number).find((candidate) => bytes <= CAPACITY[candidate]);
  const size = 17 + version * 4;
  const modules = Array.from({ length: size }, () => new Array(size).fill(null));

  const set = (x, y, dark) => {
    if (x >= 0 && y >= 0 && x < size && y < size) modules[y][x] = Boolean(dark);
  };
  const drawFinder = (centerX, centerY) => {
    for (let dy = -4; dy <= 4; dy += 1) {
      for (let dx = -4; dx <= 4; dx += 1) {
        const distance = Math.max(Math.abs(dx), Math.abs(dy));
        set(centerX + dx, centerY + dy, distance === 3 || distance <= 1);
      }
    }
  };
  drawFinder(3, 3);
  drawFinder(size - 4, 3);
  drawFinder(3, size - 4);

  for (let i = 8; i < size - 8; i += 1) {
    const dark = i % 2 === 0;
    set(i, 6, dark);
    set(6, i, dark);
  }

  const centers = ALIGNMENT[version];
  for (const row of centers) {
    for (const col of centers) {
      if ((row === 6 && col === 6) || (row === 6 && col === size - 7) || (row === size - 7 && col === 6)) continue;
      for (let dy = -2; dy <= 2; dy += 1) {
        for (let dx = -2; dx <= 2; dx += 1) {
          const distance = Math.max(Math.abs(dx), Math.abs(dy));
          set(col + dx, row + dy, distance === 0 || distance === 2);
        }
      }
    }
  }

  /* Reserve format areas and the dark module. */
  for (let i = 0; i < 9; i += 1) {
    if (i !== 6) {
      if (modules[8][i] === null) set(i, 8, false);
      if (modules[i][8] === null) set(8, i, false);
    }
  }
  for (let i = 0; i < 8; i += 1) {
    if (modules[8][size - 1 - i] === null) set(size - 1 - i, 8, false);
  }
  for (let i = 0; i < 8; i += 1) {
    if (modules[size - 1 - i][8] === null) set(8, size - 1 - i, false);
  }
  set(8, size - 8, true);

  const bits = encodeData(text, version);
  let bitIndex = 0;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vert = 0; vert < size; vert += 1) {
      const upward = ((right + 1) & 2) === 0;
      const y = upward ? size - 1 - vert : vert;
      for (let j = 0; j < 2; j += 1) {
        const x = right - j;
        if (modules[y][x] !== null) continue;
        let bit = bitIndex < bits.length * 8 ? (bits[bitIndex >> 3] >>> (7 - (bitIndex & 7))) & 1 : 0;
        bitIndex += 1;
        if ((x + y) % 2 === 0) bit ^= 1;
        modules[y][x] = Boolean(bit);
      }
    }
  }

  const fmt = formatBits();
  const formatBit = (index) => (fmt >>> index) & 1;
  for (let i = 0; i <= 5; i += 1) set(i, 8, formatBit(i));
  set(7, 8, formatBit(6));
  set(8, 8, formatBit(7));
  set(8, 7, formatBit(8));
  for (let i = 9; i < 15; i += 1) set(8, 14 - i, formatBit(i));
  for (let i = 0; i < 8; i += 1) set(size - 1 - i, 8, formatBit(i));
  for (let i = 8; i < 15; i += 1) set(8, size - 15 + i, formatBit(i));
  set(8, size - 8, true);
  return modules;
}

function qrSvg(text, { label = "QR code", scale = 6 } = {}) {
  const modules = buildMatrix(text);
  const quiet = 4;
  const size = modules.length + quiet * 2;
  let path = "";
  for (let y = 0; y < modules.length; y += 1) {
    for (let x = 0; x < modules.length; x += 1) {
      if (modules[y][x]) path += `M${x + quiet} ${y + quiet}h1v1h-1z`;
    }
  }
  const pixels = size * scale;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" width="${pixels}" height="${pixels}" role="img" aria-label="${String(label).replace(/[&<>"']/g, "")}" shape-rendering="crispEdges"><rect width="${size}" height="${size}" fill="#fff"/><path d="${path}" fill="#000"/></svg>`;
}

module.exports = { buildMatrix, qrSvg, MAX_BYTES };
