const express = require("express");
const multer = require("multer");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const Stripe = require("stripe");
const {
  S3Client,
  PutObjectCommand,
  DeleteObjectCommand,
} = require("@aws-sdk/client-s3");
const { Pool } = require("pg");

const app = express();
app.set("trust proxy", 1);
const PORT = Number(process.env.PORT || 5050);
const ROOT = __dirname;

// Render supplies DATABASE_URL when a PostgreSQL database is attached.
// Local JSON remains available for running D50 on a personal computer.
const DATABASE_URL = String(process.env.DATABASE_URL || "").trim();
const DATABASE_PROVIDER = process.env.D50_DATABASE_PROVIDER ||
  (DATABASE_URL ? "postgres" : "local-json");
const DATABASE_CONFIG = Object.freeze({
  provider: DATABASE_PROVIDER,
  directory: process.env.D50_DATA_DIR || path.join(ROOT, "data"),
});
if (!["local-json", "postgres"].includes(DATABASE_CONFIG.provider)) {
  throw new Error(
    `Unsupported database provider: ${DATABASE_CONFIG.provider}. Add its adapter in the database setup block.`,
  );
}
if (DATABASE_CONFIG.provider === "postgres" && !DATABASE_URL) {
  throw new Error("DATABASE_URL is required when D50_DATABASE_PROVIDER=postgres.");
}
const postgres = DATABASE_PROVIDER === "postgres"
  ? new Pool({
      connectionString: DATABASE_URL,
      ssl: process.env.NODE_ENV === "production" ? { rejectUnauthorized: false } : undefined,
    })
  : null;
const databaseState = new Map();
const MUSIC_DIR = path.join(ROOT, "music");
const COVERS_DIR = path.join(ROOT, "public", "covers");
const CATEGORY_COVERS_DIR = path.join(ROOT, "public", "category-covers");
const DATA_DIR = DATABASE_CONFIG.directory;
const SONGS_FILE = path.join(DATA_DIR, "songs.json");
const CATEGORIES_FILE = path.join(DATA_DIR, "categories.json");
const USERS_FILE = path.join(DATA_DIR, "users.json");
const PRIVACY_REQUESTS_FILE = path.join(DATA_DIR, "privacy-requests.json");
const REPORTS_FILE = path.join(DATA_DIR, "reports.json");
const CODES_FILE = path.join(DATA_DIR, "codes.json");
const PREMIUM_CODES_FILE = path.join(DATA_DIR, "premium-codes.json");
const AFFILIATE_COMMISSIONS_FILE = path.join(DATA_DIR, "affiliate-commissions.json");
const AFFILIATE_COMMISSION_RATE = 10;
const allowedAudioExtensions = new Set([".mp3", ".wav", ".m4a"]);
const allowedCoverExtensions = new Set([".jpg", ".jpeg", ".png"]);
const AUDIO_LIMIT = 15 * 1024 * 1024;
const COVER_LIMIT = 2 * 1024 * 1024;
const TRIAL_DAYS = 30;
const FREE_LISTEN_LIMIT = 5;
const FREE_APPROVED_UPLOAD_LIMIT = 100;
const FREE_PENDING_UPLOAD_LIMIT = 5;
const PREMIUM_PERIOD_DAYS = 30;
const PREMIUM_PERIOD_MS = PREMIUM_PERIOD_DAYS * 24 * 60 * 60 * 1000;
const SESSION_MAX_AGE_SECONDS = 30 * 24 * 60 * 60;
const SESSION_MAX_AGE_MS = SESSION_MAX_AGE_SECONDS * 1000;
const STRIPE_SECRET_KEY = String(process.env.STRIPE_SECRET_KEY || "").trim();
const STRIPE_PUBLISHABLE_KEY = String(
  process.env.STRIPE_PUBLISHABLE_KEY || "",
).trim();
const STRIPE_PREMIUM_PRICE_CENTS = Number(
  process.env.STRIPE_PREMIUM_PRICE_CENTS || 999,
);
const STRIPE_CURRENCY = String(process.env.STRIPE_CURRENCY || "usd")
  .trim()
  .toLowerCase();
const STRIPE_WEBHOOK_SECRET = String(
  process.env.STRIPE_WEBHOOK_SECRET || "",
).trim();
const STRIPE_PAYMENT_LINK_URL = String(
  process.env.STRIPE_PAYMENT_LINK_URL || "",
).trim();
const STRIPE_PAYMENT_LINK_ID = String(
  process.env.STRIPE_PAYMENT_LINK_ID || "",
).trim();
const STRIPE_DUO_LINK_URL = String(
  process.env.STRIPE_DUO_LINK_URL || "",
).trim();
const STRIPE_DUO_LINK_ID = String(
  process.env.STRIPE_DUO_LINK_ID || "",
).trim();
const STRIPE_AFFILIATE_COUPON_ID = String(
  process.env.STRIPE_AFFILIATE_COUPON_ID || "",
).trim();
const STRIPE_AFFILIATE_PRICE_ID = String(
  process.env.STRIPE_AFFILIATE_PRICE_ID || "",
).trim();
const APP_BASE_URL = String(process.env.APP_BASE_URL || "")
  .trim()
  .replace(/\/$/, "");
const stripe = STRIPE_SECRET_KEY ? new Stripe(STRIPE_SECRET_KEY) : null;

function buildStripePaymentLinkUrl(linkUrl, user) {
  if (!linkUrl) return "";

  try {
    const paymentUrl = new URL(linkUrl);
    if (
      paymentUrl.protocol !== "https:" ||
      paymentUrl.hostname !== "buy.stripe.com"
    ) {
      return "";
    }

    paymentUrl.searchParams.set("client_reference_id", String(user.id));
    paymentUrl.searchParams.set("locked_prefilled_email", String(user.email));
    return paymentUrl.toString();
  } catch {
    return "";
  }
}
const R2_ACCOUNT_ID = String(process.env.R2_ACCOUNT_ID || "").trim();
const R2_BUCKET_NAME = String(process.env.R2_BUCKET_NAME || "").trim();
const R2_ACCESS_KEY_ID = String(process.env.R2_ACCESS_KEY_ID || "").trim();
const R2_SECRET_ACCESS_KEY = String(
  process.env.R2_SECRET_ACCESS_KEY || "",
).trim();
const R2_DEV_URL = String(process.env.R2_DEV_URL || "")
  .trim()
  .replace(/\/$/, "");
