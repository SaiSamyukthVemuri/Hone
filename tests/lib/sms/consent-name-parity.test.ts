import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";
import { confirmSmsConsentRequest, issueSmsConsentRequest, loadSmsConsentRequest } from "@/lib/sms/consent-request";
import { generateSmsConsentRequestToken } from "@/lib/sms/consent-request-token";
import { APPOINTMENT_SMS_CONSENT_VERSION, appointmentSmsConsentWording, appointmentSmsHelpReply } from "@/lib/sms/appointment-sms-copy";
import { resolveStudioSmsName } from "@/lib/sms/studio-display-name";
import { resolveHelpReplyStudio } from "@/lib/sms/help-reply-studio";

// HON-93, Codex P2 4819041517: a client agrees to texts from ONE name and receives them under that same name. Every consent-rendering and
// consent-recording path resolves the owner-confirmed texting name (0429's studio_sms_identities) through resolveStudioSmsName, exactly
// as the send path and HELP do. A studio with no confirmed name keeps its studios.name everywhere.

const STUDIO = { id: "22222222-2222-4222-8222-222222222222", name: "Willow Electrolysis and Laser Studio", timezone: "UTC" };
const CONFIRMED = "Willow Texts";
const CLIENT_ID = "33333333-3333-4333-8333-333333333333";
const NOW = new Date("2026-12-06T12:00:00Z");

function fakeAdmin(identityName: string | null) {
  return {
    from(table: string) {
      const filters: Record<string, unknown> = {};
      const chain = {
        select: () => chain,
        eq: (c: string, v: unknown) => ((filters[c] = v), chain),
        is: () => chain,
        maybeSingle: async () => {
          if (table === "clients") {
            return {
              data: { id: CLIENT_ID, studio_id: STUDIO.id, email: "client@example.test", phone: "(604) 555-0123", archived_at: null, sms_opted_out_at: null, sms_opt_out_source: null },
              error: null,
            };
          }
          if (table === "studios") return { data: STUDIO, error: null };
          if (table === "studio_sms_identities") {
            return { data: identityName && filters.studio_id === STUDIO.id ? { sms_display_name: identityName, sms_help_contact: "help@willow.example" } : null, error: null };
          }
          return { data: null, error: null };
        },
      };
      return chain;
    },
    rpc: async (fn: string) => {
      if (fn === "sms_help_studio_for_number") {
        return { data: [{ studio_name: STUDIO.name, display_name: identityName, help_contact: identityName ? "help@willow.example" : null }], error: null };
      }
      return { data: null, error: null };
    },
  };
}

beforeEach(() => {
  process.env.APPOINTMENT_SIGNING_SECRET = "x".repeat(48);
  process.env.NEXT_PUBLIC_APP_ORIGIN = "https://app.example.test";
});

async function everySurface(identityName: string | null) {
  const db = fakeAdmin(identityName);
  const emails: Array<{ text: string; studioIdentity: { displayName: string } }> = [];
  await issueSmsConsentRequest(db as never, {
    studio: STUDIO as never,
    clientId: CLIENT_ID,
    now: NOW,
    send: async (m: unknown) => (emails.push(m as never), { ok: true as const }),
    state: async () => "needs_renewed_consent" as const,
  });
  const token = generateSmsConsentRequestToken({ studioId: STUDIO.id, clientId: CLIENT_ID, phoneE164: "+16045550123", issuedAt: NOW });
  const page = await loadSmsConsentRequest(db as never, token, NOW);
  const recorded: Array<{ wordingText: string }> = [];
  await confirmSmsConsentRequest(db as never, token, { ticked: true, renderedVersion: APPOINTMENT_SMS_CONSENT_VERSION }, NOW, (async (_db: unknown, row: { wordingText: string }) => (recorded.push(row), { ok: true, rows: 1 })) as never);
  const sends = await resolveStudioSmsName(db, STUDIO);
  const help = await resolveHelpReplyStudio(db, "+16045550100");
  return { emails, page, recorded, sends, help };
}

describe("one name from agreement to text (Codex P2 4819041517)", () => {
  it("a confirmed texting name different from studios.name: the request email, the consent page, the recorded wording, the texts and HELP all use it", async () => {
    const r = await everySurface(CONFIRMED);
    expect(r.emails).toHaveLength(1);
    expect(r.emails[0].studioIdentity.displayName).toBe(CONFIRMED);
    expect(r.emails[0].text).toContain(`${CONFIRMED} would like to send you appointment confirmations`);
    expect(r.page).toMatchObject({ ok: true, studioDisplayName: CONFIRMED });
    expect(r.recorded).toEqual([expect.objectContaining({ wordingText: appointmentSmsConsentWording(CONFIRMED) })]);
    expect(r.sends).toBe(CONFIRMED);
    expect(r.help!.studioName).toBe(CONFIRMED);
    expect(appointmentSmsHelpReply(r.help!)).toContain(CONFIRMED);
    // Nothing anywhere fell back to the long studio name.
    expect(JSON.stringify(r)).not.toContain(STUDIO.name);
  });

  it("no confirmed name: every surface keeps today's studios.name", async () => {
    const r = await everySurface(null);
    expect(r.emails[0].studioIdentity.displayName).toBe(STUDIO.name);
    expect(r.page).toMatchObject({ ok: true, studioDisplayName: STUDIO.name });
    expect(r.recorded).toEqual([expect.objectContaining({ wordingText: appointmentSmsConsentWording(STUDIO.name) })]);
    expect(r.sends).toBe(STUDIO.name);
    expect(r.help!.studioName).toBe(STUDIO.name);
  });
});

describe("no consent path names the sender without the resolver (source guard)", () => {
  const read = (p: string) => readFileSync(p, "utf8");

  it("only HELP's fallback and the manage page's dead-link case call studioSmsDisplayName directly; every consent path calls resolveStudioSmsName", () => {
    const callers = execSync("git grep -l -e 'studioSmsDisplayName(' -- 'app/**' 'lib/**' 'components/**' || true", { encoding: "utf8" })
      .trim().split("\n").filter(Boolean).filter((f) => f !== "lib/sms/studio-display-name.ts").sort();
    expect(callers).toEqual(["app/manage/[token]/actions.ts", "lib/sms/help-reply-studio.ts"]);
    expect(read("app/manage/[token]/actions.ts")).toContain(": studioSmsDisplayName(null);");
    for (const f of ["app/book/[slug]/page.tsx", "app/book/[slug]/actions.ts", "lib/sms/consent-request.ts", "app/invitation/[token]/actions.ts"]) {
      expect(read(f), f).toMatch(/\bresolveStudioSmsName\(/);
    }
  });

  it("the booking box and the stored wording use the SAME resolved name", () => {
    const page = read("app/book/[slug]/page.tsx");
    expect(page).toMatch(/const smsStudioName = await resolveStudioSmsName\(admin, studio\);/);
    expect(page).toContain("smsStudioName={smsStudioName}");
    const actions = read("app/book/[slug]/actions.ts");
    expect(actions).toContain("wordingText: appointmentSmsConsentWording(await resolveStudioSmsName(admin, studio)),");
  });
});
