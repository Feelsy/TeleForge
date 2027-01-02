/* =========================================================
   TeleForge mailer
   Small SMTP client with zero dependencies. Sends one plain
   or HTML email over plain SMTP, STARTTLS, or implicit TLS.
   ========================================================= */
"use strict";

const net = require("node:net");
const tls = require("node:tls");
const os = require("node:os");
const crypto = require("node:crypto");

function cleanHeader(value) {
  return String(value == null ? "" : value).replace(/[\r\n]+/g, " ").trim();
}

/* RFC 2047 encoded word for non-ASCII header text. */
function encodeWord(value) {
  const text = cleanHeader(value);
  if (/^[\x20-\x7e]*$/.test(text) && text.length <= 900) return text;
  return `=?UTF-8?B?${Buffer.from(text, "utf8").toString("base64")}?=`;
}

function displayNameFor(from) {
  const raw = cleanHeader(from);
  const match = /^(.*)<[^<>]+>\s*$/.exec(raw);
  if (!match) return "";
  return match[1].trim().replace(/^"|"$/g, "");
}

/* Accepts "Name <user@example.com>" or a bare address. */
function extractAddress(value) {
  const raw = cleanHeader(value);
  const match = /<([^<>\s@]+@[^<>\s]+)>/.exec(raw);
  return match ? match[1] : raw;
}

function base64Body(value) {
  return Buffer.from(String(value == null ? "" : value), "utf8")
    .toString("base64")
    .replace(/.{1,76}/g, "$&\r\n")
    .replace(/\r\n$/, "");
}

function buildMessage({ from, to, subject, text, html }) {
  const fromAddr = extractAddress(from);
  const fromName = displayNameFor(from);
  const domain = (fromAddr.split("@")[1] || "localhost").replace(/[^A-Za-z0-9.-]/g, "") || "localhost";
  const headers = [
    `From: ${fromName ? `${encodeWord(fromName)} <${fromAddr}>` : fromAddr}`,
    `To: <${to}>`,
    `Subject: ${encodeWord(subject)}`,
    `Date: ${new Date().toUTCString()}`,
    `Message-ID: <${crypto.randomUUID()}@${domain}>`,
    "MIME-Version: 1.0",
    "Auto-Submitted: auto-generated"
  ];
  const plain = String(text || "");
  if (!html) {
    return [
      ...headers,
      "Content-Type: text/plain; charset=utf-8",
      "Content-Transfer-Encoding: base64",
      "",
      base64Body(plain)
    ].join("\r\n");
  }
  const boundary = `=_ts_${crypto.randomBytes(12).toString("hex")}`;
  return [
    ...headers,
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    "",
    `--${boundary}`,
    "Content-Type: text/plain; charset=utf-8",
    "Content-Transfer-Encoding: base64",
    "",
    base64Body(plain),
    `--${boundary}`,
    "Content-Type: text/html; charset=utf-8",
    "Content-Transfer-Encoding: base64",
    "",
    base64Body(html),
    `--${boundary}--`
  ].join("\r\n");
}

/* Reads SMTP replies. A reply ends with a line like "250 text" (space, not dash). */
function createSession(socket) {
  const queue = [];
  const waiters = [];
  let buffer = "";
  let current = [];
  let failure = null;

  function fail(error) {
    if (failure) return;
    failure = error instanceof Error ? error : new Error(String(error));
    while (waiters.length) waiters.shift().reject(failure);
  }

  function onData(chunk) {
    buffer += chunk.toString("utf8");
    let index;
    while ((index = buffer.indexOf("\r\n")) !== -1) {
      const line = buffer.slice(0, index);
      buffer = buffer.slice(index + 2);
      current.push(line);
      if (/^\d{3}(?: |$)/.test(line)) {
        const reply = { code: Number(line.slice(0, 3)), lines: current.slice() };
        current = [];
        const waiter = waiters.shift();
        if (waiter) waiter.resolve(reply);
        else queue.push(reply);
      }
    }
  }
  const onError = (error) => fail(new Error(`SMTP connection error: ${error.message}`));
  const onClose = () => fail(new Error("SMTP server closed the connection."));

  socket.on("data", onData);
  socket.on("error", onError);
  socket.on("close", onClose);

  return {
    read() {
      if (queue.length) return Promise.resolve(queue.shift());
      if (failure) return Promise.reject(failure);
      return new Promise((resolve, reject) => waiters.push({ resolve, reject }));
    },
    write(line) {
      socket.write(`${line}\r\n`);
    },
    detach() {
      socket.off("data", onData);
      socket.off("error", onError);
      socket.off("close", onClose);
      return socket;
    }
  };
}

async function expectReply(session, label, codes) {
  const reply = await session.read();
  if (!codes.includes(reply.code)) {
    const detail = reply.lines.map((line) => line.slice(4)).filter(Boolean).join(" ");
    throw new Error(`SMTP ${label} failed (${reply.code}): ${detail || "no details"}`);
  }
  return reply;
}

