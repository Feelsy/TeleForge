"use strict";
/*
 * Small WebAuthn verification helper with no dependencies.
 * Supports attestation format "none" and "packed" (self or x5c) with
 * ES256 (EC P-256) and RS256 (RSA) credentials, plus assertions with either key.
 *
 * Browser values may be Buffer, Uint8Array, base64url strings, or (for
 * clientDataJSON only) a raw JSON string. Every check throws an Error on failure.
 */

const crypto = require("node:crypto");

const FLAG_UP = 0x01;
const FLAG_UV = 0x04;
const FLAG_AT = 0x40;
const FLAG_ED = 0x80;
const MAX_CBOR_DEPTH = 8;
const MAX_CBOR_ITEMS = 1000;

function base64url(value) {
  return Buffer.from(value).toString("base64url");
}

function fromBase64url(value) {
  const text = String(value == null ? "" : value).trim().replace(/=+$/g, "");
  if (!/^[A-Za-z0-9_-]+$/.test(text)) throw new Error("Value is not valid base64url.");
  return Buffer.from(text, "base64url");
}

function randomChallenge(bytes = 32) {
  const size = Number(bytes);
  if (!Number.isInteger(size) || size < 16 || size > 64) throw new Error("Challenge size must be between 16 and 64 bytes.");
  return base64url(crypto.randomBytes(size));
}

function toBytes(value, label, allowRawJson = false) {
  if (Buffer.isBuffer(value)) return value;
  if (value instanceof Uint8Array) return Buffer.from(value);
  if (typeof value === "string") {
    const text = value.trim();
    if (!text) throw new Error(`${label} is missing.`);
    if (allowRawJson && text.startsWith("{")) return Buffer.from(text, "utf8");
    const clean = text.replace(/=+$/g, "");
    if (!/^[A-Za-z0-9_-]+$/.test(clean)) throw new Error(`${label} is not valid base64url.`);
    return Buffer.from(clean, "base64url");
  }
  throw new Error(`${label} is missing or has the wrong type.`);
}

function sha256(value) {
  return crypto.createHash("sha256").update(value).digest();
}