const R2_PUBLIC_URL_VALID = (() => {
  try {
    const url = new URL(R2_DEV_URL);
    return (
      url.protocol === "https:" &&
      url.hostname.endsWith(".r2.dev") &&
      url.hostname !== "r2.dev"
    );
  } catch {
    return false;
  }
})();
const R2_CONFIG_ISSUES = [
  ...(!R2_BUCKET_NAME ? ["R2_BUCKET_NAME is empty"] : []),
  ...(!R2_ACCOUNT_ID ? ["R2_ACCOUNT_ID is empty"] : []),
  ...(!R2_ACCESS_KEY_ID ? ["R2_ACCESS_KEY_ID is empty"] : []),
  ...(!R2_SECRET_ACCESS_KEY ? ["R2_SECRET_ACCESS_KEY is empty"] : []),
  ...(!R2_DEV_URL ? ["R2_DEV_URL is empty"] :
    !R2_PUBLIC_URL_VALID ? ["R2_DEV_URL must be the full https://pub-….r2.dev URL"] : []),
];
const R2_CONFIGURED = R2_CONFIG_ISSUES.length === 0;
function r2ConfigError() {
  return `Cloudflare R2 uploads are unavailable: ${R2_CONFIG_ISSUES.join("; ")}. Check these Render environment values and redeploy.`;
}
const r2 = R2_CONFIGURED
  ? new S3Client({
      region: "auto",
      endpoint: `https://${R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
      credentials: {
        accessKeyId: R2_ACCESS_KEY_ID,
        secretAccessKey: R2_SECRET_ACCESS_KEY,
      },
    })
  : null;
if (process.env.NODE_ENV === "production" && !R2_CONFIGURED) {
  console.warn(
    r2ConfigError(),
  );
}
const PREMIUM_CATEGORY_LIMIT = 5;
const CATEGORY_SONG_LIMIT = 50;
const ADMIN_FREEZE_MS = 15 * 60 * 1000;
const ADMIN_FREEZE_STRIKES = 3;
const ADMIN_BAN_STRIKES = 6;
const approvalReservations = new Map();
// Keep the master PIN in Render only; no public-code fallback.
const ADMIN_MASTER_PIN = String(process.env.D50_ADMIN_MASTER_PIN || "").trim();
if (process.env.NODE_ENV === "production" && !ADMIN_MASTER_PIN)
  console.warn("Master Admin unlock is disabled: D50_ADMIN_MASTER_PIN is empty in Render.");

fs.mkdirSync(MUSIC_DIR, { recursive: true });
fs.mkdirSync(COVERS_DIR, { recursive: true });
fs.mkdirSync(CATEGORY_COVERS_DIR, { recursive: true });
fs.mkdirSync(DATA_DIR, { recursive: true });

function readJson(file) {
  if (DATABASE_PROVIDER === "postgres" && databaseState.has(file)) {
    return structuredClone(databaseState.get(file));
  }
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return [];
  }
}
const writeQueues = new Map();
const WINDOWS_REPLACE_ERRORS = new Set(["EPERM", "EACCES", "EBUSY"]);
const wait = (milliseconds) =>
  new Promise((resolve) => setTimeout(resolve, milliseconds));
async function replaceFileWithRetry(temporary, file) {
  let lastError;
  for (let attempt = 0; attempt < 7; attempt += 1) {
    try {
      await fs.promises.rename(temporary, file);
      return;
    } catch (error) {
      lastError = error;
      if (!WINDOWS_REPLACE_ERRORS.has(error.code)) throw error;
      await wait(40 * 2 ** attempt);
    }
  }

  // Windows security/indexing software can briefly lock an existing JSON file.
  // The complete validated temp file is copied only after atomic rename retries
  // are exhausted, then flushed before the temp file is removed.
  try {
    await fs.promises.copyFile(temporary, file);
    const handle = await fs.promises.open(file, "r+");
    try {
      await handle.sync();
    } finally {
      await handle.close();
    }
  } catch (fallbackError) {
    fallbackError.cause = lastError;
    throw fallbackError;
  }
}
async function atomicWrite(file, contents) {
  const temporary = `${file}.${process.pid}.${crypto.randomUUID()}.tmp`;
  try {
    await fs.promises.writeFile(temporary, contents, {
      encoding: "utf8",
      flag: "wx",
    });
    await replaceFileWithRetry(temporary, file);
    await fs.promises.unlink(temporary).catch(() => {});
  } catch (error) {
    await fs.promises.unlink(temporary).catch(() => {});
    throw error;
  }
}

async function persistRelationalRows(file, value) {
  const client = await postgres.connect();
  const rows = Array.isArray(value) ? value : [];
  const ids = rows.map((item) => String(item.id || "")).filter(Boolean);
  try {
    await client.query("BEGIN");
    if (file === USERS_FILE) {
      await client.query(
        `INSERT INTO users (
           id, email, password_hash, password_salt, session_token_hash,
           role, is_admin, is_slot_member, premium_source,
           is_affiliate, affiliate_code, referral_count,
           data, created_at, updated_at
         )
         SELECT
           item->>'id', LOWER(item->>'email'), item->>'passwordHash',
           item->>'passwordSalt', item->>'sessionTokenHash',
           COALESCE(item->>'role', 'user'),
           COALESCE((item->>'isAdmin')::boolean, false),
           COALESCE((item->>'isSlotMember')::boolean, false),
           NULLIF(item->>'premiumSource', ''),
           COALESCE((item->>'isAffiliate')::boolean, false),
           NULLIF(item->>'affiliateCode', ''),
           COALESCE((item->>'referralCount')::integer, 0),
           item,
           COALESCE((item->>'createdAt')::bigint, 0), NOW()
         FROM jsonb_array_elements($1::jsonb) AS item
         WHERE COALESCE(item->>'id', '') <> ''
           AND COALESCE(item->>'email', '') <> ''
         ON CONFLICT (id) DO UPDATE SET
           email = EXCLUDED.email,
           password_hash = EXCLUDED.password_hash,
           password_salt = EXCLUDED.password_salt,
           session_token_hash = EXCLUDED.session_token_hash,
           role = EXCLUDED.role,
           is_admin = EXCLUDED.is_admin,
           is_slot_member = EXCLUDED.is_slot_member,
           premium_source = EXCLUDED.premium_source,
           is_affiliate = EXCLUDED.is_affiliate,
           affiliate_code = EXCLUDED.affiliate_code,
           referral_count = EXCLUDED.referral_count,
           data = EXCLUDED.data,
           created_at = EXCLUDED.created_at,
           updated_at = NOW()`,
        [JSON.stringify(rows)],
      );
      await client.query("DELETE FROM users WHERE NOT (id = ANY($1::text[]))", [ids]);
    } else if (file === SONGS_FILE) {
      await client.query(
        `INSERT INTO songs (
           id, title, url, owner_id, status, data, created_at, updated_at
         )
         SELECT
           item->>'id', COALESCE(item->>'title', 'Untitled track'),
           item->>'url', COALESCE(item->>'ownerId', item->>'uploadedBy'),
           COALESCE(item->>'status', 'approved'), item,
           COALESCE((item->>'createdAt')::bigint, 0), NOW()
         FROM jsonb_array_elements($1::jsonb) AS item
         WHERE COALESCE(item->>'id', '') <> ''
         ON CONFLICT (id) DO UPDATE SET
           title = EXCLUDED.title,
           url = EXCLUDED.url,
           owner_id = EXCLUDED.owner_id,
           status = EXCLUDED.status,
           data = EXCLUDED.data,
           created_at = EXCLUDED.created_at,
           updated_at = NOW()`,
        [JSON.stringify(rows)],
      );
      await client.query("DELETE FROM songs WHERE NOT (id = ANY($1::text[]))", [ids]);
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

function writeJson(file, value) {
  if (DATABASE_PROVIDER === "postgres") {
    databaseState.set(file, structuredClone(value));
    const documentName = path.basename(file, ".json");
    const previous = writeQueues.get(file) || Promise.resolve();
    const current = previous.catch(() => {}).then(() =>
      file === USERS_FILE || file === SONGS_FILE
        ? persistRelationalRows(file, value)
        : postgres.query(
            `INSERT INTO d50_documents (name, value, updated_at)
             VALUES ($1, $2::jsonb, NOW())
             ON CONFLICT (name) DO UPDATE
             SET value = EXCLUDED.value, updated_at = NOW()`,
            [documentName, JSON.stringify(value)],
          ),
    );
    writeQueues.set(file, current);
    const clearQueue = () => {
      if (writeQueues.get(file) === current) writeQueues.delete(file);
    };
    current.then(clearQueue, clearQueue);
    return current;
  }
  const previous = writeQueues.get(file) || Promise.resolve();
  const current = previous
    .catch(() => {})
    .then(() => atomicWrite(file, `${JSON.stringify(value, null, 2)}\n`));
  writeQueues.set(file, current);
  const clearQueue = () => {
    if (writeQueues.get(file) === current) writeQueues.delete(file);
  };
  current.then(clearQueue, clearQueue);
  return current;
}
const readSongs = () => readJson(SONGS_FILE);
const writeSongs = (value) => writeJson(SONGS_FILE, value);
const readCategories = () => readJson(CATEGORIES_FILE);
const writeCategories = (value) => writeJson(CATEGORIES_FILE, value);
const readUsers = () => readJson(USERS_FILE);
const writeUsers = (value) => writeJson(USERS_FILE, value);
const readReports = () => readJson(REPORTS_FILE);
const writeReports = (value) => writeJson(REPORTS_FILE, value);
const readCodes = () => readJson(CODES_FILE);
const writeCodes = (value) => writeJson(CODES_FILE, value);
const readLocalPremiumCodes = () => readJson(PREMIUM_CODES_FILE);
const writeLocalPremiumCodes = (value) => writeJson(PREMIUM_CODES_FILE, value);
const readLocalAffiliateCommissions = () => readJson(AFFILIATE_COMMISSIONS_FILE);
const writeLocalAffiliateCommissions = (value) => writeJson(AFFILIATE_COMMISSIONS_FILE, value);
const DATA_FILES = [
  SONGS_FILE,
  CATEGORIES_FILE,
  USERS_FILE,
  REPORTS_FILE,
  PRIVACY_REQUESTS_FILE,
  CODES_FILE,
  PREMIUM_CODES_FILE,
  AFFILIATE_COMMISSIONS_FILE,
];

function normalizeRedeemableCode(value) {
  return sanitizeText(value, 64).toUpperCase();
}

function serializePremiumCode(row) {
  const expiresAt = Number(row.expires_at ?? row.expiresAt ?? 0) || null;
  return {
    id: row.id,
    code: row.code,
    durationDays: Number(row.duration_days ?? row.durationDays),
    isUsed: Boolean(row.is_used ?? row.isUsed),
    claimedBy: row.claimed_by ?? row.claimedBy ?? null,
    claimedAt: Number(row.claimed_at ?? row.claimedAt ?? 0) || null,
    expiresAt,
    remainingDays: expiresAt
      ? Math.max(0, Math.ceil((expiresAt - Date.now()) / 86400000))
      : null,
  };
}

async function listPremiumCodes() {
  const now = Date.now();
  if (DATABASE_PROVIDER === "postgres") {
    // Remove redeemed codes as soon as the Premium time granted by them ends.
    await postgres.query(
      "DELETE FROM premium_codes WHERE is_used = TRUE AND expires_at IS NOT NULL AND expires_at <= $1",
      [now],
    );
    const result = await postgres.query(
      `SELECT id, code, duration_days, is_used, claimed_by, claimed_at, expires_at
       FROM premium_codes
       ORDER BY code ASC`,
    );
    const users = readUsers();
    const expiredLegacyIds = [];
    const entries = result.rows.map(serializePremiumCode).filter((entry) => {
      if (!entry.isUsed || entry.expiresAt) return true;
      const claimant = users.find((account) => account.premiumCodeId === entry.id);
      entry.expiresAt = Number(claimant?.premiumExpiresAt || 0) || null;
      entry.remainingDays = entry.expiresAt
        ? Math.max(0, Math.ceil((entry.expiresAt - now) / 86400000))
        : null;
      if (entry.expiresAt && entry.expiresAt <= now) {
        expiredLegacyIds.push(entry.id);
        return false;
      }
      return true;
    });
    if (expiredLegacyIds.length)
      await postgres.query("DELETE FROM premium_codes WHERE id = ANY($1::text[])", [
        expiredLegacyIds,
      ]);
    return entries;
  }
  const users = readUsers();
  const allCodes = readLocalPremiumCodes().map(serializePremiumCode);
  const activeCodes = allCodes.filter((entry) => {
    if (!entry.isUsed) return true;
    if (!entry.expiresAt) {
      const claimant = users.find((account) => account.premiumCodeId === entry.id);
      entry.expiresAt = Number(claimant?.premiumExpiresAt || 0) || null;
      entry.remainingDays = entry.expiresAt
        ? Math.max(0, Math.ceil((entry.expiresAt - now) / 86400000))
        : null;
    }
    return !entry.expiresAt || entry.expiresAt > now;
  });
  if (activeCodes.length !== allCodes.length)
    await writeLocalPremiumCodes(activeCodes);
  return activeCodes;
}

async function createPremiumCodeRecord(code, durationDays) {
  const entry = {
    id: crypto.randomUUID(),
    code,
    durationDays,
    isUsed: false,
    claimedBy: null,
    claimedAt: null,
    expiresAt: null,
  };
  if (DATABASE_PROVIDER === "postgres") {
    const result = await postgres.query(
      `INSERT INTO premium_codes (id, code, duration_days)
       VALUES ($1, $2, $3)
       RETURNING id, code, duration_days, is_used, claimed_by, claimed_at, expires_at`,
      [entry.id, entry.code, entry.durationDays],
    );
    return serializePremiumCode(result.rows[0]);
  }
  const codes = readLocalPremiumCodes();
  if (codes.some((item) => normalizeRedeemableCode(item.code) === code)) {
    const error = new Error("That Premium code already exists.");
    error.code = "23505";
    throw error;
  }
  codes.push(entry);
  await writeLocalPremiumCodes(codes);
  return entry;
}

async function deletePremiumCodeRecord(id) {
  if (DATABASE_PROVIDER === "postgres") {
    const result = await postgres.query(
      "DELETE FROM premium_codes WHERE id = $1 RETURNING id",
      [id],
    );
    return result.rowCount > 0;
  }
  const codes = readLocalPremiumCodes();
  const remaining = codes.filter((entry) => entry.id !== id);
  if (remaining.length === codes.length) return false;
  await writeLocalPremiumCodes(remaining);
  return true;
}

async function initializePostgresSchema() {
  await postgres.query(`CREATE TABLE IF NOT EXISTS d50_documents (
    name TEXT PRIMARY KEY,
    value JSONB NOT NULL DEFAULT '[]'::jsonb,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`);
  await postgres.query(`CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    email TEXT NOT NULL,
    password_hash TEXT,
    password_salt TEXT,
    session_token_hash TEXT,
    role TEXT NOT NULL DEFAULT 'user',
    is_admin BOOLEAN NOT NULL DEFAULT FALSE,
    is_slot_member BOOLEAN NOT NULL DEFAULT FALSE,
    premium_source TEXT,
    is_affiliate BOOLEAN NOT NULL DEFAULT FALSE,
    affiliate_code TEXT,
    referral_count INTEGER NOT NULL DEFAULT 0,
    data JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at BIGINT NOT NULL DEFAULT 0,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`);
  await postgres.query(
    "ALTER TABLE users ADD COLUMN IF NOT EXISTS is_admin BOOLEAN NOT NULL DEFAULT FALSE",
  );
  await postgres.query(
    "ALTER TABLE users ADD COLUMN IF NOT EXISTS is_slot_member BOOLEAN NOT NULL DEFAULT FALSE",
  );
  await postgres.query(
    "ALTER TABLE users ADD COLUMN IF NOT EXISTS premium_source TEXT",
  );
  await postgres.query(
    "ALTER TABLE users ADD COLUMN IF NOT EXISTS is_affiliate BOOLEAN NOT NULL DEFAULT FALSE",
  );
  await postgres.query(
    "ALTER TABLE users ADD COLUMN IF NOT EXISTS affiliate_code TEXT",
  );
  await postgres.query(
    "ALTER TABLE users ADD COLUMN IF NOT EXISTS referral_count INTEGER NOT NULL DEFAULT 0",
  );
  await postgres.query(`CREATE TABLE IF NOT EXISTS songs (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL DEFAULT 'Untitled track',
    url TEXT,
    owner_id TEXT,
    status TEXT NOT NULL DEFAULT 'approved',
    data JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at BIGINT NOT NULL DEFAULT 0,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`);
  await postgres.query(`CREATE TABLE IF NOT EXISTS premium_codes (
    id TEXT PRIMARY KEY,
    code TEXT NOT NULL UNIQUE,
    duration_days INTEGER NOT NULL CHECK (duration_days > 0),
    is_used BOOLEAN NOT NULL DEFAULT FALSE,
    claimed_by TEXT DEFAULT NULL,
    claimed_at BIGINT DEFAULT NULL,
    expires_at BIGINT DEFAULT NULL
  )`);
  await postgres.query(`CREATE TABLE IF NOT EXISTS creator_listens (
    id TEXT PRIMARY KEY,
    song_id TEXT NOT NULL,
    creator_id TEXT NOT NULL,
    listener_id TEXT NOT NULL,
    listened_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`);
  await postgres.query("CREATE INDEX IF NOT EXISTS creator_listens_lookup_idx ON creator_listens (creator_id, listened_at)");
  await postgres.query("CREATE INDEX IF NOT EXISTS creator_listens_dedupe_idx ON creator_listens (listener_id, song_id, listened_at)");
  await postgres.query(`CREATE TABLE IF NOT EXISTS creator_pool_periods (
    month TEXT PRIMARY KEY, budget_ore INTEGER NOT NULL CHECK (budget_ore > 0),
    published_by TEXT NOT NULL, published_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`);
  await postgres.query(`CREATE TABLE IF NOT EXISTS creator_pool_awards (
    month TEXT NOT NULL REFERENCES creator_pool_periods(month), creator_id TEXT NOT NULL,
    streams INTEGER NOT NULL, amount_ore INTEGER NOT NULL CHECK(amount_ore >= 0),
    approved_at TIMESTAMPTZ, approved_by TEXT, paid_at TIMESTAMPTZ, paid_by TEXT, payment_reference TEXT,
    PRIMARY KEY(month, creator_id)
  )`);
  await postgres.query(`CREATE TABLE IF NOT EXISTS affiliate_commissions (
    session_id TEXT PRIMARY KEY,
    payment_intent_id TEXT,
    affiliate_user_id TEXT NOT NULL,
    affiliate_code TEXT NOT NULL,
    buyer_user_id TEXT NOT NULL,
    gross_amount INTEGER NOT NULL CHECK (gross_amount > 0),
    refunded_amount INTEGER NOT NULL DEFAULT 0,
    commission_amount INTEGER NOT NULL CHECK (commission_amount >= 0),
    currency TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`);
  await postgres.query(`ALTER TABLE affiliate_commissions
    ADD COLUMN IF NOT EXISTS approved_amount INTEGER,
    ADD COLUMN IF NOT EXISTS approved_by TEXT,
    ADD COLUMN IF NOT EXISTS approved_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS paid_amount INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS paid_by TEXT,
    ADD COLUMN IF NOT EXISTS paid_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS payment_reference TEXT`);
  await postgres.query("CREATE INDEX IF NOT EXISTS affiliate_commissions_affiliate_idx ON affiliate_commissions (affiliate_user_id)");
  await postgres.query("CREATE INDEX IF NOT EXISTS affiliate_commissions_payment_idx ON affiliate_commissions (payment_intent_id)");
  await postgres.query(
    "ALTER TABLE premium_codes ADD COLUMN IF NOT EXISTS claimed_at BIGINT DEFAULT NULL",
  );
  await postgres.query(
    "ALTER TABLE premium_codes ADD COLUMN IF NOT EXISTS expires_at BIGINT DEFAULT NULL",
  );
  await postgres.query(
    "CREATE UNIQUE INDEX IF NOT EXISTS users_email_lower_idx ON users (LOWER(email))",
  );
  await postgres.query(
    "CREATE UNIQUE INDEX IF NOT EXISTS users_affiliate_code_upper_idx ON users (UPPER(affiliate_code)) WHERE affiliate_code IS NOT NULL",
  );
  await postgres.query(
    "CREATE INDEX IF NOT EXISTS songs_status_created_idx ON songs (status, created_at DESC)",
  );
  await postgres.query(
    "CREATE INDEX IF NOT EXISTS songs_status_cursor_idx ON songs (status, created_at DESC, id DESC)",
  );
  await postgres.query(
    "CREATE INDEX IF NOT EXISTS songs_owner_idx ON songs (owner_id)",
  );
}

const storageReady = DATABASE_PROVIDER === "postgres"
  ? (async () => {
      await initializePostgresSchema();
      console.log("PostgreSQL schema ready: users and songs tables initialized");
      for (const file of DATA_FILES) {
        const name = path.basename(file, ".json");
        if (file === USERS_FILE || file === SONGS_FILE) {
          const relational = await postgres.query(
            file === USERS_FILE
              ? `SELECT data || jsonb_build_object(
                   'role', role,
                   'isAdmin', is_admin,
                   'isSlotMember', is_slot_member,
                   'premiumSource', premium_source,
                   'isAffiliate', is_affiliate,
                   'affiliateCode', affiliate_code,
                   'referralCount', referral_count
                 ) AS data
                 FROM users
                 ORDER BY created_at ASC`
              : `SELECT data FROM songs ORDER BY created_at ASC`,
          );
          if (relational.rowCount) {
            databaseState.set(file, relational.rows.map((row) => row.data));
            continue;
          }
        }
        const existing = await postgres.query(
          "SELECT value FROM d50_documents WHERE name = $1",
          [name],
        );
        const seed = existing.rowCount ? existing.rows[0].value : readJson(file);
        if (file === USERS_FILE || file === SONGS_FILE) {
          await persistRelationalRows(file, seed);
          databaseState.set(file, seed);
          continue;
        }
        if (existing.rowCount) {
          databaseState.set(file, existing.rows[0].value);
          continue;
        }
        await postgres.query(
          "INSERT INTO d50_documents (name, value) VALUES ($1, $2::jsonb)",
          [name, JSON.stringify(seed)],
        );
        databaseState.set(file, seed);
      }
    })()
  : Promise.all(DATA_FILES.map(async (file) => {
      if (!fs.existsSync(file)) await atomicWrite(file, "[]\n");
    }));
async function migrateLegacyOwnership(ownerId) {
  if (!ownerId) return;
  const songs = readSongs();
  const categories = readCategories();
  let songsChanged = false;
  let categoriesChanged = false;
  songs.forEach((song) => {
    if (!song.ownerId) {
      song.ownerId = song.uploadedBy || ownerId;
      songsChanged = true;
    }
  });
  categories.forEach((category) => {
    if (!category.ownerId) {
      category.ownerId = ownerId;
      categoriesChanged = true;
    }
  });
  if (songsChanged) await writeSongs(songs);
  if (categoriesChanged) await writeCategories(categories);
}
async function migrateSongLikes() {
  const songs = readSongs();
  const users = readUsers();
  let changed = false;
  songs.forEach((song) => {
    const likedBy = new Set(Array.isArray(song.likedBy) ? song.likedBy : []);
    users.forEach((user) => {
      if ((user.likedSongIds || []).includes(song.id)) likedBy.add(user.id);
    });
    if (
      !Array.isArray(song.likedBy) ||
      song.likedBy.length !== likedBy.size ||
      song.likedBy.some((id) => !likedBy.has(id))
    ) {
      song.likedBy = [...likedBy];
      changed = true;
    }
  });
  if (changed) await writeSongs(songs);
  const usersWithLegacyLikes = users.some(
    (user) => Array.isArray(user.likedSongIds) && user.likedSongIds.length,
  );
  if (usersWithLegacyLikes) {
    users.forEach((user) => (user.likedSongIds = []));
    await writeUsers(users);
  }
}
async function migrateUserProfileFlags() {
  const users = readUsers();
  let changed = false;
  users.forEach((user) => {
    const hasPermanentAdminAccess = Boolean(
      user.isAdmin || user.role === "admin" || hasRedeemedFreeAdminCode(user),
    );
    if (hasPermanentAdminAccess && !user.isAdmin) {
      user.isAdmin = true;
      changed = true;
    }
    if (hasPermanentAdminAccess && user.role !== "admin" && user.role !== "owner") {
      user.role = "admin";
      changed = true;
    }
    if (typeof user.hasSeenUploadWarning !== "boolean") {
      user.hasSeenUploadWarning = false;
      changed = true;
    }
    if (!Number.isFinite(Number(user.adminFailedAttempts))) {
      user.adminFailedAttempts = 0;
      changed = true;
    }
    if (typeof user.isAdminBanned !== "boolean") {
      user.isAdminBanned = false;
      changed = true;
    }
    if (user.adminLockedUntil === undefined) {
      user.adminLockedUntil = null;
      changed = true;
    }
    const inferredPremiumSource = user.familyOwnerId
      ? "family"
      : user.premiumCodeId
        ? "premium_code"
        : user.paid
          ? "stripe"
          : user.premiumSource || null;
    if ((user.premiumSource || null) !== inferredPremiumSource) {
      user.premiumSource = inferredPremiumSource;
      changed = true;
    }
    const inferredSlotMember = inferredPremiumSource === "family";
    if (Boolean(user.isSlotMember) !== inferredSlotMember) {
      user.isSlotMember = inferredSlotMember;
      changed = true;
    }
  });
  if (changed) await writeUsers(users);
}
function sanitizeText(value, maximumLength) {
  return String(value || "")
    .replace(/<[^>]*>/g, " ")
    .replace(/[<>&"'`]/g, "")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maximumLength);
}
async function removeUploadedFiles(files) {
  await Promise.all(
    Object.values(files || {})
      .flat()
      .map((file) => file.path
        ? fs.promises.unlink(file.path).catch(() => {})
        : Promise.resolve()),
  );
}
async function hasValidSignature(file, kind) {
  if (file.buffer) return hasValidBufferSignature(file.buffer, file.originalname, kind);
  const handle = await fs.promises.open(file.path, "r");
  try {
    const buffer = Buffer.alloc(16);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    if (kind === "cover") {
      const png =
        bytesRead >= 8 &&
        buffer
          .subarray(0, 8)
          .equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
      const jpeg =
        bytesRead >= 3 &&
        buffer[0] === 0xff &&
        buffer[1] === 0xd8 &&
        buffer[2] === 0xff;
      return png || jpeg;
    }
    const extension = path.extname(file.originalname).toLowerCase();
    if (extension === ".wav")
      return (
        buffer.toString("ascii", 0, 4) === "RIFF" &&
        buffer.toString("ascii", 8, 12) === "WAVE"
      );
    if (extension === ".m4a")
      return bytesRead >= 12 && buffer.toString("ascii", 4, 8) === "ftyp";
    return (
      buffer.toString("ascii", 0, 3) === "ID3" ||
      (buffer[0] === 0xff && (buffer[1] & 0xe0) === 0xe0)
    );
  } finally {
    await handle.close();
  }
}

function hasValidBufferSignature(buffer, originalName, kind) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 3) return false;
  if (kind === "cover") {
    const png = buffer.length >= 8 && buffer.subarray(0, 8)
      .equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    const jpeg = buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
    return png || jpeg;
  }
  const extension = path.extname(originalName).toLowerCase();
  if (extension === ".wav")
    return buffer.toString("ascii", 0, 4) === "RIFF" &&
      buffer.toString("ascii", 8, 12) === "WAVE";
  if (extension === ".m4a")
    return buffer.length >= 12 && buffer.toString("ascii", 4, 8) === "ftyp";
  return buffer.toString("ascii", 0, 3) === "ID3" ||
    (buffer[0] === 0xff && (buffer[1] & 0xe0) === 0xe0);
}

function hashPassword(password, salt = crypto.randomBytes(16).toString("hex")) {
  return { salt, hash: crypto.scryptSync(password, salt, 64).toString("hex") };
}
function passwordMatches(password, user) {
  if (!user.passwordSalt || !user.passwordHash) return false;
  const candidate = Buffer.from(
    hashPassword(password, user.passwordSalt).hash,
    "hex",
  );
  const stored = Buffer.from(user.passwordHash, "hex");
  return (
    candidate.length === stored.length &&
    crypto.timingSafeEqual(candidate, stored)
  );
}
function cookie(request, name) {
  const item = String(request.headers.cookie || "")
    .split(";")
    .map((x) => x.trim())
    .find((x) => x.startsWith(`${name}=`));
  return item ? decodeURIComponent(item.slice(name.length + 1)) : null;
}
function sessionToken(request) {
  const authorization = String(request.headers.authorization || "");
  if (authorization.startsWith("Bearer ")) return authorization.slice(7);
  return cookie(request, "d50_session");
}
function tokenHash(token) {
  return crypto.createHash("sha256").update(String(token)).digest("hex");
}
function sessionCookie(token, maxAge = SESSION_MAX_AGE_SECONDS) {
  const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
  return `d50_session=${encodeURIComponent(token)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAge}${secure}`;
}
function startUserSession(user) {
  const token = crypto.randomBytes(32).toString("hex");
  user.sessionTokenHash = tokenHash(token);
  user.sessionExpiresAt = Date.now() + SESSION_MAX_AGE_MS;
  return token;
}
function hasRedeemedFreeAdminCode(user) {
  if (!user?.freeAdminCodeId) return false;
  return readCodes().some(
    (entry) =>
      entry.id === user.freeAdminCodeId &&
      entry.status === "redeemed" &&
      entry.redeemedByUserId === user.id,
  );
}
function premiumExpiryFor(user, now = Date.now()) {
  const stored = Number(user?.premiumExpiresAt);
  if (Number.isFinite(stored) && stored > 0) return stored;
  if (!user?.paid) return 0;
  const paidAt = Number(user.paidAt);
  return (Number.isFinite(paidAt) && paidAt > 0 ? paidAt : now) + PREMIUM_PERIOD_MS;
}
function normalizePremiumExpiration(user, now = Date.now()) {
  if (!user?.paid) return false;
  let changed = false;
  let expiresAt = Number(user.premiumExpiresAt);
  if (!Number.isFinite(expiresAt) || expiresAt <= 0) {
    expiresAt = premiumExpiryFor(user, now);
    user.premiumExpiresAt = expiresAt;
    changed = true;
  }
  if (expiresAt <= now) {
    user.paid = false;
    user.paidAt = null;
    user.premiumExpiresAt = null;
    user.premiumExpiredAt = now;
    user.autoRenew = false;
    changed = true;
  }
  return changed;
}
function accessFor(user) {
  const now = Date.now();
  const trialEndsAt = user.createdAt + TRIAL_DAYS * 86400000;
  const trialActive = false;
  const premiumExpiresAt = premiumExpiryFor(user, now);
  const paid = Boolean(user.paid && premiumExpiresAt > now);
  const permanentAdmin = Boolean(
    user.isAdmin || user.role === "admin" || hasRedeemedFreeAdminCode(user),
  );
  const adminMode = user.isAdminBanned
    ? null
    : user.adminMode === "master" || user.adminMode === true
      ? "master"
      : permanentAdmin
        ? "free"
        : null;
  return {
    paid,
    trialActive,
    premium: Boolean(paid || adminMode),
    canManage: Boolean(!user.banned && (paid || adminMode === "master")),
    canCreateCategories: Boolean(paid || adminMode === "master"),
    adminMode,
    premiumExpiresAt: paid ? premiumExpiresAt : null,
    premiumDaysRemaining: paid
      ? Math.max(0, Math.ceil((premiumExpiresAt - now) / 86400000))
      : 0,
    autoRenew: false,
    trialEndsAt,
    daysLeft: 0,
    listenCount: Number(user.listenCount || 0),
    freeListenLimit: FREE_LISTEN_LIMIT,
  };
}
function uploadCapacityFor(user, songs = readSongs()) {
  const ownedSongs = songs.filter(
    (song) => song.ownerId === user.id || song.uploadedBy === user.id,
  );
  const approvedCount = ownedSongs.filter(
    (song) => !song.status || song.status === "approved",
  ).length;
  const pendingCount = ownedSongs.filter(
    (song) => song.status === "pending" || song.status === "pending_review",
  ).length;
  return {
    freeApprovedUploadCount: approvedCount,
    freePendingUploadCount: pendingCount,
    freeApprovedUploadLimit: FREE_APPROVED_UPLOAD_LIMIT,
    freePendingUploadLimit: FREE_PENDING_UPLOAD_LIMIT,
  };
}
function reservationCount(map, userId) {
  return Number(map.get(userId) || 0);
}
function reserveCapacity(map, userId) {
  map.set(userId, reservationCount(map, userId) + 1);
  return () => {
    const remaining = reservationCount(map, userId) - 1;
    if (remaining > 0) map.set(userId, remaining);
    else map.delete(userId);
  };
}
function canPurchaseExtraSlots(user) {
  if (isMasterAdmin(user)) return true;
  const access = accessFor(user);
  return Boolean(
    access.paid &&
      !user.isSlotMember &&
      user.premiumSource === "stripe",
  );
}
function creatorProfile(account) {
  if (!account) return null;
  return {
    id: account.id,
    name: account.creatorProfile?.name || "D50 Artist",
    bio: account.creatorProfile?.bio || "",
    imageUrl: account.creatorProfile?.imageUrl || null,
    verified: account.artistVerification?.verified === true && !account.banned,
  };
}
function publicUser(user) {
  const application = user.affiliateApplication || {};
  return {
    id: user.id,
    email: user.email,
    emailVerified: Boolean(user.emailVerifiedAt),
    role: user.role,
    isAdmin: Boolean(user.isAdmin || user.role === "admin"),
    isSlotMember: Boolean(user.isSlotMember),
    premiumSource: user.premiumSource || null,
    canPurchaseExtraSlots: canPurchaseExtraSlots(user),
    banned: Boolean(user.banned),
    hasSeenUploadWarning: Boolean(user.hasSeenUploadWarning),
    adminFailedAttempts: Number(user.adminFailedAttempts || 0),
    adminLockedUntil: Number(user.adminLockedUntil || 0) || null,
    isAdminBanned: Boolean(user.isAdminBanned),
    isAffiliate: Boolean(user.isAffiliate),
    creatorProfile: creatorProfile(user),
    followedCreatorIds: followedArtists(user),
    recentHistoryEnabled: user.recentHistoryEnabled === true,
    affiliateCode: user.affiliateCode || null,
    referralCount: Number(user.referralCount || 0),
    affiliateApplication: {
      hasApplied: Boolean(application.hasApplied),
      status: ["pending", "approved", "rejected", "revoked"].includes(application.status)
        ? application.status
        : "pending",
      channelName: application.channelName || "",
      channelType: application.channelType || "",
      requestedCode: application.requestedCode || "",
      reason: application.reason || "",
    },
    createdAt: user.createdAt,
    likedSongIds: user.likedSongIds || [],
    adminFeatures: Number(user.adminFeatures || 0),
    adminSilverFeatures: Number(user.adminSilverFeatures || 0),
    warnings: (user.warnings || []).map((warning) => ({
      id: warning.id,
      message: warning.message,
      contentTitle: warning.contentTitle,
      createdAt: warning.createdAt,
    })),
    ...uploadCapacityFor(user),
    ...accessFor(user),
  };
}
function publicCategory(category, user = null) {
  const likedBy = Array.isArray(category.likedBy) ? category.likedBy : [];
  const countedLikes = new Set(
    likedBy.filter((userId) => userId !== category.ownerId),
  );
  const { likedBy: _privateLikes, ...safeCategory } = category;
  const ownerIsBanned = readUsers().some(
    (account) => account.id === category.ownerId && account.banned,
  );
  const hideOwnerName =
    ownerIsBanned &&
    user?.id !== category.ownerId &&
    !(user && isMasterAdmin(user));
  const ownerEmail =
    user && isMasterAdmin(user)
      ? readUsers().find((account) => account.id === category.ownerId)?.email || null
      : null;
  return {
    ...safeCategory,
    name: hideOwnerName ? "Hidden Category" : safeCategory.name,
    ...(ownerEmail ? { ownerEmail } : {}),
    hasGold:
      Boolean(category.hasGold || Number(category.goldBoostUntil) > Date.now()) &&
      (!category.goldBoostUntil || Number(category.goldBoostUntil) > Date.now()),
    hasSilver:
      Boolean(category.hasSilver || Number(category.silverBoostUntil) > Date.now()) &&
      (!category.silverBoostUntil ||
        Number(category.silverBoostUntil) > Date.now()),
    goldBoosted:
      Boolean(category.hasGold || Number(category.goldBoostUntil) > Date.now()) &&
      (!category.goldBoostUntil || Number(category.goldBoostUntil) > Date.now()),
    silverBoosted:
      Boolean(category.hasSilver || Number(category.silverBoostUntil) > Date.now()) &&
      (!category.silverBoostUntil ||
        Number(category.silverBoostUntil) > Date.now()),
    likedCount: countedLikes.size,
    liked: Boolean(user && likedBy.includes(user.id)),
    selfLikeExcluded: Boolean(user && category.ownerId === user.id),
  };
}
function categoryVisibleTo(category, user = null, users = readUsers()) {
  if (user && (user.id === category.ownerId || isMasterAdmin(user))) return true;
  return !users.some(
    (account) => account.id === category.ownerId && account.banned,
  );
}
function publicSong(song, user = null, accounts = readUsers()) {
  const likedBy = Array.isArray(song.likedBy) ? song.likedBy : [];
  const countedLikes = new Set(
    likedBy.filter((userId) => userId !== song.ownerId),
  );
  const { likedBy: _privateLikes, uploaderName: _oldName, ownerEmail: _oldEmail, originalName: _original, rightsConfirmedAt: _rights, ...safeSong } = song;
  const contentOwnerId = song.ownerId || song.uploadedBy;
  const owner = accounts instanceof Map ? accounts.get(contentOwnerId) : accounts.find(account => account.id === contentOwnerId);
  const profile = creatorProfile(owner);
  const ownerEmail = user && isMasterAdmin(user) ? owner?.email || null : null;
  return {
    ...safeSong,
    uploaderName: profile?.name || "D50 Artist",
    artistVerified: profile?.verified === true,
    aiGenerated: song.aiGenerated === true,
    aiTool: song.aiGenerated === true ? song.aiTool || "" : "",
    genre: musicGenre(song.genre),
    ...(ownerEmail ? { ownerEmail } : {}),
    hasGold:
      Boolean(song.hasGold || Number(song.goldBoostUntil) > Date.now()) &&
      (!song.goldBoostUntil || Number(song.goldBoostUntil) > Date.now()),
    hasSilver:
      Boolean(song.hasSilver || Number(song.silverBoostUntil) > Date.now()) &&
      (!song.silverBoostUntil || Number(song.silverBoostUntil) > Date.now()),
    goldBoosted:
      Boolean(song.hasGold || Number(song.goldBoostUntil) > Date.now()) &&
      (!song.goldBoostUntil || Number(song.goldBoostUntil) > Date.now()),
    silverBoosted:
      Boolean(song.hasSilver || Number(song.silverBoostUntil) > Date.now()) &&
      (!song.silverBoostUntil || Number(song.silverBoostUntil) > Date.now()),
    likedCount: countedLikes.size,
    liked: Boolean(user && likedBy.includes(user.id)),
    selfLikeExcluded: Boolean(user && song.ownerId === user.id),
  };
}
async function auth(request, response, next) {
  const token = sessionToken(request);
  const digest = token ? tokenHash(token) : "";
  const users = readUsers();
  const user = users.find(
    (item) => item.sessionTokenHash && item.sessionTokenHash === digest,
  );
  if (!user) return response.status(401).json({ error: "Please log in." });
  const expiresAt = Number(user.sessionExpiresAt || 0);
  if (expiresAt > 0 && expiresAt <= Date.now()) {
    user.sessionTokenHash = null;
    user.sessionExpiresAt = null;
    await writeUsers(users);
    response.setHeader("Set-Cookie", sessionCookie("", 0));
    return response.status(401).json({ error: "Your session has expired. Please log in again." });
  }
  let changed = normalizePremiumExpiration(user);
  // Migrate sessions created before the 30-day expiry field was introduced.
  if (!expiresAt) {
    user.sessionExpiresAt = Date.now() + SESSION_MAX_AGE_MS;
    changed = true;
  }
  if (changed) await writeUsers(users);
  // A legacy localStorage bearer token is promoted to the safer HTTP-only cookie.
  response.setHeader("Set-Cookie", sessionCookie(token));
  request.user = user;
  next();
}
function optionalAuth(request, _response, next) {
  const token = sessionToken(request);
  const digest = token ? tokenHash(token) : "";
  request.user =
    readUsers().find(
      (item) =>
        item.sessionTokenHash &&
        item.sessionTokenHash === digest &&
        (!Number(item.sessionExpiresAt || 0) ||
          Number(item.sessionExpiresAt) > Date.now()),
    ) || null;
  next();
}
function owns(record, user) {
  return record?.ownerId === user.id;
}
function isMasterAdmin(user) {
  return accessFor(user).adminMode === "master";
}
function categoriesUserCanManage(user, categories = readCategories()) {
  return isMasterAdmin(user)
    ? categories
    : categories.filter((category) => owns(category, user));
}
function categorySongCount(categoryId, songs = readSongs()) {
  return songs.filter((song) => (song.categoryIds || []).includes(categoryId))
    .length;
}
function validateCategoryAssignment(
  categoryIds,
  user,
  songs,
  currentSong = null,
) {
  const uniqueIds = [...new Set(categoryIds.map(String))];
  const categories = readCategories();
  const manageableIds = new Set(
    categoriesUserCanManage(user, categories).map((category) => category.id),
  );
  const forbidden = uniqueIds.find((id) => !manageableIds.has(id));
  if (forbidden) {
    const exists = categories.some((category) => category.id === forbidden);
    return {
      error: exists
        ? "You can only add songs to categories that you created."
        : "One of the selected categories no longer exists.",
      code: exists ? "CATEGORY_NOT_OWNED" : "CATEGORY_NOT_FOUND",
      status: exists ? 403 : 400,
    };
  }
  const currentIds = new Set(currentSong?.categoryIds || []);
  const fullId = uniqueIds.find(
    (id) =>
      !currentIds.has(id) &&
      categorySongCount(id, songs) >= CATEGORY_SONG_LIMIT,
  );
  if (fullId) {
    return {
      error:
        "This category is full. A category can contain a maximum of 50 songs.",
      code: "CATEGORY_FULL",
      status: 409,
    };
  }
  return { categoryIds: uniqueIds };
}
function premium(request, response, next) {
  if (!accessFor(request.user).premium)
    return response
      .status(403)
      .json({ code: "PREMIUM_REQUIRED", error: "Premium is required." });
  next();
}
function manage(request, response, next) {
  if (!accessFor(request.user).canManage)
    return response.status(403).json({
      code: "MANAGEMENT_REQUIRED",
      error: "Upload and management access is required.",
    });
  next();
}
function categoryCreator(request, response, next) {
  if (!accessFor(request.user).canCreateCategories)
    return response.status(403).json({
      code: "PREMIUM_REQUIRED",
      error: "Premium is required to create custom categories.",
    });
  next();
}
function masterOnly(request, response, next) {
  if (accessFor(request.user).adminMode !== "master")
    return response.status(403).json({
      code: "MASTER_ADMIN_REQUIRED",
      error: "Master Admin access is required.",
    });
  next();
}
function paidOnly(request, response, next) {
  if (!request.user.paid)
    return response.status(403).json({
      code: "PAID_REQUIRED",
      error: "A paid Premium account is required for this action.",
    });
  next();
}
function reporterOnly(request, response, next) {
  if (accessFor(request.user).adminMode === "master")
    return response.status(403).json({
      code: "MASTER_ADMIN_CANNOT_REPORT",
      error: "Master Admin reviews reports and cannot submit them.",
    });
  return paidOnly(request, response, next);
}

const diskStorage = multer.diskStorage({
  destination: (_request, file, done) =>
    done(
      null,
      file.fieldname === "cover"
        ? COVERS_DIR
        : file.fieldname === "categoryCover"
          ? CATEGORY_COVERS_DIR
          : MUSIC_DIR,
    ),
  filename: (_request, file, done) =>
    done(
      null,
      `${Date.now()}-${crypto.randomUUID()}${path.extname(file.originalname).toLowerCase()}`,
    ),
});
// Production uploads stay in memory only long enough to send them to R2.
// Local disk storage remains available for development when R2 is not configured.
const storage = {
  _handleFile(request, file, done) {
    if (R2_CONFIGURED) {
      const chunks = [];
      let size = 0;
      file.stream.on("data", (chunk) => {
        chunks.push(chunk);
        size += chunk.length;
      });
      file.stream.on("error", done);
      file.stream.on("end", () => done(null, { buffer: Buffer.concat(chunks), size }));
      return;
    }
    diskStorage._handleFile(request, file, done);
  },
  _removeFile(request, file, done) {
    if (file.buffer && !file.path) return done(null);
    diskStorage._removeFile(request, file, done);
  },
};
const upload = multer({
  storage,
  limits: { fileSize: AUDIO_LIMIT, files: 2, fields: 20, parts: 22 },
  fileFilter: (_request, file, done) => {
    const extension = path.extname(file.originalname).toLowerCase();
    const valid =
      file.fieldname === "song"
        ? allowedAudioExtensions.has(extension)
        : file.fieldname === "cover" || file.fieldname === "categoryCover"
          ? allowedCoverExtensions.has(extension)
          : false;
    done(
      valid
        ? null
        : new Error(
            file.fieldname === "cover" || file.fieldname === "categoryCover"
              ? "Cover images must be JPG or PNG files."
              : "Only MP3, WAV, and M4A audio files are allowed.",
          ),
      valid,
    );
  },
});
const r2AudioUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: AUDIO_LIMIT, files: 1, fields: 5, parts: 6 },
  fileFilter: (_request, file, done) => {
    const extension = path.extname(file.originalname).toLowerCase();
    const validMimeTypes = new Set(["audio/mpeg", "audio/mp3", "audio/x-mpeg"]);
    const valid = extension === ".mp3" && validMimeTypes.has(file.mimetype);
    done(valid ? null : new Error("Only MP3 audio files are allowed."), valid);
  },
});

function isValidMp3Buffer(buffer) {
  return (
    Buffer.isBuffer(buffer) &&
    buffer.length >= 3 &&
    (buffer.toString("ascii", 0, 3) === "ID3" ||
      (buffer[0] === 0xff && (buffer[1] & 0xe0) === 0xe0))
  );
}

function r2PublicUrl(key) {
  return `${R2_DEV_URL}/${key.split("/").map(encodeURIComponent).join("/")}`;
}

async function uploadBufferToR2(file, folder, ownerId) {
  if (!R2_CONFIGURED || !file?.buffer)
    throw new Error("R2 object storage is not configured.");
  const extension = path.extname(file.originalname).toLowerCase();
  const key = `${folder}/${Date.now()}-${ownerId}-${crypto.randomUUID()}${extension}`;
  await r2.send(
    new PutObjectCommand({
      Bucket: R2_BUCKET_NAME,
      Key: key,
      Body: file.buffer,
      ContentType: file.mimetype || "application/octet-stream",
      ContentLength: file.size,
      CacheControl: "public, max-age=31536000, immutable",
    }),
  );
  return { key, url: r2PublicUrl(key), bytes: file.size };
}

async function deleteR2Object(key) {
  if (!R2_CONFIGURED || !key) return;
  await r2.send(
    new DeleteObjectCommand({ Bucket: R2_BUCKET_NAME, Key: String(key) }),
  );
}

function productionR2Unavailable(response) {
  if (process.env.NODE_ENV !== "production" || R2_CONFIGURED) return false;
  response.status(503).json({
    code: "R2_NOT_CONFIGURED",
    error: r2ConfigError(),
  });
  return true;
}

function promotionReferenceFromDiscount(discount) {
  return (
    discount?.promotion_code ||
    discount?.discount?.promotion_code ||
    discount?.discount?.source?.promotion_code ||
    null
  );
}

