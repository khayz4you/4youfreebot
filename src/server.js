
require("dotenv").config();

const express = require("express");
const helmet = require("helmet");
const rateLimit = require("express-rate-limit");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const { Pool } = require("pg");
const pino = require("pino");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const {
  default: makeWASocket,
  useMultiFileAuthState,
  DisconnectReason
} = require("@whiskeysockets/baileys");

const app = express();
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_SSL === "true"
    ? { rejectUnauthorized: false }
    : undefined
});

const PORT = Number(process.env.PORT || 3000);
const JWT_SECRET = process.env.JWT_SECRET;
const SESSION_DIR = process.env.SESSION_DIR || "./sessions";
const ADMIN_EMAIL = process.env.ADMIN_EMAIL?.toLowerCase();
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD;

if (!JWT_SECRET || JWT_SECRET.length < 32) {
  throw new Error("JWT_SECRET wajib diisi minimal 32 karakter.");
}

if (!process.env.DATABASE_URL) {
  throw new Error("DATABASE_URL belum diatur.");
}

fs.mkdirSync(SESSION_DIR, { recursive: true });

app.use(helmet());
app.use(express.json({ limit: "100kb" }));
app.use(express.static("public"));

app.use("/api", rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 200,
  standardHeaders: "draft-7",
  legacyHeaders: false
}));

const sockets = new Map();
const logger = pino({ level: "silent" });

