import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/email/client", () => ({ FROM_ADDRESS: "Hone <hello@hone.care>", getResendTransport: () => null }));

import { buildStudioWelcomeEmail } from "@/lib/email/templates/studio-welcome";
import { readFileSync } from "node:fs";
import {
  deliverStudioWelcome, drainStudioWelcomes, welcomeRecipientAllowed, WELCOME_PRODUCTION_ORIGIN, type StudioWelcomeClaim,
} from "@/lib/email/send-studio-welcome";

// Sam (6 Dec, #1878): ONE branded "Welcome to Hone" email per studio, for paid and operator-made studios. Studio name, plan, a
// setup or login link from the deployment's own origin, and the support contact. For an operator-made studio the link IS the owner
// invitation's acceptance page: they must still accept.
const origin = "https://twin.example.test";
const STUDIO = "11111111-1111-4111-8111-111111111111";

describe("Welcome to Hone email", () => {
  it("paid: names the studio and plan with its price, links to the studio on this deployment, and gives the support contact", () => {
    const mail = buildStudioWelcomeEmail({ studioId: STUDIO, studioName: "Glow & Co", ownerName: "Avery", plan: "studio", invited: false, paid: true, origin });
    expect(mail.subject).toBe("Welcome to Hone, Glow & Co");
    // Codex P2 4818914158: the link opens THIS studio through the ownership-checked route, never a bare /dashboard that
    // opens whichever studio the owner's browser has selected.
    expect(mail.link).toBe(origin + "/open-studio?studio=" + STUDIO);
    for (const part of [mail.text, mail.html]) {
      expect(part).toContain("Plan: Studio, US$99 a month (Up to 3 practitioners · 1 receptionist).");
      expect(part).toContain(origin + "/open-studio?studio=" + STUDIO);
      expect(part).toContain("hello@hone.care");
      expect(part).toContain("Finish setting up");
    }
    expect(mail.html).toContain("Glow &amp; Co");
    expect(mail.html).not.toContain("Glow & Co<");
    expect(mail.text).not.toContain("hone.care/login");
  });

  it("operator-made: the link is the owner invitation's acceptance page and no self-serve price is claimed", () => {
    const mail = buildStudioWelcomeEmail({ studioId: STUDIO, studioName: "North Studio", ownerName: null, plan: "solo", invited: true, paid: false, origin: origin + "/" });
    // Still the acceptance page; it carries the studio so the owner lands on it once they have accepted.
    expect(mail.link).toBe(origin + "/accept-invitation?studio=" + STUDIO);
    expect(mail.text).toContain("Accept your invitation: " + origin + "/accept-invitation?studio=" + STUDIO);
    expect(mail.text).toContain("Plan: Solo (1 practitioner · no receptionist).");
    expect(mail.text).not.toContain("US$");
    expect(mail.text).toContain("confirm Hone's current Terms of Service and Privacy Policy");
  });

  it("is deterministic, so a retry under the same provider key sends the same bytes", () => {
    const p = { studioId: STUDIO, studioName: "S", ownerName: "O", plan: "solo" as const, invited: false, paid: true, origin };
    expect(buildStudioWelcomeEmail(p)).toEqual(buildStudioWelcomeEmail(p));
  });
});