async function appliedPromotionCodesForSession(session) {
  let hydrated = session;
  try {
    hydrated = await stripe.checkout.sessions.retrieve(session.id, {
      expand: ["discounts.discount.promotion_code"],
    });
  } catch (error) {
    console.error(
      `Stripe discount expansion failed for ${session.id}: ${error.message}`,
    );
  }
  const discounts = [
    ...(Array.isArray(hydrated.discounts) ? hydrated.discounts : []),
    ...(Array.isArray(hydrated.total_details?.breakdown?.discounts)
      ? hydrated.total_details.breakdown.discounts
      : []),
  ];
  const promotionCodes = [];
  for (const discount of discounts) {
    const reference = promotionReferenceFromDiscount(discount);
    if (!reference) continue;
    if (typeof reference === "object") {
      promotionCodes.push(reference);
      continue;
    }
    try {
      promotionCodes.push(await stripe.promotionCodes.retrieve(reference));
    } catch (error) {
      console.error(
        `Stripe Promotion Code ${reference} could not be retrieved: ${error.message}`,
      );
    }
  }
  return promotionCodes;
}

function promotionCouponId(promotionCode) {
  const coupon = promotionCode?.promotion?.coupon || promotionCode?.coupon;
  return typeof coupon === "string" ? coupon : coupon?.id || "";
}

function affiliateCommissionAmount(grossAmount, refundedAmount = 0) {
  return Math.floor(Math.max(0, grossAmount - refundedAmount) * AFFILIATE_COMMISSION_RATE / 100);
}

async function saveAffiliateCommission(session, affiliate, buyerUserId) {
  const amount = session.amount_total;
  if (session.currency !== "dkk" || !Number.isSafeInteger(amount) || amount !== 2880)
    throw new Error(`Unexpected affiliate charge for ${session.id}; commission was not recorded.`);
  const paymentIntentId = typeof session.payment_intent === "string"
    ? session.payment_intent : session.payment_intent?.id;
  if (!paymentIntentId)
    throw new Error(`Missing payment intent for affiliate checkout ${session.id}.`);
  const entry = {
    sessionId: session.id,
    paymentIntentId,
    affiliateUserId: affiliate.id,
    affiliateCode: affiliate.affiliateCode,
    buyerUserId,
    grossAmount: amount,
    refundedAmount: 0,
    commissionAmount: affiliateCommissionAmount(amount),
    currency: "dkk",
    createdAt: Date.now(),
  };
  if (DATABASE_PROVIDER === "postgres") {
    await postgres.query(
      `INSERT INTO affiliate_commissions
       (session_id, payment_intent_id, affiliate_user_id, affiliate_code,
        buyer_user_id, gross_amount, commission_amount, currency)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT (session_id) DO NOTHING`,
      [entry.sessionId, entry.paymentIntentId, entry.affiliateUserId,
        entry.affiliateCode, entry.buyerUserId, entry.grossAmount,
        entry.commissionAmount, entry.currency],
    );
  } else {
    const entries = readLocalAffiliateCommissions();
    if (!entries.some((item) => item.sessionId === entry.sessionId)) {
      entries.push(entry);
      await writeLocalAffiliateCommissions(entries);
    }
  }
}

async function affiliateCommissionSummary(affiliateUserId, includeEntries = false) {
  let entries;
  if (DATABASE_PROVIDER === "postgres") {
    const result = await postgres.query(
      `SELECT gross_amount AS "grossAmount", refunded_amount AS "refundedAmount",
              commission_amount AS "commissionAmount", session_id AS "sessionId",
              approved_amount AS "approvedAmount", paid_amount AS "paidAmount",
              payment_reference AS "paymentReference", created_at AS "createdAt"
       FROM affiliate_commissions WHERE affiliate_user_id = $1 ORDER BY created_at DESC`,
      [affiliateUserId],
    );
    entries = result.rows;
  } else {
    entries = readLocalAffiliateCommissions()
      .filter((entry) => entry.affiliateUserId === affiliateUserId);
  }
  return {
    currency: "DKK",
    ratePercent: AFFILIATE_COMMISSION_RATE,
    paidPurchases: entries.filter((entry) => Number(entry.refundedAmount) < Number(entry.grossAmount)).length,
    estimatedUnpaidOre: entries.reduce((sum, entry) => sum + Math.max(0, entry.commissionAmount - (entry.paidAmount || 0)), 0),
    paidOre: entries.reduce((sum, entry) => sum + (entry.paidAmount || 0), 0),
    adjustmentOre: entries.reduce((sum, entry) => sum + Math.max(0, (entry.paidAmount || 0) - entry.commissionAmount), 0),
    ...(includeEntries ? { entries, manualReview: Boolean(postgres) } : {}),
  };
}

async function adjustAffiliateCommissionForRefund(charge) {
  const paymentIntentId = typeof charge.payment_intent === "string"
    ? charge.payment_intent : charge.payment_intent?.id;
  if (!paymentIntentId || !Number.isSafeInteger(charge.amount_refunded)) return;
  if (DATABASE_PROVIDER === "postgres") {
    const result = await postgres.query(
      `UPDATE affiliate_commissions
       SET refunded_amount = LEAST(gross_amount, GREATEST(refunded_amount, $2)),
           commission_amount = FLOOR(
             (gross_amount - LEAST(gross_amount, GREATEST(refunded_amount, $2))) * $3 / 100.0
           )::integer
       WHERE payment_intent_id = $1 AND refunded_amount < $2
       RETURNING affiliate_user_id AS "affiliateUserId", gross_amount AS "grossAmount",
                 refunded_amount AS "refundedAmount"`,
      [paymentIntentId, charge.amount_refunded, AFFILIATE_COMMISSION_RATE],
    );
    for (const entry of result.rows) {
      if (Number(entry.refundedAmount) === Number(entry.grossAmount)) {
        const users = readUsers();
        const affiliate = users.find((user) => user.id === entry.affiliateUserId);
        if (affiliate) {
          affiliate.referralCount = Math.max(0, Number(affiliate.referralCount || 0) - 1);
          await writeUsers(users);
        }
      }
    }
    return;
  }
  const entries = readLocalAffiliateCommissions();
  let changed = false;
  const users = readUsers();
  for (const entry of entries) {
    if (entry.paymentIntentId !== paymentIntentId ||
        Number(entry.refundedAmount) >= charge.amount_refunded) continue;
    const previouslyFull = Number(entry.refundedAmount) >= Number(entry.grossAmount);
    entry.refundedAmount = Math.min(entry.grossAmount, charge.amount_refunded);
    entry.commissionAmount = affiliateCommissionAmount(entry.grossAmount, entry.refundedAmount);
    if (!previouslyFull && entry.refundedAmount === entry.grossAmount) {
      const affiliate = users.find((user) => user.id === entry.affiliateUserId);
      if (affiliate) affiliate.referralCount = Math.max(0, Number(affiliate.referralCount || 0) - 1);
    }
    changed = true;
  }
  if (changed) {
    await writeLocalAffiliateCommissions(entries);
    await writeUsers(users);
  }
}

async function recordAffiliateReferral(session, users, purchaserUserId) {
  // The server records the approved creator in Stripe Checkout metadata.
  const directAffiliateId = session.metadata?.d50_affiliate_user_id;
  const directPromotionId = session.metadata?.d50_affiliate_promo_id;
  if (session.metadata?.d50_purchase === "personal_premium" &&
      (directAffiliateId || directPromotionId)) {
    const affiliate = users.find((candidate) => candidate.isAffiliate &&
      (directAffiliateId ? candidate.id === directAffiliateId :
        candidate.stripePromotionCodeId === directPromotionId));
    if (!affiliate || affiliate.id === purchaserUserId) return false;
    const processed = Array.isArray(affiliate.affiliateReferralSessionIds)
      ? affiliate.affiliateReferralSessionIds : [];
    if (processed.includes(session.id)) return false;
    await saveAffiliateCommission(session, affiliate, purchaserUserId);
    affiliate.referralCount = Number(affiliate.referralCount || 0) + 1;
    affiliate.affiliateReferralSessionIds = [...processed, session.id];
    return true;
  }
  const promotionCodes = await appliedPromotionCodesForSession(session);
  for (const promotionCode of promotionCodes) {
    if (
      STRIPE_AFFILIATE_COUPON_ID &&
      promotionCouponId(promotionCode) !== STRIPE_AFFILIATE_COUPON_ID
    )
      continue;
    const code = String(promotionCode.code || "").trim().toUpperCase();
    const affiliate = users.find(
      (candidate) =>
        candidate.isAffiliate &&
        ((candidate.stripePromotionCodeId &&
          candidate.stripePromotionCodeId === promotionCode.id) ||
          (candidate.affiliateCode &&
            String(candidate.affiliateCode).toUpperCase() === code)),
    );
    if (!affiliate) continue;
    if (affiliate.id === purchaserUserId) return false;
    const processed = Array.isArray(affiliate.affiliateReferralSessionIds)
      ? affiliate.affiliateReferralSessionIds
      : [];
    if (processed.includes(session.id)) return false;
    await saveAffiliateCommission(session, affiliate, purchaserUserId);
    affiliate.referralCount = Number(affiliate.referralCount || 0) + 1;
    affiliate.affiliateReferralSessionIds = [...processed, session.id];
    return true;
  }
  return false;
}

app.post(
  "/webhook",
  express.raw({ type: "application/json", limit: "1mb" }),
  async (request, response) => {
    if (!stripe || !STRIPE_WEBHOOK_SECRET) {
      return response.status(503).send("Stripe webhook is not configured.");
    }

    let event;
    try {
      event = stripe.webhooks.constructEvent(
        request.body,
        request.headers["stripe-signature"],
        STRIPE_WEBHOOK_SECRET,
      );
    } catch (error) {
      console.error("Stripe webhook signature verification failed:", error.message);
      return response.status(400).send("Invalid Stripe webhook signature.");
    }

    if (event.type === "charge.refunded") {
      await adjustAffiliateCommissionForRefund(event.data.object);
      return response.status(200).json({ received: true });
    }

    if (event.type === "checkout.session.completed" ||
        event.type === "checkout.session.async_payment_succeeded") {
      const session = event.data.object;
      const sessionPaymentLinkId =
        typeof session.payment_link === "string"
          ? session.payment_link
          : session.payment_link?.id || "";

      const isPersonalPayment = Boolean(
        (STRIPE_PAYMENT_LINK_ID && sessionPaymentLinkId === STRIPE_PAYMENT_LINK_ID) ||
        (session.metadata?.d50_purchase === "personal_premium" &&
          session.metadata?.d50_checkout === "affiliate"),
      );
      const isExtraSlotPayment = Boolean(
        STRIPE_DUO_LINK_ID && sessionPaymentLinkId === STRIPE_DUO_LINK_ID,
      );
      if (!isPersonalPayment && !isExtraSlotPayment) {
        return response.status(200).json({ received: true });
      }

      const customerEmail = String(
        session.customer_details?.email || session.customer_email || "",
      )
        .trim()
        .toLowerCase();

      const referencedUserId = String(
        session.client_reference_id || session.metadata?.userId || "",
      ).trim();

      if (session.payment_status !== "paid") {
        return response.status(200).json({ received: true });
      }

      const users = readUsers();
      const user =
        users.find((item) => referencedUserId && item.id === referencedUserId) ||
        users.find(
          (item) =>
            customerEmail &&
            String(item.email || "").toLowerCase() === customerEmail,
        );
      if (!user) {
        console.error(
          `Stripe payment received for unknown user: ${referencedUserId || customerEmail || "missing reference"}`,
        );
        return response.status(200).json({ received: true });
      }

      if (isExtraSlotPayment) {
        if (!canPurchaseExtraSlots(user)) {
          console.error(`Rejected extra-slot payment for ineligible user ${user.id}.`);
          return response.status(200).json({ received: true });
        }
        const processedSlotSessions = Array.isArray(
          user.stripeDuoCheckoutSessionIds,
        )
          ? user.stripeDuoCheckoutSessionIds
          : [];
        let usersChanged = false;
        if (!processedSlotSessions.includes(session.id)) {
          const code = await createUniquePaidFamilyToken(users);
          user.familyInvitationTokens = [
            ...familyTokensFor(user),
            {
              id: crypto.randomUUID(),
              code,
              status: "active",
              createdAt: Date.now(),
              purchasedAt: Date.now(),
              stripeCheckoutSessionId: session.id,
            },
          ];
          user.stripeDuoCheckoutSessionIds = [
            ...processedSlotSessions,
            session.id,
          ];
          usersChanged = true;
        }
        if (usersChanged) await writeUsers(users);
        return response.status(200).json({ received: true });
      }

      const processedSessions = Array.isArray(user.stripeCheckoutSessionIds)
        ? user.stripeCheckoutSessionIds
        : [];
      let usersChanged = false;
      if (!processedSessions.includes(session.id)) {
        const paidAt = Date.now();
        user.paid = true;
        user.paidAt = paidAt;
        user.premiumExpiresAt = paidAt + PREMIUM_PERIOD_MS;
        user.premiumSource = "stripe";
        user.isSlotMember = false;
        user.baseSubscriptionOwner = true;
        user.familyOwnerId = null;
        user.familyInvitationTokenId = null;
        user.autoRenew = false;
        user.subscriptionCancelledAt = null;
        user.subscriptionAccessEndsAt = null;
        user.stripeCheckoutSessionIds = [...processedSessions, session.id];
        // Count the affiliate only after a paid personal-plan checkout has
        // successfully granted this buyer the complete 30-day Premium period.
        await recordAffiliateReferral(session, users, user.id);
        usersChanged = true;
      }
      if (usersChanged) await writeUsers(users);
    }

    response.status(200).json({ received: true });
  },
);

app.use(express.json({ limit: "32kb", strict: true }));
app.use((request, response, next) => {
  response.setHeader("X-Content-Type-Options", "nosniff");
  response.setHeader("X-Frame-Options", "DENY");
  response.setHeader("Referrer-Policy", "no-referrer");
  response.setHeader(
    "Content-Security-Policy",
    "default-src 'self'; script-src 'self' https://js.stripe.com; style-src 'self' 'unsafe-inline'; img-src 'self' data: https://*.stripe.com https://*.r2.dev https://res.cloudinary.com; media-src 'self' https://*.r2.dev https://res.cloudinary.com; connect-src 'self' https://api.stripe.com; frame-src https://js.stripe.com https://hooks.stripe.com; object-src 'none'; base-uri 'self'; frame-ancestors 'none'",
  );
  if (
    request.path === "/" ||
    request.path.startsWith("/api/") ||
    /\.(?:html|css|js)$/.test(request.path)
  ) {
    response.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
    response.setHeader("Pragma", "no-cache");
    response.setHeader("Expires", "0");
  }
  next();
});
app.use(express.static(path.join(ROOT, "public")));
app.get("/api/legal/contact", (_request, response) => {
  const email = String(process.env.D50_DSA_CONTACT_EMAIL || "").trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
    return response.status(503).json({ error: "D50_DSA_CONTACT_EMAIL is not configured in Render." });
  response.json({ email });
});
app.get("/music/:filename", (request, response) => {
  const filename = path.basename(request.params.filename);
  if (filename !== request.params.filename)
    return response.status(400).json({ error: "Invalid filename." });
  const song = readSongs().find((item) => item.filename === filename);
  if (!song) return response.status(404).json({ error: "Song not found." });
  const file = path.join(MUSIC_DIR, filename);
  if (!fs.existsSync(file))
    return response.status(404).json({ error: "Audio file not found." });
  const size = fs.statSync(file).size;
  const type =
    path.extname(filename) === ".wav"
      ? "audio/wav"
      : path.extname(filename) === ".m4a"
        ? "audio/mp4"
        : "audio/mpeg";
  response.setHeader("Accept-Ranges", "bytes");
  response.setHeader("Content-Type", type);
  response.setHeader("X-Content-Type-Options", "nosniff");
  response.setHeader("Cache-Control", "private, max-age=3600");
  const requestedRange = request.headers.range;
  if (!requestedRange) {
    response.setHeader("Content-Length", size);
    return fs.createReadStream(file).pipe(response);
  }
  const match = /^bytes=(\d*)-(\d*)$/.exec(requestedRange);
  if (!match) {
    response.setHeader("Content-Range", `bytes */${size}`);
    return response.status(416).end();
  }
  let start;
  let end;
  if (!match[1] && match[2]) {
    const suffixLength = Number(match[2]);
    start = Math.max(0, size - suffixLength);
    end = size - 1;
  } else {
    start = Number(match[1]);
    end = match[2] ? Number(match[2]) : size - 1;
  }
  if (
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    start < 0 ||
    end < start ||
    start >= size
  ) {
    response.setHeader("Content-Range", `bytes */${size}`);
    return response.status(416).end();
  }
  end = Math.min(end, size - 1);
  response.status(206);
  response.setHeader("Content-Range", `bytes ${start}-${end}/${size}`);
  response.setHeader("Content-Length", end - start + 1);
  return fs.createReadStream(file, { start, end }).pipe(response);
});

app.post(
  "/api/r2/audio",
  auth,
  r2AudioUpload.single("song"),
  async (request, response) => {
    if (!R2_CONFIGURED) {
      return response.status(503).json({
        code: "R2_NOT_CONFIGURED",
        error: r2ConfigError(),
      });
    }
    if (request.user.banned) {
      return response.status(403).json({
        code: "UPLOAD_RESTRICTED",
        error: "This account cannot upload new music.",
      });
    }
    if (!request.file) {
      return response.status(400).json({ error: "Choose an MP3 file." });
    }
    if (!isValidMp3Buffer(request.file.buffer)) {
      return response.status(400).json({
        code: "INVALID_MP3",
        error: "The selected file is not a valid MP3 audio file.",
      });
    }

    try {
      const uploaded = await uploadBufferToR2(request.file, "audio", request.user.id);
      return response.status(201).json({
        url: uploaded.url,
        key: uploaded.key,
        bytes: uploaded.bytes,
        originalName: sanitizeText(request.file.originalname, 255),
      });
    } catch (error) {
      console.error("R2 MP3 upload failed:", error.message);
      return response.status(502).json({
        code: "R2_UPLOAD_FAILED",
        error: "The MP3 could not be uploaded. Please try again.",
      });
    }
  },
);

const verificationSendWindows = new Map();
const VERIFICATION_SEND_WINDOW = 60 * 60 * 1000;
const VERIFICATION_RESEND_DELAY = 60 * 1000;
let verificationDatabaseWrite = Promise.resolve();

function requireVerifiedEmail(request, response, next) {
  if (!request.user.emailVerifiedAt) return response.status(403).json({
    code: "EMAIL_VERIFICATION_REQUIRED",
    error: "Verify your email before uploading or opening checkout. You can resend the link from your account panel.",
  });
  next();
}

function verificationSender() {
  const key = process.env.RESEND_API_KEY?.trim();
  const from = process.env.RESEND_FROM_EMAIL?.trim();
  if (!key || !from) return null;
  try {
    const base = new URL(APP_BASE_URL);
    if (base.protocol === "https:" && !base.username && !base.password)
      return { key, from, origin: base.origin };
  } catch {}
  return null;
}

function reserveVerificationSend(ip) {
  const now = Date.now();
  for (const [key, window] of verificationSendWindows)
    if (window.until <= now) verificationSendWindows.delete(key);
  const keys = ["global", "ip:" + ip];
  if (keys.some((key, index) => (verificationSendWindows.get(key)?.count || 0) >= (index ? 5 : 100)))
    return false;
  for (const key of keys) {
    const window = verificationSendWindows.get(key) || { count: 0, until: now + VERIFICATION_SEND_WINDOW };
    window.count++;
    verificationSendWindows.set(key, window);
  }
  return true;
}

async function sendEmailVerification(id, ip) {
  const sender = verificationSender();
  if (!sender) return { status: 503, error: "Verification email is temporarily unavailable." };
  let delivery;
  const prepare = verificationDatabaseWrite.catch(() => {}).then(async () => {
    const users = readUsers();
    const account = users.find(user => user.id === id);
    if (!account || account.emailVerifiedAt) return { alreadyVerified: Boolean(account?.emailVerifiedAt) };
    const now = Date.now();
    if (now - (account.emailVerification?.sentAt || 0) < VERIFICATION_RESEND_DELAY || !reserveVerificationSend(ip))
      return { status: 429, error: "Too many verification emails. Please try again later." };
    const token = crypto.randomBytes(32).toString("hex");
    account.emailVerification = {
      hash: tokenHash(token), email: account.email, sentAt: now, expiresAt: now + 24 * VERIFICATION_SEND_WINDOW,
    };
    await writeUsers(users);
    const link = new URL("/verify-email", sender.origin);
    link.searchParams.set("token", token);
    delivery = { to: account.email, link: link.href };
    return null;
  });
  verificationDatabaseWrite = prepare;
  const result = await prepare;
  if (result) return result;
  try {
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: "Bearer " + sender.key, "Content-Type": "application/json" },
      body: JSON.stringify({
        from: sender.from, to: [delivery.to], subject: "Verify your D50 email",
        text: "Confirm your email for D50 by opening this link and choosing Verify email:\n" +
          delivery.link + "\n\nThe link expires in 24 hours. If you did not sign up, ignore this email.",
      }),
      signal: AbortSignal.timeout(8000),
    });
    if (response.ok) return { sent: true };
    console.error("Email verification delivery failed:", response.status);
  } catch {
    console.error("Email verification delivery unavailable.");
  }
  return { status: 503, error: "Could not send your verification email. Please try again later." };
}

