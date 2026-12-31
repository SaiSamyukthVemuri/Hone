import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
const ROOT = process.cwd();
const read = (p: string) => readFileSync(path.join(ROOT, p), "utf8");
function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(path.join(ROOT, dir))) {
    const rel = path.join(dir, name);
    if (name === "node_modules" || name.startsWith(".")) continue;
    if (statSync(path.join(ROOT, rel)).isDirectory()) walk(rel, out);
    else if (/\.(ts|tsx)$/.test(name)) out.push(rel);
  }
  return out;
}
const CHANGES = "lib/sms/appointment-change-dispatch.ts";
const CANADIAN_ENROLLMENT = "lib/sms/canadian-enrollment.ts";
const CALLERS = [CHANGES, "lib/sms/send-appointment.ts", "lib/waitlist/delivery/join-ack-sms.ts", "lib/waitlist/delivery/sms.ts"];
function expectOrder(source: string, ...steps: string[]) {
  let at = -1;
  for (const step of steps) {
    const next = source.indexOf(step, at + 1);
    expect(next, step).toBeGreaterThan(at);
    at = next;
  }
}
describe("every sendSmsSafely caller sends only from the sender the resolver approved", () => {
  it("the callers are exactly the known set", () => {
    const callers = [...walk("app"), ...walk("lib"), ...walk("components")]
      .filter((f) => f !== path.join("lib", "sms", "twilio.ts"))
      .filter((f) => /\bsendSmsSafely\s*\(/.test(read(f)))
      .sort();
    expect(callers).toEqual([...CALLERS].sort());
  });
  it("appointment texts: every send through the ledger is preceded, in its function, by the consent gate and the sender resolver", () => {
    const src = read("lib/sms/send-appointment.ts");
    const calls = [...src.matchAll(/await sendWithLedgerRow\(/g)].map((m) => m.index ?? 0);
    expect(calls.length).toBeGreaterThan(0);
    for (const at of calls) {
      const fn = src.slice(src.lastIndexOf("async function ", at), at);
      expect(fn, `call at ${at}`).toContain("passesConsentGate(");
      expect(fn, `call at ${at}`).toContain("await resolveSenderWithinLimits(");
      expect(fn.indexOf("await resolveSenderWithinLimits("), `call at ${at}`).toBeLessThan(fn.indexOf("await claimReminderSmsSend(") === -1 ? fn.length : fn.indexOf("await claimReminderSmsSend("));
    }
    const direct = [...src.matchAll(/sendSmsSafely\(/g)].map((m) => m.index ?? 0);
    for (const at of direct) expect(src.lastIndexOf("async function ", at)).toBe(src.indexOf("async function sendWithLedgerRow"));
  });
  it("both timed reminders bind the approved route and final authorization to the claimed studio and client", () => {
    const src = read("lib/sms/send-appointment.ts");
    const reminder = src.slice(src.indexOf("async function sendReminder("), src.indexOf("async function sendWithLedgerRow("));
    expectOrder(reminder,
      "passesConsentGate(", "const sender = await resolveSenderWithinLimits(args.admin, args.studio.id)",
      "if (!sender.ok)", "if (!isSmsDestinationInScope(gate.normalizedPhone, smsDestinationScope(sender)))",
      "const readPermission = () => checkAppointmentSmsPermission(args.admin,", "studioId: args.studio.id",
      "phone: gate.normalizedPhone", "sender: sender.senderE164", "const permission = await readPermission()",
      "await phoneWideStopSkip(args.admin, gate.normalizedPhone, sender,", "await isSmsDestinationBlocked(args.admin,",
      "await claimReminderSmsSend(args.admin, args.appointmentId, smsType, args.window)",
      'if (claim.result !== "claimed")', "const held = claim.claim", "const startsAt = held.startsAt",
      'smsType === "reminder_24h" ? build24hReminderSms : build2hReminderSms',
      "await sendWithLedgerRow({", "studioId: args.studio.id", "appointmentId: args.appointmentId",
      "to: gate.normalizedPhone", "sender,", "reminder: {", "claim: held, clientId: args.clientId",
      "recheck: async () =>", "await phoneWideStopSkip(args.admin, gate.normalizedPhone, sender,",
      "if (stopped) return stopped", "await isSmsDestinationBlocked(args.admin,",
      "return recheckBeforeSend(args.admin, args.studio.id, readPermission)");
    expectOrder(src.slice(src.indexOf("async function sendWithLedgerRow(")),
      "await noteSmsSendDestination(args.admin,", "senderE164: args.sender.senderE164, account: args.sender.account",
      "await args.recheckPermission()", "await reminderClaimIsCurrent(args.admin, reminder.claim)",
      "if (!allowedNow()) return quiet()", "const beforeDispatch = reminder ? async () =>",
      "const denied = await reminder.recheck()", "if (denied)", "return false",
      "await beginReminderHandoff(args.admin, reminder.claim,", "studioId: args.studioId, clientId: reminder.clientId, destination: args.to",
      "if (!current(authorized)) return false", "deferred = !allowedNow()", "return !deferred",
      "await sendSmsSafely({", "account: args.sender.account", "to: args.to",
      "messagingServiceSid: args.sender.messagingServiceSid", "from: args.sender.senderE164",
      "destinations: smsDestinationScope(args.sender)", "...(beforeDispatch ? { beforeDispatch } : {})");
    expectOrder(read("lib/sms/twilio.ts"), "const authorize = params.beforeDispatch",
      "if ((await authorize()) !== true) return denied", "const res = await fetch(url,");
  });
  it("appointment changes require a current claim, scoped sender and final consent before ledger handoff", () => {
    const src = read(CHANGES);
    const route = read("lib/sms/appointment-change-route.ts");
    const dispatch = src.slice(src.indexOf("async function dispatch("), src.indexOf("export async function dispatchAppointmentChangeSms("));
    expect(src.match(/\bsendSmsSafely\s*\(/g)).toHaveLength(1);
    expectOrder(src.slice(src.indexOf("export async function dispatchAppointmentChangeSms(")),
      'if (!outboundSmsFence().allowed) return "skipped"',
      'await admin.rpc("claim_appointment_change_sms"', 'if (error !== null) return "unavailable"',
      "validLease(data, target) ? await dispatch(admin, data)");
    expectOrder(route, "preflight ? resolveSenderWithinLimits : resolveStudioSmsSender",
      "if (!sender.ok || !isSmsDestinationInScope(phone, smsDestinationScope(sender))) return null",
      "await lookupPhoneWideSuppression(admin, phone", 'scope: "appointment", sender: sender.senderE164, account: sender.account',
      "return read.ok && read.suppressed === false");
    expectOrder(dispatch, "smsStatusCallbackUrl(row.leaseId)", "changePhoneArgs(row.phone)",
      "if (!phone || !statusCallbackUrl || !inWindow(row)) return finish(",
      "await changeRoute(admin, row.studioId, row.phone, true)", "if (!route || route.tag !== row.senderTag) return finish(",
      "const { sender } = route", "await isSmsDestinationBlocked(admin,",
      "!await changePhoneClear(admin, row.phone, route)) return finish(",
      "const beforeDispatch = async () =>", "!await changePhoneClear(admin, row.phone, route)) return false",
      "await changeRoute(admin, row.studioId, row.phone)", "if (!current || current.tag !== row.senderTag || !inWindow(row)) return false",
      'await admin.rpc("authorize_appointment_change_sms"', "p_event_id: row.eventId, p_lease_id: row.leaseId, ...phone, p_sender: sender.senderE164",
      "p_sender_tag: route.tag, p_timezone: row.timezone", "authorized = error === null && data === true",
      "return authorized && inWindow(row)", "await sendSmsSafely({", "purpose: row.purpose, to: row.phone",
      "from: sender.senderE164", "account: sender.account, messagingServiceSid: sender.messagingServiceSid",
      "destinations: smsDestinationScope(sender), statusCallbackUrl, beforeDispatch",
      "if (authorized)", "await noteProviderOptOut(", "await settleSmsMessage(admin, row.leaseId, settlement)");
    const sql = read("supabase/migrations/0734_appointment_change_sms.sql");
    expectOrder(sql.slice(sql.indexOf("create function public.authorize_appointment_change_sms(")),
      "v_target := public.appointment_change_sms_target(p_event_id)", "public.sms_destination_blocked(v_studio,p_sender,p_phone)",
      "public.appointment_change_sms_authority(v_studio,v_client,p_phone,p_phone_hashes,p_key_ids)",
      "is distinct from v_authority then return false", "set state='dispatching'", "e.due_at>clock_timestamp()",
      "public.appointment_change_sms_window(p_timezone,clock_timestamp())",
      "insert into public.sms_outbound_messages", "public.note_sms_send_destination(p_lease_id,p_sender,p_phone)");
    expectOrder(read("lib/sms/twilio.ts"), "const authorize = params.beforeDispatch",
      'if ((params.purpose !== undefined || authorize !== undefined) && typeof authorize !== "function") return denied',
      "await heldByLimit(params)", "if ((await authorize()) !== true) return denied", "await fetch(url,");
  });
  it("waitlist texts: the sender is resolved, and a refusal settled, before the first provider call", () => {
    for (const f of ["lib/waitlist/delivery/sms.ts", "lib/waitlist/delivery/join-ack-sms.ts"]) {
      const src = read(f);
      const resolve = src.indexOf("await resolveSenderWithinLimits(args.admin, args.studio.id)");
      const retry = src.indexOf("await sendWithOneRetry({");
      expect(resolve, f).toBeGreaterThan(-1);
      expect(resolve, f).toBeLessThan(retry);
      // One provider call per file, and only inside the helper that reads the studio's permission again before a second try.
      const calls = [...src.matchAll(/\bsendSmsSafely\(/g)].map((m) => m.index ?? 0);
      expect(calls, f).toHaveLength(1);
      expect(calls[0], f).toBeGreaterThan(retry);
      expect(calls[0], f).toBeLessThan(src.indexOf("\n  });", retry));
    }
  });
  it("the allowlist and the shared From number are read only by the resolver's fallback, never by a send path", () => {
    const readers = (pattern: RegExp) =>
      [...walk("app"), ...walk("lib"), ...walk("components")].filter((f) => pattern.test(read(f))).sort();
    // The hold reads which number is the shared one, to record a STOP for it and to choose the consent words. It chooses no sender.
    expect(readers(/\bcurrentSmsSender\s*\(/)).toEqual([path.join("lib", "sms", "consent-ledger.ts"), path.join("lib", "sms", "shared-number-hold.ts"), path.join("lib", "sms", "studio-sender.ts")]);
    expect(read("lib/sms/shared-number-hold.ts")).not.toMatch(/sendSmsSafely|resolveStudioSmsSender|SMS_STUDIO_ALLOWLIST/);
    // The account module reads it only to know that the shared number is always the Canadian account's.
    expect(readers(/TWILIO_FROM_NUMBER/)).toEqual([path.join("lib", "sms", "consent-ledger.ts"), path.join("lib", "sms", "studio-sender.ts"), path.join("lib", "sms", "twilio-account.ts")]);
    expect(read("lib/sms/twilio-account.ts")).not.toMatch(/sendSmsSafely|resolveStudioSmsSender|SMS_STUDIO_ALLOWLIST/);
    for (const f of [...CALLERS, "lib/sms/appointment-change-route.ts", "lib/sms/consent-gate.ts"]) {
      expect(read(f), f).not.toContain("studioMaySendSms");
      expect(read(f), f).not.toContain("sharedSenderPermission");
    }
    expect(readers(/\bsharedSenderPermission\s*\(/)).toEqual(
      [CANADIAN_ENROLLMENT, path.join("lib", "sms", "allowlist-alarm.ts"), path.join("lib", "sms", "shared-number-hold.ts"), path.join("lib", "sms", "studio-allowlist.ts"), path.join("lib", "sms", "studio-sender.ts"), path.join("lib", "waitlist", "mobile-verification-flow.ts")].sort(),
    );
    expect(read("tests/setup/sms-studio-allowlist-open.ts")).not.toContain("sharedSenderPermission");
    const resolver = read("lib/sms/studio-sender.ts");
    expect(resolver).toContain("if (data.length === 0) return sharedSenderFor(admin, studioId, env);");
    expect(resolver).toMatch(/if \(pause === "paused"\) return \{ ok: false, reason: "no_active_sender" \};/);
    expect(resolver).toContain("if (!approved.ok && approved.notApplied) return sharedSenderFor(admin, studioId, env);");
    expect(resolver.match(/sharedSenderFor\(/g)).toHaveLength(3);
  });
  it("Canadian enrollment checks metered eligibility only and cannot select a sender or send", () => {
    const src = read(CANADIAN_ENROLLMENT);
    expect(src.match(/\bsharedSenderPermission\s*\(/g)).toHaveLength(1);
    expect(src).not.toMatch(/sendSmsSafely|resolveStudioSmsSender|resolveSenderWithinLimits|studioMaySendSms|TWILIO|SMS_STUDIO_ALLOWLIST|\bfetch\s*\(|\.from\s*\(/);
    expect([...src.matchAll(/\bfrom "([^"]+)"/g)].map(m => m[1])).toEqual([
      "@supabase/supabase-js", "./canadian-enrollment-copy", "./shared-texting", "./studio-allowlist",
    ]);
    expect(src.match(/\.rpc\s*\(/g)).toHaveLength(2);
    expectOrder(src, "function canUseMeteredRoute(studioId: string)", "if (!uuid(studioId)) return false",
      "const listed = sharedSenderPermission(studioId)", 'return listed === "not_listed" || listed === "unset"',
      "if (!canUseMeteredRoute(studioId)) return null", 'admin.rpc("canadian_enrollment_state", { p_studio_id: studioId })',
      "if (!canUseMeteredRoute(input.studioId) || !uuid(input.ownerUserId) || !uuid(input.revision))",
      'admin.rpc("enroll_canadian_texting"', "p_studio_id: input.studioId", "p_owner_user_id: input.ownerUserId",
      "p_expected_revision: input.revision");
  });
  it("HON-93: every provider call carries the destination scope of the sender the resolver approved", () => {
    for (const f of CALLERS) {
      const src = read(f);
      const scoped = f === "lib/sms/send-appointment.ts"
        ? src.replace("...(beforeDispatch ? { beforeDispatch } : {})", "beforeDispatch") : src;
      const calls = [...scoped.matchAll(/sendSmsSafely\(\{[^}]*\}\)/g)].map((m) => m[0]);
      expect(calls.length, f).toBeGreaterThan(0);
      expect(calls, f).toHaveLength([...src.matchAll(/\bsendSmsSafely\s*\(/g)].length);
      for (const call of calls) expect(call, f).toMatch(/destinations: smsDestinationScope\((args\.)?sender\)/);
    }
  });
  it("the test-only open gate is never imported by application code", () => {
    for (const f of [...walk("app"), ...walk("lib"), ...walk("components")]) {
      expect(read(f), f).not.toContain("sms-studio-allowlist-open");
      expect(read(f), f).not.toContain("sms-studio-country-canada");
    }
  });
});