function connectSocket({ host, port, secure, timeoutMs }) {
  return new Promise((resolve, reject) => {
    const socket = secure
      ? tls.connect({ host, port, servername: host })
      : net.connect({ host, port });
    const readyEvent = secure ? "secureConnect" : "connect";
    const timer = setTimeout(() => {
      cleanup();
      socket.destroy();
      reject(new Error("SMTP connection timed out."));
    }, timeoutMs);
    function cleanup() {
      clearTimeout(timer);
      socket.off(readyEvent, onReady);
      socket.off("error", onError);
    }
    function onReady() {
      cleanup();
      resolve(socket);
    }
    function onError(error) {
      cleanup();
      socket.destroy();
      reject(new Error(`SMTP connection failed: ${error.message}`));
    }
    socket.once(readyEvent, onReady);
    socket.once("error", onError);
  });
}

function upgradeTLS(plainSocket, host, timeoutMs) {
  return new Promise((resolve, reject) => {
    const secured = tls.connect({ socket: plainSocket, servername: host });
    const timer = setTimeout(() => {
      secured.destroy();
      reject(new Error("SMTP TLS handshake timed out."));
    }, timeoutMs);
    secured.once("secureConnect", () => {
      clearTimeout(timer);
      resolve(secured);
    });
    secured.once("error", (error) => {
      clearTimeout(timer);
      reject(new Error(`SMTP TLS handshake failed: ${error.message}`));
    });
  });
}

async function sendMail({
  host,
  port = 587,
  secure = false,
  user = "",
  pass = "",
  from,
  to,
  subject,
  text,
  html = ""
}) {
  if (!host) throw new Error("MAIL_HOST is not set.");
  const timeoutMs = 15000;
  const fromAddr = extractAddress(from);
  const toAddr = extractAddress(to);
  if (!/^[^<>\s@]+@[^<>\s]+$/.test(fromAddr) || !/^[^<>\s@]+@[^<>\s]+$/.test(toAddr)) {
    throw new Error("A valid sender and recipient address are required.");
  }
  const heloName = String(os.hostname() || "localhost").replace(/[^A-Za-z0-9.-]/g, "") || "localhost";

  let socket = await connectSocket({ host, port, secure, timeoutMs });
  socket.setTimeout(timeoutMs, () => socket.destroy(new Error("SMTP connection timed out.")));
  let session = createSession(socket);
  let tlsActive = secure;

  async function command(line, label, codes) {
    session.write(line);
    return expectReply(session, label, codes);
  }

  try {
    await expectReply(session, "greeting", [220]);
    let ehlo = await command(`EHLO ${heloName}`, "EHLO", [250]);

    if (!tlsActive) {
      const offersStartTLS = ehlo.lines.some((line) => /^250[- ]STARTTLS\b/i.test(line));
      if (offersStartTLS) {
        await command("STARTTLS", "STARTTLS", [220]);
        const plain = session.detach();
        socket = await upgradeTLS(plain, host, timeoutMs);
        socket.setTimeout(timeoutMs, () => socket.destroy(new Error("SMTP connection timed out.")));
        session = createSession(socket);
        tlsActive = true;
        ehlo = await command(`EHLO ${heloName}`, "EHLO", [250]);
      } else if (user) {
        throw new Error("SMTP server does not offer STARTTLS, so the password was not sent. Use MAIL_SECURE=1 or a server with STARTTLS.");
      }
    }

    if (user) {
      const token = Buffer.from(`\u0000${user}\u0000${pass}`, "utf8").toString("base64");
      await command(`AUTH PLAIN ${token}`, "AUTH", [235]);
    }

    await command(`MAIL FROM:<${fromAddr}>`, "MAIL FROM", [250]);
    await command(`RCPT TO:<${toAddr}>`, "RCPT TO", [250, 251]);
    await command("DATA", "DATA", [354]);

    const message = buildMessage({ from, to: toAddr, subject, text, html });
    /* Lines that start with a dot need a second dot in SMTP DATA. */
    const stuffed = message.replace(/(^|\r\n)\./g, "$1..");
    session.write(`${stuffed}\r\n.`);
    try {
      await expectReply(session, "message body", [250]);
    } catch (error) {
      /* A reply with a status code means the server rejected it. Any other failure may have arrived after acceptance. */
      if (!/^SMTP message body failed \(\d{3}\)/.test(error.message)) error.accepted = true;
      throw error;
    }

    try {
      session.write("QUIT");
      await Promise.race([
        session.read(),
        new Promise((resolve) => setTimeout(resolve, 1000))
      ]);
    } catch (error) {
      /* The server already accepted the message. */
    }
    return { ok: true };
  } finally {
    try {
      session.detach();
    } catch (error) {
      /* Already detached during STARTTLS. */
    }
    socket.destroy();
  }
}

module.exports = { sendMail, extractAddress };