function verificationPage(response, status, message, token = "") {
  const action = token
    ? `<form method="post" action="/verify-email"><input type="hidden" name="token" value="${token}"><button type="submit">Verify email</button></form>`
    : '<p><a href="/">Back to D50</a></p>';
  response.set({ "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" });
  return response.status(status).type("html").send(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>D50 email verification</title><main><h1>D50 email verification</h1><p>${message}</p>${action}</main></html>`);
}

app.get("/verify-email", (request, response) => {
  const token = request.query.token;
  if (typeof token !== "string" || !/^[a-f0-9]{64}$/.test(token))
    return verificationPage(response, 400, "Invalid verification link.");
  return verificationPage(response, 200, "Confirm that you control this email address.", token);
});

app.post("/verify-email", express.urlencoded({ extended: false, limit: "1kb" }), async (request, response) => {
  const token = request.body?.token;
  if (typeof token !== "string" || !/^[a-f0-9]{64}$/.test(token))
    return verificationPage(response, 400, "Invalid verification link.");
  const hash = tokenHash(token);
  const session = sessionToken(request);
  const sessionDigest = session ? tokenHash(session) : null;
  const verify = verificationDatabaseWrite.catch(() => {}).then(async () => {
    const users = readUsers();
    const account = users.find(user => user.emailVerification?.hash === hash);
    if (!account || account.emailVerification.expiresAt <= Date.now() ||
        account.emailVerification.email !== account.email) return false;
    if (!sessionDigest || account.sessionTokenHash !== sessionDigest ||
        Number(account.sessionExpiresAt) <= Date.now()) return "login";
    account.emailVerifiedAt = Date.now();
    delete account.emailVerification;
    await writeUsers(users);
    return true;
  });
  verificationDatabaseWrite = verify;
  const result = await verify;
  if (result === "login")
    return verificationPage(response, 403, "Sign in to the D50 account that requested this link, then reopen the link in the same browser.");
  if (!result)
    return verificationPage(response, 400, "This link has expired or was already used. If needed, request a new link from your D50 account.");
  return verificationPage(response, 200, "Your email is verified. You can return to D50.");
});

app.post("/api/auth/resend-verification", auth, async (request, response) => {
  const result = await sendEmailVerification(request.user.id, request.ip);
  response.status(result.status || 200).json(result);
});

app.post("/api/auth/signup", async (request, response) => {
  const email = String(request.body.email || "")
    .trim()
    .toLowerCase();
  const password = String(request.body.password || "");
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
    return response.status(400).json({ error: "Enter a valid email address." });
  if (password.length < 8)
    return response
      .status(400)
      .json({ error: "Password must be at least 8 characters." });
  const users = readUsers();
  if (users.some((item) => item.email === email))
    return response
      .status(409)
      .json({ error: "An account with that email already exists." });
  const secured = hashPassword(password);
  const user = {
    id: crypto.randomUUID(),
    email,
    passwordSalt: secured.salt,
    passwordHash: secured.hash,
    role: users.length ? "user" : "owner",
    createdAt: Date.now(),
    paid: false,
    paidAt: null,
    listenCount: 0,
    likedSongIds: [],
    warnings: [],
    adminMode: false,
    hasSeenUploadWarning: false,
    adminFailedAttempts: 0,
    adminLockedUntil: null,
    isAdminBanned: false,
    isAffiliate: false,
    affiliateCode: null,
    referralCount: 0,
    affiliateApplication: {
      hasApplied: false,
      status: "pending",
      channelName: "",
      channelType: "",
      requestedCode: "",
      reason: "",
    },
  };
  const token = startUserSession(user);
  users.push(user);
  await writeUsers(users);
  if (user.role === "owner") await migrateLegacyOwnership(user.id);
  response.setHeader(
    "Set-Cookie",
    sessionCookie(token),
  );
  const verification = await sendEmailVerification(user.id, request.ip).catch(() => ({
    error: "Could not send your verification email. Please try again later.",
  }));
  response.status(201).json({ user: publicUser(user), verification });
});
app.post("/api/auth/login", async (request, response) => {
  const email = String(request.body.email || "")
    .trim()
    .toLowerCase();
  const user = readUsers().find((item) => item.email === email);
  if (!user || !passwordMatches(String(request.body.password || ""), user))
    return response.status(401).json({ error: "Incorrect email or password." });
  const token = startUserSession(user);
  normalizePremiumExpiration(user);
  const permanentAdmin = Boolean(
    user.isAdmin || user.role === "admin" || hasRedeemedFreeAdminCode(user),
  );
  user.isAdmin = permanentAdmin;
  if (permanentAdmin && user.role !== "owner") user.role = "admin";
  user.adminMode = permanentAdmin ? "free" : false;
  await writeUsers(
    readUsers().map((item) => (item.id === user.id ? user : item)),
  );
  response.setHeader(
    "Set-Cookie",
    sessionCookie(token),
  );
  response.json({ user: publicUser(user) });
});
app.post("/api/auth/subscribe", (_request, response) => {
  response.status(410).json({
    code: "LEGACY_CHECKOUT_REMOVED",
    error: "This checkout route was removed. Use the verified Stripe checkout.",
  });
});
function personalPremiumCheckoutUrl(user) {
  return buildStripePaymentLinkUrl(STRIPE_PAYMENT_LINK_URL, user);
}

function extraSlotsCheckoutUrl(user) {
  return buildStripePaymentLinkUrl(STRIPE_DUO_LINK_URL, user);
}

async function personalPremiumLinkIsOneTime() {
  if (!stripe || !STRIPE_PAYMENT_LINK_ID) return false;
  const link = await stripe.paymentLinks.retrieve(STRIPE_PAYMENT_LINK_ID);
  const items = await stripe.paymentLinks.listLineItems(STRIPE_PAYMENT_LINK_ID, { limit: 2 });
  const item = items.data[0];
  return Boolean(link.active && items.data.length === 1 && item?.quantity === 1 &&
    item.price?.active && item.price?.type === "one_time" &&
    item.price?.currency === "dkk" && item.price?.unit_amount === 3600);
}

async function requireOneTimePremiumLink(response) {
  try {
    if (await personalPremiumLinkIsOneTime()) return true;
  } catch (error) {
    console.error("Premium Payment Link verification failed:", error.message);
  }
  response.status(503).json({
    code: "STRIPE_PREMIUM_PRICE_MISMATCH",
    error: "The Premium checkout must use an active, one-time 36 DKK Stripe price before it can be offered as a 30-day pass.",
  });
  return false;
}

async function createCheckoutSession(request, response) {
  const paymentLinkUrl = personalPremiumCheckoutUrl(request.user);
  if (!paymentLinkUrl)
    return response.status(503).json({
      code: "STRIPE_PAYMENT_LINK_INVALID",
      error: "The 36 DKK personal Premium link is not configured correctly.",
    });
  if (!(await requireOneTimePremiumLink(response))) return;
  response.json({
    paymentLink: true,
    product: "personal_premium",
    url: paymentLinkUrl,
  });
}
app.post("/create-checkout-session", auth, requireVerifiedEmail, createCheckoutSession);
app.post("/api/create-checkout-session", auth, requireVerifiedEmail, createCheckoutSession);
app.post("/api/checkout", auth, requireVerifiedEmail, async (request, response) => {
  const purchase = String(request.body.purchase || "personal");
  const affiliateCode = String(request.body.code || "").trim().toUpperCase();
  if (purchase !== "extra_slots" && affiliateCode) {
    if (!/^[A-Z0-9]{3,20}$/.test(affiliateCode))
      return response.status(400).json({ error: "Enter a valid creator code (3–20 letters or numbers)." });
    const checkoutBaseUrl = /^https:\/\//.test(APP_BASE_URL)
      ? APP_BASE_URL
      : request.secure && /^[a-z0-9-]+\.onrender\.com$/i.test(request.hostname)
        ? `https://${request.hostname}` : "";
    if (!stripe)
      return response.status(503).json({ error: "Creator code checkout needs STRIPE_SECRET_KEY on the server." });
    if (!checkoutBaseUrl)
      return response.status(503).json({ error: "Creator code checkout needs APP_BASE_URL set to your live HTTPS app address." });
    const affiliate = readUsers().find((entry) => entry.isAffiliate &&
      entry.affiliateCode?.toUpperCase() === affiliateCode);
    if (!affiliate || affiliate.id === request.user.id)
      return response.status(400).json({ error: "That creator code is unavailable for this account." });
    try {
      let discountedLineItem;
      if (STRIPE_AFFILIATE_PRICE_ID) {
        const configuredId = STRIPE_AFFILIATE_PRICE_ID;
        let discountedPrice;
        if (configuredId.startsWith("prod_")) {
          const product = await stripe.products.retrieve(configuredId, { expand: ["default_price"] });
          if (!product.active || !product.default_price)
            return response.status(503).json({ error: "The 28.80 DKK Stripe product needs an active default price." });
          discountedPrice = typeof product.default_price === "string"
            ? await stripe.prices.retrieve(product.default_price) : product.default_price;
        } else if (configuredId.startsWith("price_")) {
          discountedPrice = await stripe.prices.retrieve(configuredId);
        } else {
          return response.status(503).json({ error: "STRIPE_AFFILIATE_PRICE_ID must be a Stripe price_... or prod_... ID." });
        }
        if (!discountedPrice.active || discountedPrice.currency !== "dkk" ||
            discountedPrice.unit_amount !== 2880 || discountedPrice.type !== "one_time")
          return response.status(503).json({ error: "The affiliate Stripe price must be an active, one-time 28.80 DKK price." });
        discountedLineItem = { price: discountedPrice.id, quantity: 1 };
      } else {
        const matchingPrices = [];
        for await (const candidate of stripe.prices.list({ active: true, currency: "dkk", limit: 100 })) {
          if (candidate.unit_amount === 2880 && candidate.type === "one_time")
            matchingPrices.push(candidate);
        }
        const premiumPrices = [];
        for (const candidate of matchingPrices) {
          const product = await stripe.products.retrieve(candidate.product);
          if (product.active && product.name.trim().toLowerCase() === "d50 premium")
            premiumPrices.push(candidate);
        }
        if (premiumPrices.length === 1) {
          discountedLineItem = { price: premiumPrices[0].id, quantity: 1 };
        } else if (STRIPE_PAYMENT_LINK_ID) {
          const lineItems = await stripe.paymentLinks.listLineItems(STRIPE_PAYMENT_LINK_ID, { limit: 2 });
          const price = lineItems.data[0]?.price;
          if (lineItems.data.length !== 1 || lineItems.data[0].quantity !== 1 ||
              price?.currency !== "dkk" || price?.unit_amount !== 3600 ||
              price?.type !== "one_time")
            return response.status(503).json({ error: "The 36 DKK Premium price needs to be checked in Stripe." });
          const productId = typeof price.product === "string" ? price.product : price.product?.id;
          if (!productId)
            return response.status(503).json({ error: "The Premium product needs to be checked in Stripe." });
          discountedLineItem = {
            price_data: { currency: "dkk", unit_amount: 2880, product: productId },
            quantity: 1,
          };
        } else {
          return response.status(503).json({ error: "Set STRIPE_AFFILIATE_PRICE_ID to the 28.80 DKK price ID in Stripe; multiple or no matching D50 Premium prices were found." });
        }
      }
      const session = await stripe.checkout.sessions.create({
        mode: "payment",
        line_items: [discountedLineItem],
        client_reference_id: request.user.id,
        customer_email: request.user.email,
        metadata: {
          userId: request.user.id,
          d50_purchase: "personal_premium",
          d50_checkout: "affiliate",
          d50_affiliate_user_id: affiliate.id,
        },
        success_url: `${checkoutBaseUrl}/?checkout=success`,
        cancel_url: `${checkoutBaseUrl}/?checkout=cancel`,
      });
      return response.json({ product: "personal_premium", url: session.url });
    } catch (error) {
      console.error("Affiliate checkout failed:", error.message);
      return response.status(502).json({ error: "Could not open discounted checkout. Check the code and try again." });
    }
  }
  const personalUrl = personalPremiumCheckoutUrl(request.user);
  if (!personalUrl)
    return response.status(503).json({
      code: "STRIPE_PAYMENT_LINK_INVALID",
      error: "The 36 DKK personal Premium link is not configured correctly.",
    });
  if (!(await requireOneTimePremiumLink(response))) return;

  if (purchase !== "extra_slots")
    return response.json({
      product: "personal_premium",
      url: personalUrl,
    });

  if (!canPurchaseExtraSlots(request.user))
    return response.json({
      product: "personal_premium",
      redirectedToPersonal: true,
      reason: request.user.isSlotMember
        ? "SLOT_MEMBER_REQUIRES_OWN_PLAN"
        : "PAID_OWNER_REQUIRED",
      url: personalUrl,
    });

  const duoUrl = extraSlotsCheckoutUrl(request.user);
  if (!duoUrl || !STRIPE_DUO_LINK_ID)
    return response.status(503).json({
      code: "STRIPE_DUO_LINK_INVALID",
      error: "The 17 DKK extra-slots link and Payment Link ID are not configured correctly.",
    });
  return response.json({
    product: "extra_slots",
    redirectedToPersonal: false,
    url: duoUrl,
  });
});
app.post("/api/auth/logout", auth, async (request, response) => {
  const users = readUsers();
  const user = users.find((item) => item.id === request.user.id);
  if (user) {
    user.sessionTokenHash = null;
    user.sessionExpiresAt = null;
    user.adminMode = false;
  }
  await writeUsers(users);
  response.setHeader(
    "Set-Cookie",
    sessionCookie("", 0),
  );
  response.status(204).end();
});
app.get("/api/privacy/export", auth, async (request,response) => {
  const account = request.user;
  const id = account.id;
  const access = accessFor(account);
  const artist = creatorProfile(account);
  const application = account.affiliateApplication;
  const profile = {
    id,
    email: account.email,
    emailVerified: Boolean(account.emailVerifiedAt),
    ...(account.emailVerifiedAt ? { emailVerifiedAt: account.emailVerifiedAt } : {}),
    createdAt: account.createdAt,
    creatorProfile: { name: artist.name, bio: artist.bio, imageUrl: artist.imageUrl, verified: artist.verified },
    recentHistoryEnabled: account.recentHistoryEnabled === true,
    membership: {
      premiumPassActive: access.paid,
      ...(access.paid ? { expiresAt: access.premiumExpiresAt, autoRenew: access.autoRenew } : {}),
    },
    ...(account.banned ? { accountStatus: "banned" } : {}),
    ...(application?.hasApplied ? {
      affiliateApplication: {
        status: application.status,
        channelName: application.channelName,
        channelType: application.channelType,
        requestedCode: application.requestedCode,
        reason: application.reason,
      },
    } : {}),
    ...(account.affiliateCode ? { affiliateCode: account.affiliateCode, referralCount: Number(account.referralCount || 0) } : {}),
  };
  const owned = item => (item.ownerId || item.uploadedBy) === id;
  const allSongs = readSongs();
  const allCategories = readCategories();
  const accounts = readUsers();
  const artistsById = new Map(accounts.map(artist => [artist.id, creatorProfile(artist).name]));
  const tracks = allSongs.filter(owned).map(({
    id, title, originalName, createdAt, genre, aiGenerated, aiTool, rightsConfirmedAt, categoryIds, status, url, coverUrl,
  }) => ({ id, title, originalName, createdAt, genre, aiGenerated, aiTool, rightsConfirmedAt, categoryIds, status, url, coverUrl }));
  const categories = allCategories.filter(owned).map(({ id, name, createdAt, coverUrl }) => ({ id, name, createdAt, coverUrl }));
  const likes = allSongs
    .filter(song => (song.likedBy || []).includes(id))
    .map(song => ({
      id: song.id,
      title: song.title || "Untitled track",
      artist: artistsById.get(song.ownerId || song.uploadedBy) || "D50 Artist",
    }));
  const categoryLikes = allCategories
    .filter(category => (category.likedBy || []).includes(id))
    .map(category => ({ id: category.id, name: category.name }));
  const notices = readReports().filter(report => report.reporterId === id).map(({id,itemId,itemName,reason,electronicSignature,noticeEmail,userDeclaration,createdAt,decision})=>({id,itemId,itemName,reason,electronicSignature,noticeEmail,userDeclaration,createdAt,decision:decision?{outcome:decision.outcome,reason:decision.reason,at:decision.at}:null}));
  const requests = readJson(PRIVACY_REQUESTS_FILE).filter(item => item.userId === id);
  let listening = [], earnings = [], affiliate = [];
  if (postgres) {
    listening = (await postgres.query("SELECT song_id, listened_at FROM creator_listens WHERE listener_id=$1 ORDER BY listened_at DESC",[id])).rows;
    earnings = (await postgres.query("SELECT month,streams,amount_ore,approved_at,paid_at FROM creator_pool_awards WHERE creator_id=$1",[id])).rows;
    affiliate = (await postgres.query("SELECT affiliate_code,gross_amount,refunded_amount,commission_amount,paid_amount,created_at FROM affiliate_commissions WHERE affiliate_user_id=$1",[id])).rows;
  }
  const activity = {
    followedArtists: followedArtists(account).map(id => ({
      id, ...(artistsById.has(id) ? { name: artistsById.get(id) } : {}),
    })),
    accountWarnings: (account.warnings || []).map(({ id, contentTitle, createdAt }) => ({ id, contentTitle, createdAt })),
    tracks,
    categories,
    likes,
    categoryLikes,
    notices,
    playlists: playlistItems(account),
    releases: creatorReleases(account),
    recentlyPlayed: account.recentPlayedIds || [],
    privacyRequests: requests.map(({ id, status, createdAt, decision, decidedAt }) => ({
      id, status, createdAt, decision, decidedAt,
    })),
    listening,
    earnings,
    affiliate,
  };
  const exportData = {
    generatedAt: new Date().toISOString(),
    profile,
    artistVerification: account.artistVerification ? {
      verified: account.artistVerification.verified,
      reason: account.artistVerification.reason,
      at: account.artistVerification.at,
    } : undefined,
    notificationsSeenAt: account.notificationsSeenAt || undefined,
    ...Object.fromEntries(Object.entries(activity).filter(([, entries]) => entries.length > 0)),
  };
  response.setHeader("Cache-Control", "private, no-store");
  response.attachment("d50-account-data.json").type("application/json")
    .send(JSON.stringify(exportData, null, 2) + "\n");
});
app.get("/api/privacy/requests", auth, (request,response) => {
  response.setHeader("Cache-Control","no-store");
  response.json(readJson(PRIVACY_REQUESTS_FILE).filter(item => item.userId === request.user.id).map(({id,status,createdAt,decision,decidedAt})=>({id,status,createdAt,decision,decidedAt})));
});
app.post("/api/privacy/delete-request", auth, async (request,response) => {
  if (request.body.confirmation !== "DELETE MY ACCOUNT") return response.status(400).json({error:"Confirmation required."});
  const items = readJson(PRIVACY_REQUESTS_FILE);
  if (items.some(item => item.userId === request.user.id && item.status === "pending")) return response.status(409).json({error:"A deletion request is already pending."});
  const item = {id:crypto.randomUUID(),userId:request.user.id,email:request.user.email,status:"pending",createdAt:Date.now()};
  items.push(item);
  await writeJson(PRIVACY_REQUESTS_FILE,items);
  response.status(201).json({id:item.id,status:item.status});
});
app.get("/api/admin/privacy/requests", auth, masterOnly, (_request,response) => {
  response.setHeader("Cache-Control","no-store");
  response.json(readJson(PRIVACY_REQUESTS_FILE));
});
app.post("/api/admin/privacy/requests/:id", auth, masterOnly, async (request,response) => {
  const items=readJson(PRIVACY_REQUESTS_FILE), item=items.find(item=>item.id===request.params.id);
  const decision=sanitizeText(request.body.decision,1000);
  if (!item || item.status!=="pending" || !decision || !["completed","declined"].includes(request.body.status)) return response.status(400).json({error:"Pending request, outcome and reason required."});
  item.status=request.body.status; item.decision=decision; item.decidedAt=Date.now(); item.decidedBy=request.user.id;
  await writeJson(PRIVACY_REQUESTS_FILE,items); response.json({ok:true});
});
app.get("/api/auth/me", auth, (request, response) =>
  response.json(publicUser(request.user)),
);
app.post("/api/auth/upload-warning/acknowledge", auth, async (request, response) => {
  const users = readUsers();
  const user = users.find((item) => item.id === request.user.id);
  user.hasSeenUploadWarning = true;
  await writeUsers(users);
  response.json(publicUser(user));
});
app.post("/api/warnings/:id/acknowledge", auth, async (request, response) => {
  const users = readUsers();
  const user = users.find((item) => item.id === request.user.id);
  const warningExists = (user.warnings || []).some(
    (warning) => warning.id === request.params.id,
  );
  if (!warningExists)
    return response.status(404).json({ error: "Warning not found." });
  user.warnings = (user.warnings || []).filter(
    (warning) => warning.id !== request.params.id,
  );
  await writeUsers(users);
  response.json(publicUser(user));
});
app.post("/api/auth/upgrade", auth, async (request, response) => {
  const paymentIntentId = String(request.body?.paymentIntentId || "").trim();
  if (!/^pi_[A-Za-z0-9]+$/.test(paymentIntentId)) {
    return response.status(403).json({
      code: "STRIPE_PAYMENT_REQUIRED",
      error: "Unauthorized: a completed live Stripe payment is required.",
    });
  }
  if (!stripe || !STRIPE_SECRET_KEY.startsWith("sk_live_")) {
    return response.status(503).json({
      code: "STRIPE_NOT_CONFIGURED",
      error: "Live Stripe checkout is not configured on this server.",
    });
  }

  let paymentIntent;
  try {
    paymentIntent = await stripe.paymentIntents.retrieve(paymentIntentId);
  } catch (error) {
    console.error("Stripe PaymentIntent verification failed:", error.message);
    return response.status(403).json({
      code: "STRIPE_PAYMENT_REQUIRED",
      error: "Unauthorized: Stripe could not verify this payment.",
    });
  }

  const paymentIsValid =
    paymentIntent.status === "succeeded" &&
    paymentIntent.livemode === true &&
    paymentIntent.amount === STRIPE_PREMIUM_PRICE_CENTS &&
    paymentIntent.amount_received >= STRIPE_PREMIUM_PRICE_CENTS &&
    paymentIntent.currency === STRIPE_CURRENCY &&
    paymentIntent.metadata?.purpose === "d50_premium_30_days" &&
    paymentIntent.metadata?.userId === request.user.id;
  if (!paymentIsValid) {
    return response.status(403).json({
      code: "STRIPE_PAYMENT_REQUIRED",
      error: "Unauthorized: Stripe has not completed and verified this payment.",
    });
  }

  const users = readUsers();
  const user = users.find((item) => item.id === request.user.id);
  const redeemedBy = users.find((item) =>
    (item.stripePaymentIntentIds || []).includes(paymentIntent.id),
  );
  if (redeemedBy) {
    if (redeemedBy.id === user.id && user.paid) {
      return response.json(publicUser(user));
    }
    return response.status(409).json({
      code: "PAYMENT_ALREADY_REDEEMED",
      error: "This Stripe payment has already been redeemed.",
    });
  }

  user.paid = true;
  user.paidAt = Date.now();
  user.premiumExpiresAt = user.paidAt + PREMIUM_PERIOD_MS;
  user.autoRenew = false;
  user.subscriptionCancelledAt = null;
  user.subscriptionAccessEndsAt = null;
  user.stripePaymentIntentIds = [
    ...(user.stripePaymentIntentIds || []),
    paymentIntent.id,
  ];
  await writeUsers(users);
  response.json(publicUser(user));
});

app.post("/api/billing/create-payment-intent", auth, requireVerifiedEmail, async (request, response) => {
  if (
    !stripe ||
    !STRIPE_SECRET_KEY.startsWith("sk_live_") ||
    !STRIPE_PUBLISHABLE_KEY.startsWith("pk_live_")
  ) {
    return response.status(503).json({
      code: "STRIPE_NOT_CONFIGURED",
      error: "Live Stripe checkout is not configured on this server.",
    });
  }
  if (
    !Number.isSafeInteger(STRIPE_PREMIUM_PRICE_CENTS) ||
    STRIPE_PREMIUM_PRICE_CENTS < 50 ||
    !/^[a-z]{3}$/.test(STRIPE_CURRENCY)
  ) {
    return response.status(503).json({
      code: "STRIPE_PRICE_NOT_CONFIGURED",
      error: "The Premium price is not configured correctly.",
    });
  }

  try {
    const paymentIntent = await stripe.paymentIntents.create({
      amount: STRIPE_PREMIUM_PRICE_CENTS,
      currency: STRIPE_CURRENCY,
      automatic_payment_methods: { enabled: true },
      receipt_email: request.user.email,
      description: "D50 Premium - 30 days",
      metadata: {
        purpose: "d50_premium_30_days",
        userId: request.user.id,
      },
    });
    response.json({
      clientSecret: paymentIntent.client_secret,
      paymentIntentId: paymentIntent.id,
      publishableKey: STRIPE_PUBLISHABLE_KEY,
    });
  } catch (error) {
    console.error("Stripe PaymentIntent creation failed:", error.message);
    response.status(502).json({
      code: "STRIPE_UNAVAILABLE",
      error: "Stripe checkout is temporarily unavailable. Please try again.",
    });
  }
});
app.post("/api/auth/cancel-subscription", auth, async (request, response) => {
  response.status(410).json({
    code: "ONE_TIME_PASS",
    error: "Premium is a one-time 30-day pass. It does not renew automatically.",
  });
});

function familyTokensFor(user) {
  return Array.isArray(user?.familyInvitationTokens)
    ? user.familyInvitationTokens.filter(
        (entry) =>
          typeof entry.stripeCheckoutSessionId === "string" &&
          entry.stripeCheckoutSessionId.startsWith("cs_"),
      )
    : [];
}

async function createUniquePaidFamilyToken(users = readUsers()) {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const reserved = new Set(
    users.flatMap((account) =>
      familyTokensFor(account).map((entry) => normalizeRedeemableCode(entry.code)),
    ),
  );
  (await listPremiumCodes()).forEach((entry) =>
    reserved.add(normalizeRedeemableCode(entry.code)),
  );
  for (let attempt = 0; attempt < 100; attempt += 1) {
    let random = "";
    for (let index = 0; index < 6; index += 1)
      random += alphabet[crypto.randomInt(0, alphabet.length)];
    const code = `D50-${random.slice(0, 4)}-${random.slice(4)}`;
    if (!reserved.has(code)) return code;
  }
  throw new Error("Could not generate a unique paid family token.");
}

function groupSubscriptionState(currentUser, users = readUsers()) {
  const owner = currentUser.familyOwnerId
    ? users.find((account) => account.id === currentUser.familyOwnerId) || currentUser
    : currentUser;
  const paidTokenIds = new Set(familyTokensFor(owner).map((entry) => entry.id));
  const members = (Array.isArray(owner.familyMembers) ? owner.familyMembers : [])
    .filter((member) => paidTokenIds.has(member.tokenId))
    .map((member) => {
      const account = users.find((entry) => entry.id === member.userId);
      return account ? { id: account.id, email: account.email, owner: false } : null;
    })
    .filter(Boolean);
  const canManage = owner.id === currentUser.id || isMasterAdmin(currentUser);
  const paidTokens = familyTokensFor(owner);
  return {
    owner: { id: owner.id, email: owner.email, owner: true },
    members,
    activeMemberCount: 1 + members.length,
    totalSlots: 1 + paidTokens.length,
    unusedTokens: canManage
      ? paidTokens
          .filter((entry) => entry.status === "active")
          .map((entry) => ({ id: entry.id, code: entry.code }))
      : [],
    canManage,
    canPurchaseExtraSlots: canPurchaseExtraSlots(currentUser),
  };
}

async function redeemFamilyToken(code, redeemingUserId) {
  const users = readUsers();
  const owner = users.find((account) =>
    familyTokensFor(account).some(
      (entry) =>
        entry.status === "active" &&
        normalizeRedeemableCode(entry.code) === code,
    ),
  );
  if (!owner) return null;
  if (owner.id === redeemingUserId)
    return { error: "You cannot redeem your own family invitation.", status: 409 };
  if (!accessFor(owner).paid)
    return { error: "That family invitation is no longer active.", status: 409 };

  const member = users.find((account) => account.id === redeemingUserId);
  if (!member) return { error: "Account not found.", status: 404 };
  const token = familyTokensFor(owner).find(
    (entry) =>
      entry.status === "active" &&
      normalizeRedeemableCode(entry.code) === code,
  );
  const now = Date.now();
  token.status = "redeemed";
  token.claimedByUserId = member.id;
  token.claimedByEmail = member.email;
  token.claimedAt = now;
  owner.familyMembers = Array.isArray(owner.familyMembers)
    ? owner.familyMembers.filter((entry) => entry.userId !== member.id)
    : [];
  owner.familyMembers.push({
    userId: member.id,
    email: member.email,
    tokenId: token.id,
    joinedAt: now,
  });
  const ownerExpiration = premiumExpiryFor(owner, now);
  member.paid = true;
  member.paidAt = now;
  member.premiumExpiresAt = Math.max(
    ownerExpiration,
    Number(member.premiumExpiresAt || 0),
  );
  member.autoRenew = false;
  member.premiumSource = "family";
  member.isSlotMember = true;
  member.baseSubscriptionOwner = false;
  member.familyOwnerId = owner.id;
  member.familyInvitationTokenId = token.id;
  await writeUsers(users);
  return { type: "family", user: publicUser(member) };
}