describe("deliverStudioWelcome", () => {
  const claim: StudioWelcomeClaim = {
    studio: "11111111-1111-4111-8111-111111111111", studio_name: "Glow", plan: "studio", source: "paid",
    recipient: "delivered+welcome@resend.dev", owner_name: "Avery", invited: false,
    delivery_key: "22222222-2222-4222-8222-222222222222", lease: "33333333-3333-4333-8333-333333333333",
  };
  function harness(opts: { claimed?: StudioWelcomeClaim | null; send?: () => Promise<{ data?: { id?: string } | null; error: { message: string } | null }> } = {}) {
    const calls: Array<[string, Record<string, unknown>]> = [];
    const send = vi.fn(opts.send ?? (async () => ({ data: { id: "email_1" }, error: null })));
    const rpc = vi.fn(async (fn: string, args: Record<string, unknown>) => {
      calls.push([fn, args]);
      if (fn === "claim_studio_welcome_email") return { data: opts.claimed === undefined ? claim : opts.claimed, error: null };
      return { data: true, error: null };
    });
    return { calls, send, deps: { rpc, transport: { emails: { send } }, origin } };
  }

  it("sends once under the row's delivery key and settles it as sent", async () => {
    const h = harness();
    expect(await deliverStudioWelcome(claim.studio, h.deps)).toBe("sent");
    expect(h.send).toHaveBeenCalledTimes(1);
    const [mail, options] = h.send.mock.calls[0] as unknown as [{ to: string; from: string; subject: string }, { idempotencyKey: string }];
    expect(mail).toMatchObject({ to: claim.recipient, from: "Hone <hello@hone.care>", subject: "Welcome to Hone, Glow" });
    expect((mail as unknown as { text: string }).text).toContain(origin + "/open-studio?studio=" + claim.studio);
    expect(options).toEqual({ idempotencyKey: "hone-studio-welcome/" + claim.delivery_key });
    expect(h.calls).toEqual([
      ["claim_studio_welcome_email", { p_studio: claim.studio }],
      ["finish_studio_welcome_email", { p_studio: claim.studio, p_lease: claim.lease, p_sent: true }],
    ]);
  });

  it("a definite rejection is settled as not sent (a new key later); an unanswered send is left to its lease (same key)", async () => {
    const rejected = harness({ send: async () => ({ data: null, error: { message: "rejected" } }) });
    expect(await deliverStudioWelcome(null, rejected.deps)).toBe("retry");
    expect(rejected.calls.at(-1)).toEqual(["finish_studio_welcome_email", { p_studio: claim.studio, p_lease: claim.lease, p_sent: false }]);
    const lost = harness({ send: async () => { throw new Error("timeout"); } });
    expect(await deliverStudioWelcome(null, lost.deps)).toBe("retry");
    expect(lost.calls.map(([fn]) => fn)).toEqual(["claim_studio_welcome_email"]);
  });

  // Codex P2 4818914156: resend's SDK RETURNS { error: { name: "application_error" } } when fetch itself fails or a response
  // cannot be read, so the provider may have accepted the send. That is ambiguous, like a thrown send: the row keeps its
  // delivery key, and the retry is deduplicated by the provider instead of mailing a second welcome.
  it("a returned application_error is ambiguous: the retry uses the SAME key; a definite rejection rotates it", async () => {
    function stateful(first: { data: null; error: { name: string; message: string; statusCode?: number } }) {
      let key = claim.delivery_key;
      let n = 0;
      const send = vi.fn(async () => (n++ === 0 ? first : { data: { id: "email_2" }, error: null }));
      const rpc = vi.fn(async (fn: string, args: Record<string, unknown>) => {
        if (fn === "claim_studio_welcome_email") return { data: { ...claim, delivery_key: key }, error: null };
        // 0430: finishing as NOT sent hands the row a new delivery key; finishing as sent settles it.
        if (fn === "finish_studio_welcome_email" && args.p_sent === false) key = "44444444-4444-4444-8444-444444444444";
        return { data: true, error: null };
      });
      return { send, rpc, deps: { rpc, transport: { emails: { send } }, origin } };
    }
    const keys = (h: { send: ReturnType<typeof vi.fn> }) =>
      h.send.mock.calls.map((c) => (c as unknown as [unknown, { idempotencyKey: string }])[1].idempotencyKey);

    const lost = stateful({ data: null, error: { name: "application_error", message: "Unable to fetch data." } });
    expect(await deliverStudioWelcome(null, lost.deps)).toBe("retry");
    expect(lost.rpc.mock.calls.map(([fn]) => fn)).toEqual(["claim_studio_welcome_email"]);
    expect(await deliverStudioWelcome(null, lost.deps)).toBe("sent");
    expect(keys(lost)).toEqual(["hone-studio-welcome/" + claim.delivery_key, "hone-studio-welcome/" + claim.delivery_key]);

    const refused = stateful({ data: null, error: { name: "validation_error", message: "Invalid `to` field.", statusCode: 422 } });
    expect(await deliverStudioWelcome(null, refused.deps)).toBe("retry");
    expect(await deliverStudioWelcome(null, refused.deps)).toBe("sent");
    expect(keys(refused)).toEqual([
      "hone-studio-welcome/" + claim.delivery_key,
      "hone-studio-welcome/44444444-4444-4444-8444-444444444444",
    ]);
  });

  it("nothing owed sends nothing; no transport sends nothing and settles nothing; never throws on a store failure", async () => {
    const none = harness({ claimed: null });
    expect(await deliverStudioWelcome(null, none.deps)).toBe("none");
    expect(none.send).not.toHaveBeenCalled();
    const off = harness();
    expect(await deliverStudioWelcome(null, { ...off.deps, transport: null })).toBe("not_configured");
    expect(off.calls.map(([fn]) => fn)).toEqual(["claim_studio_welcome_email"]);
    const broken = { rpc: async () => { throw new Error("db down"); }, transport: null, origin };
    expect(await deliverStudioWelcome(null, broken)).toBe("unavailable");
  });

  it("an operator-made studio is addressed to its pending owner invitation with the acceptance link", async () => {
    const h = harness({ claimed: { ...claim, source: "admin", invited: true } });
    expect(await deliverStudioWelcome(claim.studio, h.deps)).toBe("sent");
    const [mail] = h.send.mock.calls[0] as unknown as [{ text: string }];
    expect(mail.text).toContain(origin + "/accept-invitation");
  });

  it("the drain stops when nothing more is owed", async () => {
    let left = 2;
    const send = vi.fn(async () => ({ data: { id: "e" }, error: null }));
    const rpc = vi.fn(async (fn: string) => {
      if (fn === "claim_studio_welcome_email") return { data: left-- > 0 ? claim : null, error: null };
      return { data: true, error: null };
    });
    expect(await drainStudioWelcomes({ rpc, transport: { emails: { send } }, origin })).toBe(2);
    expect(send).toHaveBeenCalledTimes(2);
  });
});

