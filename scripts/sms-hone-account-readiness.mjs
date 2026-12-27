#!/usr/bin/env node
// Security: reads the environment only and prints names with present, absent or malformed, never a value.

const ACCOUNT_SID = /^AC[0-9a-fA-F]{32}$/;
const PROFILE_SID = /^BU[0-9a-fA-F]{32}$/;

// Constraint: the same forms as lib/sms/twilio-account.ts; a test pins them together.
export const HONE_SETTINGS = [
  { name: "TWILIO_HONE_ACCOUNT_SID", ok: (v) => ACCOUNT_SID.test(v) },
  { name: "TWILIO_HONE_AUTH_TOKEN", ok: (v) => /^[0-9a-fA-F]{32}$/.test(v) },
  { name: "TWILIO_HONE_PRIMARY_PROFILE_SID", ok: (v) => PROFILE_SID.test(v.trim()) },
  { name: "TWILIO_HONE_NOTIFICATION_EMAIL", ok: (v) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.trim()) },
];
const SWITCHES = ["TWILIO_HONE_REGISTRATION_ENABLED", "TWILIO_HONE_SENDING_ENABLED"];
export const REPLACED = {
  TWILIO_US_ACCOUNT_SID: "TWILIO_HONE_ACCOUNT_SID",
  TWILIO_US_AUTH_TOKEN: "TWILIO_HONE_AUTH_TOKEN",
  TWILIO_US_PRIMARY_PROFILE_SID: "TWILIO_HONE_PRIMARY_PROFILE_SID",
  TWILIO_US_TOLLFREE_NOTIFICATION_EMAIL: "TWILIO_HONE_NOTIFICATION_EMAIL",
  TWILIO_US_REGISTRATION_ENABLED: "TWILIO_HONE_REGISTRATION_ENABLED",
  TWILIO_US_SENDING_ENABLED: "TWILIO_HONE_SENDING_ENABLED",
  HONE_TWILIO_PRIMARY_PROFILE_SID: "TWILIO_HONE_PRIMARY_PROFILE_SID",
  HONE_SMS_TOLLFREE_NOTIFICATION_EMAIL: "TWILIO_HONE_NOTIFICATION_EMAIL",
  HONE_SMS_PROVISIONING_LIVE: "TWILIO_HONE_REGISTRATION_ENABLED",
  HONE_SMS_CANADIAN_OWN_NUMBERS: null,
};

export const sameAccount = (env) =>
  Boolean(env.TWILIO_HONE_ACCOUNT_SID) && env.TWILIO_HONE_ACCOUNT_SID.toLowerCase() === env.TWILIO_ACCOUNT_SID?.trim().toLowerCase();

// Constraint: without the older account's id the two accounts cannot be told apart, so nothing counts as ready.
export const olderIdMissing = (env) => !ACCOUNT_SID.test(env.TWILIO_ACCOUNT_SID?.trim() ?? "");

export function readiness(env) {
  const lines = HONE_SETTINGS.map(({ name, ok }) => `${name}: ${!env[name] ? "absent" : ok(env[name]) ? "present" : "malformed"}`);
  for (const name of SWITCHES) lines.push(`${name}: ${!env[name] ? "off" : env[name] === "true" ? "on" : "off (only exactly true opens it)"}`);
  if (olderIdMissing(env)) lines.push("TWILIO_ACCOUNT_SID: absent or malformed. Enter the older account's id too, so that the two accounts can be compared.");
  if (sameAccount(env)) lines.push("STOP: Hone's commercial account is the older account, so texting for new studios stays closed.");
  const left = Object.keys(REPLACED).filter((name) => env[name]);
  for (const name of left) lines.push(`STOP: ${name} is an old name that opens nothing. ${REPLACED[name] ? `Its new name is ${REPLACED[name]}. ` : ""}Remove the old one.`);
  return { ok: left.length === 0 && !olderIdMissing(env) && !sameAccount(env) && HONE_SETTINGS.every(({ name, ok }) => Boolean(env[name]) && ok(env[name])), lines };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const out = readiness(process.env);
  console.log(out.lines.join("\n"));
  process.exitCode = out.ok ? 0 : 1;
}
