#!/usr/bin/env node
// Security: reads the environment only and prints names with present, absent or malformed, never a value.

const ACCOUNT_SID = /^AC[0-9a-fA-F]{32}$/;
const PROFILE_SID = /^BU[0-9a-fA-F]{32}$/;

// Constraint: the same forms as lib/sms/twilio-account.ts; tests/scripts/sms-us-account.test.ts pins them together.
export const US_SETTINGS = [
  { name: "TWILIO_US_ACCOUNT_SID", ok: (v) => ACCOUNT_SID.test(v) },
  { name: "TWILIO_US_AUTH_TOKEN", ok: (v) => /^[0-9a-fA-F]{32}$/.test(v) },
  { name: "TWILIO_US_PRIMARY_PROFILE_SID", ok: (v) => PROFILE_SID.test(v.trim()) },
  { name: "TWILIO_US_TOLLFREE_NOTIFICATION_EMAIL", ok: (v) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.trim()) },
];
const SWITCHES = ["TWILIO_US_REGISTRATION_ENABLED", "TWILIO_US_SENDING_ENABLED"];
const REPLACED = ["HONE_SMS_PROVISIONING_LIVE", "HONE_TWILIO_PRIMARY_PROFILE_SID", "HONE_SMS_TOLLFREE_NOTIFICATION_EMAIL"];

export const sameAccount = (env) =>
  Boolean(env.TWILIO_US_ACCOUNT_SID) && env.TWILIO_US_ACCOUNT_SID.toLowerCase() === env.TWILIO_ACCOUNT_SID?.trim().toLowerCase();

// Constraint: without the Canadian id the two accounts cannot be told apart, so nothing counts as ready.
export const canadianIdMissing = (env) => !ACCOUNT_SID.test(env.TWILIO_ACCOUNT_SID?.trim() ?? "");

export function readiness(env) {
  const lines = US_SETTINGS.map(({ name, ok }) => `${name}: ${!env[name] ? "absent" : ok(env[name]) ? "present" : "malformed"}`);
  for (const name of SWITCHES) lines.push(`${name}: ${!env[name] ? "off" : env[name] === "true" ? "on" : "off (only exactly true opens it)"}`);
  if (canadianIdMissing(env)) lines.push("TWILIO_ACCOUNT_SID: absent or malformed. Enter the Canadian account id too, so that the two accounts can be compared.");
  if (sameAccount(env)) lines.push("STOP: the US account is the Canadian account, so the US side stays closed.");
  for (const name of REPLACED) if (env[name]) lines.push(`${name}: remove it, it is no longer used.`);
  return { ok: !canadianIdMissing(env) && !sameAccount(env) && US_SETTINGS.every(({ name, ok }) => Boolean(env[name]) && ok(env[name])), lines };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const out = readiness(process.env);
  console.log(out.lines.join("\n"));
  process.exitCode = out.ok ? 0 : 1;
}
