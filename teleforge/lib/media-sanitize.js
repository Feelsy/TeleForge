"use strict";
/*
 * Upload media checks and cleanup for TeleForge.
 * Validates PNG, JPEG, WebP, GIF, MP4, and WebM uploads, strips hidden
 * metadata where the format allows it, and blocks malware test files and
 * executable content. Uses only Node.js built-ins.
 */

const zlib = require("node:zlib");

const SUPPORTED = new Set(["image/png", "image/jpeg", "image/webp", "image/gif", "video/mp4", "video/webm"]);
const EICAR = "X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*";
const MAX_SCAN_BYTES = 16 * 1024 * 1024;

let crcTable = null;
function crc32(buffer) {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n += 1) {
      let c = n;
      for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[n] = c >>> 0;
    }
  }
  let c = 0xffffffff;
  for (let i = 0; i < buffer.length; i += 1) c = crcTable[(c ^ buffer[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function badFile(message) {
  const error = new Error(message || "File content does not match the declared photo or video format.");
  error.status = 400;
  error.safe = true;
  return error;
}

function hasMagic(buffer, mimeType) {
  switch (mimeType) {
    case "image/png":
      return buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    case "image/jpeg":
      return buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
    case "image/webp":
      return buffer.length >= 12 && buffer.subarray(0, 4).toString("ascii") === "RIFF" && buffer.subarray(8, 12).toString("ascii") === "WEBP";
    case "image/gif": {
      if (buffer.length < 6) return false;
      const head = buffer.subarray(0, 6).toString("ascii");
      return head === "GIF87a" || head === "GIF89a";
    }
    case "video/mp4":
      return buffer.length >= 12 && buffer.subarray(4, 8).toString("ascii") === "ftyp";
    case "video/webm":
      return buffer.length >= 4 && buffer[0] === 0x1a && buffer[1] === 0x45 && buffer[2] === 0xdf && buffer[3] === 0xa3;
    default:
      return false;
  }
}

/* Reject test viruses, executables, and script pages before any format work. */
function assertNoMalware(buffer, mimeType) {
  if (buffer.includes(Buffer.from(EICAR, "ascii"))) {
    throw badFile("This file was blocked by the malware check.");
  }
  const head = buffer.subarray(0, 64);
  const executable = (head.length >= 2 && head[0] === 0x4d && head[1] === 0x5a)
    || (head.length >= 4 && head[0] === 0x7f && head[1] === 0x45 && head[2] === 0x4c && head[3] === 0x46)
    || (head.length >= 4 && (
      head.subarray(0, 4).equals(Buffer.from([0xfe, 0xed, 0xfa, 0xce]))
      || head.subarray(0, 4).equals(Buffer.from([0xce, 0xfa, 0xed, 0xfe]))
      || head.subarray(0, 4).equals(Buffer.from([0xfe, 0xed, 0xfa, 0xcf]))
      || head.subarray(0, 4).equals(Buffer.from([0xcf, 0xfa, 0xed, 0xfe]))
      || head.subarray(0, 4).equals(Buffer.from([0xca, 0xfe, 0xba, 0xbe]))
    ));
  if (executable) throw badFile("This file was blocked by the malware check.");
  /* An image or video cannot start with a text page or script. */
  const text = buffer.subarray(0, 512).toString("latin1").replace(/^\uFEFF/, "").trimStart().slice(0, 80).toLowerCase();
  if (/^(?:<!doctype\s+html|<html\b|<script\b|<svg\b|<\?php|#!\/)/.test(text)) {
    throw badFile("This file was blocked by the malware check.");
  }
  if (buffer.length > MAX_SCAN_BYTES) throw badFile("File is too large to scan.");
}

/* ---------- PNG ---------- */
function pngChannels(colorType) {
  return { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[colorType] || 0;
}

function pngDataLength(width, height, bitDepth, colorType, interlace) {
  const channels = pngChannels(colorType);
  if (!channels) return -1;
  const rowBytes = (passWidth) => Math.ceil((passWidth * channels * bitDepth) / 8);
  if (interlace === 0) return (rowBytes(width) + 1) * height;
  if (interlace !== 1) return -1;
  const passes = [
    [0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4],
    [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]
  ];
  let total = 0;
  for (const [x0, y0, dx, dy] of passes) {
    const passWidth = Math.ceil((width - x0) / dx);
    const passHeight = Math.ceil((height - y0) / dy);
    if (passWidth > 0 && passHeight > 0) total += (rowBytes(passWidth) + 1) * passHeight;
  }
  return total;
}

function pngChunk(type, data) {
  const name = Buffer.from(type, "ascii");
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  name.copy(out, 4);
  data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}

function sanitizePng(buffer) {
  const signature = buffer.subarray(0, 8);
  const kept = [];
  const idat = [];
  let ihdr = null;
  let palette = null;
  let transparency = null;
  let seenIdat = false;
  let ended = false;
  let removed = 0;
  let offset = 8;
  while (offset + 12 <= buffer.length) {
    const length = buffer.readUInt32BE(offset);
    if (length > 0x7fffffff || offset + 12 + length > buffer.length) throw badFile("This image file is damaged or not valid.");
    const type = buffer.subarray(offset + 4, offset + 8).toString("ascii");
    if (!/^[A-Za-z]{4}$/.test(type)) throw badFile("This image file is damaged or not valid.");
    const dataStart = offset + 8;
    const data = buffer.subarray(dataStart, dataStart + length);
    const expectedCrc = buffer.readUInt32BE(dataStart + length);
    if (crc32(buffer.subarray(offset + 4, dataStart + length)) !== expectedCrc) {
      throw badFile("This image file is damaged or not valid.");
    }
    offset = dataStart + length + 4;
    if (!ihdr) {
      if (type !== "IHDR" || length !== 13) throw badFile("This image file is damaged or not valid.");
      ihdr = Buffer.from(data);
      continue;
    }
    if (type === "IEND") {
      if (length !== 0) throw badFile("This image file is damaged or not valid.");
      ended = true;
      break;
    }
    if (type === "IDAT") {
      if (seenIdat && (type === "PLTE" || type === "tRNS")) throw badFile("This image file is damaged or not valid.");
      idat.push(Buffer.from(data));
      seenIdat = true;
      continue;
    }
    if (seenIdat) {
      removed += 1;
      continue;
    }
    if (type === "PLTE") {
      if (palette || length < 3 || length > 768 || length % 3 !== 0) throw badFile("This image file is damaged or not valid.");
      palette = Buffer.from(data);
      continue;
    }
    if (type === "tRNS") {
      if (transparency || transparency === null) transparency = Buffer.from(data);
      continue;
    }
    /* Text, EXIF, timestamps, color profiles, and private chunks are removed. */
    removed += 1;
  }
  if (!ihdr || !ended || !idat.length) throw badFile("This image file is damaged or not valid.");
  const width = ihdr.readUInt32BE(0);
  const height = ihdr.readUInt32BE(4);
  const bitDepth = ihdr[8];
  const colorType = ihdr[9];
  const compression = ihdr[10];
  const filter = ihdr[11];
  const interlace = ihdr[12];
  const allowedDepths = { 0: [1, 2, 4, 8, 16], 2: [8, 16], 3: [1, 2, 4, 8], 4: [8, 16], 6: [8, 16] };
  if (!width || !height || width > 100000 || height > 100000) throw badFile("This image file is damaged or not valid.");
  if (!allowedDepths[colorType] || !allowedDepths[colorType].includes(bitDepth) || compression !== 0 || filter !== 0 || interlace > 1) {
    throw badFile("This image file is damaged or not valid.");
  }
  if (colorType === 3 && !palette) throw badFile("This image file is damaged or not valid.");
  if (palette && colorType !== 3) palette = null;
  if (transparency && colorType === 3 && palette && transparency.length > palette.length / 3) throw badFile("This image file is damaged or not valid.");
  /* Check the unpacked size before inflating, so a small compressed file cannot use gigabytes of memory. */
  const expected = pngDataLength(width, height, bitDepth, colorType, interlace);
  const MAX_PNG_OUTPUT = 64 * 1024 * 1024;
  if (expected < 0 || expected > MAX_PNG_OUTPUT) throw badFile("This image is too large to process.");
  /* Unpack and repack the pixels. This proves the image data is real and drops hidden trailing data. */
  let pixels;
  try {
    pixels = zlib.inflateSync(Buffer.concat(idat), { maxOutputLength: expected });
  } catch (error) {
    throw badFile("This image file is damaged or not valid.");
  }
  if (pixels.length !== expected) throw badFile("This image file is damaged or not valid.");
  const packed = zlib.deflateSync(pixels, { level: 9 });
  kept.push(signature, pngChunk("IHDR", ihdr));
  if (palette) kept.push(pngChunk("PLTE", palette));
  if (transparency) kept.push(pngChunk("tRNS", transparency));
  kept.push(pngChunk("IDAT", packed), pngChunk("IEND", Buffer.alloc(0)));
  return { buffer: Buffer.concat(kept), removedMetadata: removed };
}

/* ---------- JPEG ---------- */
function sanitizeJpeg(buffer) {
  if (buffer[0] !== 0xff || buffer[1] !== 0xd8) throw badFile("File content does not match the declared photo or video format.");
  const out = [Buffer.from([0xff, 0xd8])];
  let removed = 0;
  let hasFrame = false;
  let hasScan = false;
  let ended = false;
  let pos = 2;
  const standalone = (marker) => marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7);
  const isSof = (marker) => marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
  while (pos < buffer.length) {
    if (buffer[pos] !== 0xff) throw badFile("This image file is damaged or not valid.");
    while (pos < buffer.length && buffer[pos] === 0xff) pos += 1;
    if (pos >= buffer.length) break;
    const marker = buffer[pos];
    pos += 1;
    if (marker === 0xd9) {
      out.push(Buffer.from([0xff, 0xd9]));
      ended = true;
      break;
    }
    if (marker === 0xd8) throw badFile("This image file is damaged or not valid.");
    if (standalone(marker)) {
      out.push(Buffer.from([0xff, marker]));
      continue;
    }
    if (pos + 2 > buffer.length) throw badFile("This image file is damaged or not valid.");
    const length = buffer.readUInt16BE(pos);
    if (length < 2 || pos + length > buffer.length) throw badFile("This image file is damaged or not valid.");
    const body = buffer.subarray(pos + 2, pos + length);
    const segmentEnd = pos + length;
    /* Drop EXIF, XMP, IPTC, comments, and other APP1-APP15 metadata. Keep a plain JFIF APP0. */
    if ((marker >= 0xe1 && marker <= 0xef) || marker === 0xfe) {
      removed += 1;
      pos = segmentEnd;
      continue;
    }
    if (isSof(marker)) hasFrame = true;
    out.push(Buffer.from([0xff, marker]), buffer.subarray(pos, pos + 2), Buffer.from(body));
    pos = segmentEnd;
    if (marker === 0xda) {
      hasScan = true;
      /* Copy entropy-coded scan data, keeping byte stuffing and restart markers. */
      const start = pos;
      while (pos < buffer.length) {
        if (buffer[pos] !== 0xff) {
          pos += 1;
          continue;
        }
        if (pos + 1 >= buffer.length) break;
        const next = buffer[pos + 1];
        if (next === 0x00 || (next >= 0xd0 && next <= 0xd7)) {
          pos += 2;
          continue;
        }
        if (next === 0xff) {
          pos += 1;
          continue;
        }
        break;
      }
      if (pos > start) out.push(buffer.subarray(start, pos));
    }
  }
  if (!ended || !hasFrame || !hasScan) throw badFile("This image file is damaged or not valid.");
  return { buffer: Buffer.concat(out), removedMetadata: removed };
}

/* ---------- WebP ---------- */
function webpChunk(type, data) {
  const pad = data.length % 2;
  const out = Buffer.alloc(8 + data.length + pad);
  out.write(type, 0, 4, "ascii");
  out.writeUInt32LE(data.length, 4);
  data.copy(out, 8);
  return out;
}

function sanitizeWebp(buffer) {
  if (buffer.length < 16) throw badFile("This image file is damaged or not valid.");
  const declared = buffer.readUInt32LE(4);
  if (declared < 4 || declared + 8 > buffer.length) throw badFile("This image file is damaged or not valid.");
  const end = 8 + declared;
  const chunks = [];
  let removed = 0;
  let offset = 12;
  let hasImage = false;
  let hasVp8x = false;
  while (offset + 8 <= end) {
    const type = buffer.subarray(offset, offset + 4).toString("ascii");
    if (!/^[A-Za-z0-9 ]{4}$/.test(type)) throw badFile("This image file is damaged or not valid.");
    const size = buffer.readUInt32LE(offset + 4);
    const dataStart = offset + 8;
    if (dataStart + size > end) throw badFile("This image file is damaged or not valid.");
    const data = Buffer.from(buffer.subarray(dataStart, dataStart + size));
    offset = dataStart + size + (size % 2);
    if (type === "EXIF" || type === "XMP ") {
      removed += 1;
      continue;
    }
    if (type === "VP8X") {
      if (data.length !== 10) throw badFile("This image file is damaged or not valid.");
      hasVp8x = true;
      /* Clear the EXIF and XMP flag bits. */
      data[0] &= ~0x0c;
      chunks.push({ type, data });
      continue;
    }
    if (type === "VP8 " || type === "VP8L" || type === "ANMF") hasImage = true;
    if (["VP8 ", "VP8L", "ANIM", "ANMF", "ALPH", "ICCP", "VP8X"].includes(type)) chunks.push({ type, data });
    else removed += 1;
  }
  if (offset !== end || !hasImage) throw badFile("This image file is damaged or not valid.");
  if (!hasVp8x && chunks.some((chunk) => chunk.type === "ANIM" || chunk.type === "ANMF" || chunk.type === "ALPH")) {
    throw badFile("This image file is damaged or not valid.");
  }
  const body = Buffer.concat([Buffer.from("WEBP", "ascii"), ...chunks.map((chunk) => webpChunk(chunk.type, chunk.data))]);
  const header = Buffer.alloc(8);
  header.write("RIFF", 0, 4, "ascii");
  header.writeUInt32LE(body.length, 4);
  return { buffer: Buffer.concat([header, body]), removedMetadata: removed };
}

/* ---------- GIF ---------- */
function gifSubBlocks(buffer, offset) {
  let pos = offset;
  while (pos < buffer.length) {
    const size = buffer[pos];
    pos += 1;
    if (size === 0) return pos;
    if (pos + size > buffer.length) throw badFile("This image file is damaged or not valid.");
    pos += size;
  }
  throw badFile("This image file is damaged or not valid.");
}

function sanitizeGif(buffer) {
  if (buffer.length < 14) throw badFile("This image file is damaged or not valid.");
  const out = [Buffer.from(buffer.subarray(0, 6))];
  const width = buffer.readUInt16LE(6);
  const height = buffer.readUInt16LE(8);
  if (!width || !height) throw badFile("This image file is damaged or not valid.");
  const packed = buffer[10];
  let pos = 13;
  let removed = 0;
  const globalColors = (packed & 0x80) ? 3 * (2 << (packed & 0x07)) : 0;
  if (pos + globalColors > buffer.length) throw badFile("This image file is damaged or not valid.");
  out.push(Buffer.from(buffer.subarray(6, pos + globalColors)));
  pos += globalColors;
  let hasImage = false;
  let ended = false;
  while (pos < buffer.length) {
    const block = buffer[pos];
    if (block === 0x3b) {
      out.push(Buffer.from([0x3b]));
      ended = true;
      break;
    }
    if (block === 0x2c) {
      if (pos + 10 > buffer.length) throw badFile("This image file is damaged or not valid.");
      const imagePacked = buffer[pos + 9];
      const localColors = (imagePacked & 0x80) ? 3 * (2 << (imagePacked & 0x07)) : 0;
      const headerEnd = pos + 10 + localColors;
      if (headerEnd + 1 > buffer.length) throw badFile("This image file is damaged or not valid.");
      out.push(Buffer.from(buffer.subarray(pos, headerEnd + 1)));
      const dataEnd = gifSubBlocks(buffer, headerEnd + 1);
      out.push(Buffer.from(buffer.subarray(headerEnd + 1, dataEnd)));
      pos = dataEnd;
      hasImage = true;
      continue;
    }
    if (block === 0x21) {
      if (pos + 2 > buffer.length) throw badFile("This image file is damaged or not valid.");
      const label = buffer[pos + 1];
      const blockEnd = gifSubBlocks(buffer, pos + 2);
      if (label === 0xf9) {
        /* Graphic control extension: keep frame timing and transparency. */
        out.push(Buffer.from(buffer.subarray(pos, blockEnd)));
      } else {
        /* Comments, XMP/application data, and plain-text extensions can carry hidden metadata. */
        removed += 1;
      }
      pos = blockEnd;
      continue;
    }
    throw badFile("This image file is damaged or not valid.");
  }
  if (!ended || !hasImage) throw badFile("This image file is damaged or not valid.");
  return { buffer: Buffer.concat(out), removedMetadata: removed };
}

/* ---------- Video containers: keep bytes, validate header and scan for malware ---------- */
function sanitizeMp4(buffer) {
  const size = buffer.readUInt32BE(0);
  const type = buffer.subarray(4, 8).toString("ascii");
  if (type !== "ftyp" || size < 8 || size > buffer.length) throw badFile("File content does not match the declared photo or video format.");
  return { buffer: Buffer.from(buffer), removedMetadata: 0 };
}

function sanitizeWebm(buffer) {
  if (buffer.length < 4) throw badFile("File content does not match the declared photo or video format.");
  return { buffer: Buffer.from(buffer), removedMetadata: 0 };
}

function sanitizeMedia(input, rawMimeType) {
  if (!Buffer.isBuffer(input)) throw badFile("Invalid media payload.");
  const mimeType = String(rawMimeType || "").trim().toLowerCase();
  if (!SUPPORTED.has(mimeType)) throw badFile("Unsupported file format.");
  if (!input.length) throw badFile("File content does not match the declared photo or video format.");
  assertNoMalware(input, mimeType);
  if (!hasMagic(input, mimeType)) throw badFile("File content does not match the declared photo or video format.");
  let result;
  switch (mimeType) {
    case "image/png": result = sanitizePng(input); break;
    case "image/jpeg": result = sanitizeJpeg(input); break;
    case "image/webp": result = sanitizeWebp(input); break;
    case "image/gif": result = sanitizeGif(input); break;
    case "video/mp4": result = sanitizeMp4(input); break;
    case "video/webm": result = sanitizeWebm(input); break;
    default: throw badFile("Unsupported file format.");
  }
  return {
    buffer: result.buffer,
    mimeType,
    size: result.buffer.length,
    removedMetadata: result.removedMetadata
  };
}

module.exports = { sanitizeMedia, SUPPORTED };