function equalString(left, right) {
  const a = Buffer.from(String(left == null ? "" : left), "utf8");
  const b = Buffer.from(String(right == null ? "" : right), "utf8");
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function normalizeChallenge(value) {
  if (Buffer.isBuffer(value) || value instanceof Uint8Array) return base64url(Buffer.from(value));
  return String(value == null ? "" : value).trim().replace(/=+$/g, "");
}

/* ---------- Strict CBOR decoder (definite lengths only) ---------- */
function readCborLength(buffer, offset, minor) {
  if (minor < 24) return { length: minor, offset };
  const widths = { 24: 1, 25: 2, 26: 4, 27: 8 };
  const width = widths[minor];
  if (!width) throw new Error("Unsupported CBOR length encoding.");
  if (offset + width > buffer.length) throw new Error("Truncated CBOR value.");
  let length;
  if (width === 1) length = buffer[offset];
  else if (width === 2) length = buffer.readUInt16BE(offset);
  else if (width === 4) length = buffer.readUInt32BE(offset);
  else {
    const big = buffer.readBigUInt64BE(offset);
    if (big > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error("CBOR length is too large.");
    length = Number(big);
  }
  return { length, offset: offset + width };
}

function decodeCbor(buffer, offset = 0, depth = 0) {
  if (depth > MAX_CBOR_DEPTH) throw new Error("CBOR data is nested too deeply.");
  if (offset >= buffer.length) throw new Error("Truncated CBOR value.");
  const initial = buffer[offset];
  offset += 1;
  const major = initial >> 5;
  const minor = initial & 31;
  if (minor === 31) throw new Error("Indefinite-length CBOR is not allowed.");

  if (major === 0) {
    const parsed = readCborLength(buffer, offset, minor);
    if (!Number.isSafeInteger(parsed.length)) throw new Error("CBOR integer is too large.");
    return { value: parsed.length, next: parsed.offset };
  }
  if (major === 1) {
    const parsed = readCborLength(buffer, offset, minor);
    const value = -1 - parsed.length;
    if (!Number.isSafeInteger(value)) throw new Error("CBOR integer is too large.");
    return { value, next: parsed.offset };
  }
  if (major === 2 || major === 3) {
    const parsed = readCborLength(buffer, offset, minor);
    const end = parsed.offset + parsed.length;
    if (end > buffer.length) throw new Error("Truncated CBOR string.");
    const slice = buffer.subarray(parsed.offset, end);
    if (major === 2) return { value: slice, next: end };
    let text;
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(slice);
    } catch (error) {
      throw new Error("CBOR text is not valid UTF-8.");
    }
    return { value: text, next: end };
  }
  if (major === 4) {
    const parsed = readCborLength(buffer, offset, minor);
    if (parsed.length > MAX_CBOR_ITEMS) throw new Error("CBOR array is too large.");
    const out = [];
    let next = parsed.offset;
    for (let i = 0; i < parsed.length; i += 1) {
      const item = decodeCbor(buffer, next, depth + 1);
      out.push(item.value);
      next = item.next;
    }
    return { value: out, next };
  }
  if (major === 5) {
    const parsed = readCborLength(buffer, offset, minor);
    if (parsed.length > MAX_CBOR_ITEMS) throw new Error("CBOR map is too large.");
    const out = new Map();
    let next = parsed.offset;
    for (let i = 0; i < parsed.length; i += 1) {
      const key = decodeCbor(buffer, next, depth + 1);
      const value = decodeCbor(buffer, key.next, depth + 1);
      if (out.has(key.value)) throw new Error("CBOR map repeats a key.");
      out.set(key.value, value.value);
      next = value.next;
    }
    return { value: out, next };
  }
  if (major === 7) {
    if (minor === 20) return { value: false, next: offset };
    if (minor === 21) return { value: true, next: offset };
    if (minor === 22 || minor === 23) return { value: null, next: offset };
    throw new Error("Unsupported CBOR simple value.");
  }
  throw new Error("Unsupported CBOR type.");
}

/* ---------- WebAuthn data parsing ---------- */
function parseClientData(clientDataJSON, expectedType, expectedChallenge, expectedOrigin) {
  if (!expectedChallenge || !expectedOrigin) throw new Error("Expected challenge and origin are required.");
  const bytes = toBytes(clientDataJSON, "clientDataJSON", true);
  let data;
  try {
    data = JSON.parse(bytes.toString("utf8"));
  } catch (error) {
    throw new Error("clientDataJSON is not valid JSON.");
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("clientDataJSON is not an object.");
  if (data.type !== expectedType) throw new Error(`Unexpected passkey ceremony type: ${String(data.type || "missing")}.`);
  if (data.crossOrigin === true) throw new Error("Cross-origin passkey requests are not allowed.");
  if (!equalString(normalizeChallenge(data.challenge), normalizeChallenge(expectedChallenge))) {
    throw new Error("The passkey challenge does not match.");
  }
  if (typeof data.origin !== "string" || !equalString(data.origin, expectedOrigin)) {
    throw new Error("The passkey origin does not match.");
  }
  return bytes;
}

function parseAuthenticatorData(authData) {
  if (!Buffer.isBuffer(authData) || authData.length < 37) throw new Error("Authenticator data is too short.");
  return {
    rpIdHash: authData.subarray(0, 32),
    flags: authData[32],
    signCount: authData.readUInt32BE(33)
  };
}

function checkRpIdHash(rpIdHash, expectedRpId) {
  if (typeof expectedRpId !== "string" || !expectedRpId) throw new Error("Expected RP ID is required.");
  const expected = sha256(Buffer.from(expectedRpId, "utf8"));
  if (rpIdHash.length !== expected.length || !crypto.timingSafeEqual(rpIdHash, expected)) {
    throw new Error("The passkey RP ID does not match.");
  }
}

function algorithmName(coseAlg) {
  if (coseAlg === -7) return "ES256";
  if (coseAlg === -257) return "RS256";
  return "";
}

function parseCosePublicKey(keyMap) {
  if (!(keyMap instanceof Map)) throw new Error("The credential public key is not a COSE map.");
  const kty = keyMap.get(1);
  const alg = keyMap.get(3);
  const algorithm = algorithmName(alg);
  if (!algorithm) throw new Error("Unsupported credential public key algorithm.");

  let jwk;
  if (algorithm === "ES256") {
    if (kty !== 2) throw new Error("The credential key type does not match ES256.");
    if (keyMap.get(-1) !== 1) throw new Error("Only the P-256 curve is supported for ES256.");
    const x = keyMap.get(-2);
    const y = keyMap.get(-3);
    if (!Buffer.isBuffer(x) || x.length !== 32 || !Buffer.isBuffer(y) || y.length !== 32) {
      throw new Error("The EC credential public key is not valid.");
    }
    jwk = { kty: "EC", crv: "P-256", x: base64url(x), y: base64url(y) };
  } else {
    if (kty !== 3) throw new Error("The credential key type does not match RS256.");
    const n = keyMap.get(-1);
    const e = keyMap.get(-2);
    if (!Buffer.isBuffer(n) || n.length < 256 || !Buffer.isBuffer(e) || !e.length || e.length > 8) {
      throw new Error("The RSA credential public key is not valid.");
    }
    jwk = { kty: "RSA", n: base64url(n), e: base64url(e) };
  }

  try {
    crypto.createPublicKey({ key: jwk, format: "jwk" });
  } catch (error) {
    throw new Error("The credential public key is not valid.");
  }
  return { jwk, algorithm };
}

function publicKeyFromJwk(jwk) {
  if (!jwk || typeof jwk !== "object" || Array.isArray(jwk)) throw new Error("The stored credential public key is missing.");
  if (jwk.d) throw new Error("The stored credential public key must not contain a private key.");
  let algorithm = "";
  if (jwk.kty === "EC" && jwk.crv === "P-256") algorithm = "ES256";
  else if (jwk.kty === "RSA") algorithm = "RS256";
  if (!algorithm) throw new Error("Unsupported stored credential public key.");
  let key;
  try {
    key = crypto.createPublicKey({ key: { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y, n: jwk.n, e: jwk.e }, format: "jwk" });
  } catch (error) {
    throw new Error("The stored credential public key is not valid.");
  }
  return { key, algorithm };
}

function verifySignature(algorithm, key, data, signature, label) {
  let ok = false;
  try {
    if (algorithm === "ES256") {
      ok = crypto.verify("sha256", data, { key, dsaEncoding: "der" }, signature);
    } else if (algorithm === "RS256") {
      ok = crypto.verify("sha256", data, { key, padding: crypto.constants.RSA_PKCS1_PADDING }, signature);
    } else {
      throw new Error("Unsupported signature algorithm.");
    }
  } catch (error) {
    throw new Error(`The ${label} signature could not be checked.`);
  }
  if (!ok) throw new Error(`The ${label} signature is not valid.`);
}

function verifyAttestation(format, attStmt, authData, clientDataBytes, credential) {
  if (format === "none") {
    if (!(attStmt instanceof Map) || attStmt.size !== 0) throw new Error("None attestation must have an empty statement.");
    return;
  }
  if (format !== "packed") throw new Error(`Unsupported attestation format: ${String(format || "missing")}.`);
  if (!(attStmt instanceof Map)) throw new Error("Packed attestation statement is missing.");
  const algorithm = algorithmName(attStmt.get("alg"));
  const signature = attStmt.get("sig");
  if (!algorithm) throw new Error("Unsupported packed attestation algorithm.");
  if (!Buffer.isBuffer(signature) || !signature.length) throw new Error("Packed attestation signature is missing.");
  const signedData = Buffer.concat([authData, sha256(clientDataBytes)]);
  const x5c = attStmt.get("x5c");
  if (x5c !== undefined) {
    if (!Array.isArray(x5c) || !x5c.length || !Buffer.isBuffer(x5c[0]) || !x5c[0].length) {
      throw new Error("Packed attestation certificate chain is not valid.");
    }
    let certificate;
    try {
      certificate = new crypto.X509Certificate(x5c[0]);
    } catch (error) {
      throw new Error("Packed attestation certificate is not valid.");
    }
    verifySignature(algorithm, certificate.publicKey, signedData, signature, "attestation certificate");
    return;
  }
  if (algorithm !== credential.algorithm) throw new Error("Packed self-attestation algorithm does not match the credential.");
  const key = crypto.createPublicKey({ key: credential.jwk, format: "jwk" });
  verifySignature(algorithm, key, signedData, signature, "self-attestation");
}

/**
 * Verify a WebAuthn registration response.
 * Returns { credentialId (base64url), publicKeyJwk, algorithm, signCount, rpIdHash (base64url) }.
 */
function verifyRegistration(input) {
  const options = input && typeof input === "object" ? input : {};
  const { expectedChallenge, expectedOrigin, expectedRpId } = options;
  if (!expectedChallenge || !expectedOrigin || !expectedRpId) throw new Error("Expected challenge, origin, and RP ID are required.");

  const clientDataBytes = parseClientData(options.clientDataJSON, "webauthn.create", expectedChallenge, expectedOrigin);
  const attestationBytes = toBytes(options.attestationObject, "attestationObject");
  const decoded = decodeCbor(attestationBytes);
  if (decoded.next !== attestationBytes.length) throw new Error("Attestation object has trailing bytes.");
  if (!(decoded.value instanceof Map)) throw new Error("Attestation object is not a CBOR map.");
  const attestation = decoded.value;
  const format = attestation.get("fmt");
  const attStmt = attestation.get("attStmt");
  const authData = attestation.get("authData");
  if (typeof format !== "string" || !format) throw new Error("Attestation format is missing.");
  if (!(attStmt instanceof Map)) throw new Error("Attestation statement is missing.");
  if (!Buffer.isBuffer(authData)) throw new Error("Authenticator data is missing.");

  const parsed = parseAuthenticatorData(authData);
  if (!(parsed.flags & FLAG_UP)) throw new Error("The passkey did not confirm user presence.");
  if (!(parsed.flags & FLAG_AT)) throw new Error("Attested credential data is missing.");
  checkRpIdHash(parsed.rpIdHash, expectedRpId);

  let offset = 37;
  if (authData.length < offset + 18) throw new Error("Attested credential data is truncated.");
  offset += 16; /* AAGUID */
  const credentialIdLength = authData.readUInt16BE(offset);
  offset += 2;
  if (credentialIdLength < 1 || credentialIdLength > 1023) throw new Error("Credential ID length is not valid.");
  if (offset + credentialIdLength > authData.length) throw new Error("Credential ID is truncated.");
  const credentialId = authData.subarray(offset, offset + credentialIdLength);
  offset += credentialIdLength;

  let keyDecoded;
  try {
    keyDecoded = decodeCbor(authData, offset);
  } catch (error) {
    throw new Error("Credential public key is not valid CBOR.");
  }
  offset = keyDecoded.next;
  if (!(parsed.flags & FLAG_ED) && offset !== authData.length) throw new Error("Attested credential data has trailing bytes.");
  const credential = parseCosePublicKey(keyDecoded.value);
  verifyAttestation(format, attStmt, authData, clientDataBytes, credential);

  return {
    credentialId: base64url(credentialId),
    publicKeyJwk: credential.jwk,
    algorithm: credential.algorithm,
    signCount: parsed.signCount,
    rpIdHash: base64url(parsed.rpIdHash)
  };
}

/**
 * Verify a WebAuthn assertion response.
 * Returns { signCount } after checking the signature, flags, RP ID, and counter.
 */
function verifyAssertion(input) {
  const options = input && typeof input === "object" ? input : {};
  const { expectedChallenge, expectedOrigin, expectedRpId } = options;
  if (!expectedChallenge || !expectedOrigin || !expectedRpId) throw new Error("Expected challenge, origin, and RP ID are required.");

  const authData = toBytes(options.authenticatorData, "authenticatorData");
  const signature = toBytes(options.signature, "signature");
  if (!signature.length) throw new Error("Assertion signature is missing.");
  const clientDataBytes = parseClientData(options.clientDataJSON, "webauthn.get", expectedChallenge, expectedOrigin);
  const parsed = parseAuthenticatorData(authData);
  if (!(parsed.flags & FLAG_UP)) throw new Error("The passkey did not confirm user presence.");
  checkRpIdHash(parsed.rpIdHash, expectedRpId);

  const credential = publicKeyFromJwk(options.credentialPublicKeyJwk);
  const signedData = Buffer.concat([authData, sha256(clientDataBytes)]);
  verifySignature(credential.algorithm, credential.key, signedData, signature, "assertion");

  const previous = Number(options.previousSignCount) || 0;
  if (previous > 0 && parsed.signCount <= previous) {
    throw new Error("The passkey sign counter did not increase. The key may be cloned.");
  }
  return { signCount: parsed.signCount };
}

module.exports = {
  verifyRegistration,
  verifyAssertion,
  randomChallenge,
  base64url,
  fromBase64url
};
