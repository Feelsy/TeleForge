"use strict";
/*
 * Small Web Push sender with no dependencies.
 * Builds a VAPID (RFC 8292) signed request and encrypts the payload with
 * aes128gcm (RFC 8188 / RFC 8291) using Node.js crypto only.
 */

const crypto = require("node:crypto");

function b64url(value) {
  return Buffer.from(value).toString("base64url");
}

function fromB64url(value) {
  return Buffer.from(String(value || ""), "base64url");
}

function vapidPublicRaw(jwk) {
  return Buffer.concat([Buffer.from([4]), fromB64url(jwk.x), fromB64url(jwk.y)]);
}

/* Reuse the stored VAPID keys, or make a new pair for this store. */
function ensureVapidKeys(store) {
  if (store && typeof store.publicKey === "string" && store.jwk && store.jwk.d) return store;
  const { privateKey } = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const jwk = privateKey.export({ format: "jwk" });
  return { publicKey: b64url(vapidPublicRaw(jwk)), jwk, createdAt: new Date().toISOString() };
}

function hkdfExpand(prk, info, length) {
  const blocks = [];
  let previous = Buffer.alloc(0);
  let counter = 1;
  let filled = 0;
  while (filled < length) {
    const hmac = crypto.createHmac("sha256", prk);
    hmac.update(previous);
    hmac.update(info);
    hmac.update(Buffer.from([counter]));
    previous = hmac.digest();
    blocks.push(previous);
    filled += previous.length;
    counter += 1;
  }
  return Buffer.concat(blocks).subarray(0, length);
}

function vapidAuthorization(endpoint, keys, subject) {
  const audience = new URL(endpoint).origin;
  const exp = Math.floor(Date.now() / 1000) + 12 * 60 * 60;
  const header = b64url(JSON.stringify({ typ: "JWT", alg: "ES256" }));
  const payload = b64url(JSON.stringify({ aud: audience, exp, sub: subject || "mailto:hello@teleforge.com" }));
  const input = `${header}.${payload}`;
  const key = crypto.createPrivateKey({ key: keys.jwk, format: "jwk" });
  const signature = crypto.sign("sha256", Buffer.from(input, "utf8"), { key, dsaEncoding: "ieee-p1363" });
  return `vapid t=${input}.${b64url(signature)}, k=${keys.publicKey}`;
}

/* RFC 8291 + RFC 8188 single record. Push payloads stay well under 4 KB. */
function encryptPayload(payload, p256dh, auth) {
  const uaPublic = fromB64url(p256dh);
  const authSecret = fromB64url(auth);
  if (uaPublic.length !== 65 || uaPublic[0] !== 4 || authSecret.length !== 16) {
    throw new Error("Bad push subscription keys.");
  }
  const ecdh = crypto.createECDH("prime256v1");
  ecdh.generateKeys();
  const asPublic = ecdh.getPublicKey();
  const shared = ecdh.computeSecret(uaPublic);
  const keyInfo = Buffer.concat([Buffer.from("WebPush: info\0", "utf8"), uaPublic, asPublic]);
  const prk1 = crypto.createHmac("sha256", authSecret).update(shared).digest();
  const ikm = hkdfExpand(prk1, keyInfo, 32);
  const salt = crypto.randomBytes(16);
  const recordSize = 4096;
  const prk2 = crypto.createHmac("sha256", salt).update(ikm).digest();
  const cek = hkdfExpand(prk2, Buffer.from("Content-Encoding: aes128gcm\0", "utf8"), 16);
  const nonce = hkdfExpand(prk2, Buffer.from("Content-Encoding: nonce\0", "utf8"), 12);
  const plaintext = Buffer.concat([Buffer.from(String(payload), "utf8"), Buffer.from([2])]);
  if (plaintext.length > recordSize - 17) throw new Error("Push payload is too large.");
  const cipher = crypto.createCipheriv("aes-128-gcm", cek, nonce);
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final(), cipher.getAuthTag()]);
  const header = Buffer.alloc(21 + 65);
  salt.copy(header, 0);
  header.writeUInt32BE(recordSize, 16);
  header.writeUInt8(65, 20);
  asPublic.copy(header, 21);
  return Buffer.concat([header, encrypted]);
}

async function sendPush(subscription, payload, options = {}) {
  const keys = options.vapid;
  if (!keys || !keys.jwk) throw new Error("VAPID keys are missing.");
  const body = encryptPayload(JSON.stringify(payload), subscription.p256dh, subscription.auth);
  const response = await fetch(subscription.endpoint, {
    method: "POST",
    headers: {
      "TTL": "86400",
      "Urgency": "normal",
      "Content-Encoding": "aes128gcm",
      "Content-Type": "application/octet-stream",
      "Authorization": vapidAuthorization(subscription.endpoint, keys, options.subject)
    },
    body,
    redirect: "error",
    signal: AbortSignal.timeout(8000)
  });
  return { ok: response.ok, status: response.status };
}

module.exports = { ensureVapidKeys, encryptPayload, sendPush, vapidAuthorization };