async function initializeDatabase() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      id UUID PRIMARY KEY,
      email TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      plan TEXT NOT NULL DEFAULT 'free',
      role TEXT NOT NULL DEFAULT 'user',
      created_at TIMESTAMPTZ DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS whatsapp_sessions (
      id UUID PRIMARY KEY,
      user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      phone TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'disconnected',
      created_at TIMESTAMPTZ DEFAULT NOW(),
      UNIQUE(user_id, phone)
    );
  `);

  if (ADMIN_EMAIL && ADMIN_PASSWORD) {
  const existing = await pool.query(
    "SELECT id FROM users WHERE email = $1",
    [ADMIN_EMAIL]
  );

  if (!existing.rowCount) {
    const hash = await bcrypt.hash(ADMIN_PASSWORD, 12);

    await pool.query(`
      INSERT INTO users (id, email, password_hash, role)
      VALUES ($1, $2, $3, 'admin')
    `, [crypto.randomUUID(), ADMIN_EMAIL, hash]);
  }
  }
    const hash = await bcrypt.hash(ADMIN_PASSWORD, 12);

    await pool.query(`
      INSERT INTO users (id, email, password_hash, role)
      VALUES ($1, $2, $3, 'admin')
      ON CONFLICT (email)
      DO UPDATE SET role = 'admin'
    `, [crypto.randomUUID(), ADMIN_EMAIL, hash]);
  }
}

function createToken(user) {
  return jwt.sign(
    { sub: user.id, role: user.role },
    JWT_SECRET,
    { expiresIn: "7d", issuer: "4youfreebot" }
  );
}

async function auth(req, res, next) {
  try {
    const header = req.headers.authorization || "";
    const token = header.startsWith("Bearer ")
      ? header.slice(7)
      : "";

    const decoded = jwt.verify(token, JWT_SECRET, {
      issuer: "4youfreebot"
    });

    const result = await pool.query(
      "SELECT id, email, plan, role FROM users WHERE id = $1",
      [decoded.sub]
    );

    if (!result.rowCount) {
      return res.status(401).json({ error: "Akun tidak ditemukan." });
    }

    req.user = result.rows[0];
    next();
  } catch {
    res.status(401).json({ error: "Token tidak valid atau kedaluwarsa." });
  }
}

function adminOnly(req, res, next) {
  if (req.user.role !== "admin") {
    return res.status(403).json({ error: "Khusus admin." });
  }
  next();
}

function sessionPath(id) {
  return path.join(SESSION_DIR, id);
}

async function updateStatus(id, status) {
  await pool.query(
    "UPDATE whatsapp_sessions SET status = $1 WHERE id = $2",
    [status, id]
  );
}

async function startWhatsAppSession(sessionId, phone, sendPairingCode) {
  if (sockets.has(sessionId)) return;

  const authPath = sessionPath(sessionId);
  fs.mkdirSync(authPath, { recursive: true });

  const { state, saveCreds } =
    await useMultiFileAuthState(authPath);

  const sock = makeWASocket({
    auth: state,
    logger,
    printQRInTerminal: false,
    browser: ["4YOUFREEBOT", "Chrome", "1.0.0"],
    markOnlineOnConnect: false,
    syncFullHistory: false
  });

  sockets.set(sessionId, sock);

  sock.ev.on("creds.update", saveCreds);

  sock.ev.on("connection.update", async (update) => {
    const { connection, lastDisconnect } = update;

    if (connection === "open") {
      await updateStatus(sessionId, "connected");
    }

    if (connection === "close") {
      sockets.delete(sessionId);

      const code = lastDisconnect?.error?.output?.statusCode;
      const loggedOut = code === DisconnectReason.loggedOut;

      await updateStatus(
        sessionId,
        loggedOut ? "logged_out" : "disconnected"
      );

      if (!loggedOut) {
        setTimeout(async () => {
          const result = await pool.query(
            "SELECT id, phone FROM whatsapp_sessions WHERE id = $1",
            [sessionId]
          );

          if (result.rowCount) {
            startWhatsAppSession(
              sessionId,
              result.rows[0].phone,
              false
            ).catch(() => {});
          }
        }, 5000);
      }
    }
  });

  if (sendPairingCode && !state.creds.registered) {
    const code = await sock.requestPairingCode(phone);
    return code;
  }

  return null;
}

app.post("/api/register", async (req, res) => {
  try {
    const email = String(req.body.email || "").trim().toLowerCase();
    const password = String(req.body.password || "");

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return res.status(400).json({ error: "Email tidak valid." });
    }

    if (password.length < 10) {
      return res.status(400).json({
        error: "Password minimal 10 karakter."
      });
    }

    const hash = await bcrypt.hash(password, 12);
    const id = crypto.randomUUID();

    const result = await pool.query(`
      INSERT INTO users (id, email, password_hash)
      VALUES ($1, $2, $3)
      RETURNING id, email, plan, role
    `, [id, email, hash]);

    const user = result.rows[0];

    res.status(201).json({
      user,
      token: createToken(user)
    });
  } catch (error) {
    res.status(error.code === "23505" ? 409 : 500).json({
      error: error.code === "23505"
        ? "Email sudah terdaftar."
        : "Registrasi gagal."
    });
  }
});

app.post("/api/login", async (req, res) => {
  const email = String(req.body.email || "").trim().toLowerCase();
  const password = String(req.body.password || "");

  const result = await pool.query(
    "SELECT * FROM users WHERE email = $1",
    [email]
  );

  if (!result.rowCount ||
      !(await bcrypt.compare(password, result.rows[0].password_hash))) {
    return res.status(401).json({ error: "Email atau password salah." });
  }

  const user = result.rows[0];

  res.json({
    user: {
      id: user.id,
      email: user.email,
      plan: user.plan,
      role: user.role
    },
    token: createToken(user)
  });
});

app.get("/api/me", auth, (req, res) => {
  res.json({ user: req.user });
});

app.get("/api/connections", auth, async (req, res) => {
  const result = await pool.query(
    `SELECT id, phone, status, created_at
     FROM whatsapp_sessions
     WHERE user_id = $1
     ORDER BY created_at DESC`,
    [req.user.id]
  );

  res.json({ connections: result.rows });
});

app.post("/api/connections/pair", auth, async (req, res) => {
  try {
    const phone = String(req.body.phone || "").replace(/\D/g, "");

    if (!/^[1-9][0-9]{7,14}$/.test(phone)) {
      return res.status(400).json({
        error: "Gunakan nomor internasional tanpa tanda +."
      });
    }

    const count = await pool.query(
      "SELECT COUNT(*)::int AS total FROM whatsapp_sessions WHERE user_id = $1",
      [req.user.id]
    );

    if (req.user.plan === "free" && count.rows[0].total >= 5) {
      return res.status(403).json({
        error: "Akses Free maksimal 5 nomor."
      });
    }

    const id = crypto.randomUUID();

    await pool.query(`
      INSERT INTO whatsapp_sessions (id, user_id, phone, status)
      VALUES ($1, $2, $3, 'connecting')
    `, [id, req.user.id, phone]);

    try {
      const code = await startWhatsAppSession(id, phone, true);

      res.status(201).json({
        id,
        phone,
        status: "connecting",
        pairingCode: code
      });
    } catch (error) {
      sockets.delete(id);
      await pool.query(
        "DELETE FROM whatsapp_sessions WHERE id = $1",
        [id]
      );
      fs.rmSync(sessionPath(id), { recursive: true, force: true });
      throw error;
    }
  } catch (error) {
    if (error.code === "23505") {
      return res.status(409).json({
        error: "Nomor tersebut sudah terdaftar di akun ini."
      });
    }

    res.status(500).json({ error: "Pairing gagal. Coba lagi." });
  }
});

app.delete("/api/connections/:id", auth, async (req, res) => {
  const result = await pool.query(
    "SELECT id FROM whatsapp_sessions WHERE id = $1 AND user_id = $2",
    [req.params.id, req.user.id]
  );

  if (!result.rowCount) {
    return res.status(404).json({ error: "Sesi tidak ditemukan." });
  }

  const sock = sockets.get(req.params.id);

  if (sock) {
    try {
      await sock.logout();
    } catch {}
    sockets.delete(req.params.id);
  }

  await pool.query(
    "DELETE FROM whatsapp_sessions WHERE id = $1 AND user_id = $2",
    [req.params.id, req.user.id]
  );

  fs.rmSync(sessionPath(req.params.id), {
    recursive: true,
    force: true
  });

  res.json({ success: true });
});

app.get("/api/admin/users", auth, adminOnly, async (req, res) => {
  const result = await pool.query(`
    SELECT id, email, plan, role, created_at
    FROM users ORDER BY created_at DESC
  `);

  res.json({ users: result.rows });
});

app.patch("/api/admin/users/:id/plan", auth, adminOnly, async (req, res) => {
  const plan = req.body.plan;

  if (!["free", "premium"].includes(plan)) {
    return res.status(400).json({ error: "Plan tidak valid." });
  }

  const result = await pool.query(
    "UPDATE users SET plan = $1 WHERE id = $2 RETURNING id, email, plan",
    [plan, req.params.id]
  );

  if (!result.rowCount) {
    return res.status(404).json({ error: "Pengguna tidak ditemukan." });
  }

  res.json({ user: result.rows[0] });
});

app.get("/api/health", (req, res) => {
  res.json({ status: "ok", service: "4YOUFREEBOT" });
});

async function restoreSessions() {
  const result = await pool.query(
    "SELECT id, phone FROM whatsapp_sessions"
  );

  for (const session of result.rows) {
    startWhatsAppSession(session.id, session.phone, false)
      .catch(() => {});
  }
}

async function main() {
  await initializeDatabase();
  await restoreSessions();

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`4YOUFREEBOT berjalan di port ${PORT}`);
  });
}

main().catch((error) => {
  console.error("Gagal menjalankan server:", error);
  process.exit(1);
});
