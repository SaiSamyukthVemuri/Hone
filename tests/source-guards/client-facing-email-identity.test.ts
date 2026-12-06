import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

const ROOT = process.cwd();

const CLIENT_EMAIL_TRANSPORTS = ["sendEmailSafely", "sendWaitlistEmailIdempotent"] as const;

const TRANSPORT_DEFINITIONS: Record<string, string> = {
  sendEmailSafely: "lib/email/send-appointment.ts",
  sendWaitlistEmailIdempotent: "lib/email/new-client-waitlist-send.ts",
};

const PLATFORM_IDENTITY_CLIENT_CALLERS: ReadonlyArray<{
  file: string;
  to: string;
  eventScope: string;
  why: string;
}> = [
  {
    file: "lib/waitlist/delivery/send.ts",
    to: "args.recipientEmail",
    eventScope: "args.invitationId",
    why:
      "WAIT DELIVERY-01 invitation. Sent to a PROSPECT on Hone's platform " +
      "HEADERS. Note what this exemption does and does not cover: this guard " +
      "classifies a call site by whether it passes studioIdentity, so it is " +
      "about From/Reply-To only. The BODY of this email DOES name the studio. " +
      "BODY — the P1 client-trust fix puts studios.name in the subject, " +
      "heading, lead sentence and footer, because a prospect who cannot tell " +
      "who is inviting them until after clicking an unfamiliar link is being " +
      "sent something shaped like phishing. The idempotency objection that " +
      "previously kept the name out is closed by the sender's own " +
      "one-invitation-is-one-delivery-event law: different bytes under one " +
      "key would need a SECOND invocation for the same invitation id, and the " +
      "raw token is never persisted, there is no resend operation, " +
      "sameEventRetryAllowed is the literal false, and a reissue mints a new " +
      "id. Written out in lib/email/templates/waitlist-invitation.ts. " +
      "HEADERS — From and Reply-To stay Hone. studios.name in From means " +
      "sending as a domain Hone does not authenticate, and " +
      "postcare_contact_email / owner_email in Reply-To routes replies to an " +
      "address nothing has verified belongs to that studio. That needs a " +
      "studio-sender contract review of its own and is deliberately not part " +
      "of the hotfix.",
  },
];

const HONE_FACING_CALLERS: ReadonlyArray<{ file: string; to: string; why: string }> = [
  {
    file: "lib/email/send-appointment.ts",
    to: "params.practitionerEmail",
    why: "notifies the PRACTITIONER of a new booking; the studio is the reader",
  },
  {
    file: "app/portal/portal-message-actions.ts",
    to: "recipient",
    why: "notifies the STUDIO that a client wrote in; recipient resolves to the studio's own contact address",
  },
  {
    file: "app/book/[slug]/waitlist-actions.ts",
    to: "recipient",
    why: "waitlist namespace:'studio' notification — tells the STUDIO someone joined; the client acknowledgement on the same path IS branded",
  },
  {
    file: "lib/waitlist/decline-owner-email.ts",
    to: "recipient.email",
    why: "tells a verified studio OWNER that a waitlist response needs attention; the invitee never receives it and is not named in it",
  },
];

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (entry === "node_modules" || entry === ".next" || entry.startsWith(".")) continue;
    const p = join(dir, entry);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (p.endsWith(".ts") || p.endsWith(".tsx")) out.push(p);
  }
  return out;
}

type CallSite = {
  transport: string;
  file: string;
  line: number;
  to: string;
  eventScope: string;
  branded: boolean;
};

function discoverCallSites(): CallSite[] {
  const files = [...walk(join(ROOT, "lib")), ...walk(join(ROOT, "app"))];
  const sites: CallSite[] = [];
  for (const abs of files) {
    const rel = abs.slice(ROOT.length + 1);
    const src = readFileSync(abs, "utf8");
    const lines = src.split("\n");
    for (const transport of CLIENT_EMAIL_TRANSPORTS) {
      const marker = `${transport}({`;
      if (!src.includes(marker)) continue;
      lines.forEach((l, i) => {
        if (!l.includes(marker)) return;
        if (rel === TRANSPORT_DEFINITIONS[transport] && /export\s+(async\s+)?function/.test(l)) return;
        const window = lines.slice(i, i + 14).join("\n");
        const to = window.match(/\bto:\s*([^,\n]+)/);
        const scope = window.match(/\beventScope:\s*([^,\n]+)/);
        sites.push({
          transport,
          file: rel,
          line: i + 1,
          to: (to?.[1] ?? "(unknown)").trim(),
          eventScope: (scope?.[1] ?? "(none)").trim(),
          branded: /studioIdentity\s*:/.test(window),
        });
      });
    }
  }
  return sites;
}

