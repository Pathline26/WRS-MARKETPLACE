import fs from "fs";
import path from "path";
import crypto from "crypto";

const dataDir = path.resolve("data");
const adminUsersPath = path.join(dataDir, "admin_users.json");

function readJson(file, fallback) {
  if (!fs.existsSync(file)) return fallback;
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value, null, 2));
}

const email = String(process.env.BOOTSTRAP_ADMIN_EMAIL || "").trim().toLowerCase();
const name = String(process.env.BOOTSTRAP_ADMIN_NAME || "Owner").trim();
const role = String(process.env.BOOTSTRAP_ADMIN_ROLE || "owner").trim();

if (!email) {
  console.error("Set BOOTSTRAP_ADMIN_EMAIL before running bootstrap:admin");
  process.exit(1);
}

const staff = readJson(adminUsersPath, []);
const existing = staff.find((s) => String(s.email || "").toLowerCase() === email);
if (existing) {
  console.log("Admin already exists for", email);
  process.exit(0);
}

const newStaff = {
  id: crypto.randomUUID(),
  name,
  email,
  role,
  permissions: role === "owner" ? ["*"] : ["dashboard"],
  apiKey: "wrs_admin_" + crypto.randomBytes(18).toString("hex"),
  active: true,
  createdAt: new Date().toISOString(),
  createdBy: "bootstrap-script"
};

staff.push(newStaff);
writeJson(adminUsersPath, staff);

console.log("Admin created");
console.log("Email:", newStaff.email);
console.log("Role:", newStaff.role);
console.log("API Key:", newStaff.apiKey);
