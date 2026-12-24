import { readFileSync } from "node:fs";

const sandboxRef = "ilchljxdcmizltvnjptz";
const expected = {
  VERCEL: "1",
  VERCEL_PROJECT_ID: "prj_9hobrfstLFazRbAr1sGHsfiJLlZl",
  VERCEL_GIT_PROVIDER: "github",
  VERCEL_GIT_COMMIT_REF: "ops/kappa-integrated-2248",
};

const failures = [];
for (const [name, value] of Object.entries(expected)) {
  if (process.env[name] !== value) failures.push(name);
}

if (!/^[a-f0-9]{40}$/.test(process.env.VERCEL_GIT_COMMIT_SHA ?? "")) {
  failures.push("VERCEL_GIT_COMMIT_SHA");
}

const sandboxUrl = `https://${sandboxRef}.supabase.co`;
const acceptanceUrl = "https://hone-staging-kappa.vercel.app";
for (const [name, url] of Object.entries({
  NEXT_PUBLIC_SUPABASE_URL: sandboxUrl,
  NEXT_PUBLIC_APP_ORIGIN: acceptanceUrl,
})) {
  if (process.env[name] !== url && process.env[name] !== `${url}/`) failures.push(name);
}

for (const [name, role] of Object.entries({
  NEXT_PUBLIC_SUPABASE_ANON_KEY: "anon",
  SUPABASE_SERVICE_ROLE_KEY: "service_role",
})) {
  const segments = (process.env[name] ?? "").split(".");
  try {
    const claims = JSON.parse(Buffer.from(segments[1] ?? "", "base64url").toString("utf8"));
    if (segments.length !== 3 || claims.ref !== sandboxRef || claims.role !== role) failures.push(name);
  } catch {
    failures.push(name);
  }
}

for (const [name, value] of Object.entries(process.env)) {
  if (/^(sk|rk|pk)_live_/.test(value?.trim() ?? "")) failures.push(name);
}
for (const name of [
  "TWILIO_ACCOUNT_SID",
  "TWILIO_AUTH_TOKEN",
  "TWILIO_API_KEY_SID",
  "TWILIO_API_KEY_SECRET",
  "TWILIO_US_ACCOUNT_SID",
  "TWILIO_US_AUTH_TOKEN",
  "GOOGLE_OAUTH_CLIENT_ID",
  "GOOGLE_OAUTH_CLIENT_SECRET",
]) {
  if (process.env[name]) failures.push(name);
}
if (process.env.STRIPE_ALLOW_LIVE_MODE === "true") failures.push("STRIPE_ALLOW_LIVE_MODE");

const { crons } = JSON.parse(readFileSync(new URL("../vercel.json", import.meta.url), "utf8"));
if (!Array.isArray(crons) || crons.length > 0) failures.push("vercel.json crons");

if (failures.length > 0) {
  console.error(`Kappa build blocked by staging safety checks: ${failures.join(", ")}`);
  process.exitCode = 1;
} else {
  console.log("Kappa safety checks passed: sandbox database, no live Stripe keys, Twilio disabled, no cron jobs.");
}
