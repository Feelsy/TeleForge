"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {
  PREFIX,
  isEncryptedBackup,
  encryptBackupText,
  decryptBackupText,
  backupEncryptionAvailable
} = require("../lib/backup-crypto");

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "teleforge-backup-crypto-"));
}

function withEnv(value, fn) {
  const before = process.env.BACKUP_ENCRYPTION_KEY;
  if (value === undefined) delete process.env.BACKUP_ENCRYPTION_KEY;
  else process.env.BACKUP_ENCRYPTION_KEY = value;
  try {
    fn();
  } finally {
    if (before === undefined) delete process.env.BACKUP_ENCRYPTION_KEY;
    else process.env.BACKUP_ENCRYPTION_KEY = before;
  }
}

test("encrypt and decrypt a backup with a key file", () => {
  const dir = tempDir();
  try {
    withEnv(undefined, () => {
      const plain = JSON.stringify({ users: [{ id: "u1" }], note: "private" });
      const encrypted = encryptBackupText(plain, dir);
      assert.ok(encrypted.startsWith(PREFIX));
      assert.equal(isEncryptedBackup(encrypted), true);
      assert.ok(!encrypted.includes("private"));
      assert.equal(decryptBackupText(encrypted, dir), plain);
      const keyFile = path.join(dir, "backup.key");
      assert.equal(fs.existsSync(keyFile), true);
      const mode = fs.statSync(keyFile).mode & 0o777;
      assert.equal(mode & 0o077, 0, "the key file must not be readable by group or others");
      assert.equal(backupEncryptionAvailable(dir), true);
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("plain legacy backups pass through unchanged", () => {
  const dir = tempDir();
  try {
    const plain = '{"users":[]}';
    assert.equal(isEncryptedBackup(plain), false);
    assert.equal(decryptBackupText(plain, dir), plain);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("tampering and wrong keys fail clearly", () => {
  const dir = tempDir();
  try {
    withEnv(undefined, () => {
      const encrypted = encryptBackupText("secret data", dir);
      const raw = Buffer.from(encrypted.slice(PREFIX.length), "base64");
      raw[raw.length - 1] ^= 0xff;
      const tampered = `${PREFIX}${raw.toString("base64")}`;
      assert.throws(() => decryptBackupText(tampered, dir), /damaged|wrong/i);

      const otherDir = tempDir();
      try {
        assert.throws(() => decryptBackupText(encrypted, otherDir), /wrong|damaged|missing/i);
      } finally {
        fs.rmSync(otherDir, { recursive: true, force: true });
      }

      const missingDir = tempDir();
      try {
        assert.throws(() => decryptBackupText(encrypted, missingDir), /missing/i);
      } finally {
        fs.rmSync(missingDir, { recursive: true, force: true });
      }
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("environment key works in hex and base64 and does not need a key file", () => {
  const dir = tempDir();
  try {
    const hex = crypto.randomBytes(32).toString("hex");
    withEnv(hex, () => {
      const encrypted = encryptBackupText("env secret", dir);
      assert.equal(fs.existsSync(path.join(dir, "backup.key")), false);
      assert.equal(decryptBackupText(encrypted, dir), "env secret");
      const wrong = crypto.randomBytes(32).toString("hex");
      process.env.BACKUP_ENCRYPTION_KEY = wrong;
      assert.throws(() => decryptBackupText(encrypted, dir), /wrong|damaged/i);
    });
    const base64 = crypto.randomBytes(32).toString("base64");
    withEnv(base64, () => {
      const encrypted = encryptBackupText("base64 secret", dir);
      assert.equal(decryptBackupText(encrypted, dir), "base64 secret");
    });
    withEnv("not-a-key", () => {
      assert.throws(() => encryptBackupText("x", dir), /BACKUP_ENCRYPTION_KEY/);
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
