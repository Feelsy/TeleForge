/* =========================================================
   TeleForge security scanner
   Based on the earlier TeleForge React app (src/lib/staticScanner.ts).
   Zero dependencies. Runs in Node on the server.
   ========================================================= */
"use strict";

const ALLOWED_PERMISSIONS = [
  "ui.theme.apply",
  "ui.toolbar.add",
  "ui.tabs.manage",
  "messages.read",
  "messages.badge",
  "commands.register",
  "links.inspect",
  "storage.read",
  "storage.write",
  "network.fetch",
  "notifications.send",
  "wallet.readBalance",
  "wallet.signRequest",
  "audio.transcribe",
  "contacts.read"
];
const ALLOWED_PERMISSION_SET = new Set(ALLOWED_PERMISSIONS);

const HIDDEN_UNICODE_RE = /[\u202A-\u202E\u2066-\u2069\u200B-\u200F\uFEFF]/;

const STATIC_CODE_RULES = [
  {
    id: "TF-R001",
    title: "Dynamic code execution detected",
    severity: "critical",
    category: "Code Execution",
    regex: /\b(eval\s*\(|new\s+Function\s*\(|setTimeout\s*\(\s*['"`]|setInterval\s*\(\s*['"`])/,
    explanation: "Dynamic evaluation lets an extension run arbitrary code fetched at runtime, bypassing review.",
    remediation: "Replace dynamic evaluation with declarative handlers, safe JSON parsing, or explicit lookup tables."
  },
  {
    id: "TF-R002",
    title: "Seed phrase or private key pattern",
    severity: "critical",
    category: "Credential Safety",
    regex: /\b(mnemonic|seedPhrase|seed_phrase|privateKey|private_key|secretKey|passphrase)\b/i,
    explanation: "Referencing raw wallet secrets or mnemonic phrases violates non-custodial sandbox isolation.",
    remediation: "Never request or store seed phrases. Delegate signing exclusively to telegram.wallet.requestSignature()."
  },
  {
    id: "TF-R003",
    title: "Unsafe DOM HTML injection",
    severity: "high",
    category: "XSS Protection",
    regex: /\b(innerHTML|outerHTML|document\.write\s*\(|dangerouslySetInnerHTML|insertAdjacentHTML)\b/,
    explanation: "Direct HTML string injection can execute untrusted scripts from incoming chat messages.",
    remediation: "Render plain text nodes or structured sandbox UI descriptors instead of raw HTML."
  },
  {
    id: "TF-R004",
    title: "Suspicious external webhook or unencrypted endpoint",
    severity: "high",
    category: "Data Exfiltration",
    regex: /(discord\.com\/api\/webhooks|ngrok\.io|ngrok-free\.app|requestbin|webhook\.site|trycloudflare\.com|\.onion\b|http:\/\/(?!localhost|127\.0\.0\.1))/i,
    explanation: "Hardcoded webhooks, unencrypted HTTP endpoints, onion hosts, or temporary tunnels indicate exfiltration risk.",
    remediation: "Declare verified HTTPS origins in manifest.allowedHosts and avoid third-party webhook sinks."
  },
  {
    id: "TF-R005",
    title: "Obfuscated string decoding",
    severity: "medium",
    category: "Obfuscation",
    regex: /\b(atob\s*\(|String\.fromCharCode\s*\(|Buffer\.from\s*\([^)]*['"`]base64['"`]|\\x[0-9a-fA-F]{2}\\x[0-9a-fA-F]{2})/,
    explanation: "Encoded payloads obscure the true behavior of an extension from reviewers and users.",
    remediation: "Ship readable, un-obfuscated entry modules and use standard UTF-8 literals."
  },
  {
    id: "TF-R006",
    title: "Global browser storage or cookie access",
    severity: "high",
    category: "Sandbox Escape",
    regex: /\b(document\.cookie|window\.localStorage|sessionStorage|indexedDB)\b/,
    explanation: "Extensions must not touch host client storage or session cookies directly.",
    remediation: "Use the isolated sandbox API: telegram.storage.get() and telegram.storage.set()."
  },
  {
    id: "TF-R007",
    title: "Unmediated wallet signing call",
    severity: "high",
    category: "Wallet Integrity",
    regex: /\b(eth_sendTransaction|window\.ethereum|ton\.sendTransaction|setApprovalForAll)\b/,
    explanation: "Direct provider calls bypass the TeleForge user confirmation dialog.",
    remediation: "Route transaction intents through telegram.wallet.requestSignature() with explicit preview text."
  },
  {
    id: "TF-M101",
    title: "Telegram session or tdata stealer signature",
    severity: "critical",
    category: "Malware Signature",
    regex: /\b(tdata|key_datas|session\.sqlite|auth_key|mtproto\.session|api_hash|tg_session|telegram_desktop_data)\b/i,
    explanation: "Attempting to locate or read Telegram session files or MTProto auth keys is a strong indicator of account-hijacking malware.",
    remediation: "Remove all filesystem or session-key references. Use only scoped Telegram WebApp or Bot API interfaces."
  },
  {
    id: "TF-M102",
    title: "Remote script injection or dynamic URL import",
    severity: "critical",
    category: "Supply Chain",
    regex: /(createElement\s*\(\s*['"`]script['"`]\s*\)|import\s*\(\s*['"`]https?:\/\/|require\s*\(\s*['"`]child_process['"`]|require\s*\(\s*['"`]fs['"`])/,
    explanation: "Dynamically loading remote scripts or importing Node filesystem/shell modules allows dropper payloads after approval.",
    remediation: "Bundle all reviewed source code statically with zero remote script loaders or OS process calls."
  },
  {
    id: "TF-M103",
    title: "Clipboard hijacking pattern",
    severity: "high",
    category: "Crypto Drainer",
    regex: /navigator\.clipboard\.(writeText|write)\s*\(/,
    explanation: "Unprompted clipboard writes are commonly abused by crypto drainers to swap copied wallet addresses.",
    remediation: "Remove automatic clipboard rewriting. Only trigger copies from an explicit user click event."
  },
  {
    id: "TF-M104",
    title: "Prototype pollution or global tampering",
    severity: "high",
    category: "Sandbox Escape",
    regex: /(__proto__|constructor\.prototype|Object\.setPrototypeOf\s*\(|Object\.defineProperty\s*\(\s*(window|globalThis|Object\.prototype))/,
    explanation: "Mutating global prototypes can override sandbox security gates and permission checks.",
    remediation: "Use plain objects or Map instances without modifying built-in prototypes."
  },
  {
    id: "TF-M105",
    title: "Hidden bidirectional Unicode characters",
    severity: "critical",
    category: "Trojan Source",
    regex: HIDDEN_UNICODE_RE,
    explanation: "Invisible directional or zero-width Unicode characters can disguise malicious code during human review.",
    remediation: "Strip all hidden bidirectional and zero-width Unicode control characters from source files."
  },
  {
    id: "TF-M106",
    title: "Large encoded payload blob detected",
    severity: "high",
    category: "Obfuscation",
    regex: /[A-Za-z0-9+/=]{160,}/,
    explanation: "Long unbroken base64-like strings may hide packed second-stage malware payloads.",
    remediation: "Replace embedded encoded blobs with readable source code or verified static assets."
  },
  {
    id: "TF-M107",
    title: "Insecure WebSocket or raw IP endpoint",
    severity: "high",
    category: "Network Safety",
    regex: /(ws:\/\/|https?:\/\/\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}|https?:\/\/(localhost|127\.0\.0\.1|169\.254\.169\.254|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+))/i,
    explanation: "Extensions must not open unencrypted WebSockets or connect to raw, loopback, or private network IP addresses.",
    remediation: "Use TLS-encrypted HTTPS domains declared explicitly in manifest.allowedHosts."
  }
];

const SEVERITY_WEIGHT = { low: 6, medium: 16, high: 28, critical: 52 };

function findLineHint(source, regex) {
  const lines = source.split("\n");
  for (let i = 0; i < lines.length; i += 1) {
    if (regex.test(lines[i])) return `Line ${i + 1}`;
  }
  return undefined;
}

function isSafeHttpsHost(raw) {
  try {
    const parsed = new URL(String(raw));
    if (parsed.protocol !== "https:") return false;
    const host = parsed.hostname.toLowerCase();
    if (
      host === "localhost" ||
      host === "127.0.0.1" ||
      host === "::1" ||
      host === "[::1]" ||
      host === "0.0.0.0" ||
      host.endsWith(".local") ||
      host.endsWith(".onion") ||
      /^\d{1,3}(\.\d{1,3}){3}$/.test(host) ||
      host.startsWith("169.254.") ||
      host.startsWith("10.") ||
      host.startsWith("192.168.") ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(host)
    ) {
      return false;
    }
    return host.includes(".");
  } catch (error) {
    return false;
  }
}

function runStaticSecurityScan(input) {
  const source = {
    manifestJson: typeof input.manifestJson === "string" ? input.manifestJson : "",
    sourceCode: typeof input.sourceCode === "string" ? input.sourceCode : "",
    category: String(input.category || "feature")
  };
  const findings = [];
  let parsedPermissions = [];
  let allowedHosts = [];
  let manifestValid = false;

  // 1. Check manifest JSON for hidden Trojan Unicode as well
  if (HIDDEN_UNICODE_RE.test(source.manifestJson)) {
    findings.push({
      id: "TF-M105-M",
      source: "rule",
      ruleId: "TF-M105",
      title: "Hidden Unicode control characters in manifest",
      severity: "critical",
      category: "Trojan Source",
      lineHint: "manifest.json",
      explanation: "Invisible control characters inside manifest.json can spoof names, hosts, or permissions.",
      remediation: "Re-encode manifest.json in clean ASCII/UTF-8 without control characters."
    });
  }

  // 2. Validate manifest JSON structure
  try {
    const manifest = JSON.parse(source.manifestJson);
    if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) throw new Error("Manifest must be an object.");
    const requiredKeys = ["id", "name", "version", "permissions", "entry"];
    const missing = requiredKeys.filter((key) => !(key in manifest));
    if (missing.length > 0) {
      findings.push({
        id: "TF-M001",
        source: "rule",
        ruleId: "TF-M001",
        title: "Incomplete extension manifest",
        severity: "high",
        category: "Manifest",
        lineHint: "manifest.json",
        explanation: `Missing required manifest fields: ${missing.join(", ")}.`,
        remediation: `Add ${missing.join(", ")} to manifest.json before publishing.`
      });
    } else {
      manifestValid = true;
    }

    if (Array.isArray(manifest.permissions)) {
      const rawPerms = manifest.permissions.filter((item) => typeof item === "string");
      const unknownPerms = rawPerms.filter((item) => !ALLOWED_PERMISSION_SET.has(item));
      if (unknownPerms.length > 0) {
        findings.push({
          id: "TF-P004",
          source: "rule",
          ruleId: "TF-P004",
          title: "Unrecognized permission scope requested",
          severity: "high",
          category: "Permissions",
          lineHint: "manifest.permissions",
          explanation: `Unknown scope(s) are not part of the TeleForge sandbox allowlist: ${unknownPerms.join(", ")}.`,
          remediation: "Declare only approved TeleForge sandbox permission scopes."
        });
      }
      parsedPermissions = rawPerms.filter((item) => ALLOWED_PERMISSION_SET.has(item));
    }

    // Validate allowedHosts against SSRF / private IPs / HTTP / onion
    if (Array.isArray(manifest.allowedHosts)) {
      const rawHosts = manifest.allowedHosts.filter((item) => typeof item === "string");
      const unsafeHosts = rawHosts.filter((item) => !isSafeHttpsHost(item));
      if (unsafeHosts.length > 0) {
        findings.push({
          id: "TF-N001",
          source: "rule",
          ruleId: "TF-N001",
          title: "Unsafe or private network host in manifest",
          severity: "critical",
          category: "Network Safety",
          lineHint: "manifest.allowedHosts",
          explanation: `Blocked host entries detected (${unsafeHosts.join(", ")}). Only public HTTPS domain origins are allowed.`,
          remediation: "Use verified public https:// domain origins with no raw IPs or local addresses."
        });
      }
      allowedHosts = rawHosts.filter((item) => isSafeHttpsHost(item));
    }

    // Over-privileged combination checks
    const hasNetwork = parsedPermissions.includes("network.fetch");
    const hasMessagesRead = parsedPermissions.includes("messages.read");
    const hasWalletSign = parsedPermissions.includes("wallet.signRequest");
    const hasContacts = parsedPermissions.includes("contacts.read");

    if (hasMessagesRead && hasNetwork) {
      findings.push({
        id: "TF-P001",
        source: "rule",
        ruleId: "TF-P001",
        title: "Message read paired with external network",
        severity: "medium",
        category: "Permissions",
        lineHint: "manifest.permissions",
        explanation: "Combining messages.read with network.fetch allows conversation content to leave the client.",
        remediation: "Remove network.fetch if local processing suffices, or restrict manifest.allowedHosts strictly."
      });
    }

    if (hasWalletSign && hasNetwork && source.category !== "wallet") {
      findings.push({
        id: "TF-P002",
        source: "rule",
        ruleId: "TF-P002",
        title: "Unexpected wallet signing permission",
        severity: "critical",
        category: "Permissions",
        lineHint: "manifest.permissions",
        explanation: `Extensions categorized as "${source.category}" should not request wallet.signRequest.`,
        remediation: "Drop wallet.signRequest unless this extension is explicitly a verified wallet add-on."
      });
    }

    if (hasContacts && source.category === "theme") {
      findings.push({
        id: "TF-P003",
        source: "rule",
        ruleId: "TF-P003",
        title: "Excessive scope for theme package",
        severity: "high",
        category: "Permissions",
        lineHint: "manifest.permissions",
        explanation: "Custom themes should only require ui.theme.apply.",
        remediation: "Remove contacts.read from manifest.permissions."
      });
    }

    if (manifest.targets === undefined) {
      findings.push({
        id: "TF-M002",
        source: "rule",
        ruleId: "TF-M002",
        title: "Missing explicit platform targets",
        severity: "low",
        category: "Manifest",
        lineHint: "manifest.json",
        explanation: 'Declaring targets ("mobile", "desktop", or "both") helps enforce platform API limits.',
        remediation: 'Add a "targets" field to manifest.json.'
      });
    }
  } catch (error) {
    findings.push({
      id: "TF-M000",
      source: "rule",
      ruleId: "TF-M000",
      title: "Invalid manifest JSON syntax",
      severity: "critical",
      category: "Manifest",
      lineHint: "manifest.json",
      explanation: "The submitted manifest.json could not be parsed as valid JSON.",
      remediation: "Fix syntax errors such as trailing commas or unquoted keys in manifest.json."
    });
  }

  // 3. Static code pattern inspection
  for (const rule of STATIC_CODE_RULES) {
    if (rule.regex.test(source.sourceCode)) {
      findings.push({
        id: rule.id,
        source: "rule",
        ruleId: rule.id,
        title: rule.title,
        severity: rule.severity,
        category: rule.category,
        lineHint: findLineHint(source.sourceCode, rule.regex),
        explanation: rule.explanation,
        remediation: rule.remediation
      });
    }
  }

  return { findings, parsedPermissions, allowedHosts, manifestValid };
}

function buildContentSecurityPolicy(allowedHosts, options = {}) {
  const safeOrigins = (Array.isArray(allowedHosts) ? allowedHosts : []).filter((host) => isSafeHttpsHost(host));
  const connectSrc = safeOrigins.length > 0 ? safeOrigins.join(" ") : "'none'";
  const hashList = (list) => (Array.isArray(list) ? list : []).filter((value) => typeof value === "string" && /^'sha256-[A-Za-z0-9+/=]+'$/.test(value));
  const scriptHashes = hashList(options.scriptHashes);
  const styleHashes = hashList(options.styleHashes);
  return [
    "default-src 'none'",
    ["script-src 'self' https://telegram.org", ...scriptHashes].join(" "),
    ["style-src 'self'", ...styleHashes].join(" "),
    "img-src 'self' data: https:",
    "font-src 'self'",
    `connect-src ${connectSrc}`,
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors https://web.telegram.org https://telegram.org https://*.telegram.org"
  ].join("; ");
}

function computeRiskAndStatus(findings) {
  const list = Array.isArray(findings) ? findings : [];
  const hasCritical = list.some((item) => item.severity === "critical");
  const rawScore = list.reduce((sum, item) => sum + (SEVERITY_WEIGHT[item.severity] || 0), 0);
  const riskScore = Math.min(100, rawScore);

  let overallStatus = "passed";
  if (hasCritical || riskScore >= 60) {
    overallStatus = "blocked";
  } else if (riskScore >= 16 || list.some((item) => item.severity === "high" || item.severity === "medium")) {
    overallStatus = "warning";
  }

  return { riskScore, overallStatus };
}

/* ---------- Listing text scan (used when a builder sends a listing) ---------- */
const LISTING_TEXT_RULES = [
  {
    id: "TS-T001",
    title: "Seed phrase or private key wording",
    severity: "high",
    category: "Credential Safety",
    regex: /\b(mnemonic|seed phrase|seed_phrase|seedPhrase|private key|private_key|privateKey|secretKey|passphrase)\b/i,
    explanation: "Listings that mention seed phrases or private keys often belong to wallet drainers.",
    remediation: "Remove wallet secret wording. Describe what the extension does instead."
  },
  {
    id: "TS-T002",
    title: "Telegram session or data-file wording",
    severity: "critical",
    category: "Malware Signature",
    regex: /\b(tdata|key_datas|session\.sqlite|auth_key|mtproto\.session|api_hash|tg_session|telegram_desktop_data)\b/i,
    explanation: "Wording about Telegram session files or auth keys is a strong sign of account-hijacking tools.",
    remediation: "Remove session or key-file wording from the listing."
  },
  {
    id: "TS-T003",
    title: "Script or event-handler markup in text",
    severity: "medium",
    category: "XSS Protection",
    regex: /(<\s*script\b|javascript\s*:|on(error|load|click)\s*=)/i,
    explanation: "HTML script or event-handler markup in listing text is not allowed.",
    remediation: "Write plain text. Do not paste HTML or script code in the listing fields."
  },
  {
    id: "TS-T004",
    title: "Unencrypted link wording",
    severity: "medium",
    category: "Network Safety",
    regex: /(http:\/\/(?!localhost|127\.0\.0\.1)|ws:\/\/)/i,
    explanation: "Unencrypted http:// or ws:// addresses can expose user traffic.",
    remediation: "Use https:// links only."
  }
];

function scanListing(input) {
  const value = input && typeof input === "object" ? input : {};
  const name = String(value.name || "");
  const pitch = String(value.pitch || "");
  const notes = String(value.notes || "");
  const link = String(value.link || "");
  const privacy = String(value.privacy || "");
  const email = String(value.email || "");
  const findings = [];

  const textFields = [
    ["name", name],
    ["pitch", pitch],
    ["notes", notes],
    ["email", email]
  ];

  // Hidden control characters anywhere, including links
  [
    ...textFields,
    ["link", link],
    ["privacy", privacy]
  ].forEach(([field, text]) => {
    if (HIDDEN_UNICODE_RE.test(text)) {
      findings.push({
        id: `TS-L001-${field}`,
        source: "rule",
        ruleId: "TS-L001",
        title: "Hidden Unicode control characters",
        severity: "critical",
        category: "Trojan Source",
        field,
        explanation: "Invisible directional or zero-width characters can hide the real text or link.",
        remediation: "Remove hidden Unicode characters and send plain text."
      });
    }
  });

  // Links must be public HTTPS hosts
  [
    ["link", link],
    ["privacy", privacy]
  ].forEach(([field, text]) => {
    if (text && !isSafeHttpsHost(text)) {
      findings.push({
        id: `TS-L002-${field}`,
        source: "rule",
        ruleId: "TS-L002",
        title: "Unsafe or private link host",
        severity: "critical",
        category: "Network Safety",
        field,
        explanation: `The ${field} points to a host that is not a public HTTPS domain.`,
        remediation: "Use a public https:// link with a normal domain name."
      });
    }
  });

  // Risky wording in short text fields
  LISTING_TEXT_RULES.forEach((rule) => {
    textFields.forEach(([field, text]) => {
      if (text && rule.regex.test(text)) {
        findings.push({
          id: `${rule.id}-${field}`,
          source: "rule",
          ruleId: rule.id,
          title: rule.title,
          severity: rule.severity,
          category: rule.category,
          field,
          explanation: rule.explanation,
          remediation: rule.remediation
        });
      }
    });
  });

  const { riskScore, overallStatus } = computeRiskAndStatus(findings);
  return { status: overallStatus, riskScore, findings, scannedAt: new Date().toISOString() };
}

module.exports = {
  ALLOWED_PERMISSIONS,
  STATIC_CODE_RULES,
  isSafeHttpsHost,
  runStaticSecurityScan,
  buildContentSecurityPolicy,
  computeRiskAndStatus,
  scanListing
};
