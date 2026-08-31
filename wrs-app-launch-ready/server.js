import express from "express";
import helmet from "helmet";
import rateLimit from "express-rate-limit";
import cors from "cors";
import Stripe from "stripe";
import dotenv from "dotenv";
import multer from "multer";
import fs from "fs";
import path from "path";
import crypto from "crypto";

dotenv.config();

function requireProductionEnv() {
  if (process.env.NODE_ENV !== "production") return;
  const required = ["STRIPE_SECRET_KEY", "STRIPE_WEBHOOK_SECRET", "JWT_SECRET", "ADMIN_KEY", "DOMAIN", "ALLOWED_ORIGINS"];
  const missing = required.filter(k => !process.env[k] || String(process.env[k]).includes("change-me"));
  if (missing.length) {
    console.error("Missing required production environment variables:", missing.join(", "));
    process.exit(1);
  }
  if ((process.env.JWT_SECRET || "").length < 32) {
    console.error("JWT_SECRET must be at least 32 characters in production.");
    process.exit(1);
  }
}
requireProductionEnv();

const stripeConfigured = !!(
  process.env.STRIPE_SECRET_KEY &&
  !String(process.env.STRIPE_SECRET_KEY).includes("change-me") &&
  process.env.STRIPE_WEBHOOK_SECRET &&
  !String(process.env.STRIPE_WEBHOOK_SECRET).includes("change-me")
);

if (!stripeConfigured && process.env.NODE_ENV !== "production") {
  console.warn(
    "[WRS] WARNING: Stripe keys are not configured (STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET). " +
    "Payment endpoints will return 503. Set these variables to enable payments."
  );
}

function requireStripe(req, res, next) {
  if (!stripeConfigured) {
    return res.status(503).json({
      error: "Payments not configured",
      message: "Stripe keys are not configured. Please set STRIPE_SECRET_KEY and STRIPE_WEBHOOK_SECRET to enable payments."
    });
  }
  next();
}


const app = express();

app.set("trust proxy", 1);

const allowedOrigins = (process.env.ALLOWED_ORIGINS || process.env.DOMAIN || "http://localhost:4242")
  .split(",")
  .map(s => s.trim())
  .filter(Boolean);

app.use(helmet({
  contentSecurityPolicy: {
    useDefaults: true,
    directives: {
      "default-src": ["'self'"],
      "script-src": ["'self'", "'unsafe-inline'", "https://js.stripe.com"],
      "style-src": ["'self'", "'unsafe-inline'"],
      "img-src": ["'self'", "data:", "blob:"],
      "connect-src": ["'self'", "https://api.stripe.com"],
      "frame-src": ["https://js.stripe.com", "https://hooks.stripe.com"]
    }
  },
  crossOriginEmbedderPolicy: false
}));

app.use(cors({
  origin: (origin, cb) => {
    if (!origin || allowedOrigins.includes(origin)) return cb(null, true);
    return cb(new Error("CORS origin blocked"));
  },
  credentials: true
}));

const apiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: Number(process.env.API_RATE_LIMIT || 300),
  standardHeaders: true,
  legacyHeaders: false
});

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: Number(process.env.AUTH_RATE_LIMIT || 20),
  standardHeaders: true,
  legacyHeaders: false
});

app.use("/api/", apiLimiter);
app.use(["/api/login", "/api/register", "/api/collector-apply"], authLimiter);

const stripe = new Stripe(process.env.STRIPE_SECRET_KEY || "sk_test_missing");
const DOMAIN = process.env.DOMAIN || "http://localhost:4242";
const PORT = process.env.PORT || 4242;
const JWT_SECRET = process.env.JWT_SECRET || "change-this-secret-before-live";
const MAX_TEXT_LENGTH = 2000;

const EMAILS = {
  support: process.env.SUPPORT_EMAIL || "support@wasteremovalsolutions.co.uk",
  noreply: process.env.NOREPLY_EMAIL || "noreply@wasteremovalsolutions.co.uk",
  payments: process.env.PAYMENTS_EMAIL || "payments@wasteremovalsolutions.co.uk",
  compliance: process.env.COMPLIANCE_EMAIL || "compliance@wasteremovalsolutions.co.uk",
  alerts: process.env.ALERTS_EMAIL || "alerts@wasteremovalsolutions.co.uk"
};

function emailFor(type) {
  return EMAILS[type] || EMAILS.support;
}

function normalizeEmail(value) {
  return String(value || "").trim().toLowerCase();
}

function safeText(value, max = 250) {
  return String(value || "").trim().replace(/\s+/g, " ").slice(0, max);
}

function parseNumber(value, fallback = 0) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

const MARKETPLACE_FEE_RATE = Number(process.env.MARKETPLACE_FEE_RATE || 0.175);
function marketplaceFee(amount) { return Math.round(Number(amount) * MARKETPLACE_FEE_RATE * 100) / 100; }
function customerTotal(amount) { return Math.round((Number(amount) + marketplaceFee(amount)) * 100) / 100; }

const DATA_DIR = "./data";
const UPLOAD_DIR = "./uploads";
const WTN_DIR = "./wtns";
fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(UPLOAD_DIR, { recursive: true });
fs.mkdirSync(WTN_DIR, { recursive: true });


function safeUploadFileFilter(req, file, cb) {
  const allowed = [
    "image/jpeg", "image/png", "image/webp", "image/heic", "image/heif",
    "application/pdf", "text/plain", "text/csv",
    "application/msword",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "application/vnd.ms-excel",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
  ];
  if (!allowed.includes(file.mimetype)) return cb(new Error("File type not allowed"));
  cb(null, true);
}

const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, UPLOAD_DIR),
  filename: (req, file, cb) => {
    const safe = file.originalname.replace(/[^a-zA-Z0-9._-]/g, "_");
    cb(null, Date.now() + "-" + crypto.randomBytes(4).toString("hex") + "-" + safe);
  }
});
const upload = multer({ storage, fileFilter: safeUploadFileFilter, limits: { files: 8, fileSize: Number(process.env.MAX_UPLOAD_BYTES || 8 * 1024 * 1024) } });

app.use(express.static("public", {
  setHeaders: (res, filePath) => {
    if (filePath.endsWith(".html")) res.setHeader("Cache-Control", "no-store");
    else res.setHeader("Cache-Control", "public, max-age=86400");
  }
}));
app.use(express.json({
  limit: process.env.JSON_BODY_LIMIT || "1mb",
  verify: (req, res, buf) => {
    if (req.originalUrl === "/api/stripe-webhook") {
      req.rawBody = Buffer.from(buf);
    }
  }
}));


function escHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

function loadBookingContext(bookingRef) {
  const bookings = readJson("marketplace_bookings.json", []);
  const listings = readJson("listings.json", []);
  const users = readJson("users.json", []);
  const booking = bookings.find(b => b.bookingRef === bookingRef);
  if (!booking) return null;
  const listing = listings.find(l => l.id === booking.listingId);
  const customer = users.find(u => u.id === booking.customerId);
  const collector = users.find(u => u.id === booking.collectorId);
  return { booking, listing, customer, collector };
}


