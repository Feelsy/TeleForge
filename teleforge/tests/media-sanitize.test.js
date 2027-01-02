"use strict";
/*
 * Tests for upload media cleanup and malware checks.
 * Run with: node --test tests/media-sanitize.test.js
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const zlib = require("node:zlib");
const { sanitizeMedia } = require("../lib/media-sanitize");

function crc32(buffer) {
  let crc = 0xffffffff;
  for (let i = 0; i < buffer.length; i += 1) {
    crc ^= buffer[i];
    for (let k = 0; k < 8; k += 1) crc = crc & 1 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 4, "ascii");
  Buffer.from(data).copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}

function samplePng(extraChunks = []) {
  const width = 2;
  const height = 2;
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const pixels = Buffer.from([
    0, 255, 0, 0, 255, 0, 255, 0, 255,
    0, 0, 0, 255, 255, 255, 255, 255, 0
  ]);
  const idat = zlib.deflateSync(pixels);
  const chunks = [
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", ihdr),
    ...extraChunks.map(([type, data]) => pngChunk(type, data)),
    pngChunk("IDAT", idat),
    pngChunk("IEND", Buffer.alloc(0))
  ];
  return Buffer.concat(chunks);
}

function pngText(secret) {
  return ["tEXt", Buffer.from(`Comment\0${secret}`, "latin1")];
}

test("PNG metadata is stripped and pixel data stays decodable", () => {
  const original = samplePng([pngText("private camera note")]);
  const result = sanitizeMedia(original, "image/png");
  assert.equal(result.mimeType, "image/png");
  assert.ok(result.removedMetadata >= 1);
  assert.equal(result.buffer.includes("private camera note"), false);
  assert.equal(result.buffer.includes("tEXt"), false);
  assert.equal(result.buffer.includes("eXIf"), false);
  /* Parse the rebuilt PNG: only IHDR, IDAT, IEND remain, and inflated pixels match. */
  const types = [];
  const idat = [];
  let offset = 8;
  while (offset < result.buffer.length) {
    const length = result.buffer.readUInt32BE(offset);
    const type = result.buffer.subarray(offset + 4, offset + 8).toString("ascii");
    types.push(type);
    if (type === "IDAT") idat.push(result.buffer.subarray(offset + 8, offset + 8 + length));
    offset += 12 + length;
  }
  assert.deepEqual(types, ["IHDR", "IDAT", "IEND"]);
  const pixels = zlib.inflateSync(Buffer.concat(idat));
  assert.equal(pixels.length, 18);
  assert.deepEqual(pixels.subarray(0, 4), Buffer.from([0, 255, 0, 0]));
});

test("PNG with a bad checksum is rejected", () => {
  const png = samplePng([pngText("x")]);
  png[png.length - 1] ^= 0xff;
  assert.throws(() => sanitizeMedia(png, "image/png"), /damaged|not match/i);
});

function jpegSegment(marker, body) {
  const out = Buffer.alloc(2 + 2 + body.length);
  out[0] = 0xff;
  out[1] = marker;
  out.writeUInt16BE(body.length + 2, 2);
  body.copy(out, 4);
  return out;
}

function sampleJpeg() {
  return Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    jpegSegment(0xe0, Buffer.from("JFIF\0\x01\x01\0\0\x01\0\x01\0\0", "latin1")),
    jpegSegment(0xe1, Buffer.from("Exif\0\0GPS-Secret-Location", "latin1")),
    jpegSegment(0xfe, Buffer.from("private comment", "latin1")),
    jpegSegment(0xdb, Buffer.from([0, 1, 2, 3])),
    jpegSegment(0xc0, Buffer.from([8, 0, 2, 0, 2, 1, 1, 0x11, 0])),
    jpegSegment(0xda, Buffer.from([1, 1, 0, 0, 63, 0])),
    Buffer.from([0x12, 0x34, 0xff, 0x00, 0x56, 0x78]),
    Buffer.from([0xff, 0xd9]),
    Buffer.from("JUNK-AFTER-EOI")
  ]);
}

test("JPEG metadata and trailing bytes are stripped while image data stays", () => {
  const result = sanitizeMedia(sampleJpeg(), "image/jpeg");
  assert.equal(result.buffer[0], 0xff);
  assert.equal(result.buffer[1], 0xd8);
  assert.equal(result.buffer.includes("GPS-Secret-Location"), false);
  assert.equal(result.buffer.includes("private comment"), false);
  assert.match(result.buffer.toString("latin1"), /JFIF/);
  assert.equal(result.buffer.toString("latin1").endsWith("JUNK-AFTER-EOI"), false);
  assert.equal(result.buffer[result.buffer.length - 2], 0xff);
  assert.equal(result.buffer[result.buffer.length - 1], 0xd9);
  assert.ok(result.buffer.includes(Buffer.from([0x12, 0x34, 0xff, 0x00, 0x56, 0x78])));
  assert.equal(result.removedMetadata, 2);
});

function riffChunk(type, data) {
  const pad = data.length % 2;
  const out = Buffer.alloc(8 + data.length + pad);
  out.write(type, 0, 4, "ascii");
  out.writeUInt32LE(data.length, 4);
  Buffer.from(data).copy(out, 8);
  return out;
}

