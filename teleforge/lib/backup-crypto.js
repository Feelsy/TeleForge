"use strict";
/*
 * Encryption at rest for rolling database backups.
 * AES-256-GCM with a 32-byte key. The key comes from BACKUP_ENCRYPTION_KEY
 * (64 hex characters or base64 for 32 bytes) or from DATA_DIR/backup.key.
 * Older plain JSON backups still pass through decryptBackupText unchanged.
 */

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const PREFIX = "TFENC1:";
const IV_BYTES = 12;
const TAG_BYTES = 16;
const KEY_BYTES = 32;

function isEncryptedBackup(text) {
  return typeof text === "string" && text.startsWith(PREFIX);
}

function parseKeyText(text) {
  const value = String(text || "").trim();
  if (/^[a-fA-F0-9]{64}$/.test(value)) return Buffer.from(value, "hex");
  if (/^[A-Za-z0-9+/]{43}=$/.test(value)) {
    const decoded = Buffer.from(value, "base64");
    if (decoded.length === KEY_BYTES) return decoded;
  }
  return null;
}

function envKey() {
  const raw = process.env.BACKUP_ENCRYPTION_KEY;
  if (!raw) return null;
  const key = parseKeyText(raw);
  if (!key) throw new Error("BACKUP_ENCRYPTION_KEY must be 64 hex characters or base64 for 32 bytes.");
  return key;
}

function keyPathFor(dataDir) {
  return path.join(path.resolve(dataDir || "."), "backup.key");
}

function readKeyFile(dataDir) {
  const keyPath = keyPathFor(dataDir);
  let text;
  try {
    text = fs.readFileSync(keyPath, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
  const key = parseKeyText(text);
  if (!key) throw new Error("The backup key file is damaged. Restore it from a safe copy of backup.key.");
  return key;
}

function getKey(dataDir, { create = false } = {}) {
  const fromEnv = envKey();
  if (fromEnv) return fromEnv;
  const existing = readKeyFile(dataDir);
  if (existing) return existing;
  if (!create) return null;
  const dir = path.resolve(dataDir || ".");
  fs.mkdirSync(dir, { recursive: true });
  const key = crypto.randomBytes(KEY_BYTES);
  const keyPath = keyPathFor(dir);
  try {
    fs.writeFileSync(keyPath, `${key.toString("hex")}\n`, { flag: "wx", mode: 0o600 });
    try { fs.chmodSync(keyPath, 0o600); } catch (error) { /* Best effort on file systems without modes. */ }
    return key;
  } catch (error) {
    if (error.code === "EEXIST") {
      const raced = readKeyFile(dir);
      if (raced) return raced;
    }
    throw error;
  }
}

function backupEncryptionAvailable(dataDir) {
  try {
    getKey(dataDir, { create: true });
    return true;
  } catch (error) {
    return false;
  }
}

function encryptBackupText(plainText, dataDir) {
  const key = getKey(dataDir, { create: true });
  const iv = crypto.randomBytes(IV_BYTES);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv, { authTagLength: TAG_BYTES });
  const ciphertext = Buffer.concat([cipher.update(String(plainText == null ? "" : plainText), "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${PREFIX}${Buffer.concat([iv, tag, ciphertext]).toString("base64")}`;
}

function decryptBackupText(text, dataDir) {
  const value = String(text == null ? "" : text);
  if (!isEncryptedBackup(value)) return value;
  const payload = value.slice(PREFIX.length).trim();
  let raw;
  try {
    raw = Buffer.from(payload, "base64");
  } catch (error) {
    throw new Error("The encrypted backup file is damaged.");
  }
  if (raw.length < IV_BYTES + TAG_BYTES || raw.toString("base64").replace(/=+$/, "") !== payload.replace(/=+$/, "")) {
    throw new Error("The encrypted backup file is damaged.");
  }
  const key = getKey(dataDir, { create: false });
  if (!key) throw new Error("The backup key is missing. Set BACKUP_ENCRYPTION_KEY or restore data/backup.key.");
  const iv = raw.subarray(0, IV_BYTES);
  const tag = raw.subarray(IV_BYTES, IV_BYTES + TAG_BYTES);
  const ciphertext = raw.subarray(IV_BYTES + TAG_BYTES);
  try {
    const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv, { authTagLength: TAG_BYTES });
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
  } catch (error) {
    throw new Error("Could not decrypt the backup. The backup key is wrong or the file is damaged.");
  }
}

module.exports = {
  PREFIX,
  isEncryptedBackup,
  getKey,
  encryptBackupText,
  decryptBackupText,
  backupEncryptionAvailable
};
