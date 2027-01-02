"use strict";
/* Focused tests for lib/webauthn.js using hand-built WebAuthn payloads and real keys. */

const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const {
  verifyRegistration,
  verifyAssertion,
  randomChallenge,
  base64url,
  fromBase64url
} = require("../lib/webauthn");

const RP_ID = "teleforge.example";
const ORIGIN = "https://teleforge.example";

function sha256(value) {
  return crypto.createHash("sha256").update(value).digest();
}

function cborHead(major, length) {
  if (length < 24) return Buffer.from([(major << 5) | length]);
  if (length < 256) return Buffer.from([(major << 5) | 24, length]);
  if (length < 65536) {
    const out = Buffer.alloc(3);
    out[0] = (major << 5) | 25;
    out.writeUInt16BE(length, 1);
    return out;
  }
  const out = Buffer.alloc(5);
  out[0] = (major << 5) | 26;
  out.writeUInt32BE(length, 1);
  return out;
}

function cborEncode(value) {
  if (typeof value === "number") {
    if (!Number.isInteger(value)) throw new Error("Only integers are needed in this test encoder.");
    if (value >= 0) return cborHead(0, value);
    return cborHead(1, -1 - value);
  }
  if (typeof value === "boolean") return Buffer.from([value ? 0xf5 : 0xf4]);
  if (typeof value === "string") {
    const bytes = Buffer.from(value, "utf8");
    return Buffer.concat([cborHead(3, bytes.length), bytes]);
  }
  if (Buffer.isBuffer(value)) return Buffer.concat([cborHead(2, value.length), value]);
  if (Array.isArray(value)) return Buffer.concat([cborHead(4, value.length), ...value.map(cborEncode)]);
  if (value instanceof Map) {
    const parts = [];
    for (const [key, entry] of value) parts.push(cborEncode(key), cborEncode(entry));
    return Buffer.concat([cborHead(5, value.size), ...parts]);
  }
  if (value && typeof value === "object") {
    const entries = Object.entries(value);
    return Buffer.concat([cborHead(5, entries.length), ...entries.flatMap(([key, entry]) => [cborEncode(key), cborEncode(entry)])]);
  }
  throw new Error("Unsupported CBOR test value.");
}

function coseKey(keyObject, algorithm) {
  const jwk = keyObject.export({ format: "jwk" });
  if (algorithm === "ES256") {
    return new Map([
      [1, 2], [3, -7], [-1, 1],
      [-2, Buffer.from(jwk.x, "base64url")],
      [-3, Buffer.from(jwk.y, "base64url")]
    ]);
  }
  return new Map([
    [1, 3], [3, -257],
    [-1, Buffer.from(jwk.n, "base64url")],
    [-2, Buffer.from(jwk.e, "base64url")]
  ]);
}

function authenticatorData({ rpId = RP_ID, flags = 0x41, signCount = 0, credentialId, keyMap } = {}) {
  const rpHash = sha256(Buffer.from(rpId, "utf8"));
  const counter = Buffer.alloc(4);
  counter.writeUInt32BE(signCount, 0);
  const base = Buffer.concat([rpHash, Buffer.from([flags]), counter]);
  if (!keyMap) return base;
  const aaguid = Buffer.alloc(16, 0);
  const length = Buffer.alloc(2);
  length.writeUInt16BE(credentialId.length, 0);
  return Buffer.concat([base, aaguid, length, credentialId, cborEncode(keyMap)]);
}

function clientData(type, challenge, origin = ORIGIN, extra = {}) {
  return Buffer.from(JSON.stringify({ type, challenge, origin, ...extra }), "utf8");
}

function sign(key, data, algorithm) {
  if (algorithm === "ES256") return crypto.sign("sha256", data, { key, dsaEncoding: "der" });
  return crypto.sign("sha256", data, key);
}

function makeRegistration({ privateKey, algorithm, credentialId = crypto.randomBytes(16), challenge = randomChallenge(), flags = 0x41, signCount = 0, rpId = RP_ID, origin = ORIGIN, format = "none", packed = false } = {}) {
  const keyMap = coseKey(privateKey, algorithm);
  const auth = authenticatorData({ flags, signCount, credentialId, keyMap, rpId });
  const data = clientData("webauthn.create", challenge, origin);
  let attStmt = {};
  if (packed || format === "packed") {
    const signed = Buffer.concat([auth, sha256(data)]);
    attStmt = { alg: algorithm === "ES256" ? -7 : -257, sig: sign(privateKey, signed, algorithm) };
  }
  const attestationObject = cborEncode({ fmt: format, attStmt, authData: auth });
  return { attestationObject, clientDataJSON: data, expectedChallenge: challenge, expectedOrigin: ORIGIN, expectedRpId: RP_ID, credentialId };
}