function generateWasteTransferNoteHtml(ctx) {
  const { booking, listing, customer, collector } = ctx;
  const tipping = booking.tippingLocation || {};
  const files = listing?.files || [];
  const generatedAt = new Date().toLocaleString("en-GB");

  return `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<title>Waste Transfer Note ${escHtml(booking.bookingRef)}</title>
<style>
  @page { margin: 18mm; }
  * { box-sizing: border-box; }
  body {
    font-family: Arial, Helvetica, sans-serif;
    color: #101510;
    margin: 0;
    line-height: 1.38;
    background: #fff;
    font-size: 12px;
  }
  .doc {
    max-width: 920px;
    margin: 0 auto;
  }
  .header {
    display: grid;
    grid-template-columns: 1.1fr .9fr;
    gap: 18px;
    align-items: center;
    border-bottom: 4px solid #063f22;
    padding-bottom: 14px;
    margin-bottom: 18px;
  }
  .logoBox {
    background: #fff;
    border: 1px solid #dfe8dc;
    border-radius: 14px;
    padding: 10px;
  }
  .logoBox img {
    width: 330px;
    max-width: 100%;
    height: auto;
    display: block;
  }
  .titleBox {
    text-align: right;
  }
  h1 {
    margin: 0 0 6px;
    color: #063f22;
    font-size: 26px;
    letter-spacing: -0.5px;
    text-transform: uppercase;
  }
  .ref {
    font-size: 13px;
    color: #111;
    font-weight: bold;
  }
  .badgeRow {
    display: flex;
    gap: 7px;
    justify-content: flex-end;
    flex-wrap: wrap;
    margin-top: 9px;
  }
  .badge {
    display: inline-block;
    background: #e9f7e4;
    color: #2f7d32;
    border: 1px solid #cde8c3;
    border-radius: 999px;
    padding: 5px 9px;
    font-size: 10px;
    font-weight: bold;
  }
  .summary {
    display: grid;
    grid-template-columns: repeat(4, 1fr);
    gap: 9px;
    margin: 14px 0 18px;
  }
  .summaryCard {
    border: 1px solid #dfe8dc;
    background: #f7fbf5;
    border-radius: 12px;
    padding: 10px;
  }
  .summaryCard small {
    display: block;
    color: #5f6a5f;
    font-size: 9px;
    text-transform: uppercase;
    font-weight: bold;
    margin-bottom: 4px;
  }
  .summaryCard strong {
    color: #063f22;
    font-size: 12px;
  }
  h2 {
    color: #063f22;
    font-size: 14px;
    margin: 18px 0 8px;
    padding-bottom: 5px;
    border-bottom: 1px solid #dfe8dc;
    text-transform: uppercase;
    letter-spacing: .2px;
  }
  table {
    width: 100%;
    border-collapse: collapse;
    margin: 0 0 8px;
  }
  td {
    border: 1px solid #dfe8dc;
    padding: 8px;
    vertical-align: top;
  }
  td.label {
    width: 31%;
    background: #eef8ea;
    color: #063f22;
    font-weight: bold;
  }
  .twoCol {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 12px;
  }
  .statement {
    border: 1px solid #b8d9ad;
    background: #f5fbf2;
    border-radius: 12px;
    padding: 12px;
    color: #263226;
  }
  .warning {
    border: 1px solid #f1d477;
    background: #fff8df;
    color: #5b3b00;
    border-radius: 12px;
    padding: 11px;
    margin: 10px 0;
  }
  .photos {
    border: 1px dashed #b8d9ad;
    background: #fbfffa;
    border-radius: 12px;
    padding: 10px;
  }
  .photos ul {
    margin: 5px 0 0 18px;
    padding: 0;
  }
  .signGrid {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 12px;
    margin-top: 12px;
  }
  .signature {
    border: 1px solid #dfe8dc;
    border-radius: 12px;
    padding: 12px;
    min-height: 88px;
  }
  .signature strong {
    display: block;
    color: #063f22;
    margin-bottom: 8px;
  }
  .footer {
    margin-top: 18px;
    padding-top: 10px;
    border-top: 1px solid #dfe8dc;
    color: #5f6a5f;
    font-size: 10px;
    text-align: center;
  }
  .muted { color: #5f6a5f; }
  .green { color: #2f7d32; font-weight: bold; }
  @media print {
    body { print-color-adjust: exact; -webkit-print-color-adjust: exact; }
    .doc { max-width: 100%; }
  }
</style>
</head>
<body>
<div class="doc">
  <div class="header">
    <div class="logoBox">
      <img src="/assets/wrs-logo-pdf.png" alt="Waste Removal Solutions Ltd">
    </div>
    <div class="titleBox">
      <h1>Waste Transfer Note</h1>
      <div class="ref">Booking Ref: ${escHtml(booking.bookingRef)}</div>
      <div class="muted">Generated: ${escHtml(generatedAt)}</div>
      <div class="badgeRow">
        <span class="badge">Duty of Care</span>
        <span class="badge">UK Waste Record</span>
        <span class="badge">Collector Compliance</span>
      </div>
    </div>
  </div>

  <div class="summary">
    <div class="summaryCard"><small>Status</small><strong>${escHtml(booking.status || "")}</strong></div>
    <div class="summaryCard"><small>Payment</small><strong>${escHtml(booking.paymentStatus || "pending")}</strong></div>
    <div class="summaryCard"><small>Load</small><strong>${escHtml(listing?.loadKey || "")}</strong></div>
    <div class="summaryCard"><small>Postcode</small><strong>${escHtml(listing?.postcode || booking.postcode || "")}</strong></div>
  </div>

  <div class="warning">
    <strong>Fixed price rule:</strong>
    Once the customer accepts and pays, the agreed price cannot be increased unless the waste is materially different from the marketplace listing/photos or an undisclosed access issue is found and approved by WRS.
  </div>

  <h2>1. WRS / Platform Details</h2>
  <table>
    <tr><td class="label">Business</td><td>Waste Removal Solutions Ltd</td></tr>
    <tr><td class="label">Role</td><td>Marketplace / booking platform and waste removal organiser</td></tr>
    <tr><td class="label">Contact</td><td>support@wasteremovalsolutions.co.uk · 01296 506089</td></tr>
    <tr><td class="label">Service statement</td><td>Premium service, not premium pricing.</td></tr>
  </table>

  <div class="twoCol">
    <div>
      <h2>2. Customer / Waste Producer</h2>
      <table>
        <tr><td class="label">Name</td><td>${escHtml(customer?.name || booking.customerName || "")}</td></tr>
        <tr><td class="label">Email</td><td>${escHtml(customer?.email || "")}</td></tr>
        <tr><td class="label">Phone</td><td>${escHtml(customer?.phone || "")}</td></tr>
        <tr><td class="label">Address</td><td>${escHtml(listing?.address || "")}</td></tr>
        <tr><td class="label">Postcode</td><td>${escHtml(listing?.postcode || booking.postcode || "")}</td></tr>
      </table>
    </div>

    <div>
      <h2>3. Collector / Waste Carrier</h2>
      <table>
        <tr><td class="label">Collector</td><td>${escHtml(collector?.name || booking.collectorName || "")}</td></tr>
        <tr><td class="label">Email</td><td>${escHtml(collector?.email || "")}</td></tr>
        <tr><td class="label">Phone</td><td>${escHtml(collector?.phone || "")}</td></tr>
        <tr><td class="label">Waste Carrier Licence</td><td>${escHtml(collector?.wasteLicence || "Stored on collector profile / to be confirmed")}</td></tr>
        <tr><td class="label">Insurance</td><td>${escHtml(collector?.insurance || "Stored on collector profile / to be confirmed")}</td></tr>
        <tr><td class="label">Vehicle</td><td>${escHtml(collector?.vehicle || "")}</td></tr>
      </table>
    </div>
  </div>

  <h2>4. Waste Details</h2>
  <table>
    <tr><td class="label">Waste description</td><td>${escHtml(listing?.description || listing?.title || "")}</td></tr>
    <tr><td class="label">Waste type</td><td>${escHtml(listing?.wasteType || "")}</td></tr>
    <tr><td class="label">Approx quantity / load size</td><td>${escHtml(listing?.loadKey || "")}</td></tr>
    <tr><td class="label">Collection date</td><td>${escHtml(listing?.date || booking.date || "")}</td></tr>
    <tr><td class="label">Access notes</td><td>${escHtml(listing?.access || "")}</td></tr>
    <tr><td class="label">Reusable items possible</td><td>${listing?.reusePossible ? "Yes" : "No"}</td></tr>
  </table>

  <h2>5. Tipping / Disposal Location</h2>
  <table>
    <tr><td class="label">Tipping site name</td><td>${escHtml(tipping.siteName || "")}</td></tr>
    <tr><td class="label">Site address</td><td>${escHtml(tipping.siteAddress || "")}</td></tr>
    <tr><td class="label">Site permit / licence number</td><td>${escHtml(tipping.permitNumber || "")}</td></tr>
    <tr><td class="label">Date/time tipped</td><td>${escHtml(tipping.tippedAt || "")}</td></tr>
    <tr><td class="label">Waste type accepted</td><td>${escHtml(tipping.wasteTypeAccepted || listing?.wasteType || "")}</td></tr>
    <tr><td class="label">Weighbridge ticket / reference</td><td>${escHtml(tipping.weighbridgeReference || "")}</td></tr>
    <tr><td class="label">Collector confirmation</td><td>${tipping.confirmed ? "Confirmed — waste taken to this location" : "Pending confirmation"}</td></tr>
  </table>

  <h2>6. Photos / Evidence</h2>
  <div class="photos">
    <strong>Evidence linked to job record:</strong>
    <ul>
      ${files.length ? files.map(f => `<li>${escHtml(f.originalName)} (${escHtml(f.mimetype || "")})</li>`).join("") : "<li>No customer files recorded</li>"}
      ${booking.tippingEvidenceFiles?.length ? booking.tippingEvidenceFiles.map(f => `<li>Tipping evidence: ${escHtml(f.originalName)}</li>`).join("") : ""}
    </ul>
  </div>

  <h2>7. Payment / Marketplace Record</h2>
  <table>
    <tr><td class="label">Customer payment</td><td>Paid to Waste Removal Solutions Ltd first</td></tr>
    <tr><td class="label">Collector bid</td><td>£${escHtml(booking.collectorBid || "")}</td></tr>
    <tr><td class="label">Marketplace management fee</td><td>Stored internally by WRS</td></tr>
    <tr><td class="label">Customer total</td><td>£${escHtml(booking.amount || "")}</td></tr>
    <tr><td class="label">Collector payout status</td><td>${escHtml(booking.payoutStatus || "not_ready")}</td></tr>
  </table>

  <h2>8. Duty of Care Declaration</h2>
  <div class="statement">
    The parties confirm that the waste has been described accurately and that reasonable steps have been taken to ensure it is handled, transferred, transported and disposed of responsibly in line with Duty of Care requirements. Customer acceptance is recorded through the booking process. Collector acceptance is recorded through the accepted offer, tipping confirmation and job completion.
  </div>

  <div class="signGrid">
    <div class="signature">
      <strong>Customer confirmation</strong>
      Accepted via booking and payment flow.<br>
      <span class="muted">Digital acceptance recorded by system.</span>
    </div>
    <div class="signature">
      <strong>Collector confirmation</strong>
      ${tipping.confirmed ? "Confirmed via tipping record and job completion." : "Pending tipping confirmation."}<br>
      <span class="muted">Payout locked until compliance is complete.</span>
    </div>
  </div>

  <div class="footer">
    Waste Removal Solutions Ltd · Waste Transfer Note · ${escHtml(booking.bookingRef)}<br>
    This document should be retained as part of the waste Duty of Care record.
  </div>
</div>
</body>
</html>`;
}

function saveWasteTransferNote(bookingRef) {
  const ctx = loadBookingContext(bookingRef);
  if (!ctx) return null;
  const html = generateWasteTransferNoteHtml(ctx);
  const filename = `WRS-WTN-${bookingRef}.html`;
  const filepath = path.join(WTN_DIR, filename);
  fs.writeFileSync(filepath, html);
  return { filename, filepath, html };
}

function dbFile(name) { return path.join(DATA_DIR, name); }
function readJson(name, fallback) {
  const file = dbFile(name);
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : fallback;
}
function writeJson(name, data) { fs.writeFileSync(dbFile(name), JSON.stringify(data, null, 2)); }
function hashPassword(password, salt = crypto.randomBytes(16).toString("hex")) {
  const hash = crypto.pbkdf2Sync(String(password), salt, 100000, 64, "sha512").toString("hex");
  return `${salt}:${hash}`;
}
function verifyPassword(password, stored) {
  const [salt, hash] = String(stored).split(":");
  return hashPassword(password, salt).split(":")[1] === hash;
}
function signToken(payload) {
  const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");
  const body = Buffer.from(JSON.stringify({ ...payload, exp: Date.now() + Number(process.env.JWT_TTL_MS || 1000 * 60 * 60 * 24 * 7) })).toString("base64url");
  const sig = crypto.createHmac("sha256", JWT_SECRET).update(header + "." + body).digest("base64url");
  return `${header}.${body}.${sig}`;
}
function verifyToken(token) {
  try {
    const [header, body, sig] = token.split(".");
    const good = crypto.createHmac("sha256", JWT_SECRET).update(header + "." + body).digest("base64url");
    if (sig !== good) return null;
    const payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
    if (payload.exp < Date.now()) return null;
    return payload;
  } catch { return null; }
}
function authRequired(req, res, next) {
  const allowQueryToken = req.method === "GET" && /^\/api\/bookings\/[^/]+\/wtn$/.test(req.path || "");
  const token =
    (req.headers.authorization || "").replace("Bearer ", "") ||
    (allowQueryToken ? req.query?.token || "" : "");
  const user = token ? verifyToken(token) : null;
  if (!user) return res.status(401).json({ error: "Please log in" });
  const users = readJson("users.json", []);
  const fullUser = users.find(u => u.id === user.id);
  if (fullUser?.suspended) return res.status(403).json({ error: "Account suspended. Please contact WRS." });
  req.user = user;
  next();
}

