const sent = vi.hoisted(() => [] as Array<Record<string, unknown>>);
const reads = vi.hoisted(() => ({ mode: "preferred" as "preferred" | "none" | "missing-column" | "error" | "throw" | "hang", calls: [] as string[] }));
vi.mock("@/lib/email/client", async (orig) => ({
  ...(await orig<typeof import("@/lib/email/client")>()),
  getResendTransport: () => ({ emails: { send: async (p: Record<string, unknown>) => (sent.push(p), { data: { id: "captured" }, error: null }) } }),
}));
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => {
    if (reads.mode === "throw") throw new Error("no admin");
    return {
      from: (table: string) => {
        reads.calls.push(table);
        let cols = "";
        const q = {
          select: (c: string) => ((cols = c), q),
          eq: () => q,
          maybeSingle: async () => {
            if (reads.mode === "hang") return new Promise(() => {});
            if (reads.mode === "error") return { data: null, error: { code: "XX000", message: "boom" } };
            if (reads.mode === "missing-column" && cols.includes("preferred_name")) return { data: null, error: { code: "42703", message: "column clients.preferred_name does not exist" } };
            const preferred = reads.mode === "preferred" ? "Fern" : null;
            return table === "appointments"
              ? { data: { client: { name: "Quillon Sentinel", ...(cols.includes("preferred_name") ? { preferred_name: preferred } : {}) } }, error: null }
              : { data: { ...(cols.includes("preferred_name") ? { preferred_name: preferred } : {}), name: "Quillon Sentinel" }, error: null };
          },
        };
        return q;
      },
    };
  },
}));
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { loadCommunicationName, loadCommunicationNameForAppointment } from "@/lib/clients/communication-name-loader";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { sendBookingConfirmationToClient, sendBookingNotificationToPractitioner, sendCancellationEmail } from "@/lib/email/send-appointment";
beforeEach(() => { sent.length = 0; reads.calls.length = 0; reads.mode = "preferred"; vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://hone.example"); });
afterEach(() => vi.unstubAllEnvs());
const STUDIO = { id: "studio-1", name: "Test Studio", slug: "test-studio", timezone: "America/Toronto", owner_email: "owner@studio.test", address: null, send_confirmation_emails: true, show_treatment_time_to_clients: false } as never;
const APPT = { id: "appt-1", client_id: "client-1", studio_id: "studio-1", starts_at: "2026-12-01T15:00:00Z", ends_at: "2026-12-01T16:00:00Z", duration_minutes: 60 } as never;
const body = () => JSON.stringify(sent[0] ?? {}) + "\n" + Buffer.from(((sent[0]?.attachments as { content: Buffer }[] | undefined)?.[0]?.content) ?? "").toString("utf8");
describe("the loaders", () => {
  it("return the preferred name, else the stored name; never throw", async () => {
    expect(await loadCommunicationName((await import("@/lib/supabase/admin-server")).createAdminClient(), "s", "c", "Quillon Sentinel")).toBe("Fern");
    reads.mode = "none";
    expect(await loadCommunicationName((await import("@/lib/supabase/admin-server")).createAdminClient(), "s", "c", "Quillon Sentinel")).toBe("Quillon Sentinel");
    reads.mode = "error";
    expect(await loadCommunicationName((await import("@/lib/supabase/admin-server")).createAdminClient(), "s", "c", "Quillon Sentinel")).toBe("Quillon Sentinel");
    expect(await loadCommunicationName({}, "s", "c", "Quillon Sentinel")).toBe("Quillon Sentinel");
    expect(await loadCommunicationName({}, "s", null, "Quillon Sentinel")).toBe("Quillon Sentinel");
  });
  it("a slow read is bounded: the stored name comes back", async () => {
    reads.mode = "hang";
    const admin = (await import("@/lib/supabase/admin-server")).createAdminClient();
    expect(await loadCommunicationName(admin, "s", "c", "Quillon Sentinel", 20)).toBe("Quillon Sentinel");
    expect(await loadCommunicationNameForAppointment(admin, "s", "a", "Quillon Sentinel", 20)).toBe("Quillon Sentinel");
  });
  it("the appointment loader keeps a null name null and falls back on a missing column", async () => {
    const admin = (await import("@/lib/supabase/admin-server")).createAdminClient();
    expect(await loadCommunicationNameForAppointment(admin, "s", "a", null)).toBeNull();
    reads.mode = "missing-column";
    expect(await loadCommunicationNameForAppointment(admin, "s", "a", "Quillon Sentinel")).toBe("Quillon Sentinel");
  });
});
describe("the senders, rendered (a captured transport; nothing is sent)", () => {
  const reader = () => { try { return createAdminClient(); } catch { return undefined; } };
  const confirm = () => sendBookingConfirmationToClient({ appointment: APPT, service: null, studio: STUDIO, practitionerDisplayName: null, clientName: "Quillon Sentinel", clientEmail: "client@harness.local", cancellationUrl: "https://x.test/c", rescheduleUrl: null, intakeUrl: null, treatmentTimeLine: null, appBaseUrl: "https://hone.example", nameReader: reader() } as never);
  const notify = () => sendBookingNotificationToPractitioner({ appointment: APPT, service: null, studio: STUDIO, practitionerName: "Pat", practitionerEmail: "pat@studio.test", clientName: "Quillon Sentinel", clientEmail: "client@harness.local", clientPhone: null, notes: null, appointmentUrl: "https://x.test/cal", referralSourceLabel: null, nameReader: reader() } as never);
  const cancel = () => sendCancellationEmail({ to: "pat@studio.test", recipientName: "Pat", clientName: "Quillon Sentinel", studio: STUDIO, serviceName: "Session", durationMinutes: 60, startsAt: new Date("2026-12-01T15:00:00Z"), actorName: null, actorRole: "system", reason: null, isClient: false, appointmentId: "appt-1", nameReader: reader() } as never);
  it("the calendar invite names the attendee by the communication name", async () => {
    await confirm();
    expect(body()).toMatch(/ATTENDEE;[^\n]*CN="?Fern/);
    expect(body()).not.toContain("Quillon");
  });
  it("the practitioner new-booking email names the client by the communication name (HTML and text)", async () => {
    await notify();
    const p = sent[0] as { html: string; text: string };
    expect(p.html).toContain("<strong>Fern</strong>");
    expect(p.text).toContain("\nFern\n");
    expect(JSON.stringify(p)).not.toContain("Quillon");
  });
  it("the cancellation email's Client row uses the communication name", async () => {
    await cancel();
    expect((sent[0] as { text: string }).text).toMatch(/Client:?\s*Fern/);
    expect(JSON.stringify(sent[0])).not.toContain("Quillon");
  });
  it("with no admin client handed in, nothing is read and the stored name is used at once", async () => {
    const noReader = (extra: object) => ({ ...extra, nameReader: undefined });
    reads.calls.length = 0;
    await sendBookingNotificationToPractitioner(noReader({ appointment: APPT, service: null, studio: STUDIO, practitionerName: "Pat", practitionerEmail: "pat@studio.test", clientName: "Quillon Sentinel", clientEmail: "client@harness.local", clientPhone: null, notes: null, appointmentUrl: "https://x.test/cal", referralSourceLabel: null }) as never);
    await sendCancellationEmail(noReader({ to: "pat@studio.test", recipientName: "Pat", clientName: "Quillon Sentinel", studio: STUDIO, serviceName: "Session", durationMinutes: 60, startsAt: new Date("2026-12-01T15:00:00Z"), actorName: null, actorRole: "system", reason: null, isClient: false, appointmentId: "appt-1" }) as never);
    expect(reads.calls).toEqual([]);
    expect(JSON.stringify(sent)).toContain("Quillon Sentinel");
    expect(JSON.stringify(sent)).not.toContain("Fern");
  });
  for (const mode of ["none", "missing-column", "error", "throw", "hang"] as const) {
    it(`with the read ${mode}: today's stored name, and the send still happens`, async () => {
      reads.mode = mode;
      vi.useFakeTimers();
      const run = async () => { const a = confirm(); const b = notify(); const c = cancel(); await vi.advanceTimersByTimeAsync(3000); return Promise.all([a, b, c]); };
      const results = await run();
      vi.useRealTimers();
      expect(results.every((r) => (r as { ok?: boolean } | undefined)?.ok !== false)).toBe(true);
      expect(sent.length).toBe(3);
      expect(sent.every((m) => JSON.stringify(m).includes("Quillon Sentinel") || Buffer.from(((m.attachments as { content: Buffer }[])?.[0]?.content) ?? "").toString().includes("Quillon"))).toBe(true);
      expect(sent.every((m) => !JSON.stringify(m).includes("Fern"))).toBe(true);
    });
  }
});
const NAME_IDS = /\b(clientName|clientFirstName|recipientName|inviteeDisplayName|ownerDisplayName|firstName|greeting|customerName)\b/g;
type Rule = { kind: "no-name" | "type-only" | "staff-or-prospect" | "rendered-via-sender" | "greeting-via-communication-name"; mentions: number; note: string };
const RULES: Record<string, Rule> = {
  "appointment.ts": { kind: "rendered-via-sender", mentions: 9, note: "client confirmation: type-only; practitioner new-booking and cancellation Client row render clientName; the senders load the communication name" },
  "card-declined.ts": { kind: "rendered-via-sender", mentions: 2, note: "the greeting renders clientName; lib/billing/card-declined-email.ts passes clientCommunicationName (preferred name first)" },
  "consent-request.ts": { kind: "no-name", mentions: 0, note: "names the studio and the form titles only" },
  "refund-confirmation.ts": { kind: "rendered-via-sender", mentions: 2, note: "the greeting renders clientName; lib/billing/refund-confirmation-email.ts passes clientCommunicationName (preferred name first)" },
  "intake-reminder.ts": { kind: "no-name", mentions: 0, note: "names the studio only" },
  "intake-request.ts": { kind: "no-name", mentions: 0, note: "names the studio only" },
  "invitation.ts": { kind: "staff-or-prospect", mentions: 3, note: "a staff invitee, not a client" },
  "new-client-waitlist.ts": { kind: "staff-or-prospect", mentions: 0, note: "a prospect's typed name; there is no client row and no preferred name" },
  "payment-receipt.ts": { kind: "greeting-via-communication-name", mentions: 5, note: "the greeting comes from the receipt document, built with clientCommunicationName" },
  "portal-magic-link.ts": { kind: "no-name", mentions: 0, note: "a greeting that names the studio, no client name" },
  "portal-message-notification.ts": { kind: "no-name", mentions: 0, note: "" },
  "portal-reply-notification.ts": { kind: "no-name", mentions: 0, note: "" },
  "postcare.ts": { kind: "type-only", mentions: 1, note: "clientName is a type field; the template renders no client name (pinned by the preview-name test)" },
  "reminders.ts": { kind: "type-only", mentions: 2, note: "clientName is a type field in two builders; neither renders it" },
  "terms-notice.ts": { kind: "staff-or-prospect", mentions: 6, note: "the studio owner, not a client (new Terms and Privacy Policy)" },
  "waitlist-client-notices.ts": { kind: "staff-or-prospect", mentions: 0, note: "a prospect, studio-named" },
  "waitlist-decline-owner.ts": { kind: "no-name", mentions: 0, note: "" },
  "waitlist-invitation.ts": { kind: "staff-or-prospect", mentions: 0, note: "a prospect, studio-named" },
  "waitlist-recipient-proof.ts": { kind: "staff-or-prospect", mentions: 0, note: "a prospect, studio-named" },
  "access-ending.ts": { kind: "staff-or-prospect", mentions: 0, note: "the studio owner, not a client (the end of complimentary access)" },
  "frame.ts": { kind: "no-name", mentions: 0, note: "the shared page of the two emails to a studio owner" },
  "studio-access.ts": { kind: "staff-or-prospect", mentions: 0, note: "the studio owner, not a client (access suspended, or back)" },
  "studio-invitation.ts": { kind: "staff-or-prospect", mentions: 3, note: "the studio owner, not a client (the invitation with the agreement)" },
  "texting-setup.ts": { kind: "no-name", mentions: 0, note: "the studio owner about the studio's own texting number; no client is read" },
  "studio-welcome.ts": { kind: "staff-or-prospect", mentions: 3, note: "the studio owner, not a client (Welcome to Hone, #1878)" },
};
const DIR = "lib/email/templates";
const code = (p: string) => readFileSync(p, "utf8").split("\n").filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join("\n");
describe("census of the email templates", () => {
  it("every template is recorded, so a new one needs a decision", () => {
    expect(readdirSync(DIR).filter((f) => f.endsWith(".ts")).sort()).toEqual(Object.keys(RULES).sort());
  });
  it("each template's client-name mentions are exactly the recorded count (a new rendering of a name fails here)", () => {
    for (const [f, rule] of Object.entries(RULES)) {
      const n = (code(`${DIR}/${f}`).match(NAME_IDS) ?? []).length;
      expect(n, `${f}: ${rule.note}`).toBe(rule.mentions);
    }
  });
  it('"no-name" and "type-only" templates render no client name: the identifier appears only in type declarations', () => {
    for (const [f, rule] of Object.entries(RULES)) {
      if (rule.kind !== "no-name" && rule.kind !== "type-only") continue;
      const lines = code(`${DIR}/${f}`).split("\n").filter((l) => NAME_IDS.test(l) && (NAME_IDS.lastIndex = 0, true));
      for (const l of lines) expect(l, `${f} renders a name: ${l.trim()}`).toMatch(/^\s*\w+\??:\s*(string|string \| null);?\s*$/);
    }
  });
});
describe("the loaders are studio-scoped", () => {
  type Row = { id: string; studio_id: string; client: { name: string; preferred_name: string | null } };
  function scopedAdmin(rows: Row[]) {
    return {
      from: () => {
        const filters: [string, string][] = [];
        const q = {
          select: () => q,
          eq: (c: string, v: string) => (filters.push([c, v]), q),
          maybeSingle: async () => {
            const hit = rows.find((r) => filters.every(([c, v]) => (r as unknown as Record<string, unknown>)[c] === v));
            return { data: hit ? { client: hit.client, ...hit.client } : null, error: null };
          },
        };
        return q;
      },
    };
  }
  const OTHER_STUDIOS_ROW: Row = { id: "appt-9", studio_id: "studio-2", client: { name: "Other Studio Client", preferred_name: "Rowan" } };
  it("another studio's appointment never yields that studio's client name (the appointment-id loader)", async () => {
    const admin = scopedAdmin([OTHER_STUDIOS_ROW]);
    expect(await loadCommunicationNameForAppointment(admin, "studio-1", "appt-9", "Quillon Sentinel")).toBe("Quillon Sentinel");
    expect(await loadCommunicationNameForAppointment(admin, "studio-2", "appt-9", "Other Studio Client")).toBe("Rowan");
  });
  it("another studio's client never yields that studio's preferred name (the client-id loader)", async () => {
    const admin = {
      from: () => {
        const filters: [string, string][] = [];
        const q = {
          select: () => q,
          eq: (c: string, v: string) => (filters.push([c, v]), q),
          maybeSingle: async () => {
            const row = { id: "client-9", studio_id: "studio-2", name: "Other Studio Client", preferred_name: "Rowan" } as Record<string, unknown>;
            return { data: filters.every(([c, v]) => row[c] === v) ? row : null, error: null };
          },
        };
        return q;
      },
    };
    expect(await loadCommunicationName(admin, "studio-1", "client-9", "Quillon Sentinel")).toBe("Quillon Sentinel");
    expect(await loadCommunicationName(admin, "studio-2", "client-9", "Other Studio Client")).toBe("Rowan");
  });
  it("both loaders put a studio_id filter on the read (source pin, alongside the behaviour above)", () => {
    const src = code("lib/clients/communication-name-loader.ts") + code("lib/treatment-time/client-first-name.ts");
    expect((src.match(/\.eq\("studio_id", studioId\)/g) ?? []).length).toBe(2);
  });
});
describe("every caller hands its existing admin client to the sender", () => {
  const code2 = (p: string) => readFileSync(p, "utf8").split("\n").filter((l) => !/^\s*\/\//.test(l)).join("\n");
  const CALLERS: [string, string, number][] = [
    ["app/portal/rebook-actions.ts", "sendBookingConfirmationToClient", 1], ["app/portal/rebook-actions.ts", "sendBookingNotificationToPractitioner", 1],
    ["app/book/[slug]/actions.ts", "sendBookingConfirmationToClient", 1], ["app/book/[slug]/actions.ts", "sendBookingNotificationToPractitioner", 1],
    ["app/(app)/calendar/actions.ts", "sendCancellationEmail", 1], ["app/(app)/calendar/actions.ts", "sendBookingConfirmationToClient", 1], ["app/(app)/calendar/actions.ts", "sendBookingNotificationToPractitioner", 1],
    ["app/cancel/[token]/actions.ts", "sendCancellationEmail", 1], ["app/reschedule/[token]/actions.ts", "sendBookingConfirmationToClient", 1],
  ];
  // The email reminder call may be awaited directly or deferred behind dispatch; either way it must lead with nameReader: admin.
  const EMAIL_SENDER = String.raw`const sendFn =\s*opts\.kind === "24h" \? send24hReminderToClient : send2hReminderToClient;\s*`;
  const CALL = String.raw`(?:result = await|dispatch = \(\) =>) sendFn\(\{\s*`;
  const emailReminderCalls = (src: string) => [...src.matchAll(new RegExp(EMAIL_SENDER + CALL, "g"))].length;
  const emailReminderCallsWithReader = (src: string) => [...src.matchAll(new RegExp(EMAIL_SENDER + CALL + "nameReader: admin,", "g"))].length;
  it("the reminder cron hands its admin client to the reminder sender", () => {
    const src = code2("app/api/cron/appointment-reminders/route.ts");
    expect(emailReminderCalls(src)).toBe(1);
    expect(emailReminderCallsWithReader(src)).toBe(1);
  });
  it("control: an email reminder call without nameReader: admin is caught, in either call form", () => {
    for (const form of ["result = await", "dispatch = () =>"]) {
      const bad = `const sendFn =\n      opts.kind === "24h" ? send24hReminderToClient : send2hReminderToClient;\n    ${form} sendFn({\n      appointment: appt,`;
      expect(emailReminderCalls(bad)).toBe(1);
      expect(emailReminderCallsWithReader(bad)).toBe(0);
    }
    const other = `const sendFn =\n      opts.kind === "24h" ? send24hReminderToClient : send2hReminderToClient;\n    dispatch = () => sendFn({\n      nameReader: someoneElse,`;
    expect(emailReminderCallsWithReader(other)).toBe(0);
  });
  for (const [file, fn, n] of CALLERS) {
    it(`${file}: ${fn}(...) passes nameReader`, () => {
      const src = code2(file);
      const calls = [...src.matchAll(new RegExp(`${fn}\\(\\{\\s*nameReader: `, "g"))].length;
      expect(calls).toBe(n);
    });
  }
});

describe("intake and portal senders are handed the client to name", () => {
  const strip = (p: string) => readFileSync(p, "utf8");
  it("both intake request sends pass the client as recipient", () => {
    const src = strip("app/(app)/clients/[id]/intake/actions.ts");
    expect([...src.matchAll(/sendIntakeUpdateRequestToClient\(\{[^}]*recipient: \{ clientId: auth\.client\.id, storedName: auth\.client\.name, nameReader: createAdminClient\(\) \}/g)].length).toBe(2);
  });
  it("the reminder cron passes the client to the intake reminder", () => {
    const src = strip("app/api/cron/appointment-reminders/route.ts");
    expect(src).toMatch(/sendIntakeReminderToClient\(\{[^}]*recipient: \{ clientId: appt\.client_id, storedName: clientName, nameReader: admin \}/);
    expect(src).toContain("const clientName = appt.client.name;");
  });
  it("the portal message passes the client", () => {
    const src = strip("app/(app)/clients/[id]/portal-messages-actions.ts");
    expect(src).toMatch(/portalMessageEmail\(studio, portalLoginUrl, undefined, \{ clientId, storedName: client\.name, nameReader: admin \}\)/);
  });
});