async function redeemPremiumCode(code, redeemingUserId) {
  const now = Date.now();
  if (DATABASE_PROVIDER !== "postgres") {
    const codes = readLocalPremiumCodes();
    const premiumCode = codes.find(
      (entry) => normalizeRedeemableCode(entry.code) === code,
    );
    if (!premiumCode) return null;
    if (premiumCode.isUsed)
      return { error: "That Premium code has already been redeemed.", status: 409 };
    const users = readUsers();
    const member = users.find((account) => account.id === redeemingUserId);
    if (!member) return { error: "Account not found.", status: 404 };
    const durationDays = Number(premiumCode.durationDays);
    member.paid = true;
    member.paidAt = now;
    member.premiumExpiresAt = now + durationDays * 86400000;
    member.autoRenew = false;
    member.premiumSource = "premium_code";
    member.isSlotMember = false;
    member.baseSubscriptionOwner = false;
    member.premiumCodeId = premiumCode.id;
    premiumCode.isUsed = true;
    premiumCode.claimedBy = member.email;
    premiumCode.claimedAt = now;
    premiumCode.expiresAt = member.premiumExpiresAt;
    await Promise.all([writeUsers(users), writeLocalPremiumCodes(codes)]);
    return { type: "premium", durationDays, user: publicUser(member) };
  }

  const client = await postgres.connect();
  try {
    await client.query("BEGIN");
    const codeResult = await client.query(
      `SELECT id, code, duration_days, is_used, claimed_by, claimed_at, expires_at
       FROM premium_codes
       WHERE code = $1
       FOR UPDATE`,
      [code],
    );
    if (!codeResult.rowCount) {
      await client.query("ROLLBACK");
      return null;
    }
    const premiumCode = codeResult.rows[0];
    if (premiumCode.is_used) {
      await client.query("ROLLBACK");
      return { error: "That Premium code has already been redeemed.", status: 409 };
    }
    const userResult = await client.query(
      `SELECT data || jsonb_build_object('role', role, 'isAdmin', is_admin) AS data
       FROM users
       WHERE id = $1
       FOR UPDATE`,
      [redeemingUserId],
    );
    if (!userResult.rowCount) {
      await client.query("ROLLBACK");
      return { error: "Account not found.", status: 404 };
    }
    const member = userResult.rows[0].data;
    const durationDays = Number(premiumCode.duration_days);
    member.paid = true;
    member.paidAt = now;
    member.premiumExpiresAt = now + durationDays * 86400000;
    member.autoRenew = false;
    member.premiumSource = "premium_code";
    member.isSlotMember = false;
    member.baseSubscriptionOwner = false;
    member.premiumCodeId = premiumCode.id;
    await client.query(
      `UPDATE premium_codes
       SET is_used = TRUE, claimed_by = $2, claimed_at = $3, expires_at = $4
       WHERE id = $1`,
      [premiumCode.id, member.email, now, member.premiumExpiresAt],
    );
    await client.query(
      `UPDATE users
       SET data = $2::jsonb,
           is_slot_member = FALSE,
           premium_source = 'premium_code',
           updated_at = NOW()
       WHERE id = $1`,
      [member.id, JSON.stringify(member)],
    );
    await client.query("COMMIT");
    const cachedUsers = readUsers();
    const cacheIndex = cachedUsers.findIndex((account) => account.id === member.id);
    if (cacheIndex >= 0) cachedUsers[cacheIndex] = member;
    databaseState.set(USERS_FILE, structuredClone(cachedUsers));
    return { type: "premium", durationDays, user: publicUser(member) };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

app.get("/api/subscription/group", auth, (request, response) => {
  const users = readUsers();
  const currentUser = users.find((account) => account.id === request.user.id);
  response.json(groupSubscriptionState(currentUser, users));
});

app.delete("/api/subscription/family-members/:userId", auth, async (request, response) => {
  const users = readUsers();
  const currentUser = users.find((account) => account.id === request.user.id);
  const owner = currentUser.familyOwnerId
    ? users.find((account) => account.id === currentUser.familyOwnerId)
    : currentUser;
  if (!owner || (owner.id !== currentUser.id && !isMasterAdmin(currentUser)))
    return response.status(403).json({ error: "Only the plan owner can remove members." });
  const memberId = String(request.params.userId || "");
  const membership = (owner.familyMembers || []).find((entry) => entry.userId === memberId);
  if (!membership)
    return response.status(404).json({ error: "That family member was not found." });
  owner.familyMembers = owner.familyMembers.filter((entry) => entry.userId !== memberId);
  const token = familyTokensFor(owner).find((entry) => entry.id === membership.tokenId);
  if (token) {
    token.status = "active";
    delete token.claimedByUserId;
    delete token.claimedByEmail;
    delete token.claimedAt;
  }
  const member = users.find((account) => account.id === memberId);
  if (member && member.premiumSource === "family" && member.familyOwnerId === owner.id) {
    member.paid = false;
    member.paidAt = null;
    member.premiumExpiresAt = null;
    member.premiumSource = null;
    member.isSlotMember = false;
    member.baseSubscriptionOwner = false;
    member.familyOwnerId = null;
    member.familyInvitationTokenId = null;
  }
  await writeUsers(users);
  response.json(groupSubscriptionState(currentUser, users));
});

app.post("/api/subscription/redeem-code", auth, async (request, response) => {
  const code = normalizeRedeemableCode(request.body.code);
  if (code.length < 4)
    return response.status(400).json({ error: "Enter a valid invitation or Premium code." });
  try {
    const familyResult = await redeemFamilyToken(code, request.user.id);
    if (familyResult)
      return familyResult.error
        ? response.status(familyResult.status).json({ error: familyResult.error })
        : response.json(familyResult);
    const premiumResult = await redeemPremiumCode(code, request.user.id);
    if (premiumResult)
      return premiumResult.error
        ? response.status(premiumResult.status).json({ error: premiumResult.error })
        : response.json(premiumResult);
    return response.status(404).json({
      error: "That invitation or Premium code was not found.",
    });
  } catch (error) {
    console.error("Code redemption failed:", error.message);
    return response.status(500).json({
      error: "The code could not be activated. Please try again.",
    });
  }
});
app.post("/api/admin/unlock", auth, async (request, response) => {
  const now = Date.now();
  const users = readUsers();
  const user = users.find((item) => item.id === request.user.id);
  if (!user || !/@gmail\.com$/i.test(String(user.email || "")))
    return response.status(403).json({
      code: "AUTHENTICATED_GMAIL_REQUIRED",
      error: "Access Denied: You must be logged in to access this feature.",
    });
  if (user.isAdminBanned)
    return response.status(403).json({
      code: "ADMIN_ACCESS_BANNED",
      error: "Admin access is permanently blocked for this account.",
    });
  const lockedUntil = Number(user.adminLockedUntil || 0);
  if (lockedUntil > now)
    return response.status(429).json({
      code: "ADMIN_ACCESS_FROZEN",
      error: "Admin access is temporarily frozen for this account.",
      lockedUntil,
      remainingMs: lockedUntil - now,
      failedAttempts: Number(user.adminFailedAttempts || 0),
    });
  if (lockedUntil) user.adminLockedUntil = null;

  const submitted = String(request.body.pin || "").trim();
  const submittedDigest = crypto
    .createHash("sha256")
    .update(submitted)
    .digest();
  const masterDigest = crypto
    .createHash("sha256")
    .update(ADMIN_MASTER_PIN)
    .digest();
  const masterMatch = Boolean(ADMIN_MASTER_PIN) &&
    crypto.timingSafeEqual(submittedDigest, masterDigest);
  const codes = readCodes();
  const invite = masterMatch
    ? null
    : codes.find(
        (entry) =>
          entry.status === "active" &&
          String(entry.code || "").length === submitted.length &&
          crypto.timingSafeEqual(
            Buffer.from(String(entry.code || "")),
            Buffer.from(submitted),
          ),
      );
  const requestedMode = masterMatch ? "master" : invite ? "free" : null;
  if (!requestedMode) {
    user.adminFailedAttempts = Number(user.adminFailedAttempts || 0) + 1;
    user.adminMode = false;
    if (user.adminFailedAttempts >= ADMIN_BAN_STRIKES) {
      user.isAdminBanned = true;
      user.adminBannedAt = now;
      user.adminLockedUntil = null;
      await writeUsers(users);
      return response.status(403).json({
        code: "ADMIN_ACCESS_BANNED",
        error: "Admin access is permanently blocked for this account after 6 failed attempts.",
        failedAttempts: user.adminFailedAttempts,
      });
    }
    if (user.adminFailedAttempts === ADMIN_FREEZE_STRIKES) {
      user.adminLockedUntil = now + ADMIN_FREEZE_MS;
      await writeUsers(users);
      return response.status(429).json({
        code: "ADMIN_ACCESS_FROZEN",
        error: "Three failed attempts. Admin access is frozen for 15 minutes.",
        lockedUntil: user.adminLockedUntil,
        remainingMs: ADMIN_FREEZE_MS,
        failedAttempts: user.adminFailedAttempts,
      });
    }
    await writeUsers(users);
    return response.status(401).json({
      code: "INCORRECT_ADMIN_CODE",
      error: `Incorrect Admin code. ${ADMIN_BAN_STRIKES - user.adminFailedAttempts} attempts remain before a permanent Admin-access ban.`,
      failedAttempts: user.adminFailedAttempts,
    });
  }

  user.adminLockedUntil = null;
  user.adminFailedAttempts = 0;
  user.adminMode = requestedMode;
  if (invite) {
    invite.status = "redeemed";
    invite.redeemedByUserId = user.id;
    invite.redeemedByEmail = user.email;
    invite.redeemedAt = Date.now();
    user.freeAdminCodeId = invite.id;
    user.isAdmin = true;
    if (user.role !== "owner") user.role = "admin";
  }
  await Promise.all([writeUsers(users), invite ? writeCodes(codes) : null]);
  response.json(publicUser(user));
});

app.post("/api/affiliate/apply", auth, async (request, response) => {
  const channelName = sanitizeText(request.body.channelName, 100);
  const channelType = sanitizeText(request.body.channelType, 30).toLowerCase();
  const requestedCode = String(request.body.requestedCode || "")
    .trim()
    .toUpperCase();
  const reason = sanitizeText(request.body.reason, 500);
  const allowedChannelTypes = new Set([
    "youtube",
    "tiktok",
    "instagram",
    "twitch",
    "podcast",
    "other",
  ]);
  if (
    !channelName ||
    !allowedChannelTypes.has(channelType) ||
    !/^[A-Z0-9]{3,20}$/.test(requestedCode) ||
    !reason
  )
    return response.status(400).json({
      error:
        "Enter a channel name, channel type, requested code, and application reason. Codes must contain 3–20 letters or numbers.",
    });
  const users = readUsers();
  const applicant = users.find((entry) => entry.id === request.user.id);
  if (!applicant)
    return response.status(404).json({ error: "Account not found." });
  if (applicant.isAffiliate)
    return response.status(409).json({
      code: "ALREADY_AFFILIATE",
      error: "This account is already an approved affiliate.",
    });
  if (
    applicant.affiliateApplication?.hasApplied &&
    applicant.affiliateApplication.status === "pending"
  )
    return response.status(409).json({
      code: "APPLICATION_PENDING",
      error: "Your affiliate application is already pending.",
    });
  const codeTaken = users.some(
    (entry) =>
      entry.id !== applicant.id &&
      (String(entry.affiliateCode || "").toUpperCase() === requestedCode ||
        (entry.affiliateApplication?.status === "pending" &&
          String(entry.affiliateApplication?.requestedCode || "").toUpperCase() ===
            requestedCode)),
  );
  if (codeTaken)
    return response.status(409).json({
      code: "AFFILIATE_CODE_TAKEN",
      error: "That affiliate code has already been requested or approved.",
    });
  applicant.affiliateApplication = {
    hasApplied: true,
    status: "pending",
    channelName,
    channelType,
    requestedCode,
    reason,
    appliedAt: Date.now(),
  };
  await writeUsers(users);
  response.status(201).json(publicUser(applicant));
});

function affiliateCodeBase(user) {
  const applicationName = user.affiliateApplication?.channelName || "";
  const emailName = String(user.email || "").split("@")[0];
  return (
    String(applicationName || emailName || "AFFILIATE")
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, "")
      .slice(0, 12) || "AFFILIATE"
  );
}

function uniqueAffiliateCode(user, users) {
  const base = affiliateCodeBase(user);
  const existing = new Set(
    users
      .map((entry) => String(entry.affiliateCode || "").toUpperCase())
      .filter(Boolean),
  );
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const candidate = `${base}${crypto.randomInt(10, 100)}`;
    if (!existing.has(candidate)) return candidate;
  }
  return `${base}${crypto.randomBytes(3).toString("hex").toUpperCase()}`;
}

app.get(
  "/api/admin/affiliate/applications",
  auth,
  masterOnly,
  (_request, response) => {
    response.json(
      readUsers()
        .filter(
          (entry) =>
            entry.affiliateApplication?.hasApplied &&
            entry.affiliateApplication.status === "pending",
        )
        .map((entry) => ({
          userId: entry.id,
          email: entry.email,
          channelName: entry.affiliateApplication.channelName,
          channelType: entry.affiliateApplication.channelType,
          requestedCode: entry.affiliateApplication.requestedCode || "",
          reason: entry.affiliateApplication.reason,
          appliedAt: entry.affiliateApplication.appliedAt || null,
        }))
        .sort((left, right) => Number(left.appliedAt) - Number(right.appliedAt)),
    );
  },
);

app.post(
  "/api/admin/affiliate/approve",
  auth,
  masterOnly,
  async (request, response) => {
    const userId = sanitizeText(request.body.userId, 80);
    const users = readUsers();
    const affiliate = users.find((entry) => entry.id === userId);
    if (!affiliate || affiliate.affiliateApplication?.status !== "pending")
      return response.status(404).json({
        error: "Pending affiliate application not found.",
      });
    const requestedCode = String(
      affiliate.affiliateApplication.requestedCode || "",
    ).toUpperCase();
    const code = /^[A-Z0-9]{3,20}$/.test(requestedCode)
      ? requestedCode
      : uniqueAffiliateCode(affiliate, users);
    if (
      users.some(
        (entry) =>
          entry.id !== affiliate.id &&
          String(entry.affiliateCode || "").toUpperCase() === code,
      )
    )
      return response.status(409).json({
        code: "AFFILIATE_CODE_TAKEN",
        error: "That requested affiliate code is no longer available.",
      });
    try {
      affiliate.isAffiliate = true;
      affiliate.affiliateCode = code;
      affiliate.referralCount = Number(affiliate.referralCount || 0);
      affiliate.stripePromotionCodeId = null;
      affiliate.affiliateApplication = {
        ...affiliate.affiliateApplication,
        hasApplied: true,
        status: "approved",
        reviewedAt: Date.now(),
        reviewedBy: request.user.id,
      };
      await writeUsers(users);
      response.json(publicUser(affiliate));
    } catch (error) {
      console.error("Affiliate approval failed:", error.message);
      const codeConflict =
        error.code === "resource_already_exists" || error.param === "code";
      response.status(codeConflict ? 409 : 502).json({
        code: codeConflict ? "STRIPE_PROMOTION_CODE_TAKEN" : "STRIPE_ERROR",
        error: codeConflict
          ? "That code already exists in Stripe. Ask the applicant to choose another code."
          : `Stripe could not create the affiliate Promotion Code: ${error.message || "Unknown Stripe error"}.`,
      });
    }
  },
);

// Gross paid D50 Payment Link checkouts, calculated from Stripe rather than
// local account records (which do not contain a complete payment history).
app.get("/api/admin/earnings", auth, masterOnly, async (_request, response) => {
  if (!stripe || (!STRIPE_PAYMENT_LINK_ID && !STRIPE_DUO_LINK_ID))
    return response.status(503).json({
      error: "Stripe and the D50 Payment Link IDs must be configured to show earnings.",
    });
  try {
    const links = new Map([
      [STRIPE_PAYMENT_LINK_ID, "personal"],
      [STRIPE_DUO_LINK_ID, "extraSlots"],
    ].filter(([id]) => id));
    const totals = {};
    const since = Math.floor(Date.now() / 1000) - 30 * 24 * 60 * 60;
    await stripe.checkout.sessions.list({ limit: 100 }).autoPagingEach((session) => {
      const linkId = typeof session.payment_link === "string"
        ? session.payment_link : session.payment_link?.id;
      const kind = links.get(linkId) ||
        (session.metadata?.d50_purchase === "personal_premium" &&
         session.metadata?.d50_checkout === "affiliate" ? "personal" : null);
      if (!kind || session.payment_status !== "paid" ||
          !Number.isSafeInteger(session.amount_total) ||
          !/^[a-z]{3}$/.test(session.currency || "")) return;
      const currency = session.currency.toUpperCase();
      const bucket = totals[currency] ||= {
        allTime: 0, last30Days: 0, payments: 0,
        personal: 0, extraSlots: 0,
      };
      bucket.allTime += session.amount_total;
      bucket.payments += 1;
      bucket[kind] += session.amount_total;
      if (session.created >= since) bucket.last30Days += session.amount_total;
    });
    response.json({ totals, updatedAt: Date.now(), testMode: STRIPE_SECRET_KEY.startsWith("sk_test_") });
  } catch (error) {
    console.error("Stripe earnings lookup failed:", error.message);
    response.status(502).json({ error: "Could not load payments from Stripe. Check the Render logs." });
  }
});

app.get("/api/affiliate/earnings", auth, async (request, response) => {
  if (!request.user.isAffiliate)
    return response.status(403).json({ error: "An approved affiliate account is required." });
  response.json(await affiliateCommissionSummary(request.user.id));
});

app.get("/api/admin/affiliate/approved", auth, masterOnly, async (_request, response) => {
  const affiliates = readUsers()
    .filter((entry) => (entry.isAffiliate && entry.affiliateCode) || entry.affiliateApplication?.status === "revoked")
    .map((entry) => ({
      userId: entry.id,
      email: entry.email,
      channelName: entry.affiliateApplication?.channelName || "Creator",
      channelType: entry.affiliateApplication?.channelType || "",
      code: entry.affiliateCode,
      referralCount: Number(entry.referralCount || 0),
      approvedAt: entry.affiliateApplication?.reviewedAt || null,
    }))
    .sort((a, b) => a.channelName.localeCompare(b.channelName));
  response.json(await Promise.all(affiliates.map(async (affiliate) => ({
    ...affiliate,
    earnings: await affiliateCommissionSummary(affiliate.userId, true),
  }))));
});

// Monthly budgets are explicitly funded by the operator; they are not Stripe balances.
function creatorPoolMonth(month) {
  if (typeof month !== "string" || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return null;
  const start = new Date(month + "-01T00:00:00Z");
  const end = new Date(start); end.setUTCMonth(end.getUTCMonth() + 1);
  if (!Number.isFinite(+start) || +end > Date.now() || +start < Date.now() - 89 * 86400000) return null;
  return { start, end };
}
function allocateCreatorPool(rows, budget) {
  const total = rows.reduce((sum, row) => sum + BigInt(row.streams), 0n);
  if (!total) return [];
  const awards = rows.map(row => {
    const share = BigInt(budget) * BigInt(row.streams);
    return { creatorId: row.creator_id, streams: Number(row.streams), amountOre: Number(share / total), remainder: share % total };
  });
  awards.sort((a,b) => a.remainder === b.remainder ? a.creatorId.localeCompare(b.creatorId) : a.remainder > b.remainder ? -1 : 1);
  let leftover = budget - awards.reduce((sum, row) => sum + row.amountOre, 0);
  for (const row of awards) if (leftover > 0) { row.amountOre++; leftover--; }
  return awards.map(({remainder, ...row}) => row);
}
function creatorPoolRequest(body) {
  const period = creatorPoolMonth(body.month);
  const budget = body.budgetOre;
  return period && Number.isSafeInteger(budget) && budget > 0 && budget <= 100000000 ? { ...period, budget, month: body.month } : null;
}
async function creatorPoolPreview(client, config) {
  const accounts = readUsers();
  const eligible = readSongs().filter(song => song.status === "approved" && song.aiGenerated === true && song.rightsConfirmedAt &&
    (song.ownerId || song.uploadedBy) && accounts.some(account => account.id === (song.ownerId || song.uploadedBy) && !account.banned));
  const rows = await client.query(`SELECT creator_id, COUNT(*)::int AS streams FROM creator_listens
    WHERE listened_at >= $1 AND listened_at < $2 AND song_id = ANY($3::text[]) GROUP BY creator_id ORDER BY creator_id`,
    [config.start, config.end, eligible.map(song => song.id)]);
  const awards = allocateCreatorPool(rows.rows, config.budget);
  const fingerprint = crypto.createHash("sha256").update(JSON.stringify([config.month, config.budget, awards])).digest("hex");
  return { awards, fingerprint };
}
app.post("/api/admin/creator-pools/preview", auth, masterOnly, async (request, response) => {
  const config = creatorPoolRequest(request.body || {});
  if (!postgres || !config) return response.status(400).json({ error: "Enter a completed UTC month within the retained 90-day history and a positive budget." });
  if ((await postgres.query("SELECT 1 FROM creator_pool_periods WHERE month=$1", [config.month])).rowCount)
    return response.status(409).json({ error: "This month already has a published pool." });
  const result = await creatorPoolPreview(postgres, config);
  response.json({ ...result, awards: result.awards.map(row => ({ ...row, name: creatorProfile(readUsers().find(user => user.id === row.creatorId))?.name || "D50 Artist" })) });
});
app.post("/api/admin/creator-pools/publish", auth, masterOnly, async (request, response) => {
  const config = creatorPoolRequest(request.body || {});
  if (!postgres || !config) return response.status(400).json({ error: "Invalid pool." });
  const client = await postgres.connect();
  try {
    await client.query("BEGIN");
    const result = await creatorPoolPreview(client, config);
    if (!result.awards.length || result.fingerprint !== request.body.fingerprint) {
      await client.query("ROLLBACK");
      return response.status(409).json({ error: "No eligible streams or the preview changed. Preview again." });
    }
    const inserted = await client.query("INSERT INTO creator_pool_periods(month,budget_ore,published_by) VALUES($1,$2,$3) ON CONFLICT DO NOTHING RETURNING month", [config.month, config.budget, request.user.id]);
    if (!inserted.rowCount) {
      await client.query("ROLLBACK");
      return response.status(409).json({ error: "This month is already published." });
    }
    for (const row of result.awards)
      await client.query("INSERT INTO creator_pool_awards(month,creator_id,streams,amount_ore) VALUES($1,$2,$3,$4)", [config.month,row.creatorId,row.streams,row.amountOre]);
    await client.query("COMMIT");
    response.json({ ok: true });
  } catch (error) { await client.query("ROLLBACK").catch(()=>{}); throw error; }
  finally { client.release(); }
});
app.get("/api/creator/earnings", auth, async (request,response) => {
  if (!postgres) return response.status(503).json({ error: "Earnings require PostgreSQL." });
  const result = await postgres.query("SELECT month, streams, amount_ore, approved_at, paid_at FROM creator_pool_awards WHERE creator_id=$1 ORDER BY month DESC", [request.user.id]);
  response.setHeader("Cache-Control","no-store");
  response.json(result.rows);
});
app.get("/api/admin/creator-pools", auth, masterOnly, async (_request,response) => {
  if (!postgres) return response.status(503).json({ error: "Earnings require PostgreSQL." });
  const result = await postgres.query("SELECT a.*, p.budget_ore FROM creator_pool_awards a JOIN creator_pool_periods p USING(month) ORDER BY month DESC, amount_ore DESC");
  const accounts = readUsers();
  response.json(result.rows.map(row => {
    const account = accounts.find(user => user.id === row.creator_id);
    return { ...row, name: creatorProfile(account)?.name || "Unavailable creator", email: account?.email || "", eligible: Boolean(account && !account.banned) };
  }));
});
app.post("/api/admin/creator-pools/decision", auth, masterOnly, async (request,response) => {
  const { month, creatorId, action, amountOre, reference } = request.body || {};
  if (!postgres || !["approve","paid"].includes(action) || typeof month !== "string" || typeof creatorId !== "string" ||
      !Number.isSafeInteger(amountOre) || amountOre <= 0 ||
      (action === "paid" && (typeof reference !== "string" || !reference.trim() || reference.length > 120)))
    return response.status(400).json({ error: "Invalid payout decision." });
  if (action === "approve" && !readUsers().some(user => user.id === creatorId && !user.banned))
    return response.status(409).json({ error: "Creator unavailable; review rights and eligibility." });
  const result = action === "approve"
    ? await postgres.query("UPDATE creator_pool_awards SET approved_at=NOW(), approved_by=$4 WHERE month=$1 AND creator_id=$2 AND amount_ore=$3 AND approved_at IS NULL AND paid_at IS NULL", [month,creatorId,amountOre,request.user.id])
    : await postgres.query("UPDATE creator_pool_awards SET paid_at=NOW(), paid_by=$4,payment_reference=$5 WHERE month=$1 AND creator_id=$2 AND amount_ore=$3 AND approved_at IS NOT NULL AND paid_at IS NULL", [month,creatorId,amountOre,request.user.id,reference.trim()]);
  if (!result.rowCount) return response.status(409).json({ error: "This award changed or was already recorded." });
  response.json({ok:true});
});

app.post("/api/admin/affiliate/commission", auth, masterOnly, async (request, response) => {
  if (!postgres) return response.status(503).json({ error: "Manual payout records require PostgreSQL." });
  const { action, sessionId, amount, reference } = request.body || {};
  const paymentReference = typeof reference === "string" ? reference.trim() : "";
  if (typeof sessionId !== "string" || !/^cs_[A-Za-z0-9_]{1,200}$/.test(sessionId) ||
      !Number.isSafeInteger(amount) || amount <= 0 || amount > 288 ||
      !["approve", "paid"].includes(action) ||
      (action === "paid" && (!paymentReference || paymentReference.length > 120)))
    return response.status(400).json({ error: "Invalid commission decision or payment reference." });
  const result = action === "approve"
    ? await postgres.query(`UPDATE affiliate_commissions
        SET approved_amount = $2, approved_by = $3, approved_at = NOW()
        WHERE session_id = $1 AND commission_amount = $2 AND paid_amount = 0
          AND approved_amount IS DISTINCT FROM $2`, [sessionId, amount, request.user.id])
    : await postgres.query(`UPDATE affiliate_commissions
        SET paid_amount = $2, paid_by = $3, paid_at = NOW(), payment_reference = $4
        WHERE session_id = $1 AND commission_amount = $2
          AND approved_amount = $2 AND paid_amount = 0`, [sessionId, amount, request.user.id, paymentReference]);
  if (!result.rowCount)
    return response.status(409).json({ error: "This commission changed or was already recorded. Refresh and review it again." });
  response.json({ ok: true });
});

app.post("/api/admin/affiliate/remove", auth, masterOnly, async (request, response) => {
  const userId = sanitizeText(request.body.userId, 80);
  const users = readUsers();
  const affiliate = users.find((entry) => entry.id === userId);
  if (!affiliate?.isAffiliate || !affiliate.affiliateCode)
    return response.status(404).json({ error: "Approved affiliate not found." });
  if (affiliate.stripePromotionCodeId && !stripe)
    return response.status(503).json({
      error: "Stripe is required to deactivate this creator's older promotion code.",
    });
  try {
    if (affiliate.stripePromotionCodeId)
      await stripe.promotionCodes.update(affiliate.stripePromotionCodeId, {
        active: false,
      });
    affiliate.isAffiliate = false;
    affiliate.affiliateCode = null;
    affiliate.stripePromotionCodeId = null;
    affiliate.referralCount = 0;
    affiliate.affiliateReferralSessionIds = [];
    affiliate.affiliateApplication = {
      ...affiliate.affiliateApplication,
      status: "revoked",
      revokedAt: Date.now(),
      revokedBy: request.user.id,
    };
    await writeUsers(users);
    response.json({ removed: true, userId });
  } catch (error) {
    console.error("Affiliate removal failed:", error.message);
    response.status(502).json({
      error: "Could not finish removing the affiliate. Check the Render logs and retry.",
    });
  }
});

app.post(
  "/api/admin/affiliate/reject",
  auth,
  masterOnly,
  async (request, response) => {
    const userId = sanitizeText(request.body.userId, 80);
    const users = readUsers();
    const applicant = users.find((entry) => entry.id === userId);
    if (!applicant || applicant.affiliateApplication?.status !== "pending")
      return response.status(404).json({
        error: "Pending affiliate application not found.",
      });
    applicant.isAffiliate = false;
    applicant.affiliateApplication = {
      ...applicant.affiliateApplication,
      hasApplied: true,
      status: "rejected",
      reviewedAt: Date.now(),
      reviewedBy: request.user.id,
    };
    await writeUsers(users);
    response.json({ rejected: true, userId });
  },
);

const MASTER_ADMIN_UI_FRAGMENT = `
<div id="adminHubModal" class="modal" hidden>
  <div class="modal-card admin-hub-card">
    <button class="modal-close" type="button" aria-label="Close">×</button>
    <p class="eye">MASTER ADMIN CONTROL</p>
    <h1>Reports &amp; Bans</h1><section class="admin-queue-section"><h2>Moderation decisions</h2><div id="reportDecisionsPanel" class="admin-hub-panel"></div></section>
    <section class="admin-queue-section free-user-report-section">
      <h2>Active Report Queue (Free User Reports)</h2>
      <div id="freeUserReportsPanel" class="admin-hub-panel free-user-reports-panel"></div>
    </section>
    <section class="admin-queue-section">
      <button id="recoveryReviewButton" type="button" class="admin-hub-button">Review older or recovered tracks (<span id="recoveryReviewCount">0</span>)</button>
    </section>
    <div class="admin-hub-board">
      <section class="admin-hub-column reports-column">
        <div class="admin-queue-section">
          <h2>Active Report Queue</h2>
          <div id="activeReportsPanel" class="admin-hub-panel"></div>
        </div>
        <div class="admin-queue-section saved-archive-section">
          <h2>Saved Reports Archive</h2>
          <div id="savedReportsPanel" class="admin-hub-panel"></div>
        </div>
      </section>
      <section class="admin-hub-column bans-column">
        <div class="bans-column-heading">
          <h2>Active Platform Bans</h2>
          <button id="manualBanButton" class="ban-account-button" type="button">+ Ban an email</button>
        </div>
        <div id="bansPanel" class="admin-hub-panel"></div>
        <div class="admin-queue-section admin-access-blocks-section">
          <h2>Admin Access Blocks</h2>
          <div id="adminBlockedPanel" class="admin-hub-panel"></div>
        </div>
      </section>
    </div>
    <section class="admin-queue-section affiliate-applications-section">
      <p class="eye">PARTNER PROGRAM</p>
      <h2>Affiliate Applications Queue</h2>
      <div id="affiliateApplicationsPanel" class="admin-hub-panel affiliate-applications-panel"></div>
      <h2>Approved affiliate codes</h2>
      <div id="approvedAffiliatesPanel" class="admin-hub-panel affiliate-applications-panel"></div>
    </section>
    <section class="admin-queue-section">
      <p class="eye">D50 PAYMENTS</p>
      <h2>Money made</h2>
      <div id="adminEarningsPanel" class="admin-hub-panel" aria-live="polite"></div>
      <h2>Creator music revenue pool</h2>
      <div id="creatorPoolPanel" class="admin-hub-panel"></div>
      <h2>Verified artists</h2><div id="artistVerificationPanel" class="admin-hub-panel"></div>
      <h2>Account deletion requests</h2><div id="privacyRequestsPanel" class="admin-hub-panel"></div>
    </section>
    <section class="admin-code-generator">
      <p class="eye">SECURE ROLE MANAGEMENT</p>
      <h2>ADMIN ACCESS CODES GENERATOR</h2>
      <form id="adminCodeForm" class="admin-code-form">
        <label>Custom invite code<input id="adminCodeInput" maxlength="64" autocomplete="off" required /></label>
        <button class="primary-button" type="submit">Create Invite Code</button>
      </form>
      <p id="adminCodeMessage" class="form-message"></p>
      <div id="adminCodesPanel" class="admin-codes-panel"></div>
    </section>
    <section class="admin-code-generator premium-code-generator">
      <p class="eye">PREMIUM MEMBERSHIP MANAGEMENT</p>
      <h2>PREMIUM CODES GENERATOR</h2>
      <form id="premiumCodeForm" class="admin-code-form premium-code-form">
        <label>Custom premium code<input id="premiumCodeInput" maxlength="64" autocomplete="off" required /></label>
        <label>Duration (Days)<input id="premiumCodeDuration" type="number" min="1" max="3650" step="1" value="30" required /></label>
        <button class="primary-button premium-code-create" type="submit">Create Premium Code</button>
      </form>
      <p id="premiumCodeMessage" class="form-message"></p>
      <div class="premium-code-table-heading" aria-hidden="true">
        <span>Generated Premium Code</span><span>Duration Days</span><span>Status</span><span>Action</span>
      </div>
      <div id="premiumCodesPanel" class="admin-codes-panel premium-codes-panel"></div>
    </section>
    <p id="adminHubMessage" class="form-message"></p>
  </div>
</div>
<div id="freeUploadsModal" class="modal" hidden>
  <div class="modal-card free-uploads-card">
    <button class="modal-close" type="button" aria-label="Close">×</button>
    <p class="eye">MASTER ADMIN REVIEW</p>
    <h1>Older and recovered tracks</h1>
    <p>Review tracks left pending by older versions or the R2 recovery tool. New uploads publish immediately.</p>
    <div id="freeUploadsList" class="free-uploads-list"></div>
    <p id="freeUploadsMessage" class="form-message"></p>
    <audio id="pendingPreviewAudio" preload="metadata"></audio>
  </div>
</div>
<div id="banAccountModal" class="modal" hidden>
  <div class="modal-card ban-account-card">
    <button class="modal-close" type="button" aria-label="Close">×</button>
    <p class="eye">MASTER ADMIN MODERATION</p>
    <h1>Ban Account</h1>
    <p id="banAccountTargetText">Choose the account and record the moderation decision.</p>
    <form id="banAccountForm">
      <label id="banAccountEmailLabel">Account email<input id="banAccountEmail" type="email" autocomplete="off" required /></label>
      <label>Ban Identifier / Reference Name<input id="banAccountReference" maxlength="80" placeholder="For example: Spammer" required /></label>
      <label>Official Ban Reason<textarea id="banAccountReason" maxlength="500" placeholder="Describe the rule violation" required></textarea></label>
      <button class="primary-button">Ban this account</button>
    </form>
    <p id="banAccountMessage" class="form-message"></p>
  </div>
</div>`;

app.get("/api/admin/ui", auth, masterOnly, (_request, response) => {
  response.setHeader("Cache-Control", "private, no-store, max-age=0");
  response.setHeader("Pragma", "no-cache");
  response.type("html").send(MASTER_ADMIN_UI_FRAGMENT);
});

app.get("/api/admin/access-codes", auth, masterOnly, (_request, response) => {
  response.json(
    readCodes()
      .slice()
      .sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0)),
  );
});