function addAuditLog(action, details = {}, admin = "admin") {
  const logs = readJson("audit_log.json", []);
  logs.push({
    id: crypto.randomUUID(),
    action,
    admin,
    details,
    createdAt: new Date().toISOString()
  });
  writeJson("audit_log.json", logs);
}


const ADMIN_ROLES = {
  owner: ["*"],
  manager: ["dashboard","bookings","collectors","payouts","disputes","settings","exports","alerts","reviews"],
  support: ["dashboard","bookings","disputes","reviews","alerts"],
  finance: ["dashboard","payouts","refunds","exports","revenue"],
  compliance: ["dashboard","collectors","wtn","alerts","exports"]
};

function getAdminFromRequest(req) {
  const masterKey = process.env.ADMIN_KEY || "change-me";
  const provided = req.headers["x-admin-key"] || req.query?.admin_key || "";
  if (provided && provided === masterKey) {
    return { id: "owner-master", name: "Owner", role: "owner", permissions: ["*"], master: true };
  }
  const admins = readJson("admin_users.json", []);
  const admin = admins.find(a => a.apiKey === provided && a.active !== false);
  if (!admin) return null;
  admin.permissions = admin.permissions || ADMIN_ROLES[admin.role] || [];
  return admin;
}

function requireAdmin(req, res, permission = "dashboard") {
  const admin = getAdminFromRequest(req);
  if (!admin) {
    res.status(401).json({ error: "Unauthorized admin access" });
    return null;
  }
  const allowed = admin.permissions?.includes("*") || admin.permissions?.includes(permission);
  if (!allowed) {
    res.status(403).json({ error: "Admin permission denied", required: permission });
    return null;
  }
  return admin;
}

function publicUser(user) {
  return { id: user.id, name: user.name, email: user.email, phone: user.phone, role: user.role, approved: !!user.approved, complianceStatus: user.complianceStatus || (user.approved ? "approved" : "pending") };
}


app.get("/api/email-config", (req, res) => {
  res.json({
    supportEmail: EMAILS.support,
    noReplyEmail: EMAILS.noreply,
    paymentsEmail: EMAILS.payments,
    complianceEmail: EMAILS.compliance,
    alertsEmail: EMAILS.alerts
  });
});

app.get("/health", (req, res) => res.json({ ok: true, service: "wrs-marketplace", time: new Date().toISOString() }));


app.post("/api/collector-apply", upload.array("documents", 10), (req, res) => {
  try {
    const input = JSON.parse(req.body.application || "{}");
    const email = normalizeEmail(input.email);
    if (!input.name || !email || !input.password || !input.wasteLicence || !input.insurance) {
      return res.status(400).json({ error: "Name, email, password, waste licence and insurance are required" });
    }
    if (String(input.password).length < 8) {
      return res.status(400).json({ error: "Password must be at least 8 characters" });
    }

    const users = readJson("users.json", []);
    if (users.some(u => normalizeEmail(u.email) === email)) {
      return res.status(400).json({ error: "Email already registered" });
    }

    const collector = {
      id: crypto.randomUUID(),
      name: safeText(input.name, 120),
      email,
      phone: safeText(input.phone, 40),
      role: "collector",
      approved: false,
      complianceStatus: "pending",
      company: safeText(input.company, 160),
      wasteLicence: safeText(input.wasteLicence, 120),
      insurance: safeText(input.insurance, 120),
      vehicle: safeText(input.vehicle, 120),
      areas: safeText(input.areas, 400),
      passwordHash: hashPassword(input.password),
      createdAt: new Date().toISOString(),
      complianceDocuments: (req.files || []).map(f => ({
        originalName: f.originalname,
        storedName: f.filename,
        path: f.path,
        mimetype: f.mimetype,
        size: f.size
      }))
    };

    users.push(collector);
    writeJson("users.json", users);

    const applications = readJson("collector_applications.json", []);
    applications.push({
      id: collector.id,
      name: collector.name,
      email: collector.email,
      phone: collector.phone,
      company: collector.company,
      wasteLicence: collector.wasteLicence,
      insurance: collector.insurance,
      vehicle: collector.vehicle,
      areas: collector.areas,
      complianceStatus: collector.complianceStatus,
      submittedAt: collector.createdAt,
      documents: collector.complianceDocuments
    });
    writeJson("collector_applications.json", applications);

    res.json({ ok: true, status: "pending", message: "Collector application submitted for compliance review" });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Collector application failed" });
  }
});

app.post("/api/register", (req, res) => {
  const { name, email, phone, password, role } = req.body || {};
  const cleanEmail = normalizeEmail(email);
  if (!name || !cleanEmail || !password) return res.status(400).json({ error: "Name, email and password required" });
  if (String(password).length < 8) return res.status(400).json({ error: "Password must be at least 8 characters" });
  const users = readJson("users.json", []);
  if (users.some(u => normalizeEmail(u.email) === cleanEmail)) return res.status(400).json({ error: "Email already registered" });
  const user = {
    id: crypto.randomUUID(),
    name: safeText(name, 120),
    email: cleanEmail,
    phone: safeText(phone, 40),
    role: role === "collector" ? "collector" : "customer",
    approved: role !== "collector",
    complianceStatus: role === "collector" ? "pending" : "not_required",
    passwordHash: hashPassword(password),
    createdAt: new Date().toISOString()
  };
  users.push(user);
  writeJson("users.json", users);
  const token = signToken({ id: user.id, email: user.email, role: user.role });
  res.json({ token, user: publicUser(user) });
});

app.post("/api/login", (req, res) => {
  const { email, password } = req.body || {};
  const cleanEmail = normalizeEmail(email);
  if (!cleanEmail || !password) return res.status(400).json({ error: "Email and password required" });
  const users = readJson("users.json", []);
  const user = users.find(u => normalizeEmail(u.email) === cleanEmail);
  if (!user || !verifyPassword(password, user.passwordHash)) return res.status(401).json({ error: "Invalid email or password" });
  const token = signToken({ id: user.id, email: user.email, role: user.role });
  res.json({ token, user: publicUser(user) });
});

app.get("/api/me", authRequired, (req, res) => {
  const users = readJson("users.json", []);
  const user = users.find(u => u.id === req.user.id);
  if (!user) return res.status(404).json({ error: "User not found" });
  res.json({ user: publicUser(user) });
});

app.get("/api/stats", (req, res) => {
  const listings = readJson("listings.json", []);
  res.json({ openListings: listings.filter(l => l.status === "open").length });
});

app.post("/api/listings", authRequired, upload.array("files", 8), (req, res) => {
  let input = {};
  try {
    input = JSON.parse(req.body.listing || "{}");
  } catch {
    return res.status(400).json({ error: "Invalid listing payload" });
  }
  if (!input.title || !input.address || !input.postcode) return res.status(400).json({ error: "Title, address and postcode required" });
  const listings = readJson("listings.json", []);
  const listing = {
    id: crypto.randomUUID(),
    customerId: req.user.id,
    title: safeText(input.title, 140),
    description: safeText(input.description, MAX_TEXT_LENGTH),
    address: safeText(input.address, 220),
    postcode: safeText(input.postcode, 20),
    wasteType: safeText(input.wasteType, 60),
    loadKey: safeText(input.loadKey, 20),
    access: safeText(input.access, 40),
    date: safeText(input.date, 20),
    reusePossible: !!input.reusePossible,
    status: "open",
    createdAt: new Date().toISOString(),
    offers: [],
    files: (req.files || []).map(f => ({ originalName: f.originalname, storedName: f.filename, path: f.path, mimetype: f.mimetype, size: f.size }))
  };
  listings.push(listing);
  writeJson("listings.json", listings);
  res.json({ listing });
});

app.get("/api/my-listings", authRequired, (req, res) => {
  const listings = readJson("listings.json", []).filter(l => l.customerId === req.user.id).map(l => ({ ...l, offerCount: l.offers.length }));
  res.json({ listings });
});

app.get("/api/listings/open", authRequired, (req, res) => {
  if (req.user.role !== "collector") return res.status(403).json({ error: "Collectors only" });
  const users = readJson("users.json", []);
  const collectorUser = users.find(u => u.id === req.user.id);
  if (!collectorUser?.approved) return res.status(403).json({ error: "Collector account pending compliance approval" });
  const listings = readJson("listings.json", []).filter(l => l.status === "open").map(l => ({ ...l, offerCount: l.offers.length }));
  res.json({ listings });
});

app.get("/api/listings/:id", authRequired, (req, res) => {
  const listing = readJson("listings.json", []).find(l => l.id === req.params.id);
  if (!listing) return res.status(404).json({ error: "Listing not found" });
  res.json({ listing: { ...listing, offerCount: listing.offers.length } });
});

app.post("/api/listings/:id/offers", authRequired, (req, res) => {
  if (req.user.role !== "collector") return res.status(403).json({ error: "Collectors only" });
  const users = readJson("users.json", []);
  const collectorUser = users.find(u => u.id === req.user.id);
  if (!collectorUser?.approved) return res.status(403).json({ error: "Collector account pending compliance approval" });
  const { amount, message } = req.body || {};
  const price = Math.ceil(parseNumber(amount));
  if (!price || price < 1) return res.status(400).json({ error: "Offer amount required" });
  const minRules = readJson("minimum_bid_rules.json", []).filter(r => r.enabled);
  const defaultMin = minRules.find(r => r.wasteType === "default" && r.loadKey === "default")?.minBid || 0;
  if (defaultMin && price < defaultMin) return res.status(400).json({ error: `Minimum bid is £${defaultMin}` });
  const listings = readJson("listings.json", []);
  const listing = listings.find(l => l.id === req.params.id);
  if (!listing) return res.status(404).json({ error: "Listing not found" });
  if (listing.status !== "open") return res.status(400).json({ error: "Listing is no longer open" });
  const collector = collectorUser;
  const offer = {
    id: crypto.randomUUID(),
    collectorId: req.user.id,
    collectorName: collector?.name || "Collector",
    amount: price,
    marketplaceFee: marketplaceFee(price),
    customerTotal: customerTotal(price),
    feeRate: MARKETPLACE_FEE_RATE,
    message: safeText(message, 500),
    fixedPriceAcknowledged: !!req.body.fixedPriceAcknowledged,
    priceLockedAfterAcceptance: true,
    priceChangeAllowedOnlyIfWasteNotAsShown: true,
    status: "sent",
    createdAt: new Date().toISOString()
  };
  listing.offers.push(offer);
  writeJson("listings.json", listings);
  res.json({ offer });
});