function makeAssertion({ privateKey, jwk, algorithm, credentialId, challenge = randomChallenge(), signCount = 1, flags = 0x01, rpId = RP_ID, origin = ORIGIN, type = "webauthn.get" } = {}) {
  const auth = authenticatorData({ flags, signCount, credentialId, rpId });
  const data = clientData(type, challenge, origin);
  const signature = sign(privateKey, Buffer.concat([auth, sha256(data)]), algorithm);
  return { authenticatorData: auth, clientDataJSON: data, signature, challenge };
}

test("EC P-256 registration (none) and assertion verify, including counter checks", () => {
  const { privateKey, publicKey } = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const reg = makeRegistration({ privateKey, algorithm: "ES256", signCount: 0 });
  const registered = verifyRegistration({
    attestationObject: base64url(reg.attestationObject),
    clientDataJSON: base64url(reg.clientDataJSON),
    expectedChallenge: reg.expectedChallenge,
    expectedOrigin: ORIGIN,
    expectedRpId: RP_ID
  });
  assert.equal(registered.credentialId, base64url(reg.credentialId));
  assert.equal(registered.algorithm, "ES256");
  assert.equal(registered.publicKeyJwk.kty, "EC");
  assert.equal(registered.signCount, 0);
  assert.equal(registered.rpIdHash, base64url(sha256(Buffer.from(RP_ID))));

  let assertion = makeAssertion({ privateKey, jwk: registered.publicKeyJwk, algorithm: "ES256", credentialId: reg.credentialId, signCount: 5 });
  let verified = verifyAssertion({
    authenticatorData: base64url(assertion.authenticatorData),
    clientDataJSON: base64url(assertion.clientDataJSON),
    signature: base64url(assertion.signature),
    credentialPublicKeyJwk: registered.publicKeyJwk,
    expectedChallenge: assertion.challenge,
    expectedOrigin: ORIGIN,
    expectedRpId: RP_ID,
    previousSignCount: 0
  });
  assert.equal(verified.signCount, 5);

  assertion = makeAssertion({ privateKey, jwk: registered.publicKeyJwk, algorithm: "ES256", credentialId: reg.credentialId, signCount: 6 });
  verified = verifyAssertion({
    authenticatorData: assertion.authenticatorData,
    clientDataJSON: assertion.clientDataJSON,
    signature: assertion.signature,
    credentialPublicKeyJwk: publicKey.export({ format: "jwk" }),
    expectedChallenge: assertion.challenge,
    expectedOrigin: ORIGIN,
    expectedRpId: RP_ID,
    previousSignCount: 5
  });
  assert.equal(verified.signCount, 6);

  const stale = makeAssertion({ privateKey, algorithm: "ES256", credentialId: reg.credentialId, signCount: 5 });
  assert.throws(() => verifyAssertion({
    ...stale,
    credentialPublicKeyJwk: registered.publicKeyJwk,
    expectedChallenge: stale.challenge,
    expectedOrigin: ORIGIN,
    expectedRpId: RP_ID,
    previousSignCount: 5
  }), /counter/i);
});

test("packed self-attestation works with RSA (RS256) and EC (ES256)", () => {
  const rsa = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
  const reg = makeRegistration({ privateKey: rsa.privateKey, algorithm: "RS256", format: "packed", flags: 0x45, signCount: 2 });
  const registered = verifyRegistration({
    attestationObject: base64url(reg.attestationObject),
    clientDataJSON: reg.clientDataJSON.toString("utf8"),
    expectedChallenge: reg.expectedChallenge,
    expectedOrigin: ORIGIN,
    expectedRpId: RP_ID
  });
  assert.equal(registered.algorithm, "RS256");
  assert.equal(registered.publicKeyJwk.kty, "RSA");
  assert.equal(registered.signCount, 2);

  const assertion = makeAssertion({ privateKey: rsa.privateKey, algorithm: "RS256", credentialId: reg.credentialId, signCount: 3 });
  const verified = verifyAssertion({
    authenticatorData: assertion.authenticatorData,
    clientDataJSON: assertion.clientDataJSON,
    signature: assertion.signature,
    credentialPublicKeyJwk: registered.publicKeyJwk,
    expectedChallenge: assertion.challenge,
    expectedOrigin: ORIGIN,
    expectedRpId: RP_ID,
    previousSignCount: 2
  });
  assert.equal(verified.signCount, 3);

  const ec = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const packed = makeRegistration({ privateKey: ec.privateKey, algorithm: "ES256", format: "packed", packed: true });
  const packedResult = verifyRegistration({
    attestationObject: packed.attestationObject,
    clientDataJSON: packed.clientDataJSON,
    expectedChallenge: packed.expectedChallenge,
    expectedOrigin: ORIGIN,
    expectedRpId: RP_ID
  });
  assert.equal(packedResult.algorithm, "ES256");
});

