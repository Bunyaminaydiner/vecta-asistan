const express = require("express");
const session = require("express-session");
const bcrypt = require("bcryptjs");
const path = require("path");
const { Pool } = require("pg");

const app = express();
const PORT = process.env.PORT || 3000;

const pool = new Pool({
  connectionString: process.env.DATABASE_URL
});

app.use(express.json());
app.use(express.static(path.join(__dirname, "public")));

app.use(
  session({
    secret: process.env.SESSION_SECRET || "degistir-bunu",
    resave: false,
    saveUninitialized: false,
    cookie: { httpOnly: true, sameSite: "lax", maxAge: 1000 * 60 * 60 * 24 }
  })
);

// Tabloları ilk açılışta otomatik kur
async function initDb() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS businesses (
      id SERIAL PRIMARY KEY,
      name TEXT NOT NULL,
      sector TEXT NOT NULL,
      email TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      work_end TEXT DEFAULT '18:00',
      report_time TEXT DEFAULT '08:30',
      status TEXT DEFAULT 'trial',
      monthly_fee INTEGER DEFAULT 0,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS appointments (
      id SERIAL PRIMARY KEY,
      business_id INTEGER REFERENCES businesses(id) ON DELETE CASCADE,
      customer_name TEXT NOT NULL,
      customer_phone TEXT,
      appt_date DATE NOT NULL,
      appt_time TEXT NOT NULL,
      topic TEXT,
      status TEXT DEFAULT 'new',
      created_at TIMESTAMPTZ DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS conversations (
      id SERIAL PRIMARY KEY,
      business_id INTEGER REFERENCES businesses(id) ON DELETE CASCADE,
      session_id TEXT NOT NULL,
      customer_name TEXT,
      customer_phone TEXT,
      messages JSONB DEFAULT '[]'::jsonb,
      summary TEXT,
      outcome TEXT DEFAULT 'open',
      created_at TIMESTAMPTZ DEFAULT NOW()
    );
  `);
}

function requireAuth(req, res, next) {
  if (!req.session.role) return res.status(401).json({ error: "Giriş gerekli" });
  next();
}

function requireAdmin(req, res, next) {
  if (req.session.role !== "admin") return res.status(403).json({ error: "Yetkisiz" });
  next();
}

// Sağlık kontrolü
app.get("/health", async (req, res) => {
  try {
    await pool.query("SELECT 1");
    res.json({ ok: true, db: "connected" });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// Giriş (Admin veya İşletme)
app.post("/api/login", async (req, res) => {
  const { email, password } = req.body || {};
  if (!email || !password) return res.status(400).json({ error: "E-posta ve şifre zorunlu" });

  const adminEmail = (process.env.ADMIN_EMAIL || "").toLowerCase();
  const adminPass = process.env.ADMIN_PASSWORD || "";

  if (adminEmail && email.toLowerCase() === adminEmail && password === adminPass) {
    req.session.role = "admin";
    req.session.name = "Yönetici";
    return res.json({ ok: true, role: "admin" });
  }

  const { rows } = await pool.query("SELECT * FROM businesses WHERE email = $1", [email.toLowerCase()]);
  const biz = rows[0];
  if (!biz) return res.status(401).json({ error: "Hesap bulunamadı" });
  if (biz.status === "suspended") return res.status(403).json({ error: "Hesap askıda" });

  const match = await bcrypt.compare(password, biz.password_hash);
  if (!match) return res.status(401).json({ error: "Şifre hatalı" });

  req.session.role = "business";
  req.session.businessId = biz.id;
  req.session.name = biz.name;
  res.json({ ok: true, role: "business", name: biz.name });
});

app.post("/api/logout", (req, res) => {
  req.session.destroy(() => res.json({ ok: true }));
});

app.get("/api/me", (req, res) => {
  res.json({
    role: req.session.role || null,
    name: req.session.name || null,
    businessId: req.session.businessId || null
  });
});

// Admin: İşletme listele & aç
app.get("/api/admin/businesses", requireAdmin, async (req, res) => {
  const { rows } = await pool.query(
    "SELECT id, name, sector, email, work_end, report_time, status, monthly_fee, created_at FROM businesses ORDER BY id DESC"
  );
  res.json(rows);
});

app.post("/api/admin/businesses", requireAdmin, async (req, res) => {
  try {
    const body = req.body || {};
    const name = body.name || body.business_name;
    const sector = body.sector || body.category || "Genel";
    const email = body.email;
    const password = body.password;
    const monthly_fee = body.monthly_fee;
    const work_end = body.work_end;

    if (!name || !sector || !email || !password) {
      return res.status(400).json({ error: "Ad, sektör, e-posta ve şifre zorunlu" });
    }

    const hash = await bcrypt.hash(password, 10);
    const { rows } = await pool.query(
      `INSERT INTO businesses (name, sector, email, password_hash, monthly_fee, work_end, status)
       VALUES ($1, $2, $3, $4, $5, $6, 'active')
       RETURNING id, name, sector, email, status`,
      [name, sector, email.toLowerCase(), hash, Number(monthly_fee) || 0, work_end || "18:00"]
    );
    res.json(rows[0]);
  } catch (err) {
    if (err.code === "23505") {
      return res.status(409).json({ error: "Bu e-posta zaten kayıtlı" });
    }
    console.error("Business create error:", err);
    res.status(500).json({ error: "İşletme oluşturulamadı" });
  }
});

// İşletme: Randevular
app.get("/api/appointments", requireAuth, async (req, res) => {
  const bizId = req.session.role === "admin" ? req.query.business_id : req.session.businessId;
  if (!bizId) return res.json([]);
  const { rows } = await pool.query(
    "SELECT * FROM appointments WHERE business_id = $1 ORDER BY appt_date ASC, appt_time ASC",
    [bizId]
  );
  res.json(rows);
});

// Sohbet API -> n8n webhook'una paslar
app.post("/api/chat", async (req, res) => {
  const { business_id, session_id, message } = req.body || {};
  if (!business_id || !message) return res.status(400).json({ error: "business_id ve message gerekli" });

  const webhookUrl = process.env.N8N_CHAT_WEBHOOK;
  if (!webhookUrl) {
    return res.json({
      reply: "Mesajın alındı. n8n sohbet bağlantısı henüz eklenmedi; bağlayınca buradan canlı yanıt vereceğim."
    });
  }

  try {
    const r = await fetch(webhookUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ business_id, session_id: session_id || "web", message })
    });
    const data = await r.json().catch(() => ({}));
    res.json({ reply: data.reply || data.output || "Mesajın alındı." });
  } catch {
    res.status(502).json({ error: "n8n'e ulaşılamadı" });
  }
});

initDb()
  .then(() => app.listen(PORT, () => console.log("Sunucu çalışıyor:", PORT)))
  .catch((err) => {
    console.error("DB bağlantı hatası:", err);
    process.exit(1);
  });