// OPS (6 Dec): fail-closed recipient guard. A real owner is mailed only from the production origin; anywhere else, only
// Resend's test inbox domain. A refused email is never sent and never marked sent: it stays owed.
describe("welcomeRecipientAllowed", () => {
  const twin = "https://hone-staging.example.test";
  it("production origin to an owner: allowed", () => {
    expect(WELCOME_PRODUCTION_ORIGIN).toBe("https://hone.care");
    expect(welcomeRecipientAllowed("https://hone.care", "owner@studio.example.org")).toBe(true);
    expect(welcomeRecipientAllowed("https://hone.care/", "owner@studio.example.org")).toBe(true);
  });
  it("the Twin origin to a synthetic Twin address: refused; to a resend.dev test inbox: allowed", () => {
    expect(welcomeRecipientAllowed(twin, "twin-owner-1@twin.example.com")).toBe(false);
    expect(welcomeRecipientAllowed(twin, "delivered+x@resend.dev")).toBe(true);
    expect(welcomeRecipientAllowed(twin, "Delivered+X@RESEND.DEV")).toBe(true);
  });
  it("an unset or malformed origin mails resend.dev only", () => {
    for (const origin of [undefined, null, "", "hone.care", "http://hone.care", "https://hone.care.evil.com", "https://www.hone.care", "not a url"]) {
      expect(welcomeRecipientAllowed(origin, "owner@studio.example.org"), String(origin)).toBe(false);
      expect(welcomeRecipientAllowed(origin, "delivered+y@resend.dev"), String(origin)).toBe(true);
    }
  });
  it("look-alike domains and malformed addresses are refused: the domain must be exactly resend.dev", () => {
    for (const address of ["a@resend.dev.evil.com", "a@xresend.dev", "a@sub.resend.dev", "resend.dev", "@resend.dev",
      "a@resend.dev, owner@studio.example.org", "Owner <a@resend.dev>", "a b@resend.dev", null, undefined, ""]) {
      expect(welcomeRecipientAllowed(twin, address as string), String(address)).toBe(false);
    }
  });
});