app.get("/api/listings/:id/offers", authRequired, (req, res) => {
  const listings = readJson("listings.json", []);
  const listing = listings.find(l => l.id === req.params.id);
  if (!listing) return res.status(404).json({ error: "Listing not found" });
  if (listing.customerId !== req.user.id) return res.status(403).json({ error: "Not your listing" });
  res.json({ listing, offers: listing.offers });
});

app.post("/api/listings/:id/offers/:offerId/accept", authRequired, requireStripe, async (req, res) => {
  const listings = readJson("listings.json", []);
  const listing = listings.find(l => l.id === req.params.id);
  if (!listing) return res.status(404).json({ error: "Listing not found" });
  if (listing.customerId !== req.user.id) return res.status(403).json({ error: "Not your listing" });

  const offer = listing.offers.find(o => o.id === req.params.offerId);
  if (!offer) return res.status(404).json({ error: "Offer not found" });
  if (listing.status !== "open" && listing.status !== "accepted_pending_payment") {
    return res.status(400).json({ error: "This listing is no longer available" });
  }

  listing.acceptedOfferId = offer.id;
  listing.status = "accepted_pending_payment";
  listing.offers.forEach(o => o.status = o.id === offer.id ? "accepted_pending_payment" : "declined");

  const bookingRef = "WRS-MKT-" + new Date().toISOString().slice(0,10).replace(/-/g,"") + "-" + crypto.randomBytes(3).toString("hex").toUpperCase();
  const fee = marketplaceFee(offer.amount);
  const total = customerTotal(offer.amount);

  const bookings = readJson("marketplace_bookings.json", []);
  const booking = {
    bookingRef,
    listingId: listing.id,
    customerId: listing.customerId,
    collectorId: offer.collectorId,
    title: listing.title,
    postcode: listing.postcode,
    collectorBid: offer.amount,
    marketplaceFee: fee,
    feeRate: MARKETPLACE_FEE_RATE,
    amount: total,
    paymentStatus: "pending",
    status: "pending_payment",
    payoutStatus: "not_ready",
    priceLockedAfterAcceptance: true,
    priceChangeAllowedOnlyIfWasteNotAsShown: true,
    acceptedOfferId: offer.id,
    createdAt: new Date().toISOString()
  };

  bookings.push(booking);
  writeJson("marketplace_bookings.json", bookings);
  writeJson("listings.json", listings);

  const session = await stripe.checkout.sessions.create({
    mode: "payment",
    customer_email: req.user.email || undefined,
    line_items: [{
      price_data: {
        currency: "gbp",
        product_data: {
          name: "Waste Marketplace Booking",
          description: `${bookingRef} | ${listing.title}`.slice(0, 500)
        },
        unit_amount: Math.round(total * 100)
      },
      quantity: 1
    }],
    metadata: {
      bookingRef,
      listingId: listing.id,
      offerId: offer.id,
      collectorBid: String(offer.amount),
      marketplaceFee: String(fee),
      customerTotal: String(total),
      feeRate: String(MARKETPLACE_FEE_RATE),
      fixedPrice: "true"
    },
    success_url: `${DOMAIN}/success.html?booking_ref=${bookingRef}`,
    cancel_url: `${DOMAIN}/cancel.html?booking_ref=${bookingRef}`
  });

  res.json({ url: session.url, bookingRef, listing, offer, booking });
});

app.post("/api/listings/:id/pay", authRequired, async (req, res) => {
  return res.status(410).json({
    error: "Payment now starts immediately when the customer accepts an offer. Use Accept & Pay."
  });
});

app.get("/api/bookings", authRequired, (req, res) => {
  const bookings = readJson("marketplace_bookings.json", []).filter(b => b.customerId === req.user.id || b.collectorId === req.user.id);
  res.json({ bookings });
});


app.get("/api/admin/collector-applications", (req, res) => {
  if ((req.headers["x-admin-key"] || "") !== (process.env.ADMIN_KEY || "change-me")) return res.status(401).json({ error: "Unauthorized" });
  res.json({ applications: readJson("collector_applications.json", []) });
});

app.post("/api/admin/collectors/:id/approve", (req, res) => {
  if ((req.headers["x-admin-key"] || "") !== (process.env.ADMIN_KEY || "change-me")) return res.status(401).json({ error: "Unauthorized" });
  const users = readJson("users.json", []);
  const user = users.find(u => u.id === req.params.id && u.role === "collector");
  if (!user) return res.status(404).json({ error: "Collector not found" });
  user.approved = true;
  user.complianceStatus = "approved";
  user.approvedAt = new Date().toISOString();
  writeJson("users.json", users);

  const applications = readJson("collector_applications.json", []);
  const appRecord = applications.find(a => a.id === req.params.id);
  if (appRecord) {
    appRecord.complianceStatus = "approved";
    appRecord.approvedAt = user.approvedAt;
    writeJson("collector_applications.json", applications);
  }

  res.json({ ok: true, user: publicUser(user) });
});

app.post("/api/admin/collectors/:id/reject", (req, res) => {
  if ((req.headers["x-admin-key"] || "") !== (process.env.ADMIN_KEY || "change-me")) return res.status(401).json({ error: "Unauthorized" });
  const users = readJson("users.json", []);
  const user = users.find(u => u.id === req.params.id && u.role === "collector");
  if (!user) return res.status(404).json({ error: "Collector not found" });
  user.approved = false;
  user.complianceStatus = "rejected";
  user.rejectedAt = new Date().toISOString();
  writeJson("users.json", users);

  const applications = readJson("collector_applications.json", []);
  const appRecord = applications.find(a => a.id === req.params.id);
  if (appRecord) {
    appRecord.complianceStatus = "rejected";
    appRecord.rejectedAt = user.rejectedAt;
    writeJson("collector_applications.json", applications);
  }

  res.json({ ok: true, user: publicUser(user) });
});


app.post("/api/bookings/:bookingRef/complete", authRequired, (req, res) => {
  const bookings = readJson("marketplace_bookings.json", []);
  const booking = bookings.find(b => b.bookingRef === req.params.bookingRef);
  if (!booking) return res.status(404).json({ error: "Booking not found" });

  if (booking.collectorId !== req.user.id) {
    return res.status(403).json({ error: "Only the assigned collector can complete this job" });
  }

  if (booking.paymentStatus !== "paid" && booking.status !== "in_progress" && booking.status !== "paid") {
    return res.status(400).json({ error: "Job cannot be completed until customer payment is received" });
  }

  if (!booking.tippingLocation || !booking.tippingLocation.siteName || !booking.tippingLocation.siteAddress || !booking.tippingLocation.confirmed) {
    return res.status(400).json({ error: "Tipping/disposal location and collector confirmation are required before completing this job" });
  }

  const note = saveWasteTransferNote(booking.bookingRef);
  booking.wasteTransferNote = note ? { filename: note.filename, generatedAt: new Date().toISOString() } : booking.wasteTransferNote;
  booking.status = "completed";
  booking.completedAt = new Date().toISOString();
  booking.completedBy = req.user.id;
  booking.payoutStatus = "awaiting_payout";
  booking.complianceChecklist = {
    customerPaid: true,
    tippingLocationAdded: true,
    collectorConfirmedDisposal: true,
    wasteTransferNoteGenerated: !!booking.wasteTransferNote,
    completedAt: booking.completedAt
  };

  writeJson("marketplace_bookings.json", bookings);
  res.json({ ok: true, booking });
});


app.post("/api/bookings/:bookingRef/price-change-request", authRequired, upload.array("evidence", 6), (req, res) => {
  const bookings = readJson("marketplace_bookings.json", []);
  const booking = bookings.find(b => b.bookingRef === req.params.bookingRef);
  if (!booking) return res.status(404).json({ error: "Booking not found" });

  if (booking.collectorId !== req.user.id) {
    return res.status(403).json({ error: "Only the assigned collector can request a price review" });
  }

  const input = JSON.parse(req.body.request || "{}");
  if (!input.reason || !input.requestedAmount) {
    return res.status(400).json({ error: "Reason and requested amount required" });
  }

  booking.priceChangeRequest = {
    status: "pending_admin_review",
    reason: input.reason,
    requestedCollectorBid: Number(input.requestedAmount),
    originalCollectorBid: booking.collectorBid,
    originalCustomerTotal: booking.amount,
    submittedAt: new Date().toISOString(),
    submittedBy: req.user.id,
    evidence: (req.files || []).map(f => ({
      originalName: f.originalname,
      storedName: f.filename,
      path: f.path,
      mimetype: f.mimetype,
      size: f.size
    })),
    rule: "Price can only be reviewed if waste is materially different from listing/photos or access/waste issue was undisclosed."
  };

  writeJson("marketplace_bookings.json", bookings);
  res.json({ ok: true, booking });
});

app.post("/api/admin/bookings/:bookingRef/price-change/approve", (req, res) => {
  if ((req.headers["x-admin-key"] || "") !== (process.env.ADMIN_KEY || "change-me")) return res.status(401).json({ error: "Unauthorized" });

  const bookings = readJson("marketplace_bookings.json", []);
  const booking = bookings.find(b => b.bookingRef === req.params.bookingRef);
  if (!booking || !booking.priceChangeRequest) return res.status(404).json({ error: "Price change request not found" });

  booking.priceChangeRequest.status = "approved";
  booking.priceChangeRequest.reviewedAt = new Date().toISOString();
  booking.priceChangeRequest.reviewNotes = req.body?.notes || "";

  // Note: For paid bookings, do not silently alter Stripe payment. Use this as admin-approved extra charge record.
  booking.approvedExtraCharge = {
    newCollectorBidRequested: booking.priceChangeRequest.requestedCollectorBid,
    extraCollectorAmount: Math.max(0, Number(booking.priceChangeRequest.requestedCollectorBid) - Number(booking.collectorBid || 0)),
    reason: booking.priceChangeRequest.reason,
    approvedAt: booking.priceChangeRequest.reviewedAt
  };

  writeJson("marketplace_bookings.json", bookings);
  res.json({ ok: true, booking });
});