test("registration rejects wrong challenge, origin, RP ID, flags, format, and trailing data", () => {
  const { privateKey } = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const good = makeRegistration({ privateKey, algorithm: "ES256" });
  const baseInput = {
    attestationObject: good.attestationObject,
    clientDataJSON: good.clientDataJSON,
    expectedChallenge: good.expectedChallenge,
    expectedOrigin: ORIGIN,
    expectedRpId: RP_ID
  };
  assert.doesNotThrow(() => verifyRegistration(baseInput));
  assert.throws(() => verifyRegistration({ ...baseInput, expectedChallenge: randomChallenge() }), /challenge/i);
  assert.throws(() => verifyRegistration({ ...baseInput, expectedOrigin: "https://evil.example" }), /origin/i);
  assert.throws(() => verifyRegistration({ ...baseInput, expectedRpId: "evil.example" }), /RP ID/i);

  const noPresence = makeRegistration({ privateKey, algorithm: "ES256", flags: 0x40 });
  assert.throws(() => verifyRegistration({ ...baseInput, ...noPresence, expectedChallenge: noPresence.expectedChallenge }), /presence/i);

  assert.throws(() => verifyRegistration({ ...baseInput, attestationObject: Buffer.concat([good.attestationObject, Buffer.from([0])]) }), /trailing/i);
  const badFormat = makeRegistration({ privateKey, algorithm: "ES256", format: "fido-u2f" });
  assert.throws(() => verifyRegistration({
    ...baseInput,
    attestationObject: badFormat.attestationObject,
    clientDataJSON: badFormat.clientDataJSON,
    expectedChallenge: badFormat.expectedChallenge
  }), /format/i);
});

test("assertion rejects bad signature, wrong type, cross-origin data, and missing presence", () => {
  const { privateKey } = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const reg = makeRegistration({ privateKey, algorithm: "ES256" });
  const registered = verifyRegistration({
    attestationObject: reg.attestationObject,
    clientDataJSON: reg.clientDataJSON,
    expectedChallenge: reg.expectedChallenge,
    expectedOrigin: ORIGIN,
    expectedRpId: RP_ID
  });
  const assertion = makeAssertion({ privateKey, algorithm: "ES256", credentialId: reg.credentialId, signCount: 1 });
  const input = {
    authenticatorData: assertion.authenticatorData,
    clientDataJSON: assertion.clientDataJSON,
    signature: assertion.signature,
    credentialPublicKeyJwk: registered.publicKeyJwk,
    expectedChallenge: assertion.challenge,
    expectedOrigin: ORIGIN,
    expectedRpId: RP_ID,
    previousSignCount: 0
  };
  assert.doesNotThrow(() => verifyAssertion(input));

  const badSignature = Buffer.from(assertion.signature);
  badSignature[badSignature.length - 1] ^= 0xff;
  assert.throws(() => verifyAssertion({ ...input, signature: badSignature }), /signature/i);

  const wrongType = makeAssertion({ privateKey, algorithm: "ES256", credentialId: reg.credentialId, signCount: 1, type: "webauthn.create" });
  assert.throws(() => verifyAssertion({ ...input, ...wrongType, expectedChallenge: wrongType.challenge }), /ceremony type/i);

  const cross = makeAssertion({ privateKey, algorithm: "ES256", credentialId: reg.credentialId, signCount: 1 });
  const crossData = Buffer.from(JSON.stringify({ type: "webauthn.get", challenge: cross.challenge, origin: ORIGIN, crossOrigin: true }));
  const crossSig = sign(privateKey, Buffer.concat([cross.authenticatorData, sha256(crossData)]), "ES256");
  assert.throws(() => verifyAssertion({ ...input, ...cross, clientDataJSON: crossData, signature: crossSig }), /Cross-origin/i);

  const noUp = makeAssertion({ privateKey, algorithm: "ES256", credentialId: reg.credentialId, signCount: 1, flags: 0x00 });
  assert.throws(() => verifyAssertion({ ...input, ...noUp, expectedChallenge: noUp.challenge }), /presence/i);

  assert.throws(() => verifyAssertion({ ...input, credentialPublicKeyJwk: { ...registered.publicKeyJwk, d: "private" } }), /private/i);
});

test("challenge and base64url helpers behave", () => {
  const challenge = randomChallenge();
  assert.match(challenge, /^[A-Za-z0-9_-]{43}$/);
  assert.notEqual(randomChallenge(), randomChallenge());
  assert.throws(() => randomChallenge(8), /between 16 and 64/);
  const bytes = crypto.randomBytes(24);
  assert.deepEqual(fromBase64url(`${base64url(bytes)}=`), bytes);
  assert.throws(() => fromBase64url("not valid base64!"), /base64url/);
});