describe("deliverStudioWelcome applies the guard before the provider", () => {
  const claim: StudioWelcomeClaim = {
    studio: "11111111-1111-4111-8111-111111111111", studio_name: "Glow", plan: "studio", source: "paid",
    recipient: "twin-owner-1@twin.example.com", owner_name: null, invited: false,
    delivery_key: "22222222-2222-4222-8222-222222222222", lease: "33333333-3333-4333-8333-333333333333",
  };
  const run = async (recipient: string, opts: { origin?: string; fake?: boolean } = {}) => {
    const fns: string[] = [];
    const send = vi.fn(async () => ({ data: { id: "e" }, error: null }));
    const rpc = vi.fn(async (fn: string) => {
      fns.push(fn);
      return fn === "claim_studio_welcome_email" ? { data: { ...claim, recipient }, error: null } : { data: true, error: null };
    });
    const result = await deliverStudioWelcome(null, { rpc, transport: { emails: { send } }, origin: opts.origin ?? origin, fake: opts.fake });
    return { result, send, fns };
  };

  it("the Twin origin to a synthetic address: nothing sent, nothing finished, so it stays owed", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const r = await run("twin-owner-1@twin.example.com");
    expect(r.result).toBe("refused");
    expect(r.send).not.toHaveBeenCalled();
    expect(r.fns).toEqual(["claim_studio_welcome_email"]);
    // The logged reason is a fixed code: no address, no studio name.
    expect(err.mock.calls.flat().join(" ")).toBe("studio_welcome_email:recipient_refused");
    err.mockRestore();
  });

  it("the real provider path refuses a harness address from every origin, production included", async () => {
    for (const o of ["https://hone.care", "https://hone-staging.example.test", "http://localhost:3000", ""]) {
      expect(welcomeRecipientAllowed(o, "success+owner@harness.local"), o).toBe(false);
      expect(welcomeRecipientAllowed(o, "owner@HARNESS.LOCAL"), o).toBe(false);
      const r = await run("success+owner@harness.local", { origin: o });
      expect(r.result, o).toBe("refused");
      expect(r.send).not.toHaveBeenCalled();
    }
  });

  it("production mails the owner; the E2E fake may address an exact harness recipient, and nothing else", async () => {
    expect((await run("owner@studio.example.org", { origin: "https://hone.care" })).result).toBe("sent");
    expect((await run("success+owner@harness.local", { fake: true })).result).toBe("sent");
    expect((await run("success+owner@harness.local")).result).toBe("refused");
    expect((await run("twin-owner-1@twin.example.com", { fake: true })).result).toBe("refused");
  });

  it("the drain moves past a refused row to the next one owed", async () => {
    const rows = [{ ...claim }, { ...claim, studio: "44444444-4444-4444-8444-444444444444", recipient: "delivered+z@resend.dev" }];
    const send = vi.fn(async () => ({ data: { id: "e" }, error: null }));
    const rpc = vi.fn(async (fn: string) => fn === "claim_studio_welcome_email" ? { data: rows.shift() ?? null, error: null } : { data: true, error: null });
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await drainStudioWelcomes({ rpc, transport: { emails: { send } }, origin })).toBe(1);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("source guard: the only provider call comes after the recipient guard", () => {
    const src = readFileSync("lib/email/send-studio-welcome.ts", "utf8");
    const body = src.slice(src.indexOf("export async function deliverStudioWelcome"), src.indexOf("export function studioWelcomeDeps"));
    expect(src.match(/\.emails\.send\(/g)).toHaveLength(1);
    expect(body.indexOf("welcomeRecipientAllowed(deps.origin, claim.recipient)")).toBeGreaterThan(0);
    expect(body.indexOf("welcomeRecipientAllowed(deps.origin, claim.recipient)")).toBeLessThan(body.indexOf(".emails.send("));
    expect(body.slice(body.indexOf("welcomeRecipientAllowed("), body.indexOf(".emails.send(")))
      .toMatch(/return "refused";/);
  });
});
