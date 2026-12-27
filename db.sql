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