function sampleWebp() {
  const vp8x = Buffer.alloc(10);
  vp8x[0] = 0x0c; // EXIF and XMP flags set
  vp8x.writeUIntLE(1, 4, 3);
  vp8x.writeUIntLE(1, 7, 3);
  const body = Buffer.concat([
    Buffer.from("WEBP", "ascii"),
    riffChunk("VP8X", vp8x),
    riffChunk("VP8L", Buffer.from([0x2f, 0, 0, 0, 0])),
    riffChunk("EXIF", Buffer.from("Exif-Secret", "latin1")),
    riffChunk("XMP ", Buffer.from("<x:xmpmeta>Secret</x:xmpmeta>", "latin1"))
  ]);
  const header = Buffer.alloc(8);
  header.write("RIFF", 0, 4, "ascii");
  header.writeUInt32LE(body.length, 4);
  return Buffer.concat([header, body]);
}

test("WebP EXIF and XMP chunks are removed and flags are cleared", () => {
  const result = sanitizeMedia(sampleWebp(), "image/webp");
  assert.equal(result.removedMetadata, 2);
  assert.equal(result.buffer.includes("Exif-Secret"), false);
  assert.equal(result.buffer.includes("xmpmeta"), false);
  assert.equal(result.buffer.subarray(0, 4).toString("ascii"), "RIFF");
  assert.equal(result.buffer.readUInt32LE(4), result.buffer.length - 8);
  assert.ok(result.buffer.includes("VP8L"));
  const vp8xOffset = result.buffer.indexOf("VP8X");
  assert.equal(result.buffer[vp8xOffset + 8] & 0x0c, 0, "EXIF and XMP flag bits are cleared");
});

function sampleGif() {
  const header = Buffer.from("GIF89a", "ascii");
  const lsd = Buffer.from([2, 0, 2, 0, 0x80, 0, 0]); // 2x2, global color table of 2 colors
  const gct = Buffer.from([0, 0, 0, 255, 255, 255]);
  const comment = Buffer.concat([Buffer.from([0x21, 0xfe, 6]), Buffer.from("SECRET", "ascii"), Buffer.from([0])]);
  const image = Buffer.from([0x2c, 0, 0, 0, 0, 2, 0, 2, 0, 0, 2, 2, 0x44, 0x01, 0]);
  const trailer = Buffer.from([0x3b]);
  return Buffer.concat([header, lsd, gct, comment, image, trailer, Buffer.from("TRAILING", "ascii")]);
}

test("GIF comment extensions and trailing junk are removed", () => {
  const result = sanitizeMedia(sampleGif(), "image/gif");
  assert.ok(result.removedMetadata >= 1);
  assert.equal(result.buffer.includes("SECRET"), false);
  assert.equal(result.buffer.includes("TRAILING"), false);
  assert.equal(result.buffer[result.buffer.length - 1], 0x3b);
  assert.ok(result.buffer.includes("GIF89a"));
});

test("PNG files with oversized dimensions are rejected before inflating", () => {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(100000, 0);
  ihdr.writeUInt32BE(100000, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", zlib.deflateSync(Buffer.from([0]))),
    pngChunk("IEND", Buffer.alloc(0))
  ]);
  assert.throws(() => sanitizeMedia(png, "image/png"), /too large to process/i);
});

test("GIF without a trailer is rejected", () => {
  const gif = sampleGif();
  assert.throws(() => sanitizeMedia(gif.subarray(0, gif.length - 9), "image/gif"), /damaged|not match/i);
});

test("video containers are accepted with their header and no metadata count", () => {
  const mp4 = Buffer.alloc(16);
  mp4.writeUInt32BE(16, 0);
  mp4.write("ftyp", 4, 4, "ascii");
  const mp4Result = sanitizeMedia(mp4, "video/mp4");
  assert.equal(mp4Result.size, 16);
  assert.equal(mp4Result.removedMetadata, 0);

  const webm = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x01, 0x00, 0x00, 0x00]);
  const webmResult = sanitizeMedia(webm, "video/webm");
  assert.deepEqual(webmResult.buffer, webm);
  assert.equal(webmResult.removedMetadata, 0);
});

test("malware test strings and executables are blocked", () => {
  const eicar = "X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*";
  const mp4 = Buffer.alloc(16);
  mp4.writeUInt32BE(16, 0);
  mp4.write("ftyp", 4, 4, "ascii");
  const infected = Buffer.concat([mp4, Buffer.from(eicar, "ascii")]);
  assert.throws(() => sanitizeMedia(infected, "video/mp4"), /malware check/i);

  const exe = Buffer.alloc(100);
  exe.write("MZ", 0, "ascii");
  assert.throws(() => sanitizeMedia(exe, "image/png"), /malware check/i);
  const elf = Buffer.from("\x7fELFrest", "latin1");
  assert.throws(() => sanitizeMedia(elf, "video/webm"), /malware check/i);
});

test("HTML content and a mismatched file format are rejected", () => {
  const html = Buffer.from("<!doctype html><script>alert(1)</script>", "utf8");
  assert.throws(() => sanitizeMedia(html, "image/png"), /malware check|not match/i);
  const jpeg = sampleJpeg();
  assert.throws(() => sanitizeMedia(jpeg, "image/png"), /not match/i);
  assert.throws(() => sanitizeMedia(Buffer.from("hello", "utf8"), "text/html"), /Unsupported file format/i);
});