app.post("/api/admin/access-codes", auth, masterOnly, async (request, response) => {
  const code = sanitizeText(request.body.code, 64);
  if (code.length < 4)
    return response.status(400).json({
      error: "Invite codes must contain at least 4 characters.",
    });
  if (code === ADMIN_MASTER_PIN)
    return response.status(409).json({
      error: "That code is reserved for Master Admin access.",
    });
  const codes = readCodes();
  if (codes.some((entry) => entry.code === code))
    return response.status(409).json({ error: "That invite code already exists." });
  const entry = {
    id: crypto.randomUUID(),
    code,
    status: "active",
    createdAt: Date.now(),
    createdByUserId: request.user.id,
  };
  codes.push(entry);
  await writeCodes(codes);
  response.status(201).json(entry);
});

app.delete("/api/admin/access-codes/:id", auth, masterOnly, async (request, response) => {
  const codes = readCodes();
  const code = codes.find((entry) => entry.id === request.params.id);
  if (!code)
    return response.status(404).json({ error: "Invite code not found." });
  const users = readUsers();
  users.forEach((account) => {
    if (account.freeAdminCodeId !== code.id) return;
    account.adminMode = false;
    account.isAdmin = false;
    if (account.role === "admin") account.role = "user";
    delete account.freeAdminCodeId;
  });
  await Promise.all([
    writeCodes(codes.filter((entry) => entry.id !== code.id)),
    writeUsers(users),
  ]);
  response.status(204).end();
});

app.get("/api/admin/premium-codes", auth, masterOnly, async (_request, response) => {
  try {
    response.json(await listPremiumCodes());
  } catch (error) {
    console.error("Premium codes could not be loaded:", error.message);
    response.status(500).json({ error: "Premium codes could not be loaded." });
  }
});

app.post("/api/admin/create-premium-code", auth, masterOnly, async (request, response) => {
  const code = normalizeRedeemableCode(request.body.code);
  const durationDays = Number(request.body.durationDays);
  if (code.length < 4)
    return response.status(400).json({
      error: "Premium codes must contain at least 4 characters.",
    });
  if (!Number.isSafeInteger(durationDays) || durationDays < 1 || durationDays > 3650)
    return response.status(400).json({
      error: "Duration must be a whole number from 1 to 3650 days.",
    });
  if (code === normalizeRedeemableCode(ADMIN_MASTER_PIN))
    return response.status(409).json({
      error: "That code is reserved for Master Admin access.",
    });
  if (readCodes().some((entry) => normalizeRedeemableCode(entry.code) === code))
    return response.status(409).json({
      error: "That code is already used by the Admin Access generator.",
    });
  if (
    readUsers().some((account) =>
      familyTokensFor(account).some(
        (entry) => normalizeRedeemableCode(entry.code) === code,
      ),
    )
  )
    return response.status(409).json({
      error: "That code is already used by a family invitation.",
    });
  try {
    const entry = await createPremiumCodeRecord(code, durationDays);
    response.status(201).json(entry);
  } catch (error) {
    if (error.code === "23505")
      return response.status(409).json({ error: "That Premium code already exists." });
    console.error("Premium code creation failed:", error.message);
    response.status(500).json({ error: "The Premium code could not be created." });
  }
});

app.delete("/api/admin/premium-codes/:id", auth, masterOnly, async (request, response) => {
  try {
    if (!(await deletePremiumCodeRecord(request.params.id)))
      return response.status(404).json({ error: "Premium code not found." });
    response.status(204).end();
  } catch (error) {
    console.error("Premium code revocation failed:", error.message);
    response.status(500).json({ error: "The Premium code could not be revoked." });
  }
});
app.post("/api/reports", auth, reporterOnly, async (request, response) => {
  const itemType = sanitizeText(request.body.itemType, 30);
  const itemId = sanitizeText(request.body.itemId, 80);
  const submittedItemName = sanitizeText(request.body.itemName, 120);
  const reason = sanitizeText(request.body.reason, 500);
  if (!itemId || !submittedItemName || !["song", "category"].includes(itemType))
    return response.status(400).json({
      error: "Choose a valid song or category to report.",
    });
  if (!reason)
    return response.status(400).json({
      error: "Tell us why you are reporting this content.",
    });
  const reportedItem =
    itemType === "song"
      ? readSongs().find((song) => song.id === itemId)
      : readCategories().find((category) => category.id === itemId);
  if (!reportedItem)
    return response.status(404).json({
      error: `That ${itemType} is no longer available.`,
    });
  const itemName = itemType === "song" ? reportedItem.title : reportedItem.name;
  const reportedUserId =
    reportedItem.ownerId || reportedItem.uploadedBy || null;
  const reportedUser = reportedUserId
    ? readUsers().find((item) => item.id === reportedUserId)
    : null;
  const type = itemType === "song" ? "broken-track" : "incorrect-category";
  const message = reason;
  const report = {
    id: crypto.randomUUID(),
    type: ["broken-track", "incorrect-category", "bad-behavior"].includes(type)
      ? type
      : "other",
    message,
    itemType,
    itemId,
    itemName,
    reason,
    songId: itemType === "song" ? itemId : null,
    reportedUserId,
    reportedUserEmail: reportedUser?.email || null,
    reporterId: request.user.id,
    reporterEmail: request.user.email,
    remembered: false,
    createdAt: Date.now(),
  };
  const reports = readReports();
  reports.push(report);
  await writeReports(reports);
  response.status(201).json(report);
});
app.post("/api/reports/submit", optionalAuth, async (request, response) => {
  const itemId = sanitizeText(request.body.itemId, 80);
  const reason = sanitizeText(request.body.reason, 500);
  const electronicSignature = sanitizeText(request.body.electronicSignature, 120);
  const noticeEmail = sanitizeText(request.body.noticeEmail, 254);
  const userDeclaration = request.body.userDeclaration === true;
  if (!reason)
    return response.status(400).json({
      code: "REPORT_REASON_REQUIRED",
      error: "A written reason is required before sending a report.",
    });
  if (!itemId)
    return response.status(400).json({
      code: "REPORT_SONG_REQUIRED",
      error: "Select a song to report.",
    });
  if (electronicSignature.length < 2)
    return response.status(400).json({
      code: "REPORT_SIGNATURE_REQUIRED",
      error: "Type your full legal name as an electronic signature.",
    });
  if (!userDeclaration)
    return response.status(400).json({
      code: "REPORT_DECLARATION_REQUIRED",
      error: "Confirm that your notice is accurate and complete to the best of your knowledge.",
    });
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(noticeEmail))
    return response.status(400).json({
      code: "REPORT_EMAIL_REQUIRED",
      error: "Enter a valid contact email for this notice.",
    });
  const song = readSongs().find((entry) => entry.id === itemId);
  if (!song)
    return response.status(404).json({
      error: "That song is no longer available.",
    });
  const users = readUsers();
  const reportedUserId = song.ownerId || song.uploadedBy || null;
  const reportedUser = reportedUserId
    ? users.find((entry) => entry.id === reportedUserId)
    : null;
  const isFreeOrGuest = !request.user || !request.user.paid;
  const reporterIp = sanitizeText(
    request.ip || request.socket?.remoteAddress || "Unknown IP",
    100,
  );
  const report = {
    id: crypto.randomUUID(),
    type: "song-report",
    message: reason,
    itemType: "song",
    itemId: song.id,
    itemName: song.title,
    reason,
    electronicSignature,
    userDeclaration,
    noticeEmail,
    contentUrl: song.url,
    songId: song.id,
    reportedUserId,
    reportedUserEmail: reportedUser?.email || null,
    reporterId: request.user?.id || null,
    reporterEmail: noticeEmail,
    reporterIp: request.user ? null : reporterIp,
    senderDisplay: noticeEmail,
    queueType: isFreeOrGuest ? "free_user_active" : "standard_active",
    remembered: false,
    createdAt: Date.now(),
  };
  const reports = readReports();
  reports.push(report);
  await writeReports(reports);
  response.status(201).json(report);
});
app.get("/api/privacy/my-notices", auth, (request,response) => {
  response.setHeader("Cache-Control","private, no-store");
  response.json(readReports().filter(report=>report.reporterId===request.user.id).map(report=>({
    id:report.id,itemName:report.itemName,createdAt:report.createdAt,
    decision:report.decision?{outcome:report.decision.outcome,reason:report.decision.reason,at:report.decision.at}:null
  })));
});
app.get("/api/reports", auth, masterOnly, (request, response) => {
  const users = readUsers();
  const emailById = new Map(users.map((item) => [item.id, item.email]));
  response.json(
    readReports()
      .sort((a, b) => b.createdAt - a.createdAt)
      .map((report) => ({
        ...report,
        reportedUserEmail:
          report.reportedUserEmail ||
          emailById.get(report.reportedUserId) ||
          null,
      })),
  );
});
app.patch("/api/admin/boost", auth, masterOnly, async (request, response) => {
  const itemType = sanitizeText(request.body.itemType, 20);
  const itemId = sanitizeText(request.body.itemId, 80);
  const tier = sanitizeText(request.body.tier, 10);
  if (!itemId || !["song", "category"].includes(itemType))
    return response.status(400).json({ error: "Choose a valid item." });
  if (!['gold', 'silver'].includes(tier))
    return response.status(400).json({ error: "Choose Gold or Silver Boost." });
  const records = itemType === "song" ? readSongs() : readCategories();
  const item = records.find((record) => record.id === itemId);
  if (!item)
    return response.status(404).json({ error: "That item no longer exists." });
  const field = tier === "gold" ? "goldBoostUntil" : "silverBoostUntil";
  const flag = tier === "gold" ? "hasGold" : "hasSilver";
  const active =
    Boolean(item[flag] || Number(item[field]) > Date.now()) &&
    (!item[field] || Number(item[field]) > Date.now());
  item[flag] = !active;
  item[field] = active ? null : Date.now() + 5 * 60 * 60 * 1000;
  if (itemType === "song") await writeSongs(records);
  else await writeCategories(records);
  if (!active && item.ownerId) {
    const users = readUsers();
    const owner = users.find((candidate) => candidate.id === item.ownerId);
    if (owner) {
      const awardField =
        tier === "gold" ? "goldFeatureAwards" : "silverFeatureAwards";
      const countField =
        tier === "gold" ? "adminFeatures" : "adminSilverFeatures";
      const awardKey = `${itemType}:${item.id}`;
      const awards = new Set(
        Array.isArray(owner[awardField]) ? owner[awardField] : [],
      );
      if (!awards.has(awardKey)) {
        awards.add(awardKey);
        owner[awardField] = [...awards];
        owner[countField] = Number(owner[countField] || 0) + 1;
        await writeUsers(users);
      }
    }
  }
  response.json(
    itemType === "song"
      ? publicSong(item, request.user)
      : publicCategory(item, request.user),
  );
});
app.patch(
  "/api/reports/:id/remember",
  auth,
  masterOnly,
  async (request, response) => {
    const reports = readReports();
    const report = reports.find((item) => item.id === request.params.id);
    if (!report)
      return response.status(404).json({ error: "Report not found." });
    report.remembered = Boolean(request.body.remembered);
    report.updatedAt = Date.now();
    await writeReports(reports);
    response.json(report);
  },
);
app.post("/api/reports/:id/decision", auth, masterOnly, async (request,response) => {
  const reports=readReports(), report=reports.find(item=>item.id===request.params.id);
  const reason=sanitizeText(request.body.reason,1000), outcome=request.body.outcome;
  if (!report || report.decision || !reason || !["removed","dismissed"].includes(outcome)) return response.status(400).json({error:"An unresolved report and decision reason are required."});
  if (outcome==="removed" && readSongs().some(song=>song.id===(report.songId || report.itemId))) return response.status(409).json({error:"Remove the reported track first."});
  report.decision={outcome,reason,at:Date.now(),by:request.user.id};
  await writeReports(reports); response.json({ok:true});
});
app.delete("/api/reports/:id", auth, masterOnly, (_request,response) => response.status(409).json({error:"Record a moderation decision instead of deleting the report."}));
app.get("/api/admin/reports-bans", auth, masterOnly, (request, response) => {
  const users = readUsers();
  const bannedUsers = users
    .filter((user) => user.banned)
    .map((user) => ({
      id: user.id,
      email: user.email,
      bannedAt: user.bannedAt || null,
      banReference: user.banReference || "Banned account",
      banReason: user.banReason || "No reason recorded",
    }));
  const adminBlockedUsers = users
    .filter(
      (user) =>
        user.isAdminBanned || Number(user.adminLockedUntil || 0) > Date.now(),
    )
    .map((user) => ({
      id: user.id,
      email: user.email,
      failedAttempts: Number(user.adminFailedAttempts || 0),
      isAdminBanned: Boolean(user.isAdminBanned),
      adminLockedUntil: Number(user.adminLockedUntil || 0) || null,
      adminBannedAt: Number(user.adminBannedAt || 0) || null,
    }));
  response.json({
    reports: readReports().sort((a, b) => b.createdAt - a.createdAt),
    bannedUsers,
    adminBlockedUsers,
  });
});
app.post("/api/admin/users/ban", auth, masterOnly, async (request, response) => {
  const userId = sanitizeText(request.body.userId, 80);
  const email = String(request.body.email || "").trim().toLowerCase();
  const banReference = sanitizeText(request.body.banReference, 80);
  const banReason = sanitizeText(request.body.banReason, 500);
  if (!banReference || !banReason)
    return response.status(400).json({
      error: "Enter both a ban reference name and an official ban reason.",
    });
  const users = readUsers();
  const user = users.find(
    (item) => (userId && item.id === userId) || (email && item.email === email),
  );
  if (!user) return response.status(404).json({ error: "User not found." });
  if (user.id === request.user.id)
    return response.status(400).json({ error: "You cannot ban your own account." });
  user.banned = true;
  user.bannedAt = Date.now();
  user.banReference = banReference;
  user.banReason = banReason;
  user.adminMode = false;
  await writeUsers(users);
  response.json({
    id: user.id,
    email: user.email,
    banned: true,
    bannedAt: user.bannedAt,
    banReference: user.banReference,
    banReason: user.banReason,
  });
});
app.post(
  "/api/admin/users/:id/unban",
  auth,
  masterOnly,
  async (request, response) => {
    const users = readUsers();
    const user = users.find((item) => item.id === request.params.id);
    if (!user) return response.status(404).json({ error: "User not found." });
    user.banned = false;
    user.bannedAt = null;
    user.banReference = null;
    user.banReason = null;
    await writeUsers(users);
    response.json({ id: user.id, email: user.email, banned: false });
  },
);

app.get("/api/share/song/:id", optionalAuth, (request,response)=>{
  const catalog=discoveryCatalog();
  const song=catalog.tracks.find(item=>item.id===request.params.id);
  if(!song)return response.status(404).json({error:"Song unavailable."});
  response.setHeader("Cache-Control","private, no-store");
  response.json(publicSong(song,request.user,catalog.accounts));
});
app.get("/api/share/qr/:kind/:id", (request,response)=>{
  const {kind,id}=request.params;
  const catalog=discoveryCatalog();
  const valid=kind==="song"?catalog.tracks.some(item=>item.id===id):kind==="artist"?catalog.accounts.some(account=>account.id===id&&!account.banned&&(account.creatorProfile||catalog.tracks.some(song=>(song.ownerId||song.uploadedBy)===id))):false;
  if(!valid)return response.status(404).end();
  const url=new URL("https://d50-music.com/");
  url.searchParams.set(kind,id);
  const QRCode=require("./vendor/QRCode");
  const qr=new QRCode(-1,1);qr.addData(url.href);qr.make();
  const size=qr.getModuleCount(), paths=[];
  for(let y=0;y<size;y++)for(let x=0;x<size;x++)if(qr.isDark(y,x))paths.push(`M${x+4} ${y+4}h1v1h-1z`);
  response.setHeader("Cache-Control","no-store");
  response.type("image/svg+xml").send(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size+8} ${size+8}" shape-rendering="crispEdges"><rect width="100%" height="100%" fill="white"/><path fill="black" d="${paths.join("")}"/></svg>`);
});

function discoveryCatalog() {
  const accounts = readUsers();
  const allowed = new Set(accounts.filter(account => !account.banned).map(account => account.id));
  const tracks = readSongs().filter(song => (!song.status || song.status === "approved") && allowed.has(song.ownerId || song.uploadedBy));
  return {accounts, tracks};
}
function followedArtists(account) {
  return Array.isArray(account?.followedCreatorIds) ? account.followedCreatorIds : [];
}
const MUSIC_GENRES = Object.freeze(["Pop","Electronic","House","Techno","Trance","Drum & Bass","Hip-Hop & Rap","Rock","Metal","R&B & Soul","Jazz","Classical","Ambient","Cinematic","Country","Folk","Reggae","Latin","Other"]);
function musicGenre(value) {
  return MUSIC_GENRES.includes(value) ? value : "";
}
function songOwner(song) { return song.ownerId || song.uploadedBy; }
function genreOf(song) { return musicGenre(song.genre); }
function recommendationMix(candidates, score, rank, limit=20) {
  const ranked=candidates.map(song=>({song,score:score(song)}))
    .sort((a,b)=>b.score-a.score||rank(a.song,b.song));
  // Prioritize different artists, then fill unused slots with remaining tracks.
  const selected=[], deferred=[], counts=new Map();
  for(const {song} of ranked) {
    const owner=songOwner(song), count=counts.get(owner)||0;
    if(count>=2) { deferred.push(song); continue; }
    counts.set(owner,count+1); selected.push(song);
    if(selected.length===limit) return selected;
  }
  return selected.concat(deferred.slice(0,limit-selected.length));
}
app.get("/api/discovery", optionalAuth, async (request,response) => {
  const {accounts,tracks} = discoveryCatalog();
  const following = new Set(followedArtists(request.user));
  const query = sanitizeText(request.query.q,80).toLowerCase();
  const genre = musicGenre(request.query.genre);
  if(request.query.genre && !genre && request.query.genre!=="untagged") return response.status(400).json({error:"Unknown genre."});
  const relatedId=typeof request.query.related==="string"?request.query.related:"";
  const related=relatedId?tracks.find(song=>song.id===relatedId):null;
  if(relatedId&&!related) return response.status(404).json({error:"Track unavailable."});
  const browse=Boolean(request.query.mode==="tracks" || genre || request.query.genre==="untagged" || related);
  const homeMode=request.query.mode==="home";
  const lightweight = request.query.mode === "following" || request.query.mode === "artists" || Boolean(query) || browse;
  const liked = lightweight || !request.user ? [] : tracks.filter(song => (song.likedBy || []).includes(request.user.id) && songOwner(song)!==request.user.id);
  const likedCreators = new Set(liked.map(songOwner));
  const likedCategories = new Set(liked.flatMap(song => song.categoryIds || []));
  const likedGenres = new Set(liked.map(genreOf).filter(Boolean));
  const counts = new Map(), genreCounts=new Map(), followerCounts = new Map(), likes=new Map();
  for (const account of accounts) if (!account.banned)
    for (const id of new Set(followedArtists(account))) followerCounts.set(id,(followerCounts.get(id)||0)+1);
  for (const song of tracks) {
    const id=songOwner(song);
    counts.set(id,(counts.get(id)||0)+1);
    const g=genreOf(song)||"untagged";
    genreCounts.set(g,(genreCounts.get(g)||0)+1);
    likes.set(song.id,new Set((song.likedBy||[]).filter(id=>id!==songOwner(song))).size);
  }
  const recent = new Map(), retainedStreams=new Map();
  if (postgres && !lightweight) {
    const result = await postgres.query(homeMode
      ? "SELECT song_id,COUNT(*) FILTER (WHERE listened_at >= NOW() - INTERVAL '7 days')::int AS streams,COUNT(*)::int AS retained FROM creator_listens WHERE listened_at >= NOW() - INTERVAL '90 days' GROUP BY song_id"
      : "SELECT song_id,COUNT(*)::int AS streams FROM creator_listens WHERE listened_at >= NOW() - INTERVAL '7 days' GROUP BY song_id");
    for (const row of result.rows) {recent.set(row.song_id,row.streams);retainedStreams.set(row.song_id,Number(row.retained||0));}
  }
  const accountsById = new Map(accounts.map(account=>[account.id,account]));
  const serialize = song => ({...publicSong(song,request.user,accountsById), chartStreams:recent.get(song.id)||0});
  const rank = (a,b) => (recent.get(b.id)||0)-(recent.get(a.id)||0) ||
    (likes.get(b.id)||0)-(likes.get(a.id)||0) ||
    Number(b.createdAt||0)-Number(a.createdAt||0) || a.id.localeCompare(b.id);
  if(homeMode) {
    const charts=[...tracks].sort(rank).slice(0,20);
    const hall=[...tracks].filter(song=>likes.get(song.id)>0).sort((a,b)=>(likes.get(b.id)||0)-(likes.get(a.id)||0)||Number(b.createdAt||0)-Number(a.createdAt||0)||a.id.localeCompare(b.id)).slice(0,20);
    const artistStreams=new Map(), latest=new Map();
    for(const song of tracks){const id=songOwner(song);artistStreams.set(id,(artistStreams.get(id)||0)+(recent.get(song.id)||0));latest.set(id,Math.max(latest.get(id)||0,Number(song.createdAt||0)));}
    const rising=accounts.filter(account=>!account.banned&&counts.has(account.id)).map(account=>({...creatorProfile(account),tracks:counts.get(account.id),followers:followerCounts.get(account.id)||0,streams:artistStreams.get(account.id)||0}))
      .sort((a,b)=>b.streams-a.streams||b.followers-a.followers||(latest.get(b.id)||0)-(latest.get(a.id)||0)||a.id.localeCompare(b.id)).slice(0,20);
    // Daily rotation is stable for all listeners; favor a diverse set of artists.
    const day=Math.floor(Date.now()/86400000);
    const gemRanks=new Map();
    const gemRank=song=>{if(!gemRanks.has(song.id))gemRanks.set(song.id,crypto.createHash("sha256").update(day+":"+song.id).digest("hex"));return gemRanks.get(song.id);};
    const gems=postgres?recommendationMix(tracks.filter(song=>Number(song.createdAt)>0&&Number(song.createdAt)<=Date.now()-7*86400000&&(retainedStreams.get(song.id)||0)<10),()=>0,(a,b)=>gemRank(a).localeCompare(gemRank(b))):[];
    const spotlights=MUSIC_GENRES.filter(name=>genreCounts.get(name)>0).sort((a,b)=>genreCounts.get(b)-genreCounts.get(a)||a.localeCompare(b)).slice(0,20).map(name=>({name,count:genreCounts.get(name)}));
    if(genreCounts.get("untagged"))spotlights.push({name:"untagged",count:genreCounts.get("untagged")});
    response.setHeader("Cache-Control","private, no-store");
    return response.json({charts:charts.map(serialize),hall:hall.map(serialize),rising,gems:gems.map(song=>({...serialize(song),recordedStreams:retainedStreams.get(song.id)||0})),spotlights:spotlights.slice(0,20),gemsAvailable:Boolean(postgres)});
  }
  const score = song => (following.has(songOwner(song))?5:0)+(likedCreators.has(songOwner(song))?3:0)+
    (likedGenres.has(genreOf(song))?3:0)+((song.categoryIds||[]).some(id=>likedCategories.has(id))?2:0);
  const reason = song => following.has(songOwner(song))?"Artist you follow":likedCreators.has(songOwner(song))?"Artist you like":
    likedGenres.has(genreOf(song))?"Genre you like":(song.categoryIds||[]).some(id=>likedCategories.has(id))?"Similar category":"Popular or recent on D50";
  const page=Math.max(1,Math.min(10000,Number.parseInt(request.query.page,10)||1)), limit=24;
  const trackPage=Math.max(1,Math.min(10000,Number.parseInt(request.query.trackPage,10)||1)), trackLimit=20;
  const artists = accounts.filter(account=>!account.banned && (counts.has(account.id)||account.creatorProfile))
    .map(account=>({...creatorProfile(account),tracks:counts.get(account.id)||0,followers:followerCounts.get(account.id)||0,following:following.has(account.id)}))
    .filter(artist=>!query || artist.name.toLowerCase().includes(query))
    .sort((a,b)=>b.followers-a.followers || b.tracks-a.tracks || a.id.localeCompare(b.id));
  const relatedCategories=new Set(related?.categoryIds||[]);
  const relatedScore=song=>(songOwner(song)===songOwner(related)?3:0)+(genreOf(related)&&genreOf(song)===genreOf(related)?5:0)+
    ((song.categoryIds||[]).some(id=>relatedCategories.has(id))?2:0);
  const matching=browse||query?tracks.filter(song=>{
    if(related && (song.id===related.id||!relatedScore(song))) return false;
    if(genre && genreOf(song)!==genre) return false;
    if(request.query.genre==="untagged" && genreOf(song)) return false;
    return !query || [song.title,creatorProfile(accountsById.get(songOwner(song)))?.name,genreOf(song)].some(value=>String(value||"").toLowerCase().includes(query));
  }).sort((a,b)=>(related?relatedScore(b)-relatedScore(a):0)||rank(a,b)):[];
  const recommendations=lightweight?[]:recommendationMix(tracks.filter(song=>!request.user||(!(song.likedBy||[]).includes(request.user.id)&&songOwner(song)!==request.user.id)),score,rank);
  response.setHeader("Cache-Control","private, no-store");
  response.json({
    artists:artists.slice((page-1)*limit,page*limit),hasMore:artists.length>page*limit,
    following:artists.filter(artist=>artist.following),
    genres:[...MUSIC_GENRES,"untagged"].map(name=>({name,count:genreCounts.get(name)||0})),
    relatedTitle:related?.title||"",
    charts:lightweight?[]:[...tracks].sort(rank).slice(0,20).map(serialize),
    newFromFollowing:lightweight?[]:tracks.filter(song=>following.has(songOwner(song))).sort((a,b)=>b.createdAt-a.createdAt).slice(0,20).map(serialize),
    recommended:recommendations.map(song=>({...serialize(song),recommendationReason:reason(song)})),
    searchTracks:matching.slice((trackPage-1)*trackLimit,trackPage*trackLimit).map(serialize),
    hasMoreTracks:matching.length>trackPage*trackLimit
  });
});
app.patch("/api/songs/:id/genre", auth, async (request,response)=>{
  const items=readSongs();
  const song=items.find(item=>item.id===request.params.id);
  if(!song || request.user.banned || (songOwner(song)!==request.user.id&&!isMasterAdmin(request.user)))
    return response.status(404).json({error:"Track unavailable."});
  if(typeof request.body.genre!=="string" || (request.body.genre!==""&&!musicGenre(request.body.genre)))
    return response.status(400).json({error:"Choose a valid genre."});
  song.genre=musicGenre(request.body.genre);
  await writeSongs(items);
  response.json(publicSong(song,request.user));
});
app.post("/api/creators/:id/follow", auth, async (request,response) => {
  const {accounts,tracks}=discoveryCatalog();
  const target=accounts.find(account=>account.id===request.params.id && !account.banned);
  if (request.user.banned || !target || target.id===request.user.id || (!target.creatorProfile && !tracks.some(song=>(song.ownerId||song.uploadedBy)===target.id)) || typeof request.body.follow !== "boolean")
    return response.status(400).json({error:"Artist unavailable or invalid follow request."});
  const account=accounts.find(item=>item.id===request.user.id);
  if (!account) return response.status(401).json({error:"Account unavailable."});
  const ids=new Set(followedArtists(account));
  if (request.body.follow && ids.size>=1000 && !ids.has(target.id)) return response.status(409).json({error:"Following limit reached."});
  if (request.body.follow) ids.add(target.id); else ids.delete(target.id);
  account.followedCreatorIds=[...ids];
  await writeUsers(accounts);
  response.json({following:ids.has(target.id),followers:accounts.filter(item=>!item.banned&&followedArtists(item).includes(target.id)).length});
});

