import fs from "fs";
import path from "path";

const dataDir = path.resolve("data");
const backupDir = path.resolve("backups");
const dateTag = new Date().toISOString().replace(/[:.]/g, "-");
const backupPath = path.join(backupDir, `backup-${dateTag}.json`);

function readJson(file, fallback) {
  if (!fs.existsSync(file)) return fallback;
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

const payload = {
  generatedAt: new Date().toISOString(),
  users: readJson(path.join(dataDir, "users.json"), []),
  listings: readJson(path.join(dataDir, "listings.json"), []),
  bookings: readJson(path.join(dataDir, "marketplace_bookings.json"), []),
  payouts: readJson(path.join(dataDir, "collector_payouts.json"), []),
  disputes: readJson(path.join(dataDir, "disputes.json"), []),
  auditLog: readJson(path.join(dataDir, "audit_log.json"), []),
  reviews: readJson(path.join(dataDir, "reviews.json"), []),
  settings: readJson(path.join(dataDir, "system_settings.json"), {})
};

fs.mkdirSync(backupDir, { recursive: true });
fs.writeFileSync(backupPath, JSON.stringify(payload, null, 2));

console.log("Backup written:", backupPath);