describe("every caller of the canonical email transport is accounted for", () => {
  const sites = discoverCallSites();

  it("discovers call sites at all — the guard is not vacuously green", () => {
    expect(sites.length).toBeGreaterThanOrEqual(10);
    expect(sites.some((s) => s.branded)).toBe(true);
  });

  it("every UNBRANDED caller is explicitly declared Hone-facing", () => {
    const unbranded = sites.filter((s) => !s.branded);
    const undeclared = unbranded.filter(
      (s) =>
        !HONE_FACING_CALLERS.some((h) => h.file === s.file && h.to === s.to) &&
        !PLATFORM_IDENTITY_CLIENT_CALLERS.some(
          (h) =>
            h.file === s.file &&
            h.to === s.to &&
            h.eventScope === s.eventScope,
        ),
    );
    expect(
      undeclared.map((s) => `${s.file}:${s.line} -> to: ${s.to}`),
      "A caller of sendEmailSafely passes no studioIdentity and is not declared " +
        "Hone-facing. If it writes to a CLIENT, pass the server-resolved studio " +
        "identity. If it writes to the studio or to Hone, add it to " +
        "HONE_FACING_CALLERS with its recipient.",
    ).toEqual([]);
  });

  it("the platform-identity client allowlist has no stale entries", () => {
    const stale = PLATFORM_IDENTITY_CLIENT_CALLERS.filter(
      (h) =>
        !sites.some(
          (s) =>
            s.file === h.file && s.to === h.to && s.eventScope === h.eventScope,
        ),
    ).map((h) => `${h.file} -> ${h.to} (${h.eventScope})`);
    expect(stale).toEqual([]);
  });

  it("the platform exception names an event scope, so it cannot go file-wide", () => {
    for (const h of PLATFORM_IDENTITY_CLIENT_CALLERS) {
      expect(h.eventScope.trim().length, `${h.file} -> ${h.to}`).toBeGreaterThan(0);
      expect(h.eventScope).not.toBe("(none)");
      expect(h.eventScope).not.toBe("*");
    }
  });

  it("every platform-identity client caller names a STRUCTURAL reason", () => {
    for (const h of PLATFORM_IDENTITY_CLIENT_CALLERS) {
      expect(h.why.trim().length, `${h.file} -> ${h.to}`).toBeGreaterThan(80);
      expect(h.why).toMatch(/idempoten|key|digest|snapshot/i);
    }
  });

  it("the Hone-facing allowlist has no stale entries", () => {
    const stale = HONE_FACING_CALLERS.filter(
      (h) => !sites.some((s) => s.file === h.file && s.to === h.to),
    );
    expect(stale.map((h) => `${h.file} -> to: ${h.to}`)).toEqual([]);
  });

  it("every allowlisted caller documents WHO it writes to", () => {
    for (const h of HONE_FACING_CALLERS) {
      expect(h.why.length, `${h.file} -> ${h.to}`).toBeGreaterThan(0);
      expect(h.why).toMatch(/practitioner|studio|ops|admin/i);
    }
  });
});

describe("the client-facing families are branded", () => {
  const sites = discoverCallSites();
  const brandedIn = (file: string) => sites.filter((s) => s.file === file && s.branded).length;

  const FAMILIES: ReadonlyArray<[string, string]> = [
    ["booking / cancellation / reminders / intake / postcare", "lib/email/send-appointment.ts"],
    ["appointment moved", "lib/email/notify-appointment-moved.ts"],
    ["payment receipt", "lib/billing/payment-receipt.ts"],
    ["portal magic link", "lib/portal/magic-link.ts"],
    ["portal login", "app/portal/login/actions.ts"],
    ["portal message to client", "app/(app)/clients/[id]/portal-messages-actions.ts"],
  ];

  for (const [family, file] of FAMILIES) {
    it(`${family} sends with studio identity`, () => {
      expect(brandedIn(file), `${file} has no branded sendEmailSafely caller`).toBeGreaterThan(0);
    });
  }
});

describe("identity is server-resolved, never client-controlled", () => {
  const sites = discoverCallSites();

  it("no call site derives the display name or reply address from request input", () => {
    for (const s of sites.filter((x) => x.branded)) {
      const src = readFileSync(join(ROOT, s.file), "utf8").split("\n");
      const window = src.slice(s.line - 1, s.line + 8).join("\n");
      expect(window, `${s.file}:${s.line}`).not.toMatch(
        /studioIdentity[\s\S]{0,200}?(formData|searchParams|req\.|request\.|headers\(\)|params\.body)/,
      );
      expect(window, `${s.file}:${s.line}`).not.toMatch(/replyTo:\s*[A-Za-z.]*client[A-Za-z.]*/);
    }
  });
});