function creatorReleases(account) {
  return Array.isArray(account?.musicReleases) ? account.musicReleases : [];
}
function releaseSummary(release, account, tracks) {
  const byId = new Map(tracks.map(song => [song.id,song]));
  const visible = release.trackIds.map(id=>byId.get(id)).filter(song=>song && (song.ownerId||song.uploadedBy)===account.id);
  return {id:release.id,title:release.title,type:release.type,releaseDate:release.releaseDate,creatorId:account.id,artistName:creatorProfile(account).name,trackCount:visible.length,coverUrl:visible.find(song=>song.coverUrl)?.coverUrl||null};
}
function validReleaseDate(value) {
  if(typeof value!=="string"||!/^\d{4}-\d{2}-\d{2}$/.test(value))return false;
  const date=new Date(value+"T00:00:00Z");
  return Number.isFinite(+date)&&date.toISOString().slice(0,10)===value&&value<=new Date().toISOString().slice(0,10);
}
app.get("/api/releases",optionalAuth,(request,response)=>{
  const {accounts,tracks}=discoveryCatalog();
  const releases=accounts.filter(account=>!account.banned).flatMap(account=>creatorReleases(account).map(release=>releaseSummary(release,account,tracks))).filter(release=>release.trackCount>0).sort((a,b)=>b.releaseDate.localeCompare(a.releaseDate)||a.id.localeCompare(b.id));
  response.setHeader("Cache-Control","no-store");
  const query=sanitizeText(request.query.q,80).toLowerCase();
  const filtered=releases.filter(item=>(request.query.type!=="album"||item.type==="album")&&(!query||[item.title,item.artistName].some(value=>String(value||"").toLowerCase().includes(query))));
  response.json(filtered.slice(0,24));
});
app.get("/api/releases/:id",optionalAuth,(request,response)=>{
  const catalog=discoveryCatalog();
  const account=catalog.accounts.find(account=>!account.banned&&creatorReleases(account).some(item=>item.id===request.params.id));
  const release=creatorReleases(account).find(item=>item.id===request.params.id);
  if(!release)return response.status(404).json({error:"Release unavailable."});
  const own=account.id===request.user?.id;
  const summary=releaseSummary(release,account,catalog.tracks);
  if(!summary.trackCount&&!own)return response.status(404).json({error:"Release unavailable."});
  const songs=visiblePlaylistTracks(release.trackIds,request.user,catalog).filter(song=>(song.ownerId||song.uploadedBy)===account.id);
  response.setHeader("Cache-Control","private, no-store");
  response.json({...summary,own,songs});
});
app.post("/api/releases",auth,async(request,response)=>{
  const {accounts,tracks}=discoveryCatalog();
  const account=accounts.find(item=>item.id===request.user.id&&!item.banned);
  const title=sanitizeText(request.body.title,100),type=request.body.type,releaseDate=request.body.releaseDate;
  const trackIds=Array.isArray(request.body.trackIds)?[...new Set(request.body.trackIds)]:[];
  const owned=new Set(tracks.filter(song=>(song.ownerId||song.uploadedBy)===request.user.id).map(song=>song.id));
  if(!account||!title||!["single","ep","album"].includes(type)||!validReleaseDate(releaseDate)||!trackIds.length||trackIds.length>100||trackIds.some(id=>typeof id!=="string"||!owned.has(id))||(type==="single"&&trackIds.length!==1))
    return response.status(400).json({error:"Choose a title, valid past or current date, and your own approved tracks. A single contains one track."});
  const releases=creatorReleases(account);
  const editId=request.body.id;
  if(editId&&!releases.some(item=>item.id===editId))return response.status(404).json({error:"Release unavailable."});
  if(!editId&&releases.length>=100)return response.status(409).json({error:"Release limit reached (100)."});
  const release={id:editId||crypto.randomUUID(),title,type,releaseDate,trackIds,updatedAt:Date.now()};
  account.musicReleases=[...releases.filter(item=>item.id!==release.id),release];await writeUsers(accounts);
  response.json(releaseSummary(release,account,tracks));
});
app.delete("/api/releases/:id",auth,async(request,response)=>{
  const accounts=readUsers(),account=accounts.find(item=>item.id===request.user.id);
  if(!account||!creatorReleases(account).some(item=>item.id===request.params.id))return response.status(404).json({error:"Release unavailable."});
  account.musicReleases=creatorReleases(account).filter(item=>item.id!==request.params.id);await writeUsers(accounts);response.json({ok:true});
});

app.get("/api/admin/artist-verification", auth, masterOnly, (_request,response)=>{
  const {accounts,tracks}=discoveryCatalog();
  const owners=new Set(tracks.map(song=>song.ownerId||song.uploadedBy));
  response.setHeader("Cache-Control","private, no-store");
  response.json(accounts.filter(account=>account.creatorProfile||owners.has(account.id)||account.artistVerification).map(account=>({
    ...creatorProfile(account),email:account.email,banned:!!account.banned,reason:account.artistVerification?.reason||""
  })));
});
app.post("/api/admin/artist-verification/:id",auth,masterOnly,async(request,response)=>{
  const accounts=readUsers(),account=accounts.find(item=>item.id===request.params.id);
  const reason=sanitizeText(request.body.reason,500);
  if(!account||typeof request.body.verified!=="boolean"||!reason||(request.body.verified&&(account.banned||!account.creatorProfile)))
    return response.status(400).json({error:"A public artist profile and a review reason are required."});
  account.artistVerification={verified:request.body.verified,reason,at:Date.now(),by:request.user.id};
  await writeUsers(accounts);response.json(creatorProfile(account));
});
app.get("/api/creator/overview",auth,async(request,response)=>{
  const {accounts,tracks}=discoveryCatalog(),id=request.user.id;
  const own=tracks.filter(song=>(song.ownerId||song.uploadedBy)===id);
  const followers=accounts.filter(account=>!account.banned&&followedArtists(account).includes(id)).length;
  const likes=own.reduce((sum,song)=>sum+new Set((song.likedBy||[]).filter(listener=>listener!==id)).size,0);
  const releaseCount=creatorReleases(request.user).filter(release=>releaseSummary(release,request.user,own).trackCount>0).length;
  let streams=0;
  if(postgres){const result=await postgres.query("SELECT COUNT(*)::int AS total FROM creator_listens WHERE creator_id=$1 AND song_id=ANY($2::text[]) AND listened_at>=NOW()-INTERVAL '30 days'",[id,own.map(song=>song.id)]);streams=result.rows[0]?.total||0;}
  response.setHeader("Cache-Control","private, no-store");
  response.json({followers,likes,tracks:own.length,releases:releaseCount,streams,verified:creatorProfile(request.user).verified});
});
app.get("/api/notifications",auth,async(request,response)=>{
  const id=request.user.id,{accounts,tracks}=discoveryCatalog(),following=new Set(followedArtists(request.user)),items=[];
  const cutoff=Date.now()-30*86400000;
  for(const song of tracks)if(following.has(song.ownerId||song.uploadedBy)&&Number(song.createdAt)>=cutoff){
    const artist=accounts.find(account=>account.id===(song.ownerId||song.uploadedBy));
    items.push({id:"song:"+song.id,at:Number(song.createdAt),text:creatorProfile(artist).name+" uploaded "+song.title,artistId:artist.id});
  }
  for(const account of accounts)if(!account.banned&&following.has(account.id))for(const release of creatorReleases(account)){
    if(Number(release.updatedAt)>=cutoff&&releaseSummary(release,account,tracks).trackCount)
      items.push({id:"release:"+release.id,at:Number(release.updatedAt),text:creatorProfile(account).name+" published "+release.title,releaseId:release.id});
  }
  const verification=request.user.artistVerification;
  if(verification&&Number(verification.at)>=cutoff)items.push({id:"verification:"+verification.at,at:verification.at,text:verification.verified?"Your artist badge was approved.":"Your artist badge was removed.",artistId:id});
  for(const report of readReports())if(report.reporterId===id&&report.decision&&Number(report.decision.at)>=cutoff)items.push({id:"report:"+report.id,at:report.decision.at,text:"Report reviewed: "+(report.itemName||"content")+" · "+report.decision.outcome,privacy:true});
  items.sort((a,b)=>b.at-a.at||a.id.localeCompare(b.id));
  const seenAt=Number(request.user.notificationsSeenAt||0);
  response.setHeader("Cache-Control","private, no-store");
  response.json({items:items.slice(0,100).map(item=>({...item,unread:item.at>seenAt})),unread:items.filter(item=>item.at>seenAt).length});
});
app.post("/api/notifications/read",auth,async(request,response)=>{
  const accounts=readUsers(),account=accounts.find(item=>item.id===request.user.id);
  if(!account)return response.status(404).json({error:"Account unavailable."});
  account.notificationsSeenAt=Date.now();await writeUsers(accounts);response.json({ok:true});
});

app.get("/api/creators/:id", optionalAuth, (request, response) => {
  const creator = readUsers().find((account) => account.id === request.params.id && !account.banned);
  if (!creator) return response.status(404).json({ error: "Creator not available." });
  const tracks = readSongs().filter((song) =>
    (song.ownerId || song.uploadedBy) === creator.id && (!song.status || song.status === "approved"))
    .sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0));
  response.setHeader("Cache-Control", "no-store");
  if (!tracks.length && !creator.creatorProfile && request.user?.id !== creator.id)
    return response.status(404).json({ error: "Creator not available." });
  const accounts = readUsers();
  response.json({ profile: creatorProfile(creator), releases: creatorReleases(creator).map(release=>releaseSummary(release,creator,tracks)).filter(release=>release.trackCount>0||request.user?.id===creator.id).sort((a,b)=>b.releaseDate.localeCompare(a.releaseDate)), following: followedArtists(request.user).includes(creator.id), followers: accounts.filter(account=>!account.banned&&followedArtists(account).includes(creator.id)).length, songs: tracks.map((song) => publicSong(song, request.user, accounts)) });
});

app.post("/api/creator/profile", auth, upload.single("cover"), async (request, response) => {
  const cover = request.file;
  const cleanup = () => removeUploadedFiles({ cover: cover ? [cover] : [] });
  const name = sanitizeText(request.body.name, 60);
  const bio = sanitizeText(request.body.bio, 500);
  if (request.user.banned || !name || name.includes("@")) {
    await cleanup();
    return response.status(400).json({ error: "Choose a public artist name without an email address." });
  }
  if (cover && (productionR2Unavailable(response))) { await cleanup(); return; }
  if (cover && (cover.size > COVER_LIMIT || !(await hasValidSignature(cover, "cover")))) {
    await cleanup();
    return response.status(400).json({ error: "Choose a valid JPG or PNG up to 2 MB." });
  }
  let media = null;
  if (cover && R2_CONFIGURED) {
    try { media = await uploadBufferToR2(cover, "creator-avatars", request.user.id); }
    catch { return response.status(502).json({ error: "Image upload failed." }); }
  }
  const users = readUsers();
  const account = users.find((item) => item.id === request.user.id && !item.banned);
  if (!account) {
    await cleanup();
    if (media?.key) await deleteR2Object(media.key).catch(() => {});
    return response.status(403).json({ error: "Account unavailable." });
  }
  const prior = account.creatorProfile || {};
  if (account.artistVerification?.verified && prior.name !== name) account.artistVerification = {verified:false,reason:"Artist name changed; review required.",at:Date.now(),by:"system"};
  account.creatorProfile = {
    name, bio,
    imageUrl: media?.url || (cover ? `/covers/${encodeURIComponent(cover.filename)}` : prior.imageUrl || null),
    imageKey: media?.key || (cover ? null : prior.imageKey || null),
  };
  try { await writeUsers(users); }
  catch (error) {
    await cleanup();
    if (media?.key) await deleteR2Object(media.key).catch(() => {});
    throw error;
  }
  if (cover && prior.imageKey) await deleteR2Object(prior.imageKey).catch(() => {});
  response.json(creatorProfile(account));
});

app.post("/api/songs/:id/ai-disclosure", auth, async (request, response) => {
  const items = readSongs();
  const song = items.find(item => item.id === request.params.id && (item.ownerId || item.uploadedBy) === request.user.id);
  if (!song || request.user.banned) return response.status(404).json({ error: "Track unavailable." });
  if (request.body.aiGenerated !== true || request.body.rightsConfirmed !== true)
    return response.status(400).json({ error: "Confirm AI involvement and upload rights." });
  song.aiGenerated = true;
  song.aiTool = sanitizeText(request.body.aiTool, 80);
  song.rightsConfirmedAt = Date.now();
  await writeSongs(items);
  response.json(publicSong(song, request.user));
});

app.get("/api/songs", optionalAuth, async (request, response) => {
  const page = Math.max(1, Math.min(1000000, Number.parseInt(request.query.page,10)||1));
  const limit = Math.max(1, Math.min(100, Number.parseInt(request.query.limit,10)||20));
  const cursorMode = request.query.cursor !== undefined;
  let cursor;
  if (cursorMode && request.query.cursor !== "start") {
    try {
      if (typeof request.query.cursor !== "string" || request.query.cursor.length > 1024) throw Error();
      cursor = JSON.parse(Buffer.from(request.query.cursor,"base64url").toString());
      if (!Array.isArray(cursor) || cursor.length !== 2 || typeof cursor[0] !== "string" ||
          !/^\d{1,16}$/.test(cursor[0]) || !Number.isSafeInteger(Number(cursor[0])) ||
          typeof cursor[1] !== "string" || !cursor[1] || cursor[1].length > 256) throw Error();
    } catch { return response.status(400).json({error:"Invalid catalog cursor."}); }
  }
  const offset = (page-1)*limit;
  let records, total;
  if (DATABASE_PROVIDER === "postgres") {
    const base = "SELECT data AS song, created_at::text AS sort_date, id AS sort_id FROM songs WHERE status = 'approved'";
    const order = " ORDER BY created_at DESC, id DESC";
    if (cursorMode) {
      const result = cursor
        ? await postgres.query(base+" AND (created_at,id) < ($2::bigint,$3::text)"+order+" LIMIT $1",[limit+1,...cursor])
        : await postgres.query(base+order+" LIMIT $1",[limit+1]);
      records=result.rows;
    } else {
      const [result,count]=await Promise.all([
        postgres.query(base+order+" LIMIT $1 OFFSET $2",[limit,offset]),
        postgres.query("SELECT COUNT(*)::integer AS total FROM songs WHERE status = 'approved'")
      ]);
      records=result.rows; total=Number(count.rows[0]?.total||0);
    }
  } else {
    const approved=readSongs().filter(song=>!song.status||song.status==="approved")
      .map(song=>({song,sort_date:String(Number(song.createdAt||0)),sort_id:String(song.id)}))
      .sort((a,b)=>Number(b.sort_date)-Number(a.sort_date)||(a.sort_id<b.sort_id?1:a.sort_id>b.sort_id?-1:0));
    if(cursorMode) records=(cursor?approved.filter(row=>Number(row.sort_date)<Number(cursor[0])||
      (row.sort_date===cursor[0]&&row.sort_id<cursor[1])):approved).slice(0,limit+1);
    else {total=approved.length;records=approved.slice(offset,offset+limit);}
  }
  const hasMore=cursorMode?records.length>limit:offset+records.length<total;
  const visible=records.slice(0,limit), last=visible.at(-1);
  response.setHeader("Cache-Control","private, no-store");
  response.setHeader("X-Page",String(page));
  response.setHeader("X-Limit",String(limit));
  if(!cursorMode) response.setHeader("X-Total-Count",String(total));
  response.setHeader("X-Has-More",String(hasMore));
  if(hasMore&&last) response.setHeader("X-Next-Cursor",Buffer.from(JSON.stringify([last.sort_date,last.sort_id])).toString("base64url"));
  const accounts=new Map(readUsers().map(account=>[account.id,account]));
  response.json(visible.map(row=>publicSong(row.song,request.user,accounts)));
});

function playlistItems(account) {
  return Array.isArray(account?.personalPlaylists) ? account.personalPlaylists : [];
}
function visiblePlaylistTracks(ids, viewer, catalog = discoveryCatalog()) {
  const byId = new Map(catalog.tracks.map(song => [song.id,song]));
  return ids.map(id=>byId.get(id)).filter(Boolean).map(song=>publicSong(song,viewer,catalog.accounts));
}
// Personal playlists have been retired; existing records remain in account exports.
app.use("/api/playlists", (_request,response)=>response.status(410).json({error:"Personal playlists are retired. Use public categories instead."}));
app.get("/api/library/recent",auth,(request,response)=>{
  const recent=Array.isArray(request.user.recentPlayedIds)?request.user.recentPlayedIds:[];
  response.setHeader("Cache-Control","private, no-store");
  response.json(visiblePlaylistTracks(recent,request.user));
});
app.post("/api/library/recent",auth,async(request,response)=>{
  const accounts=readUsers(),account=accounts.find(item=>item.id===request.user.id);
  const songId=request.body.songId;
  if(!account||account.banned||!discoveryCatalog().tracks.some(song=>song.id===songId))return response.status(404).json({error:"Track unavailable."});
  if (account.recentHistoryEnabled !== true) return response.status(403).json({error:"Listening history is disabled."});
  const ids=Array.isArray(account.recentPlayedIds)?account.recentPlayedIds:[];
  account.recentPlayedIds=[songId,...ids.filter(id=>id!==songId)].slice(0,100);
  await writeUsers(accounts);response.json({ok:true});
});
app.post("/api/library/recent/settings",auth,async(request,response)=>{
  const accounts=readUsers(),account=accounts.find(item=>item.id===request.user.id);
  if(!account||typeof request.body.enabled!=="boolean")return response.status(400).json({error:"Invalid history setting."});
  account.recentHistoryEnabled=request.body.enabled;
  if(!account.recentHistoryEnabled)account.recentPlayedIds=[];
  await writeUsers(accounts);response.json({enabled:account.recentHistoryEnabled});
});
app.delete("/api/library/recent",auth,async(request,response)=>{
  const accounts=readUsers(),account=accounts.find(item=>item.id===request.user.id);
  if(!account)return response.status(404).json({error:"Account unavailable."});
  account.recentPlayedIds=[];await writeUsers(accounts);response.json({ok:true});
});

app.get("/api/library/songs", auth, (request, response) => {
  response.json(readSongs()
    .filter((song) => (!song.status || song.status === "approved") &&
      Array.isArray(song.likedBy) && song.likedBy.includes(request.user.id))
    .sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0))
    .map((song) => publicSong(song, request.user)));
});

// Independent, master-only catalog; never limited by the public Home page.
app.get("/api/admin/catalog",auth,masterOnly,(request,response)=>{
  const page=Math.max(1,Math.min(1000000,Number.parseInt(request.query.page,10)||1));
  const limit=50, owner=typeof request.query.owner==="string"?request.query.owner:"";
  const query=sanitizeText(request.query.q,120).toLowerCase();
  const accounts=new Map(readUsers().map(account=>[account.id,account]));
  const published=readSongs().filter(song=>!song.status||song.status==="approved");
  const titleKey=song=>JSON.stringify([songOwner(song),String(song.title||"").toLowerCase().replace(/\s*\(\d+\)\s*$/,"").replace(/[^\p{L}\p{N}]+/gu," ").trim()]);
  const titleCounts=new Map();
  for(const song of published){const key=titleKey(song);titleCounts.set(key,(titleCounts.get(key)||0)+1);}
  const items=published.filter(song=>!owner||songOwner(song)===owner)
    .filter(song=>!query||[song.title,creatorProfile(accounts.get(songOwner(song)))?.name,accounts.get(songOwner(song))?.email].some(value=>String(value||"").toLowerCase().includes(query)))
    .sort((a,b)=>Number(b.createdAt||0)-Number(a.createdAt||0)||String(a.id).localeCompare(String(b.id)));
  response.setHeader("Cache-Control","private, no-store");
  response.json({songs:items.slice((page-1)*limit,page*limit).map(song=>({...publicSong(song,request.user,accounts),possibleDuplicateTitle:titleCounts.get(titleKey(song))>1})),total:items.length,hasMore:items.length>page*limit});
});
app.get("/api/storage-status",auth,(request,response)=>{
  response.setHeader("Cache-Control","private, no-store");
  response.json({mode:R2_CONFIGURED?"cloud":process.env.NODE_ENV==="production"?"unavailable":"local"});
});

app.get("/api/my-uploads", auth, (request, response) => {
  response.json(
    readSongs()
      .filter(
        (song) =>
          song.ownerId === request.user.id ||
          song.uploadedBy === request.user.id,
      )
      .sort((a, b) => b.createdAt - a.createdAt)
      .map((song) => publicSong(song, request.user)),
  );
});

app.get(
  "/api/admin/pending-uploads",
  auth,
  masterOnly,
  (request, response) => {
    const pending = readSongs()
      .filter((song) => song.status === "pending" || song.status === "pending_review")
      .sort((a, b) => a.createdAt - b.createdAt)
      .map((song) => publicSong(song, request.user));
    response.json(pending);
  },
);

app.patch(
  "/api/admin/pending-uploads/:id/approve",
  auth,
  masterOnly,
  async (request, response) => {
    const songs = readSongs();
    const song = songs.find((item) => item.id === request.params.id);
    if (!song || !["pending", "pending_review"].includes(song.status))
      return response.status(404).json({ error: "Pending upload not found." });
    const owner = readUsers().find(
      (user) => user.id === (song.ownerId || song.uploadedBy),
    );
    if (owner && !accessFor(owner).paid && !isMasterAdmin(owner)) {
      const capacity = uploadCapacityFor(owner, songs);
      if (
        capacity.freeApprovedUploadCount +
          reservationCount(approvalReservations, owner.id) >=
        FREE_APPROVED_UPLOAD_LIMIT
      )
        return response.status(409).json({
          code: "FREE_APPROVED_CAPACITY_FULL",
          error:
            "This Free Account already has 100 live approved songs. It must delete an approved song before another pending track can be approved.",
        });
    }
    const releaseApproval = owner
      ? reserveCapacity(approvalReservations, owner.id)
      : () => {};
    song.status = "approved";
    song.approvedAt = Date.now();
    song.approvedBy = request.user.id;
    try {
      await writeSongs(songs);
    } finally {
      releaseApproval();
    }
    response.json(publicSong(song, request.user));
  },
);