app.post("/api/admin/bookings/:bookingRef/price-change/reject", (req, res) => {
  if ((req.headers["x-admin-key"] || "") !== (process.env.ADMIN_KEY || "change-me")) return res.status(401).json({ error: "Unauthorized" });

  const bookings = readJson("marketplace_bookings.json", []);
  const booking = bookings.find(b => b.bookingRef === req.params.bookingRef);
  if (!booking || !booking.priceChangeRequest) return res.status(404).json({ error: "Price change request not found" });

  booking.priceChangeRequest.status = "rejected";
  booking.priceChangeRequest.reviewedAt = new Date().toISOString();
  booking.priceChangeRequest.reviewNotes = req.body?.notes || "";
  writeJson("marketplace_bookings.json", bookings);
  res.json({ ok: true, booking });
});

app.post("/api/admin/bookings/:bookingRef/pay-collector", (req, res) => {
  if ((req.headers["x-admin-key"] || "") !== (process.env.ADMIN_KEY || "change-me")) return res.status(401).json({ error: "Unauthorized" });

  const bookings = readJson("marketplace_bookings.json", []);
  const booking = bookings.find(b => b.bookingRef === req.params.bookingRef);
  if (!booking) return res.status(404).json({ error: "Booking not found" });

  if (booking.status !== "completed" || booking.payoutStatus !== "awaiting_payout") {
    return res.status(400).json({ error: "Collector can only be paid after job completion and compliance checks" });
  }

  if (!booking.wasteTransferNote || !booking.tippingLocation || !booking.tippingLocation.confirmed) {
    return res.status(400).json({ error: "WTN and tipping confirmation required before payout" });
  }

  const payoutInput = req.body || {};
  booking.payoutStatus = "paid_out";
  booking.status = "paid_out";
  booking.payout = {
    amount: booking.collectorBid || 0,
    method: payoutInput.method || "manual_bank_transfer",
    reference: payoutInput.reference || "",
    notes: payoutInput.notes || "",
    paidAt: new Date().toISOString()
  };

  const payouts = readJson("collector_payouts.json", []);
  payouts.push({
    bookingRef: booking.bookingRef,
    collectorId: booking.collectorId,
    amount: booking.payout.amount,
    method: booking.payout.method,
    reference: booking.payout.reference,
    paidAt: booking.payout.paidAt
  });

  writeJson("collector_payouts.json", payouts);
  writeJson("marketplace_bookings.json", bookings);
  res.json({ ok: true, booking });
});

app.get("/api/admin/payouts", (req, res) => {
  if ((req.headers["x-admin-key"] || "") !== (process.env.ADMIN_KEY || "change-me")) return res.status(401).json({ error: "Unauthorized" });
  res.json({ payouts: readJson("collector_payouts.json", []) });
});


app.get("/api/collector/dashboard", authRequired, (req, res) => {
  if (req.user.role !== "collector") return res.status(403).json({ error: "Collectors only" });
  const users = readJson("users.json", []);
  const me = users.find(u => u.id === req.user.id);
  const listings = readJson("listings.json", []);
  const bookings = readJson("marketplace_bookings.json", []).filter(b => b.collectorId === req.user.id);
  const availableJobs = me?.approved ? listings.filter(l => l.status === "open").length : 0;
  const activeJobs = bookings.filter(b => ["in_progress","paid","completed"].includes(b.status) && b.payoutStatus !== "paid_out").length;
  const awaitingPayout = bookings.filter(b => b.payoutStatus === "awaiting_payout").reduce((s,b)=>s+Number(b.collectorBid||0),0);
  const completedJobs = bookings.filter(b => ["completed","paid_out"].includes(b.status)).length;
  res.json({
    complianceStatus: me?.complianceStatus || (me?.approved ? "approved" : "pending"),
    approved: !!me?.approved,
    availableJobs,
    activeJobs,
    awaitingPayout,
    completedJobs
  });
});

app.get("/api/collector/active-jobs", authRequired, (req, res) => {
  if (req.user.role !== "collector") return res.status(403).json({ error: "Collectors only" });
  const bookings = readJson("marketplace_bookings.json", []).filter(b => 
    b.collectorId === req.user.id && ["in_progress","paid","completed"].includes(b.status) && b.payoutStatus !== "paid_out"
  );
  res.json({ bookings });
});

app.get("/api/collector/earnings", authRequired, (req, res) => {
  if (req.user.role !== "collector") return res.status(403).json({ error: "Collectors only" });
  const bookings = readJson("marketplace_bookings.json", []).filter(b => b.collectorId === req.user.id);
  const awaitingPayout = bookings.filter(b => b.payoutStatus === "awaiting_payout").reduce((s,b)=>s+Number(b.collectorBid||0),0);
  const paidOut = bookings.filter(b => b.payoutStatus === "paid_out").reduce((s,b)=>s+Number(b.collectorBid||0),0);
  const completedJobs = bookings.filter(b => ["completed","paid_out"].includes(b.status)).length;
  res.json({ awaitingPayout, paidOut, completedJobs, jobs: bookings });
});


app.post("/api/admin/users/:id/suspend", (req, res) => {
  if ((req.headers["x-admin-key"] || "") !== (process.env.ADMIN_KEY || "change-me")) return res.status(401).json({ error: "Unauthorized" });
  const users = readJson("users.json", []);
  const user = users.find(u => u.id === req.params.id);
  if (!user) return res.status(404).json({ error: "User not found" });
  user.suspended = true;
  user.suspendedAt = new Date().toISOString();
  user.suspensionReason = req.body?.reason || "";
  writeJson("users.json", users);
  res.json({ ok: true, user: publicUser(user) });
});

app.post("/api/admin/users/:id/reactivate", (req, res) => {
  if ((req.headers["x-admin-key"] || "") !== (process.env.ADMIN_KEY || "change-me")) return res.status(401).json({ error: "Unauthorized" });
  const users = readJson("users.json", []);
  const user = users.find(u => u.id === req.params.id);
  if (!user) return res.status(404).json({ error: "User not found" });
  user.suspended = false;
  user.reactivatedAt = new Date().toISOString();
  writeJson("users.json", users);
  res.json({ ok: true, user: publicUser(user) });
});

app.get("/api/admin/all-jobs", (req, res) => {
  if ((req.headers["x-admin-key"] || "") !== (process.env.ADMIN_KEY || "change-me")) return res.status(401).json({ error: "Unauthorized" });
  res.json({
    listings: readJson("listings.json", []),
    bookings: readJson("marketplace_bookings.json", []),
    payouts: readJson("collector_payouts.json", [])
  });
});


app.post("/api/admin/bookings/:bookingRef/refund", (req, res) => {
  if ((req.headers["x-admin-key"] || "") !== (process.env.ADMIN_KEY || "change-me")) return res.status(401).json({ error: "Unauthorized" });
  const bookings = readJson("marketplace_bookings.json", []);
  const booking = bookings.find(b => b.bookingRef === req.params.bookingRef);
  if (!booking) return res.status(404).json({ error: "Booking not found" });

  const amount = Number(req.body?.amount || booking.amount || 0);
  booking.refund = {
    amount,
    type: req.body?.type || "manual",
    reason: req.body?.reason || "",
    status: "recorded_manual_refund",
    createdAt: new Date().toISOString()
  };
  booking.status = booking.status === "paid_out" ? booking.status : "refund_recorded";
  writeJson("marketplace_bookings.json", bookings);
  addAuditLog("refund_recorded", { bookingRef: booking.bookingRef, amount, reason: booking.refund.reason });
  res.json({ ok: true, booking });
});

app.post("/api/admin/bookings/:bookingRef/cancel", (req, res) => {
  if ((req.headers["x-admin-key"] || "") !== (process.env.ADMIN_KEY || "change-me")) return res.status(401).json({ error: "Unauthorized" });
  const bookings = readJson("marketplace_bookings.json", []);
  const booking = bookings.find(b => b.bookingRef === req.params.bookingRef);
  if (!booking) return res.status(404).json({ error: "Booking not found" });

  booking.status = "cancelled";
  booking.cancelledAt = new Date().toISOString();
  booking.cancelledBy = "admin";
  booking.cancellationReason = req.body?.reason || "";
  writeJson("marketplace_bookings.json", bookings);
  addAuditLog("booking_cancelled", { bookingRef: booking.bookingRef, reason: booking.cancellationReason });
  res.json({ ok: true, booking });
});

app.post("/api/admin/bookings/:bookingRef/reassign", (req, res) => {
  if ((req.headers["x-admin-key"] || "") !== (process.env.ADMIN_KEY || "change-me")) return res.status(401).json({ error: "Unauthorized" });
  const bookings = readJson("marketplace_bookings.json", []);
  const booking = bookings.find(b => b.bookingRef === req.params.bookingRef);
  if (!booking) return res.status(404).json({ error: "Booking not found" });

  const users = readJson("users.json", []);
  const newCollector = users.find(u => u.id === req.body?.collectorId && u.role === "collector");
  if (!newCollector) return res.status(404).json({ error: "New collector not found" });
  if (!newCollector.approved || newCollector.suspended) return res.status(400).json({ error: "Collector must be approved and active" });

  const oldCollectorId = booking.collectorId;
  booking.collectorId = newCollector.id;
  booking.reassignedAt = new Date().toISOString();
  booking.reassignmentReason = req.body?.reason || "";
  booking.reassignmentHistory = booking.reassignmentHistory || [];
  booking.reassignmentHistory.push({ oldCollectorId, newCollectorId: newCollector.id, reason: booking.reassignmentReason, at: booking.reassignedAt });
  writeJson("marketplace_bookings.json", bookings);
  addAuditLog("booking_reassigned", { bookingRef: booking.bookingRef, oldCollectorId, newCollectorId: newCollector.id, reason: booking.reassignmentReason });
  res.json({ ok: true, booking });
});

app.post("/api/admin/bookings/:bookingRef/featured", (req, res) => {
  if ((req.headers["x-admin-key"] || "") !== (process.env.ADMIN_KEY || "change-me")) return res.status(401).json({ error: "Unauthorized" });
  const bookings = readJson("marketplace_bookings.json", []);
  const booking = bookings.find(b => b.bookingRef === req.params.bookingRef);
  if (!booking) return res.status(404).json({ error: "Booking not found" });
  booking.featured = !!req.body?.featured;
  booking.urgent = !!req.body?.urgent;
  booking.featuredNotes = req.body?.notes || "";
  writeJson("marketplace_bookings.json", bookings);
  addAuditLog("booking_featured_updated", { bookingRef: booking.bookingRef, featured: booking.featured, urgent: booking.urgent });
  res.json({ ok: true, booking });
});

