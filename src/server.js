require("dotenv").config();
const express = require("express");
const helmet = require("helmet");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const pino = require("pino");
const {
  default: makeWASocket, useMultiFileAuthState, DisconnectReason,
  fetchLatestBaileysVersion
} = require("@whiskeysockets/baileys");

const app = express();
app.use(helmet({ contentSecurityPolicy: false }));
app.use(express.json({ limit: "32kb" }));
app.use(express.static(path.join(__dirname, "..", "public")));

const PORT = Number(process.env.PORT || 3000);
const AUTH_DIR = path.resolve(process.env.AUTH_DIR || "./auth_info");
const DATA_FILE = path.resolve(process.env.DATA_FILE || "./data/accounts.json");
const ADMIN_EMAIL = String(process.env.ADMIN_EMAIL || "").toLowerCase();
const sessions = new Map();
const tokens = new Map();

fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });
fs.mkdirSync(AUTH_DIR, { recursive: true });

function readAccounts() {
  try { return JSON.parse(fs.readFileSync(DATA_FILE, "utf8")); }
  catch { return {}; }
}
let accounts = readAccounts();
function saveAccounts() {
  const tmp = DATA_FILE + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(accounts, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, DATA_FILE);
}
function hash(value, salt) {
  return crypto.scryptSync(value, salt, 64).toString("hex");
}
function verifyPassword(password, salt, expected) {
  const actual = Buffer.from(hash(password, salt), "hex");
  const stored = Buffer.from(expected, "hex");
  return actual.length === stored.length && crypto.timingSafeEqual(actual, stored);
}
function makeToken() { return crypto.randomBytes(32).toString("hex"); }
function auth(req, res, next) {
  const raw = (req.headers.authorization || "").replace(/^Bearer\s+/i, "");
  const email = tokens.get(raw);
  if (!email || !accounts[email]) return res.status(401).json({ error: "Silakan login kembali." });
  req.email = email;
  next();
}
function accountSessions(email) {
  return [...sessions.values()].filter(s => s.email === email);
}
function safeAccount(email) {
  const a = accounts[email];
  return { email, plan: a.plan, connected: accountSessions(email).map(s => ({
    id:s.id, number:s.number, status:s.status
  })) };
}

app.get("/api/health", (_req,res) => res.json({ ok:true, service:"4YOUFREEBOT" }));

app.post("/api/register", (req,res) => {
  const email = String(req.body.email || "").trim().toLowerCase();
  const password = String(req.body.password || "");
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || password.length < 10)
    return res.status(400).json({ error:"Email tidak valid atau password kurang dari 10 karakter." });
  if (accounts[email]) return res.status(409).json({ error:"Email sudah terdaftar." });
  const salt = crypto.randomBytes(16).toString("hex");
  accounts[email] = {
    salt, passwordHash:hash(password,salt),
    plan: email === ADMIN_EMAIL ? "premium" : "free",
    createdAt: new Date().toISOString()
  };
  saveAccounts();
  const token = makeToken(); tokens.set(token,email);
  res.json({ token, account:safeAccount(email) });
});

app.post("/api/login", (req,res) => {
  const email = String(req.body.email || "").trim().toLowerCase();
  const password = String(req.body.password || "");
  const a = accounts[email];
  if (!a || !verifyPassword(password,a.salt,a.passwordHash))
    return res.status(401).json({ error:"Email atau password salah." });
  const token = makeToken(); tokens.set(token,email);
  res.json({ token, account:safeAccount(email) });
});

app.get("/api/me", auth, (req,res) => res.json({ account:safeAccount(req.email) }));

app.post("/api/pair", auth, async (req,res) => {
  const number = String(req.body.number || "").replace(/\D/g,"");
  if (!/^62\d{8,13}$/.test(number))
    return res.status(400).json({ error:"Gunakan nomor format internasional, contoh 62812xxxxxxx." });
  const owned = accountSessions(req.email);
  const duplicate = owned.find(s => s.number === number);
  if (duplicate) return res.json({ id:duplicate.id, status:duplicate.status, code:duplicate.code || null });
  if (accounts[req.email].plan === "free" && owned.length >= 5)
    return res.status(403).json({ error:"Akses Free maksimal 5 nomor WhatsApp. Hubungi admin untuk Premium." });

  const id = crypto.randomUUID();
  const dir = path.join(AUTH_DIR, crypto.createHash("sha256").update(req.email).digest("hex").slice(0,24), id);
  fs.mkdirSync(dir, { recursive:true });
  const entry = { id, email:req.email, number, status:"connecting", code:null, sock:null, dir };
  sessions.set(id,entry);
  res.json({ id, status:entry.status, message:"Permintaan pairing diterima. Tekan Cek Status untuk melihat kode." });

  (async () => {
    try {
      const { state, saveCreds } = await useMultiFileAuthState(dir);
      let version;
      try { ({ version } = await fetchLatestBaileysVersion()); } catch {}
      const sock = makeWASocket({
        auth:state, version, logger:pino({ level:"silent" }),
        printQRInTerminal:false, browser:["4YOUFREEBOT","Chrome","1.0.0"]
      });
      entry.sock = sock;
      sock.ev.on("creds.update", saveCreds);
      sock.ev.on("connection.update", update => {
        if (update.connection === "open") { entry.status = "connected"; entry.code = null; }
        if (update.connection === "close") {
          entry.status = "disconnected";
          const code = update.lastDisconnect?.error?.output?.statusCode;
          if (code === DisconnectReason.loggedOut) {
            sessions.delete(id);
            fs.rmSync(dir,{recursive:true,force:true});
          }
        }
      });
      if (!sock.authState.creds.registered) {
        await new Promise(r => setTimeout(r, 1200));
        const code = await sock.requestPairingCode(number);
        entry.code = String(code).match(/.{1,4}/g)?.join("-") || code;
        entry.status = "pairing";
      }
    } catch (err) {
      entry.status = "error";
      entry.error = "Pairing gagal. Periksa log server dan coba lagi.";
      console.error("Pairing error:", err.message);
    }
  })();
});

app.get("/api/sessions", auth, (req,res) => {
  res.json({ sessions:accountSessions(req.email).map(s => ({
    id:s.id, number:s.number, status:s.status, code:s.code
  })) });
});

app.post("/api/sessions/:id/logout", auth, async (req,res) => {
  const s = sessions.get(req.params.id);
  if (!s || s.email !== req.email) return res.status(404).json({ error:"Sesi tidak ditemukan." });
  try { await s.sock?.logout(); } catch {}
  sessions.delete(s.id);
  fs.rmSync(s.dir,{recursive:true,force:true});
  res.json({ ok:true });
});

app.listen(PORT, () => console.log(`4YOUFREEBOT listening on port ${PORT}`));