app.delete(
  "/api/admin/pending-uploads/:id",
  auth,
  masterOnly,
  async (request, response) => {
    const songs = readSongs();
    const song = songs.find((item) => item.id === request.params.id);
    if (!song || !["pending", "pending_review"].includes(song.status))
      return response.status(404).json({ error: "Pending upload not found." });
    const audioPath = path.join(MUSIC_DIR, path.basename(song.filename || ""));
    if (song.filename) await fs.promises.unlink(audioPath).catch(() => {});
    if (song.coverFilename) {
      const coverPath = path.join(
        COVERS_DIR,
        path.basename(song.coverFilename),
      );
      await fs.promises.unlink(coverPath).catch(() => {});
    }
    if ((song.r2AudioKey || song.r2CoverKey) && !R2_CONFIGURED)
      return response.status(503).json({ error: "Configure R2 before denying this recovered track, so its media can be removed." });
    try {
      if (song.r2AudioKey) await deleteR2Object(song.r2AudioKey);
      if (song.r2CoverKey) await deleteR2Object(song.r2CoverKey);
    } catch (error) {
      console.error("Could not remove denied R2 media:", error.message);
      return response.status(502).json({ error: "The R2 media could not be removed. Please retry the denial." });
    }
    await writeSongs(songs.filter((item) => item.id !== song.id));
    response.status(204).end();
  },
);
// In-memory playback tickets expire; only qualified registered listens are stored.
const creatorListenTickets = new Map();
const LISTEN_MIN_MS = 30000;
const LISTEN_TICKET_AGE_MS = 6 * 60 * 60 * 1000;
function issueCreatorListenTicket(song, account) {
  const creatorId = song.ownerId || song.uploadedBy;
  if (!postgres || !creatorId || creatorId === account.id || account.banned) return null;
  const now = Date.now();
  for (const [key, ticket] of creatorListenTickets)
    if (now - ticket.startedAt > LISTEN_TICKET_AGE_MS || ticket.listenerId === account.id)
      creatorListenTickets.delete(key);
  if (creatorListenTickets.size >= 20000) return null;
  const id = crypto.randomUUID();
  creatorListenTickets.set(id, { songId: song.id, creatorId, listenerId: account.id, startedAt: now });
  return id;
}
app.post("/api/creator/listen-complete", auth, async (request, response) => {
  const id = request.body.ticket;
  const ticket = creatorListenTickets.get(id);
  if (request.get("X-D50-Analytics") !== "yes" || !postgres || !ticket || ticket.listenerId !== request.user.id || request.user.banned)
    return response.status(404).json({ error: "Playback ticket unavailable." });
  const elapsed = Date.now() - ticket.startedAt;
  if (elapsed < LISTEN_MIN_MS || elapsed > LISTEN_TICKET_AGE_MS) return response.status(400).json({ error: "Playback time not eligible." });
  const song = readSongs().find(item => item.id === ticket.songId && (!item.status || item.status === "approved") && (item.ownerId || item.uploadedBy) === ticket.creatorId);
  if (!song) return response.status(404).json({ error: "Track unavailable." });
  // Serialize the time-window check for concurrent sessions of the same listener and track.
  const client = await postgres.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [ticket.listenerId + ":" + ticket.songId]);
    await client.query(`INSERT INTO creator_listens (id, song_id, creator_id, listener_id)
      SELECT $1, $2, $3, $4 WHERE NOT EXISTS (
        SELECT 1 FROM creator_listens WHERE listener_id = $4 AND song_id = $2
          AND listened_at > NOW() - INTERVAL '60 seconds'
      ) ON CONFLICT (id) DO NOTHING`, [id, ticket.songId, ticket.creatorId, ticket.listenerId]);
    await client.query("COMMIT");
    creatorListenTickets.delete(id);
    response.json({ ok: true });
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally { client.release(); }
});
app.get("/api/creator/analytics", auth, async (request, response) => {
  if (!postgres) return response.status(503).json({ error: "Creator analytics require PostgreSQL." });
  const id = request.user.id;
  const tracks = readSongs().filter(song => (song.ownerId || song.uploadedBy) === id && (!song.status || song.status === "approved"));
  const trackIds = tracks.map(song => song.id);
  const days = request.query.days === "7" ? 7 : 30;
  const totals = await postgres.query(`SELECT COUNT(*)::int AS streams, COUNT(DISTINCT listener_id)::int AS listeners
      FROM creator_listens WHERE creator_id = $1 AND song_id = ANY($2::text[]) AND listened_at >= NOW() - $3::int * INTERVAL '1 day'`, [id, trackIds, days]);
  const breakdown = await postgres.query(`SELECT song_id, COUNT(*)::int AS streams, COUNT(DISTINCT listener_id)::int AS listeners
      FROM creator_listens WHERE creator_id = $1 AND song_id = ANY($2::text[]) AND listened_at >= NOW() - $3::int * INTERVAL '1 day' GROUP BY song_id`, [id, trackIds, days]);
  const counts = new Map(breakdown.rows.map(row => [row.song_id, row]));
  response.setHeader("Cache-Control", "no-store");
  response.json({ days, ...totals.rows[0], tracks: tracks.map(song => ({
    id: song.id, title: song.title, streams: counts.get(song.id)?.streams || 0,
    listeners: counts.get(song.id)?.listeners || 0,
    likes: new Set((song.likedBy || []).filter(id => id !== song.ownerId)).size,
  })).sort((a,b) => b.streams - a.streams || b.likes - a.likes || a.title.localeCompare(b.title)) });
});
// Keep detailed listening records for 90 days, including on each service restart.
if (postgres) {
  const pruneCreatorListens = () => storageReady.then(() => postgres.query("DELETE FROM creator_listens WHERE listened_at < NOW() - INTERVAL '90 days'")).catch(error => console.error("Creator analytics cleanup:", error.message));
  pruneCreatorListens();
  setInterval(pruneCreatorListens, 24 * 60 * 60 * 1000).unref();
}

app.post("/api/listens/:id", auth, async (request, response) => {
  const song = readSongs().find(song => song.id === request.params.id && (!song.status || song.status === "approved"));
  if (!song) return response.status(404).json({ error: "Song not found." });
  const users = readUsers();
  const user = users.find((item) => item.id === request.user.id);
  const access = accessFor(user);
  if (!access.premium && user.listenCount >= FREE_LISTEN_LIMIT)
    return response
      .status(403)
      .json({ code: "FREE_LIMIT", error: "Free listening limit reached." });
  if (!access.premium) user.listenCount = Number(user.listenCount || 0) + 1;
  await writeUsers(users);
  response.json({ ...publicUser(user), creatorListenTicket: request.get("X-D50-Analytics") === "yes" ? issueCreatorListenTicket(song, user) : null });
});
app.post(
  "/api/songs",
  auth,
  requireVerifiedEmail,
  upload.fields([
    { name: "song", maxCount: 1 },
    { name: "cover", maxCount: 1 },
  ]),
  async (request, response) => {
    if (productionR2Unavailable(response)) {
      await removeUploadedFiles(request.files);
      return;
    }
    if (request.user.banned) {
      await removeUploadedFiles(request.files);
      return response.status(403).json({
        code: "UPLOAD_RESTRICTED",
        error: "This account cannot upload new music.",
      });
    }
    if (request.body.aiGenerated !== "yes" || request.body.rightsConfirmed !== "yes") {
      await removeUploadedFiles(request.files);
      return response.status(400).json({ error: "Confirm AI involvement and your rights to share the track." });
    }
    if(request.body.genre && !musicGenre(request.body.genre)) {
      await removeUploadedFiles(request.files);
      return response.status(400).json({error:"Choose a valid genre."});
    }
    const audioFile = request.files?.song?.[0];
    const coverFile = request.files?.cover?.[0];
    if (!audioFile)
      return response.status(400).json({ error: "Choose an audio file." });
    let audioIsValid;
    let coverIsValid;
    try {
      audioIsValid = await hasValidSignature(audioFile, "audio");
      coverIsValid = coverFile
        ? await hasValidSignature(coverFile, "cover")
        : true;
    } catch (error) {
      await removeUploadedFiles(request.files);
      throw error;
    }
    if (!audioIsValid || !coverIsValid || coverFile?.size > COVER_LIMIT) {
      await removeUploadedFiles(request.files);
      return response.status(400).json({
        error:
          coverFile?.size > COVER_LIMIT
            ? "The cover image is larger than 2 MB."
            : !audioIsValid
              ? "The selected song is not a valid MP3, WAV, or M4A file."
              : "The selected cover is not a valid JPG or PNG image.",
      });
    }
    const canAssignCategories = accessFor(request.user).canManage;
    const requestedCategoryIds = !canAssignCategories
      ? []
      : Array.isArray(request.body.categoryIds)
      ? request.body.categoryIds
      : request.body.categoryIds
        ? [request.body.categoryIds]
        : [];
    const songs = readSongs();
    if (!canAssignCategories) {
      const capacity = uploadCapacityFor(request.user, songs);
      if (capacity.freeApprovedUploadCount >= FREE_APPROVED_UPLOAD_LIMIT) {
        await removeUploadedFiles(request.files);
        return response.status(409).json({
          code: "FREE_APPROVED_CAPACITY_FULL",
          error:
            "Your live approved catalog is full (Max 100). Delete an approved song to unlock a new upload slot.",
        });
      }
    }
    const categoryValidation = validateCategoryAssignment(
      requestedCategoryIds,
      request.user,
      songs,
    );
    if (categoryValidation.error) {
      await removeUploadedFiles(request.files);
      return response.status(categoryValidation.status).json({
        code: categoryValidation.code,
        error: categoryValidation.error,
      });
    }
    let r2Audio = null;
    let r2Cover = null;
    if (R2_CONFIGURED) {
      try {
        r2Audio = await uploadBufferToR2(audioFile, "audio", request.user.id);
        if (coverFile)
          r2Cover = await uploadBufferToR2(coverFile, "covers", request.user.id);
      } catch (error) {
        if (r2Audio?.key) await deleteR2Object(r2Audio.key).catch(() => {});
        if (r2Cover?.key) await deleteR2Object(r2Cover.key).catch(() => {});
        await removeUploadedFiles(request.files);
        console.error("R2 media upload failed:", error.message);
        return response.status(502).json({
          code: "R2_UPLOAD_FAILED",
          error: "The song could not be stored in R2. Please try again.",
        });
      }
    }
    const song = {
      id: crypto.randomUUID(),
      title:
        sanitizeText(
          request.body.title || path.parse(audioFile.originalname).name,
          120,
        ) || "Untitled track",
      originalName: sanitizeText(audioFile.originalname, 255),
      filename: audioFile.filename || null,
      mimeType: audioFile.mimetype,
      size: audioFile.size,
      createdAt: Date.now(),
      ownerId: request.user.id,
      uploadedBy: request.user.id,
      uploaderName: creatorProfile(request.user).name,
      aiGenerated: true,
      aiTool: sanitizeText(request.body.aiTool, 80),
      genre: musicGenre(request.body.genre),
      rightsConfirmedAt: Date.now(),
      categoryIds: categoryValidation.categoryIds,
      likedBy: [],
      url: r2Audio?.url || `/music/${encodeURIComponent(audioFile.filename)}`,
      r2AudioKey: r2Audio?.key || null,
      coverFilename: R2_CONFIGURED ? null : coverFile?.filename || null,
      coverUrl: r2Cover?.url || (coverFile
        ? `/covers/${encodeURIComponent(coverFile.filename)}`
        : null),
      r2CoverKey: r2Cover?.key || null,
      status: "approved",
    };
    songs.push(song);
    try {
      await writeSongs(songs);
    } catch (error) {
      await removeUploadedFiles(request.files);
      if (r2Audio?.key) await deleteR2Object(r2Audio.key).catch(() => {});
      if (r2Cover?.key) await deleteR2Object(r2Cover.key).catch(() => {});
      throw error;
    }
    response.status(201).json({
      ...publicSong(song, request.user),
      pendingReview: false,
      uploadCapacity: uploadCapacityFor(request.user, songs),
    });
  },
);
app.patch(
  "/api/songs/:id/cover",
  auth,
  manage,
  upload.single("cover"),
  async (request, response) => {
    const coverFile = request.file;
    if (productionR2Unavailable(response)) {
      await removeUploadedFiles({ cover: coverFile ? [coverFile] : [] });
      return;
    }
    if (!coverFile)
      return response.status(400).json({ error: "Choose a JPG or PNG cover." });
    const songs = readSongs();
    const song = songs.find((item) => item.id === request.params.id);
    const allowed =
      song &&
      (isMasterAdmin(request.user) ||
        song.ownerId === request.user.id ||
        song.uploadedBy === request.user.id);
    if (!allowed) {
      await fs.promises.unlink(coverFile.path).catch(() => {});
      return response.status(song ? 403 : 404).json({
        code: song ? "SONG_NOT_OWNED" : "SONG_NOT_FOUND",
        error: song
          ? "You can only change artwork on songs that you uploaded."
          : "Song not found.",
      });
    }
    let coverIsValid = false;
    try {
      coverIsValid = await hasValidSignature(coverFile, "cover");
    } catch (error) {
      await fs.promises.unlink(coverFile.path).catch(() => {});
      throw error;
    }
    if (!coverIsValid || coverFile.size > COVER_LIMIT) {
      await fs.promises.unlink(coverFile.path).catch(() => {});
      return response.status(400).json({
        error:
          coverFile.size > COVER_LIMIT
            ? "The cover image is larger than 2 MB."
            : "The selected cover is not a valid JPG or PNG image.",
      });
    }
    const previousCover = song.coverFilename
      ? path.join(COVERS_DIR, path.basename(song.coverFilename))
      : null;
    const previousR2CoverKey = song.r2CoverKey || null;
    let uploadedCover = null;
    if (R2_CONFIGURED) {
      try {
        uploadedCover = await uploadBufferToR2(coverFile, "covers", request.user.id);
      } catch (error) {
        return response.status(502).json({
          code: "R2_UPLOAD_FAILED",
          error: "The cover could not be stored in R2.",
        });
      }
    }
    song.coverFilename = R2_CONFIGURED ? null : coverFile.filename;
    song.coverUrl = uploadedCover?.url || `/covers/${encodeURIComponent(coverFile.filename)}`;
    song.r2CoverKey = uploadedCover?.key || null;
    try {
      await writeSongs(songs);
    } catch (error) {
      await fs.promises.unlink(coverFile.path).catch(() => {});
      if (uploadedCover?.key) await deleteR2Object(uploadedCover.key).catch(() => {});
      throw error;
    }
    if (previousCover && previousCover !== coverFile.path)
      await fs.promises.unlink(previousCover).catch(() => {});
    if (previousR2CoverKey && previousR2CoverKey !== uploadedCover?.key)
      await deleteR2Object(previousR2CoverKey).catch((error) =>
        console.error("R2 old cover delete failed:", error.message),
      );
    response.json(publicSong(song, request.user));
  },
);
app.delete("/api/songs/:id", auth, async (request, response) => {
  const songs = readSongs();
  const song = songs.find((item) => item.id === request.params.id);
  if (!song) return response.status(404).json({ error: "Song not found." });
  const isMasterAdmin = accessFor(request.user).adminMode === "master";
  const contentOwnerId = song.ownerId || song.uploadedBy;
  const deletingAnotherUsersSong = contentOwnerId !== request.user.id;
  if (
    !isMasterAdmin &&
    song.ownerId !== request.user.id &&
    song.uploadedBy !== request.user.id
  )
    return response
      .status(403)
      .json({ error: "Only the owner or uploader can delete this song." });
  const moderationReason = sanitizeText(request.body?.reason, 500);
  if (isMasterAdmin && deletingAnotherUsersSong && !moderationReason)
    return response.status(400).json({
      code: "MODERATION_REASON_REQUIRED",
      error: "Enter a reason for removing another user's content.",
    });
  if ((song.r2AudioKey || song.r2CoverKey) && !R2_CONFIGURED)
    return response.status(503).json({ error: "R2 must be configured before this song and its public media can be removed." });
  try {
    if (song.r2AudioKey) await deleteR2Object(song.r2AudioKey);
    if (song.r2CoverKey) await deleteR2Object(song.r2CoverKey);
  } catch (error) {
    console.error("R2 song delete failed:", error.message);
    return response.status(502).json({ error: "The R2 media could not be removed. Please retry." });
  }
  const users = readUsers();
  if (isMasterAdmin && deletingAnotherUsersSong) {
    const contentOwner = users.find((user) => user.id === contentOwnerId);
    if (contentOwner) {
      contentOwner.warnings = Array.isArray(contentOwner.warnings)
        ? contentOwner.warnings
        : [];
      contentOwner.warnings.push({
        id: crypto.randomUUID(),
        message: moderationReason,
        contentTitle: song.title,
        createdAt: Date.now(),
        issuedBy: request.user.id,
      });
      await writeUsers(users);
    }
  }
  if (song.filename) {
    const safePath = path.join(MUSIC_DIR, path.basename(song.filename));
    if (fs.existsSync(safePath)) fs.unlinkSync(safePath);
  }
  if (song.coverFilename) {
    const safeCoverPath = path.join(
      COVERS_DIR,
      path.basename(song.coverFilename),
    );
    if (fs.existsSync(safeCoverPath)) fs.unlinkSync(safeCoverPath);
  }
  await writeSongs(songs.filter((item) => item.id !== song.id));
  users.forEach(
    (user) =>
      (user.likedSongIds = (user.likedSongIds || []).filter(
        (id) => id !== song.id,
      )),
  );
  await writeUsers(users);
  response.status(204).end();
});
async function updateSongLike(request, response) {
  const songs = readSongs();
  const song = songs.find((item) => item.id === request.params.id);
  if (!song) return response.status(404).json({ error: "Song not found." });
  const likedBy = new Set(Array.isArray(song.likedBy) ? song.likedBy : []);
  request.body.liked
    ? likedBy.add(request.user.id)
    : likedBy.delete(request.user.id);
  song.likedBy = [...likedBy];
  await writeSongs(songs);
  response.json(publicSong(song, request.user));
}
app.patch("/api/songs/:id/like", auth, premium, updateSongLike);
app.post("/api/songs/:id/like", auth, premium, updateSongLike);
app.get("/api/categories", optionalAuth, (request, response) => {
  const users = readUsers();
  response.json(
    readCategories()
      .filter((category) => categoryVisibleTo(category, request.user, users))
      .map((category) => publicCategory(category, request.user)),
  );
});
app.post(
  "/api/categories",
  auth,
  categoryCreator,
  upload.single("categoryCover"),
  async (request, response) => {
    const coverFile = request.file;
    if (productionR2Unavailable(response)) {
      await removeUploadedFiles({ categoryCover: coverFile ? [coverFile] : [] });
      return;
    }
    const name = sanitizeText(request.body.name, 50);
    if (!name) {
      if (coverFile) await fs.promises.unlink(coverFile.path).catch(() => {});
      return response.status(400).json({ error: "Category name is required." });
    }
    const items = readCategories();
    if (
      !isMasterAdmin(request.user) &&
      items.filter((category) => owns(category, request.user)).length >=
        PREMIUM_CATEGORY_LIMIT
    ) {
      if (coverFile) await fs.promises.unlink(coverFile.path).catch(() => {});
      return response.status(409).json({
        code: "CATEGORY_LIMIT",
        error: "You have reached your limit of 5 custom categories!",
      });
    }
    if (coverFile) {
      let coverIsValid = false;
      try {
        coverIsValid = await hasValidSignature(coverFile, "cover");
      } catch (error) {
        await fs.promises.unlink(coverFile.path).catch(() => {});
        throw error;
      }
      if (!coverIsValid || coverFile.size > COVER_LIMIT) {
        await fs.promises.unlink(coverFile.path).catch(() => {});
        return response.status(400).json({
          error:
            coverFile.size > COVER_LIMIT
              ? "The category cover is larger than 2 MB."
              : "The category cover must be a valid JPG or PNG image.",
        });
      }
    }
    let r2Cover = null;
    if (coverFile && R2_CONFIGURED) {
      try {
        r2Cover = await uploadBufferToR2(
          coverFile,
          "category-covers",
          request.user.id,
        );
      } catch (error) {
        return response.status(502).json({
          code: "R2_UPLOAD_FAILED",
          error: "The category cover could not be stored in R2.",
        });
      }
    }
    const category = {
      id: crypto.randomUUID(),
      name,
      ownerId: request.user.id,
      likedBy: [],
      coverFilename: R2_CONFIGURED ? null : coverFile?.filename || null,
      coverUrl: r2Cover?.url || (coverFile
        ? `/category-covers/${encodeURIComponent(coverFile.filename)}`
        : null),
      r2CoverKey: r2Cover?.key || null,
    };
    items.push(category);
    try {
      await writeCategories(items);
    } catch (error) {
      if (coverFile) await fs.promises.unlink(coverFile.path).catch(() => {});
      if (r2Cover?.key) await deleteR2Object(r2Cover.key).catch(() => {});
      throw error;
    }
    response.status(201).json(publicCategory(category, request.user));
  },
);
app.patch(
  "/api/categories/:id/cover",
  auth,
  manage,
  upload.single("categoryCover"),
  async (request, response) => {
    const coverFile = request.file;
    if (productionR2Unavailable(response)) {
      await removeUploadedFiles({ categoryCover: coverFile ? [coverFile] : [] });
      return;
    }
    if (!coverFile)
      return response.status(400).json({ error: "Choose a JPG or PNG cover." });
    const categories = readCategories();
    const category = categories.find((item) => item.id === request.params.id);
    if (
      !category ||
      (!owns(category, request.user) && !isMasterAdmin(request.user))
    ) {
      await fs.promises.unlink(coverFile.path).catch(() => {});
      return response.status(category ? 403 : 404).json({
        code: category ? "CATEGORY_NOT_OWNED" : "CATEGORY_NOT_FOUND",
        error: category
          ? "You can only change covers on categories that you created."
          : "Category not found.",
      });
    }
    let coverIsValid = false;
    try {
      coverIsValid = await hasValidSignature(coverFile, "cover");
    } catch (error) {
      await fs.promises.unlink(coverFile.path).catch(() => {});
      throw error;
    }
    if (!coverIsValid || coverFile.size > COVER_LIMIT) {
      await fs.promises.unlink(coverFile.path).catch(() => {});
      return response.status(400).json({
        error:
          coverFile.size > COVER_LIMIT
            ? "The category cover is larger than 2 MB."
            : "The category cover must be a valid JPG or PNG image.",
      });
    }
    const previousCover = category.coverFilename
      ? path.join(CATEGORY_COVERS_DIR, path.basename(category.coverFilename))
      : null;
    const previousR2CoverKey = category.r2CoverKey || null;
    let uploadedCover = null;
    if (R2_CONFIGURED) {
      try {
        uploadedCover = await uploadBufferToR2(
          coverFile,
          "category-covers",
          request.user.id,
        );
      } catch (error) {
        return response.status(502).json({
          code: "R2_UPLOAD_FAILED",
          error: "The category cover could not be stored in R2.",
        });
      }
    }
    category.coverFilename = R2_CONFIGURED ? null : coverFile.filename;
    category.coverUrl = uploadedCover?.url || `/category-covers/${encodeURIComponent(coverFile.filename)}`;
    category.r2CoverKey = uploadedCover?.key || null;
    try {
      await writeCategories(categories);
    } catch (error) {
      await fs.promises.unlink(coverFile.path).catch(() => {});
      if (uploadedCover?.key) await deleteR2Object(uploadedCover.key).catch(() => {});
      throw error;
    }
    if (previousCover && previousCover !== coverFile.path)
      await fs.promises.unlink(previousCover).catch(() => {});
    if (previousR2CoverKey && previousR2CoverKey !== uploadedCover?.key)
      await deleteR2Object(previousR2CoverKey).catch((error) =>
        console.error("R2 old category cover delete failed:", error.message),
      );
    response.json(publicCategory(category, request.user));
  },
);
async function updateCategoryLike(request, response) {
    const categories = readCategories();
    const category = categories.find((item) => item.id === request.params.id);
    if (!category || !categoryVisibleTo(category, request.user))
      return response.status(404).json({ error: "Category not found." });
    const likedBy = new Set(
      Array.isArray(category.likedBy) ? category.likedBy : [],
    );
    const wantsLike = Boolean(request.body.liked);
    if (wantsLike && !likedBy.has(request.user.id)) {
      const savedCategoryCount = categories.reduce(
        (total, item) =>
          total +
          (Array.isArray(item.likedBy) &&
          item.likedBy.includes(request.user.id)
            ? 1
            : 0),
        0,
      );
      if (savedCategoryCount >= 10) {
        return response.status(409).json({
          code: "CATEGORY_LIBRARY_LIMIT",
          error:
            "Your category library is full. Remove one of your 10 saved categories before adding another.",
        });
      }
    }
    wantsLike
      ? likedBy.add(request.user.id)
      : likedBy.delete(request.user.id);
    category.likedBy = [...likedBy];
    await writeCategories(categories);
    response.json(publicCategory(category, request.user));
}
app.patch("/api/categories/:id/like", auth, premium, updateCategoryLike);
app.post("/api/categories/:id/like", auth, premium, updateCategoryLike);
app.delete("/api/categories/:id", auth, async (request, response) => {
  const categories = readCategories();
  const category = categories.find((item) => item.id === request.params.id);
  if (!category)
    return response.status(404).json({ error: "Category not found." });
  const isMasterAdmin = accessFor(request.user).adminMode === "master";
  if (!owns(category, request.user) && !isMasterAdmin)
    return response
      .status(403)
      .json({ error: "You can only delete your own categories." });
  await writeCategories(categories.filter((item) => item.id !== category.id));
  if (category.coverFilename) {
    const safeCoverPath = path.join(
      CATEGORY_COVERS_DIR,
      path.basename(category.coverFilename),
    );
    await fs.promises.unlink(safeCoverPath).catch(() => {});
  }
  if (category.r2CoverKey)
    await deleteR2Object(category.r2CoverKey).catch((error) =>
      console.error("R2 category cover delete failed:", error.message),
    );
  const songs = readSongs();
  songs.forEach((song) => {
    song.categoryIds = (song.categoryIds || []).filter(
      (id) => id !== category.id,
    );
  });
  await writeSongs(songs);
  response.status(204).end();
});
app.patch(
  "/api/songs/:id/categories",
  auth,
  manage,
  async (request, response) => {
    const songs = readSongs(),
      song = songs.find((item) => item.id === request.params.id);
    if (!song) return response.status(404).json({ error: "Song not found." });
    const requestedCategoryIds = Array.isArray(request.body.categoryIds)
      ? request.body.categoryIds
      : [];
    const validation = validateCategoryAssignment(
      requestedCategoryIds,
      request.user,
      songs,
      song,
    );
    if (validation.error)
      return response
        .status(validation.status)
        .json({ code: validation.code, error: validation.error });
    const manageableIds = new Set(
      categoriesUserCanManage(request.user).map((category) => category.id),
    );
    const protectedCategoryIds = (song.categoryIds || []).filter(
      (id) => !manageableIds.has(id),
    );
    song.categoryIds = [
      ...new Set([...protectedCategoryIds, ...validation.categoryIds]),
    ];
    await writeSongs(songs);
    response.json(song);
  },
);

app.use((error, _request, response, _next) => {
  console.error(error);
  response.status(error.code === "LIMIT_FILE_SIZE" ? 413 : 400).json({
    error:
      error.code === "LIMIT_FILE_SIZE"
        ? "Audio files must be 15 MB or smaller; covers must be 2 MB or smaller."
        : error.message || "Request failed.",
  });
});
storageReady
  .then(async () => {
    const users = readUsers();
    const originalOwner =
      users.find((user) => user.role === "owner") || users[0];
    await migrateLegacyOwnership(originalOwner?.id);
    await migrateSongLikes();
    await migrateUserProfileFlags();
    app.listen(PORT, "0.0.0.0", () => {
      console.log(`D50 server is live on port ${PORT}`);
      console.log(
        DATABASE_PROVIDER === "postgres"
          ? "Songs and accounts are stored permanently in PostgreSQL"
          : `Songs and accounts are stored locally in ${DATA_DIR}`,
      );
    });
  })
  .catch((error) => {
    console.error("D50 could not initialize its database:", error);
    process.exitCode = 1;
  });