app.post("/api/admin/listings/:id/featured", (req, res) => {
  if ((req.headers["x-admin-key"] || "") !== (process.env.ADMIN_KEY || "change-me")) return res.status(401).json({ error: "Unauthorized" });
  const listings = readJson("listings.json", []);
  const listing = listings.find(l => l.id === req.params.id);
  if (!listing) return res.status(404).json({ error: "Listing not found" });
  listing.featured = !!req.body?.featured;
  listing.urgent = !!req.body?.urgent;
  listing.featuredNotes = req.body?.notes || "";
  writeJson("listings.json", listings);
  addAuditLog("listing_featured_updated", { listingId: listing.id, featured: listing.featured, urgent: listing.urgent });
  res.json({ ok: true, listing });
});

app.post("/api/admin/users/:id/restrict-area", (req, res) => {
  if ((req.headers["x-admin-key"] || "") !== (process.env.ADMIN_KEY || "change-me")) return res.status(401).json({ error: "Unauthorized" });
  const users = readJson("users.json", []);
  const user = users.find(u => u.id === req.params.id);
  if (!user) return res.status(404).json({ error: "User not found" });
  user.areaRestrictions = user.areaRestrictions || [];
  user.areaRestrictions.push({
    area: req.body?.area || "",
    reason: req.body?.reason || "",
    createdAt: new Date().toISOString()
  });
  writeJson("users.json", users);
  addAuditLog("collector_area_restricted", { userId: user.id, area: req.body?.area, reason: req.body?.reason });
  res.json({ ok: true, user: publicUser(user) });
});

app.post("/api/admin/users/:id/document-expiry", (req, res) => {
  if ((req.headers["x-admin-key"] || "") !== (process.env.ADMIN_KEY || "change-me")) return res.status(401).json({ error: "Unauthorized" });
  const users = readJson("users.json", []);
  const user = users.find(u => u.id === req.params.id);
  if (!user) return res.status(404).json({ error: "User not found" });
  user.documentExpiry = {
    wasteLicenceExpiry: req.body?.wasteLicenceExpiry || user.documentExpiry?.wasteLicenceExpiry || "",
    insuranceExpiry: req.body?.insuranceExpiry || user.documentExpiry?.insuranceExpiry || "",
    vehicleInsuranceExpiry: req.body?.vehicleInsuranceExpiry || user.documentExpiry?.vehicleInsuranceExpiry || "",
    updatedAt: new Date().toISOString()
  };
  writeJson("users.json", users);
  addAuditLog("collector_document_expiry_updated", { userId: user.id, documentExpiry: user.documentExpiry });
  res.json({ ok: true, user: publicUser(user) });
});

app.post("/api/admin/disputes", (req, res) => {
  if ((req.headers["x-admin-key"] || "") !== (process.env.ADMIN_KEY || "change-me")) return res.status(401).json({ error: "Unauthorized" });
  const disputes = readJson("disputes.json", []);
  const dispute = {
    id: crypto.randomUUID(),
    bookingRef: req.body?.bookingRef || "",
    raisedBy: req.body?.raisedBy || "admin",
    reason: req.body?.reason || "",
    customerNotes: req.body?.customerNotes || "",
    collectorNotes: req.body?.collectorNotes || "",
    status: "open",
    decision: "",
    createdAt: new Date().toISOString()
  };
  disputes.push(dispute);
  writeJson("disputes.json", disputes);
  addAuditLog("dispute_opened", dispute);
  res.json({ ok: true, dispute });
});

app.post("/api/admin/disputes/:id/resolve", (req, res) => {
  if ((req.headers["x-admin-key"] || "") !== (process.env.ADMIN_KEY || "change-me")) return res.status(401).json({ error: "Unauthorized" });
  const disputes = readJson("disputes.json", []);
  const dispute = disputes.find(d => d.id === req.params.id);
  if (!dispute) return res.status(404).json({ error: "Dispute not found" });
  dispute.status = "resolved";
  dispute.decision = req.body?.decision || "";
  dispute.resolvedAt = new Date().toISOString();
  writeJson("disputes.json", disputes);
  addAuditLog("dispute_resolved", { disputeId: dispute.id, decision: dispute.decision });
  res.json({ ok: true, dispute });
});

app.get("/api/admin/audit-log", (req, res) => {
  if ((req.headers["x-admin-key"] || "") !== (process.env.ADMIN_KEY || "change-me")) return res.status(401).json({ error: "Unauthorized" });
  res.json({ auditLog: readJson("audit_log.json", []), serviceAreas: readJson("service_areas.json", []), minimumBidRules: readJson("minimum_bid_rules.json", []), reviews: readJson("reviews.json", []), adminUsers: readJson("admin_users.json", []).map(a => ({...a, apiKey: "hidden"})), systemSettings: readJson("system_settings.json", {}), alertSettings: readJson("alert_settings.json", {}) });
});

app.get("/api/admin/export/:type", (req, res) => {
  if (((req.headers["x-admin-key"] || req.query?.admin_key || "") !== (process.env.ADMIN_KEY || "change-me"))) return res.status(401).send("Unauthorized");
  const type = req.params.type;
  const map = {
    bookings: readJson("marketplace_bookings.json", []),
    listings: readJson("listings.json", []),
    users: readJson("users.json", []),
    payouts: readJson("collector_payouts.json", []),
    disputes: readJson("disputes.json", []),
    audit: readJson("audit_log.json", [])
  };
  const rows = map[type] || [];
  const keys = Array.from(new Set(rows.flatMap(r => Object.keys(r))));
  const csv = [keys.join(","), ...rows.map(r => keys.map(k => JSON.stringify(r[k] ?? "")).join(","))].join("\n");
  res.setHeader("Content-Type", "text/csv");
  res.setHeader("Content-Disposition", `attachment; filename="wrs-${type}.csv"`);
  res.send(csv);
});


app.get("/api/admin/revenue-dashboard", (req, res) => {
  if ((req.headers["x-admin-key"] || "") !== (process.env.ADMIN_KEY || "change-me")) return res.status(401).json({ error: "Unauthorized" });
  const bookings = readJson("marketplace_bookings.json", []);
  const totalCustomerPayments = bookings.reduce((s,b)=>s+Number(b.amount||0),0);
  const totalCollectorBids = bookings.reduce((s,b)=>s+Number(b.collectorBid||0),0);
  const totalFees = bookings.reduce((s,b)=>s+Number(b.marketplaceFee||0),0);
  const awaitingPayout = bookings.filter(b=>b.payoutStatus==="awaiting_payout").reduce((s,b)=>s+Number(b.collectorBid||0),0);
  const paidOut = bookings.filter(b=>b.payoutStatus==="paid_out").reduce((s,b)=>s+Number(b.collectorBid||0),0);
  const refunds = bookings.reduce((s,b)=>s+Number(b.refund?.amount||0),0);
  res.json({ totalCustomerPayments, totalCollectorBids, totalFees, awaitingPayout, paidOut, refunds, netAfterRefunds: totalCustomerPayments - refunds });
});

app.post("/api/admin/service-areas", (req, res) => {
  if ((req.headers["x-admin-key"] || "") !== (process.env.ADMIN_KEY || "change-me")) return res.status(401).json({ error: "Unauthorized" });
  const areas = readJson("service_areas.json", []);
  const area = { id: crypto.randomUUID(), area: req.body?.area || "", postcodePrefix: req.body?.postcodePrefix || "", enabled: req.body?.enabled !== false, notes: req.body?.notes || "", createdAt: new Date().toISOString() };
  areas.push(area);
  writeJson("service_areas.json", areas);
  addAuditLog("service_area_added", area);
  res.json({ ok: true, area, areas });
});

app.post("/api/admin/service-areas/:id/toggle", (req, res) => {
  if ((req.headers["x-admin-key"] || "") !== (process.env.ADMIN_KEY || "change-me")) return res.status(401).json({ error: "Unauthorized" });
  const areas = readJson("service_areas.json", []);
  const area = areas.find(a=>a.id===req.params.id);
  if (!area) return res.status(404).json({ error: "Area not found" });
  area.enabled = !!req.body?.enabled;
  area.updatedAt = new Date().toISOString();
  writeJson("service_areas.json", areas);
  addAuditLog("service_area_toggled", area);
  res.json({ ok: true, area, areas });
});

app.post("/api/admin/users/:id/commission", (req, res) => {
  if ((req.headers["x-admin-key"] || "") !== (process.env.ADMIN_KEY || "change-me")) return res.status(401).json({ error: "Unauthorized" });
  const users = readJson("users.json", []);
  const user = users.find(u=>u.id===req.params.id);
  if (!user) return res.status(404).json({ error: "User not found" });
  user.commissionRate = Number(req.body?.commissionRate ?? 0.20);
  user.commissionNotes = req.body?.notes || "";
  user.commissionUpdatedAt = new Date().toISOString();
  writeJson("users.json", users);
  addAuditLog("collector_commission_updated", { userId:user.id, commissionRate:user.commissionRate });
  res.json({ ok:true, user: publicUser(user) });
});

app.post("/api/admin/minimum-bid-rules", (req, res) => {
  if ((req.headers["x-admin-key"] || "") !== (process.env.ADMIN_KEY || "change-me")) return res.status(401).json({ error: "Unauthorized" });
  const rules = readJson("minimum_bid_rules.json", []);
  const rule = { id: crypto.randomUUID(), wasteType:req.body?.wasteType||"default", loadKey:req.body?.loadKey||"default", minBid:Number(req.body?.minBid||0), enabled:req.body?.enabled!==false, createdAt:new Date().toISOString() };
  rules.push(rule);
  writeJson("minimum_bid_rules.json", rules);
  addAuditLog("minimum_bid_rule_added", rule);
  res.json({ ok:true, rule, rules });
});

app.post("/api/admin/users/:id/risk-flag", (req, res) => {
  if ((req.headers["x-admin-key"] || "") !== (process.env.ADMIN_KEY || "change-me")) return res.status(401).json({ error: "Unauthorized" });
  const users = readJson("users.json", []);
  const user = users.find(u=>u.id===req.params.id);
  if (!user) return res.status(404).json({ error: "User not found" });
  user.riskFlags = user.riskFlags || [];
  user.riskFlags.push({ level:req.body?.level||"medium", reason:req.body?.reason||"", createdAt:new Date().toISOString() });
  writeJson("users.json", users);
  addAuditLog("customer_risk_flag_added", { userId:user.id, level:req.body?.level, reason:req.body?.reason });
  res.json({ ok:true, user: publicUser(user) });
});

app.post("/api/admin/users/:id/performance", (req, res) => {
  if ((req.headers["x-admin-key"] || "") !== (process.env.ADMIN_KEY || "change-me")) return res.status(401).json({ error: "Unauthorized" });
  const users = readJson("users.json", []);
  const user = users.find(u=>u.id===req.params.id);
  if (!user) return res.status(404).json({ error: "User not found" });
  user.performance = {
    score: Number(req.body?.score ?? user.performance?.score ?? 100),
    lateJobs: Number(req.body?.lateJobs ?? user.performance?.lateJobs ?? 0),
    cancellations: Number(req.body?.cancellations ?? user.performance?.cancellations ?? 0),
    complaints: Number(req.body?.complaints ?? user.performance?.complaints ?? 0),
    rating: Number(req.body?.rating ?? user.performance?.rating ?? 5),
    notes: req.body?.notes || user.performance?.notes || "",
    updatedAt: new Date().toISOString()
  };
  writeJson("users.json", users);
  addAuditLog("collector_performance_updated", { userId:user.id, performance:user.performance });
  res.json({ ok:true, user: publicUser(user) });
});

app.post("/api/admin/listings/:id/priority", (req, res) => {
  if ((req.headers["x-admin-key"] || "") !== (process.env.ADMIN_KEY || "change-me")) return res.status(401).json({ error: "Unauthorized" });
  const listings = readJson("listings.json", []);
  const listing = listings.find(l=>l.id===req.params.id);
  if (!listing) return res.status(404).json({ error:"Listing not found" });
  listing.priority = req.body?.priority || "normal";
  listing.priorityNotes = req.body?.notes || "";
  listing.priorityUpdatedAt = new Date().toISOString();
  writeJson("listings.json", listings);
  addAuditLog("listing_priority_updated", { listingId:listing.id, priority:listing.priority });
  res.json({ ok:true, listing });
});

app.post("/api/admin/manual-booking", (req, res) => {
  if ((req.headers["x-admin-key"] || "") !== (process.env.ADMIN_KEY || "change-me")) return res.status(401).json({ error: "Unauthorized" });
  const bookings = readJson("marketplace_bookings.json", []);
  const booking = {
    bookingRef: "WRS-MAN-" + new Date().toISOString().slice(0,10).replace(/-/g,"") + "-" + crypto.randomBytes(3).toString("hex").toUpperCase(),
    manual: true,
    title: req.body?.title || "Manual booking",
    customerName: req.body?.customerName || "",
    customerPhone: req.body?.customerPhone || "",
    customerEmail: req.body?.customerEmail || "",
    address: req.body?.address || "",
    postcode: req.body?.postcode || "",
    wasteType: req.body?.wasteType || "",
    amount: Number(req.body?.amount || 0),
    collectorBid: Number(req.body?.collectorBid || 0),
    marketplaceFee: Number(req.body?.marketplaceFee || 0),
    status: req.body?.status || "manual_created",
    payoutStatus: "not_ready",
    notes: req.body?.notes || "",
    createdAt: new Date().toISOString()
  };
  bookings.push(booking);
  writeJson("marketplace_bookings.json", bookings);
  addAuditLog("manual_booking_created", booking);
  res.json({ ok:true, booking });
});

app.post("/api/admin/jobs/:bookingRef/notes", (req, res) => {
  if ((req.headers["x-admin-key"] || "") !== (process.env.ADMIN_KEY || "change-me")) return res.status(401).json({ error: "Unauthorized" });
  const bookings = readJson("marketplace_bookings.json", []);
  const booking = bookings.find(b=>b.bookingRef===req.params.bookingRef);
  if (!booking) return res.status(404).json({ error:"Booking not found" });
  booking.notesLog = booking.notesLog || [];
  booking.notesLog.push({ visibility:req.body?.visibility||"admin", note:req.body?.note||"", createdAt:new Date().toISOString() });
  writeJson("marketplace_bookings.json", bookings);
  addAuditLog("job_note_added", { bookingRef:booking.bookingRef, visibility:req.body?.visibility });
  res.json({ ok:true, booking });
});

app.get("/api/admin/wtn-alerts", (req, res) => {
  if ((req.headers["x-admin-key"] || "") !== (process.env.ADMIN_KEY || "change-me")) return res.status(401).json({ error: "Unauthorized" });
  const bookings = readJson("marketplace_bookings.json", []);
  const alerts = bookings.filter(b =>
    ["in_progress","completed"].includes(b.status) && (
      !b.tippingLocation ||
      !b.tippingLocation.confirmed ||
      !b.wasteTransferNote
    )
  ).map(b=>({
    bookingRef:b.bookingRef,
    status:b.status,
    missingTipping:!b.tippingLocation,
    missingTippingConfirmation:!b.tippingLocation?.confirmed,
    missingWTN:!b.wasteTransferNote,
    title:b.title,
    postcode:b.postcode
  }));
  res.json({ alerts });
});


app.get("/api/admin/session", (req, res) => {
  const admin = requireAdmin(req, res, "dashboard");
  if (!admin) return;
  res.json({ admin: { id: admin.id, name: admin.name, email: admin.email, role: admin.role, permissions: admin.permissions } });
});

app.get("/api/admin/staff", (req, res) => {
  const admin = requireAdmin(req, res, "settings");
  if (!admin) return;
  res.json({ staff: readJson("admin_users.json", []).map(a => ({ ...a, apiKey: a.apiKey ? "hidden" : "" })) });
});

app.post("/api/admin/staff", (req, res) => {
  const admin = requireAdmin(req, res, "settings");
  if (!admin) return;
  const staff = readJson("admin_users.json", []);
  const newStaff = {
    id: crypto.randomUUID(),
    name: req.body?.name || "",
    email: req.body?.email || "",
    role: req.body?.role || "support",
    permissions: ADMIN_ROLES[req.body?.role || "support"] || ADMIN_ROLES.support,
    apiKey: "wrs_admin_" + crypto.randomBytes(18).toString("hex"),
    active: true,
    createdAt: new Date().toISOString(),
    createdBy: admin.id
  };
  staff.push(newStaff);
  writeJson("admin_users.json", staff);
  addAuditLog("admin_staff_created", { staffId: newStaff.id, role: newStaff.role }, admin.id);
  res.json({ ok: true, staff: newStaff });
});

app.post("/api/admin/staff/:id/update", (req, res) => {
  const admin = requireAdmin(req, res, "settings");
  if (!admin) return;
  const staff = readJson("admin_users.json", []);
  const member = staff.find(s => s.id === req.params.id);
  if (!member) return res.status(404).json({ error: "Staff admin not found" });
  if (req.body?.role) {
    member.role = req.body.role;
    member.permissions = ADMIN_ROLES[member.role] || ADMIN_ROLES.support;
  }
  if (req.body?.active !== undefined) member.active = !!req.body.active;
  if (req.body?.name !== undefined) member.name = req.body.name;
  if (req.body?.email !== undefined) member.email = req.body.email;
  member.updatedAt = new Date().toISOString();
  writeJson("admin_users.json", staff);
  addAuditLog("admin_staff_updated", { staffId: member.id, role: member.role, active: member.active }, admin.id);
  res.json({ ok: true, staff: { ...member, apiKey: "hidden" } });
});

app.post("/api/admin/staff/:id/rotate-key", (req, res) => {
  const admin = requireAdmin(req, res, "settings");
  if (!admin) return;
  const staff = readJson("admin_users.json", []);
  const member = staff.find(s => s.id === req.params.id);
  if (!member) return res.status(404).json({ error: "Staff admin not found" });
  member.apiKey = "wrs_admin_" + crypto.randomBytes(18).toString("hex");
  member.keyRotatedAt = new Date().toISOString();
  writeJson("admin_users.json", staff);
  addAuditLog("admin_staff_key_rotated", { staffId: member.id }, admin.id);
  res.json({ ok: true, staff: member });
});

app.get("/api/admin/system-settings", (req, res) => {
  const admin = requireAdmin(req, res, "settings");
  if (!admin) return;
  res.json({ settings: readJson("system_settings.json", {
    marketplaceFeeRate: 0.20,
    defaultMinimumBid: 0,
    payoutMode: "manual",
    requireWTNBeforePayout: true,
    requireTippingBeforeCompletion: true,
    ukOnly: true,
    instantBookingEnabled: true,
    marketplaceEnabled: true
  }) });
});

app.post("/api/admin/system-settings", (req, res) => {
  const admin = requireAdmin(req, res, "settings");
  if (!admin) return;
  const current = readJson("system_settings.json", {});
  const next = { ...current, ...req.body, updatedAt: new Date().toISOString(), updatedBy: admin.id };
  writeJson("system_settings.json", next);
  addAuditLog("system_settings_updated", next, admin.id);
  res.json({ ok: true, settings: next });
});

app.get("/api/admin/alert-settings", (req, res) => {
  const admin = requireAdmin(req, res, "alerts");
  if (!admin) return;
  res.json({ settings: readJson("alert_settings.json", {
    missingWtnHours: 24,
    overdueJobHours: 24,
    insuranceExpiryWarningDays: 30,
    licenceExpiryWarningDays: 30,
    emailAlertsEnabled: false,
    alertEmail: EMAILS.alerts
  }) });
});

app.post("/api/admin/alert-settings", (req, res) => {
  const admin = requireAdmin(req, res, "alerts");
  if (!admin) return;
  const current = readJson("alert_settings.json", {});
  const next = { ...current, ...req.body, updatedAt: new Date().toISOString(), updatedBy: admin.id };
  writeJson("alert_settings.json", next);
  addAuditLog("alert_settings_updated", next, admin.id);
  res.json({ ok: true, settings: next });
});

app.get("/api/admin/sla-alerts", (req, res) => {
  const admin = requireAdmin(req, res, "alerts");
  if (!admin) return;
  const settings = readJson("alert_settings.json", { overdueJobHours: 24, missingWtnHours: 24, insuranceExpiryWarningDays: 30, licenceExpiryWarningDays: 30 });
  const bookings = readJson("marketplace_bookings.json", []);
  const users = readJson("users.json", []);
  const now = Date.now();
  const overdueMs = Number(settings.overdueJobHours || 24) * 60 * 60 * 1000;
  const missingWtnMs = Number(settings.missingWtnHours || 24) * 60 * 60 * 1000;
  const alerts = [];

  bookings.forEach(b => {
    const created = new Date(b.createdAt || b.paidAt || Date.now()).getTime();
    if (["in_progress","paid"].includes(b.status) && now - created > overdueMs) {
      alerts.push({ type: "overdue_job", bookingRef: b.bookingRef, title: b.title, hours: Math.round((now-created)/3600000) });
    }
    if (["completed","in_progress"].includes(b.status) && !b.wasteTransferNote && now - created > missingWtnMs) {
      alerts.push({ type: "missing_wtn", bookingRef: b.bookingRef, title: b.title });
    }
  });

  const warnDaysInsurance = Number(settings.insuranceExpiryWarningDays || 30);
  const warnDaysLicence = Number(settings.licenceExpiryWarningDays || 30);
  users.filter(u => u.role === "collector").forEach(u => {
    const exp = u.documentExpiry || {};
    [["insuranceExpiry", warnDaysInsurance], ["wasteLicenceExpiry", warnDaysLicence], ["vehicleInsuranceExpiry", warnDaysInsurance]].forEach(([field, days]) => {
      if (exp[field]) {
        const diffDays = Math.ceil((new Date(exp[field]).getTime() - now) / 86400000);
        if (diffDays <= days) alerts.push({ type: "document_expiry", collectorId: u.id, collector: u.name || u.email, field, expiresInDays: diffDays });
      }
    });
  });

  res.json({ alerts });
});

app.get("/api/admin/fraud-alerts", (req, res) => {
  const admin = requireAdmin(req, res, "alerts");
  if (!admin) return;
  const users = readJson("users.json", []);
  const bookings = readJson("marketplace_bookings.json", []);
  const alerts = [];
  const emailCounts = {};
  users.forEach(u => { if (u.email) emailCounts[u.email.toLowerCase()] = (emailCounts[u.email.toLowerCase()] || 0) + 1; });
  Object.entries(emailCounts).filter(([e,c]) => c > 1).forEach(([email,count]) => alerts.push({ type: "duplicate_email", email, count }));
  users.filter(u => (u.riskFlags || []).length).forEach(u => alerts.push({ type: "risk_flagged_user", userId: u.id, email: u.email, flags: u.riskFlags }));
  const cancelledByCustomer = bookings.filter(b => b.status === "cancelled").reduce((acc,b) => { if (b.customerId) acc[b.customerId]=(acc[b.customerId]||0)+1; return acc; }, {});
  Object.entries(cancelledByCustomer).filter(([id,c]) => c >= 3).forEach(([customerId,count]) => alerts.push({ type: "repeat_cancellations", customerId, count }));
  res.json({ alerts });
});

app.post("/api/admin/reviews", (req, res) => {
  const admin = requireAdmin(req, res, "reviews");
  if (!admin) return;
  const reviews = readJson("reviews.json", []);
  const review = { id: crypto.randomUUID(), bookingRef: req.body?.bookingRef || "", customerId: req.body?.customerId || "", collectorId: req.body?.collectorId || "", rating: Number(req.body?.rating || 5), text: req.body?.text || "", status: "pending", createdAt: new Date().toISOString() };
  reviews.push(review);
  writeJson("reviews.json", reviews);
  addAuditLog("review_created", review, admin.id);
  res.json({ ok: true, review });
});

app.get("/api/admin/reviews", (req, res) => {
  const admin = requireAdmin(req, res, "reviews");
  if (!admin) return;
  res.json({ reviews: readJson("reviews.json", []) });
});

app.post("/api/admin/reviews/:id/moderate", (req, res) => {
  const admin = requireAdmin(req, res, "reviews");
  if (!admin) return;
  const reviews = readJson("reviews.json", []);
  const review = reviews.find(r => r.id === req.params.id);
  if (!review) return res.status(404).json({ error: "Review not found" });
  review.status = req.body?.status || "approved";
  review.moderationNotes = req.body?.notes || "";
  review.moderatedAt = new Date().toISOString();
  review.moderatedBy = admin.id;
  writeJson("reviews.json", reviews);
  addAuditLog("review_moderated", { reviewId: review.id, status: review.status }, admin.id);
  res.json({ ok: true, review });
});

app.get("/api/admin/backup", (req, res) => {
  const admin = requireAdmin(req, res, "exports");
  if (!admin) return;
  const backup = {
    generatedAt: new Date().toISOString(),
    users: readJson("users.json", []),
    listings: readJson("listings.json", []),
    bookings: readJson("marketplace_bookings.json", []),
    payouts: readJson("collector_payouts.json", []),
    disputes: readJson("disputes.json", []),
    auditLog: readJson("audit_log.json", []),
    reviews: readJson("reviews.json", []),
    settings: readJson("system_settings.json", {}),
    serviceAreas: readJson("service_areas.json", [])
  };
  res.setHeader("Content-Type", "application/json");
  res.setHeader("Content-Disposition", `attachment; filename="wrs-backup-${new Date().toISOString().slice(0,10)}.json"`);
  res.send(JSON.stringify(backup, null, 2));
});

app.post("/api/admin/backup-settings", (req, res) => {
  const admin = requireAdmin(req, res, "exports");
  if (!admin) return;
  const next = { dailyBackupEnabled: !!req.body?.dailyBackupEnabled, backupEmail: req.body?.backupEmail || "", updatedAt: new Date().toISOString(), updatedBy: admin.id };
  writeJson("backup_settings.json", next);
  addAuditLog("backup_settings_updated", next, admin.id);
  res.json({ ok: true, settings: next });
});

app.get("/api/admin/marketplace", (req, res) => {
  const admin = requireAdmin(req, res, "dashboard");
  if (!admin) return;
  res.json({ users: readJson("users.json", []), listings: readJson("listings.json", []), bookings: readJson("marketplace_bookings.json", []), collectorApplications: readJson("collector_applications.json", []), payouts: readJson("collector_payouts.json", []) });
});


app.post("/api/bookings/:bookingRef/tipping", authRequired, upload.array("tippingEvidence", 6), (req, res) => {
  const bookings = readJson("marketplace_bookings.json", []);
  const booking = bookings.find(b => b.bookingRef === req.params.bookingRef);
  if (!booking) return res.status(404).json({ error: "Booking not found" });

  if (booking.collectorId !== req.user.id && booking.customerId !== req.user.id) {
    return res.status(403).json({ error: "Not your booking" });
  }

  const tipping = JSON.parse(req.body.tipping || "{}");
  booking.tippingLocation = {
    siteName: tipping.siteName || "",
    siteAddress: tipping.siteAddress || "",
    permitNumber: tipping.permitNumber || "",
    tippedAt: tipping.tippedAt || new Date().toISOString(),
    wasteTypeAccepted: tipping.wasteTypeAccepted || "",
    weighbridgeReference: tipping.weighbridgeReference || "",
    confirmed: !!tipping.confirmed,
    confirmedBy: req.user.id,
    confirmedAt: new Date().toISOString()
  };

  booking.tippingEvidenceFiles = (req.files || []).map(f => ({
    originalName: f.originalname,
    storedName: f.filename,
    path: f.path,
    mimetype: f.mimetype,
    size: f.size
  }));

  const note = saveWasteTransferNote(booking.bookingRef);
  booking.wasteTransferNote = note ? { filename: note.filename, generatedAt: new Date().toISOString() } : null;
  writeJson("marketplace_bookings.json", bookings);

  res.json({ ok: true, booking, wasteTransferNote: booking.wasteTransferNote });
});

app.post("/api/bookings/:bookingRef/wtn/generate", authRequired, (req, res) => {
  const ctx = loadBookingContext(req.params.bookingRef);
  if (!ctx) return res.status(404).json({ error: "Booking not found" });
  if (ctx.booking.customerId !== req.user.id && ctx.booking.collectorId !== req.user.id) {
    return res.status(403).json({ error: "Not your booking" });
  }

  const note = saveWasteTransferNote(req.params.bookingRef);
  const bookings = readJson("marketplace_bookings.json", []);
  const booking = bookings.find(b => b.bookingRef === req.params.bookingRef);
  if (booking && note) {
    booking.wasteTransferNote = { filename: note.filename, generatedAt: new Date().toISOString() };
    writeJson("marketplace_bookings.json", bookings);
  }
  res.json({ ok: true, wasteTransferNote: booking?.wasteTransferNote });
});

app.get("/api/bookings/:bookingRef/wtn", authRequired, (req, res) => {
  const ctx = loadBookingContext(req.params.bookingRef);
  if (!ctx) return res.status(404).json({ error: "Booking not found" });
  if (ctx.booking.customerId !== req.user.id && ctx.booking.collectorId !== req.user.id) {
    return res.status(403).json({ error: "Not your booking" });
  }

  const note = saveWasteTransferNote(req.params.bookingRef);
  res.setHeader("Content-Type", "text/html");
  res.setHeader("Content-Disposition", `attachment; filename="${note.filename}"`);
  res.send(note.html);
});

app.post("/api/stripe-webhook", requireStripe, async (req, res) => {
  const sig = req.headers["stripe-signature"];
  const secret = process.env.STRIPE_WEBHOOK_SECRET;
  let event;
  try {
    if (secret && sig) {
      event = stripe.webhooks.constructEvent(req.rawBody, sig, secret);
    } else {
      event = req.body;
    }
  } catch (err) { return res.status(400).send(`Webhook Error: ${err.message}`); }
  if (event.type === "checkout.session.completed") {
    const session = event.data.object;
    const bookingRef = session.metadata?.bookingRef;
    const listingId = session.metadata?.listingId;
    const bookings = readJson("marketplace_bookings.json", []);
    const booking = bookings.find(b => b.bookingRef === bookingRef);
    if (booking) { booking.status = "in_progress"; booking.paymentStatus = "paid"; booking.paidAt = new Date().toISOString(); booking.payoutStatus = "not_ready"; booking.stripeSessionId = session.id; writeJson("marketplace_bookings.json", bookings); saveWasteTransferNote(bookingRef); }
    const listings = readJson("listings.json", []);
    const listing = listings.find(l => l.id === listingId);
    if (listing) { listing.status = "booked_in_progress"; listing.paymentStatus = "paid"; writeJson("listings.json", listings); }
  }
  res.json({ received: true });
});

app.use((err, req, res, next) => {
  const msg = String(err?.message || "");
  if (msg.includes("CORS origin blocked")) return res.status(403).json({ error: "Origin not allowed" });
  if (msg.includes("File type not allowed")) return res.status(400).json({ error: "Unsupported file type" });
  if (err?.type === "entity.too.large") return res.status(413).json({ error: "Request body too large" });
  if (err?.name === "MulterError") return res.status(400).json({ error: err.message });
  console.error("Unhandled error:", err);
  return res.status(500).json({ error: "Internal server error" });
});

const HOST = "0.0.0.0";
app.listen(PORT, HOST, () => {
  console.log(`WRS marketplace app running on ${DOMAIN} (host=${HOST}, port=${PORT})`);
});

