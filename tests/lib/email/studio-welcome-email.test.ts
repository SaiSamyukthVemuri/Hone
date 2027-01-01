import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/email/client", () => ({ FROM_ADDRESS: "Hone <hello@hone.care>", getResendTransport: () => null }));

import { buildStudioWelcomeEmail } from "@/lib/email/templates/studio-welcome";
import { readFileSync } from "node:fs";
import {
  deliverStudioWelcome, drainStudioWelcomes, welcomeRecipientAllowed, welcomeTryUnanswered, WELCOME_LEASE_MINUTES, WELCOME_NOTE_MINUTES,
  WELCOME_PRODUCTION_ORIGIN, type StudioWelcomeClaim,
} from "@/lib/email/send-studio-welcome";

// ONE branded "Welcome to Hone" email per studio, for paid studios and for operator-made studios
// created with guided onboarding on (one created with it off gets none). Studio name, plan, a
// setup or login link from the deployment's own origin, and the support contact. For an operator-made studio the link IS the owner
// invitation's acceptance page: they must still accept.
const origin = "https://twin.example.test";
const STUDIO = "11111111-1111-4111-8111-111111111111";

// The two note commands (0141) are not queue commands; "every claimed welcome leaves one note" below pins them. Here they only answer,
// so that each list of queue commands stays exact.
const noteAnswer = (fn: string) => (fn === "claim_welcome_email_attempt" || fn === "record_welcome_email_result" ? { data: "try-1", error: null } : null);

// 0430's freeze_studio_welcome_email, as the harnesses model it: the FIRST payload stored under a delivery key is the one
// returned to every later call; finishing as not sent clears it with the key (Codex P2 4819923160).
function freezer() {
  let frozen: Record<string, unknown> | null = null;
  return {
    freeze: (args: Record<string, unknown>) => (frozen ??= args.p_payload as Record<string, unknown>),
    clear: () => { frozen = null; },
  };
}

describe("Welcome to Hone email", () => {
  it("paid: names the studio and plan with its price, links to the studio on this deployment, and gives the support contact", () => {
    const mail = buildStudioWelcomeEmail({ studioId: STUDIO, studioName: "Glow & Co", ownerName: "Avery", plan: "studio", invited: false, paid: true, origin });
    expect(mail.subject).toBe("Welcome to Hone, Glow & Co");
    // Codex P2 4818914158: the link opens THIS studio through the ownership-checked route, never a bare /dashboard that
    // opens whichever studio the owner's browser has selected.
    expect(mail.link).toBe(origin + "/open-studio?studio=" + STUDIO);
    for (const part of [mail.text, mail.html]) {
      expect(part).toContain("Plan: Studio, $99 USD/month (Up to 3 practitioners, 1 receptionist).");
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
    expect(mail.text).toContain("Plan: Solo (1 practitioner, no receptionist).");
    expect(mail.text).not.toMatch(/USD|\$\d/);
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
    const f = freezer();
    const rpc = vi.fn(async (fn: string, args: Record<string, unknown>) => {
      const noted = noteAnswer(fn);
      if (noted) return noted;
      calls.push([fn, args]);
      if (fn === "claim_studio_welcome_email") return { data: opts.claimed === undefined ? claim : opts.claimed, error: null };
      if (fn === "freeze_studio_welcome_email") return { data: f.freeze(args), error: null };
      return { data: true, error: null };
    });
    return { calls, send, deps: { rpc, transport: { emails: { send } }, origin } };
  }

  it.each(["studio", "new studio"])("omits the generated name for a paid %s", async suffix => {
    const h = harness({ claimed: { ...claim, owner_name: "delivered+welcome", studio_name: "delivered+welcome's " + suffix } });
    expect(await deliverStudioWelcome(claim.studio, h.deps)).toBe("sent");
    const [mail] = h.send.mock.calls[0] as unknown as [{ subject: string; text: string; html: string }];
    expect(mail.subject).toBe("Welcome to Hone");
    expect(mail.text + mail.html).not.toContain("delivered+welcome");
    expect(mail.text).toContain("Finish setting up");
  });

  it.each(["studio", "new studio"])("omits an email-derived %s after the owner edits their display name", async suffix => {
    const h = harness({ claimed: { ...claim, owner_name: "Avery", studio_name: "delivered+welcome's " + suffix } });
    expect(await deliverStudioWelcome(claim.studio, h.deps)).toBe("sent");
    const [mail] = h.send.mock.calls[0] as unknown as [{ subject: string; text: string; html: string }];
    expect(mail.subject).toBe("Welcome to Hone");
    expect(mail.text + mail.html).not.toContain("delivered+welcome");
    expect(mail.text).toContain("Finish setting up");
  });

  it.each([[89, "studio"], [85, "new studio"]] as const)(
    "matches the actual %i-character checkout prefix before case folding", async (length, suffix) => {
      const owner = "İ" + "x".repeat(93);
      const studio = owner.slice(0, length) + "'s " + suffix;
      const h = harness({ claimed: { ...claim, owner_name: owner, studio_name: studio } });
      expect(await deliverStudioWelcome(claim.studio, h.deps)).toBe("sent");
      const [mail] = h.send.mock.calls[0] as unknown as [{ subject: string; text: string; html: string }];
      expect(mail.subject).toBe("Welcome to Hone");
      expect(mail.text + mail.html).not.toContain(owner.slice(0, 20));
      expect(mail.text).toContain("Finish setting up");
    });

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
      ["freeze_studio_welcome_email", { p_studio: claim.studio, p_lease: claim.lease, p_payload: mail }],
      ["finish_studio_welcome_email", { p_studio: claim.studio, p_lease: claim.lease, p_sent: true }],
    ]);
  });

  it("a definite rejection is settled as not sent (a new key later); an unanswered send is left to its lease (same key)", async () => {
    const rejected = harness({ send: async () => ({ data: null, error: { message: "rejected" } }) });
    expect(await deliverStudioWelcome(null, rejected.deps)).toBe("retry");
    expect(rejected.calls.at(-1)).toEqual(["finish_studio_welcome_email", { p_studio: claim.studio, p_lease: claim.lease, p_sent: false }]);
    const lost = harness({ send: async () => { throw new Error("timeout"); } });
    expect(await deliverStudioWelcome(null, lost.deps)).toBe("retry");
    expect(lost.calls.map(([fn]) => fn)).toEqual(["claim_studio_welcome_email", "freeze_studio_welcome_email"]);
  });

  // Codex P2 4818914156: resend's SDK RETURNS { error: { name: "application_error" } } when fetch itself fails or a response
  // cannot be read, so the provider may have accepted the send. That is ambiguous, like a thrown send: the row keeps its
  // delivery key, and the retry is deduplicated by the provider instead of mailing a second welcome.
  it("a returned application_error is ambiguous: the retry uses the SAME key; a definite rejection rotates it", async () => {
    function stateful(first: { data: null; error: { name: string; message: string; statusCode?: number } }) {
      let key = claim.delivery_key;
      let n = 0;
      const f = freezer();
      const send = vi.fn(async () => (n++ === 0 ? first : { data: { id: "email_2" }, error: null }));
      const rpc = vi.fn(async (fn: string, args: Record<string, unknown>) => {
        if (fn === "claim_studio_welcome_email") return { data: { ...claim, delivery_key: key }, error: null };
        if (fn === "freeze_studio_welcome_email") return { data: f.freeze(args), error: null };
        // 0430: finishing as NOT sent hands the row a new delivery key (and no frozen message); as sent settles it.
        if (fn === "finish_studio_welcome_email" && args.p_sent === false) {
          key = "44444444-4444-4444-8444-444444444444";
          f.clear();
        }
        return { data: true, error: null };
      });
      return { send, rpc, deps: { rpc, transport: { emails: { send } }, origin } };
    }
    const keys = (h: { send: ReturnType<typeof vi.fn> }) =>
      h.send.mock.calls.map((c) => (c as unknown as [unknown, { idempotencyKey: string }])[1].idempotencyKey);

    const lost = stateful({ data: null, error: { name: "application_error", message: "Unable to fetch data." } });
    expect(await deliverStudioWelcome(null, lost.deps)).toBe("retry");
    expect(lost.rpc.mock.calls.map(([fn]) => fn).filter((fn) => !noteAnswer(fn))).toEqual(["claim_studio_welcome_email", "freeze_studio_welcome_email"]);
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
    // Not configured: nothing frozen either, so a later configured send builds the message then.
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
    const rpc = vi.fn(async (fn: string, args: Record<string, unknown>) => {
      if (fn === "claim_studio_welcome_email") return { data: left-- > 0 ? claim : null, error: null };
      if (fn === "freeze_studio_welcome_email") return { data: args.p_payload, error: null };
      return { data: true, error: null };
    });
    expect(await drainStudioWelcomes({ rpc, transport: { emails: { send } }, origin })).toBe(2);
    expect(send).toHaveBeenCalledTimes(2);
  });
});

// Codex P2 4819923160 / 4819923167 (#1878, 7 Dec). Resend answers a repeat of a key with a CHANGED payload with
// invalid_idempotent_request. If an ambiguous first send was in fact accepted and the owner renamed the studio in the
// wizard meanwhile, a rebuilt message got that answer, it was read as a rejection, the key rotated and a second welcome
// went out. Now the first message is frozen under its key (0430) and every retry sends those exact bytes; that answer is
// ambiguous, never a reason to rotate; and the row stops being retried 23 hours after its first send.
describe("deliverStudioWelcome sends one frozen message per delivery key", () => {
  afterEach(() => vi.restoreAllMocks());
  const claim: StudioWelcomeClaim = {
    studio: STUDIO, studio_name: "Glow", plan: "studio", source: "paid",
    recipient: "delivered+welcome@resend.dev", owner_name: "Avery", invited: false,
    delivery_key: "22222222-2222-4222-8222-222222222222", lease: "33333333-3333-4333-8333-333333333333",
  };
  type Answer = { data: { id: string } | null; error: { name: string; message: string; statusCode?: number } | null };
  function world(answers: Answer[], freezeOverride?: (args: Record<string, unknown>) => { data: unknown; error: unknown }) {
    let key = claim.delivery_key;
    let studioName = "Glow";
    const f = freezer();
    const fns: string[] = [];
    const send = vi.fn(async () => answers.shift() ?? { data: { id: "email_ok" }, error: null });
    const rpc = vi.fn(async (fn: string, args: Record<string, unknown>) => {
      const noted = noteAnswer(fn);
      if (noted) return noted;
      fns.push(fn);
      if (fn === "claim_studio_welcome_email") return { data: { ...claim, studio_name: studioName, delivery_key: key }, error: null };
      if (fn === "freeze_studio_welcome_email") return freezeOverride ? freezeOverride(args) : { data: f.freeze(args), error: null };
      if (fn === "finish_studio_welcome_email" && args.p_sent === false) {
        key = "44444444-4444-4444-8444-444444444444";
        f.clear();
      }
      return { data: true, error: null };
    });
    return { send, fns, rename: (n: string) => { studioName = n; }, deps: { rpc, transport: { emails: { send } }, origin } };
  }
  const sent = (w: { send: ReturnType<typeof vi.fn> }) => w.send.mock.calls as unknown as Array<[Record<string, string>, { idempotencyKey: string }]>;

  it("an ambiguous send, then a rename in the wizard: the retry sends the SAME bytes under the SAME key", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const w = world([{ data: null, error: { name: "application_error", message: "Unable to fetch data." } }]);
    expect(await deliverStudioWelcome(null, w.deps)).toBe("retry");
    w.rename("Glow Electrolysis");
    expect(await deliverStudioWelcome(null, w.deps)).toBe("sent");
    const [[first, k1], [second, k2]] = sent(w);
    expect(second).toEqual(first);
    expect(Object.keys(second)).toEqual(["from", "to", "subject", "html", "text"]);
    expect(second.subject).toBe("Welcome to Hone, Glow");
    expect(k2).toEqual(k1);
  });

  it("invalid_idempotent_request is ambiguous: the row is NOT finished, so the key and the frozen message are kept", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const w = world([{ data: null, error: { name: "invalid_idempotent_request", message: "Same key, different payload.", statusCode: 409 } }]);
    expect(await deliverStudioWelcome(null, w.deps)).toBe("retry");
    expect(w.fns).toEqual(["claim_studio_welcome_email", "freeze_studio_welcome_email"]);
    w.rename("Glow Electrolysis");
    expect(await deliverStudioWelcome(null, w.deps)).toBe("sent");
    const [[first, k1], [second, k2]] = sent(w);
    expect(k2).toEqual(k1);
    expect(second).toEqual(first);
  });

  it("a definite rejection still rotates the key, and the next message is built fresh for the new key", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const w = world([{ data: null, error: { name: "validation_error", message: "Invalid `to` field.", statusCode: 422 } }]);
    expect(await deliverStudioWelcome(null, w.deps)).toBe("retry");
    w.rename("Glow Electrolysis");
    expect(await deliverStudioWelcome(null, w.deps)).toBe("sent");
    const [[, k1], [second, k2]] = sent(w);
    expect(k2).not.toEqual(k1);
    expect(second.subject).toBe("Welcome to Hone, Glow Electrolysis");
  });

  it("no frozen message (lease lost, or 23 hours since the first send), an error or a malformed one: nothing is sent or finished", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const cases: Array<(args: Record<string, unknown>) => { data: unknown; error: unknown }> = [
      () => ({ data: null, error: null }),
      () => ({ data: null, error: { message: "db down" } }),
      () => { throw new Error("db down"); },
      (args) => ({ data: { ...(args.p_payload as object), text: undefined }, error: null }),
      (args) => ({ data: { ...(args.p_payload as object), to: ["a@resend.dev", "b@resend.dev"] }, error: null }),
      () => ({ data: true, error: null }),
    ];
    for (const freeze of cases) {
      const w = world([], freeze);
      expect(await deliverStudioWelcome(null, w.deps)).toBe("retry");
      expect(w.send).not.toHaveBeenCalled();
      expect(w.fns).toEqual(["claim_studio_welcome_email", "freeze_studio_welcome_email"]);
    }
    expect(err).toHaveBeenCalledWith("studio_welcome_email:freeze_refused");
  });

  it("the frozen recipient passes the same guard: a frozen synthetic address is never sent from the Twin", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const w = world([], (args) => ({ data: { ...(args.p_payload as object), to: "twin-owner-1@twin.example.com" }, error: null }));
    expect(await deliverStudioWelcome(null, w.deps)).toBe("refused");
    expect(w.send).not.toHaveBeenCalled();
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
    const rpc = vi.fn(async (fn: string, args: Record<string, unknown>) => {
      const noted = noteAnswer(fn);
      if (noted) return noted;
      fns.push(fn);
      if (fn === "freeze_studio_welcome_email") return { data: args.p_payload, error: null };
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
    const rpc = vi.fn(async (fn: string, args: Record<string, unknown>) =>
      fn === "claim_studio_welcome_email" ? { data: rows.shift() ?? null, error: null }
        : fn === "freeze_studio_welcome_email" ? { data: args.p_payload, error: null } : { data: true, error: null });
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await drainStudioWelcomes({ rpc, transport: { emails: { send } }, origin })).toBe(1);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("source guard: the only provider call comes after the recipient guard, on the claimed AND the frozen recipient", () => {
    const src = readFileSync("lib/email/send-studio-welcome.ts", "utf8");
    const body = src.slice(src.indexOf("export async function deliverStudioWelcome"), src.indexOf("export function studioWelcomeDeps"));
    const send = body.indexOf(".emails.send(");
    expect(src.match(/\.emails\.send\(/g)).toHaveLength(1);
    // The guard itself: welcomeRecipientAllowed, widened only for the one subscription test inbox and the E2E fake's exact harness address.
    expect(src).toMatch(
      /function recipientAllowed\(deps: StudioWelcomeDeps, address: string\): boolean \{\s*if \(isTestInbox\(deps, address\)\) return true;\s*return welcomeRecipientAllowed\(deps\.origin, address\) \|\| Boolean\(deps\.fake && isHarnessRecipient\(address\)\);/,
    );
    for (const call of ["recipientAllowed(deps, claim.recipient)", "recipientAllowed(deps, message.to)"]) {
      const at = body.indexOf(call);
      expect(at, call).toBeGreaterThan(0);
      expect(at, call).toBeLessThan(send);
      expect(body.slice(at, body.indexOf("}", at)), call).toMatch(/return "refused";/);
    }
    // The frozen recipient is checked after the freeze, and the provider is handed exactly that recipient.
    expect(body.indexOf("recipientAllowed(deps, message.to)")).toBeGreaterThan(body.indexOf('"freeze_studio_welcome_email"'));
    expect(body.slice(send, body.indexOf("idempotencyKey", send))).toMatch(/to: message\.to,/);
  });
});

// The server role may not read the queue, so every claimed row leaves a note in studio_onboarding (0141's two commands), whoever
// drains it. The operator's Resend reads it. The note must never stop or delay the email.
describe("every claimed welcome leaves one note", () => {
  const studio = (n: number) => `${n}`.repeat(8) + "-1111-4111-8111-111111111111";
  const row = (n: number, recipient: string | null = "delivered+note@resend.dev") => ({
    studio: studio(n), studio_name: "Glow", plan: "solo", source: "paid", recipient, owner_name: null, invited: false, delivery_key: "key-" + n, lease: "lease-" + n,
  });
  function queue(rows: unknown[], over: Record<string, (args: Record<string, unknown>) => unknown> = {}) {
    const calls: Array<[string, Record<string, unknown>]> = [];
    const answers: Record<string, (args: Record<string, unknown>) => unknown> = {
      claim_studio_welcome_email: () => ({ data: rows.shift() ?? null, error: null }),
      freeze_studio_welcome_email: (args) => ({ data: args.p_payload, error: null }),
      finish_studio_welcome_email: () => ({ data: true, error: null }),
      claim_welcome_email_attempt: (args) => ({ data: "try-" + args.p_studio_id, error: null }),
      record_welcome_email_result: () => ({ data: true, error: null }),
      ...over,
    };
    const send = vi.fn(async (): Promise<{ data?: { id: string } | null; error: { message: string; name?: string; statusCode?: number } | null }> => ({ data: { id: "email" }, error: null }));
    const rpc = vi.fn(async (fn: string, args: Record<string, unknown>) => (calls.push([fn, args]), answers[fn](args) as { data: unknown; error: unknown }));
    const notes = () => calls.filter(([fn]) => fn === "claim_welcome_email_attempt" || fn === "record_welcome_email_result");
    return { deps: { rpc, transport: { emails: { send } }, origin }, send, notes, calls };
  }
  const started = (n: number) => ["claim_welcome_email_attempt", { p_studio_id: studio(n) }];
  const ended = (n: number, status: string) => ["record_welcome_email_result", { p_studio_id: studio(n), p_attempt_id: "try-" + studio(n), p_status: status }];

  it.each([["the five-minute job", 10], ["the billing webhook", 3]])("%s: one note and one result for each studio, none when nothing is due", async (_label, max) => {
    const q = queue([row(1), row(2)]);
    expect(await drainStudioWelcomes(q.deps, max)).toBe(2);
    expect(q.notes()).toEqual([started(1), ended(1, "sent"), started(2), ended(2, "sent")]);
    const empty = queue([]);
    await drainStudioWelcomes(empty.deps, max);
    expect(empty.notes()).toEqual([]);
  });

  it("a try that did not end as sent stays owed, so its note says not sent and never failed", async () => {
    const nobody = queue([row(1, null)]);
    expect(await deliverStudioWelcome(null, nobody.deps)).toBe("retry");
    expect(nobody.notes()).toEqual([started(1), ended(1, "not_sent")]);
    const off = queue([row(1)]);
    expect(await deliverStudioWelcome(null, { ...off.deps, transport: null })).toBe("not_configured");
    expect(off.notes()).toEqual([started(1), ended(1, "not_sent")]);
  });

  it.each([
    ["answers with an error", () => ({ data: null, error: { message: "down" } })],
    ["throws", () => { throw new Error("fetch failed"); }],
  ])("a note that %s changes nothing for the email", async (_label, broken) => {
    const err = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const q = queue([row(1)], { claim_welcome_email_attempt: broken });
    expect(await deliverStudioWelcome(null, q.deps)).toBe("sent");
    expect(q.send).toHaveBeenCalledTimes(1);
    expect(q.notes()).toEqual([started(1)]);
    expect(err).toHaveBeenCalledWith("studio_welcome_email:note_failed");
    const late = queue([row(1)], { record_welcome_email_result: broken });
    expect(await deliverStudioWelcome(null, late.deps)).toBe("sent");
    err.mockRestore();
  });

  it("the email does not wait for the note", async () => {
    let answer: (v: unknown) => void = () => undefined;
    const q = queue([row(1)], { claim_welcome_email_attempt: () => new Promise((r) => { answer = r; }) });
    const done = deliverStudioWelcome(null, q.deps);
    await vi.waitFor(() => expect(q.send).toHaveBeenCalledTimes(1));
    answer({ data: "try-" + studio(1), error: null });
    expect(await done).toBe("sent");
    expect(q.notes()).toEqual([started(1), ended(1, "sent")]);
  });

  it("the two times are the ones in the database commands", () => {
    const sql = (name: string) => readFileSync("supabase/migrations/" + name, "utf8");
    const minutes = (text: string, re: RegExp) => [...text.matchAll(re)].map((m) => Number(m[1]));
    expect(minutes(sql("0475_welcome_email_queue_backoff.sql"), /lease_until=now\(\)\+interval '(\d+) minutes'/g)).toEqual([WELCOME_LEASE_MINUTES]);
    const wait = minutes(sql("0430_paid_signup_another_studio_and_period_end_cancel.sql"), /else now\(\) \+ interval '(\d+) minutes'/g);
    expect(wait).toHaveLength(1);
    expect(wait[0]).toBeLessThanOrEqual(WELCOME_LEASE_MINUTES);
    expect(minutes(sql("0141_onboarding_invitation_reconciliation.sql"), /welcome_email_last_attempted_at < now\(\) - interval '(\d+) minutes'/g)).toEqual([WELCOME_NOTE_MINUTES]);
  });

  it("Admin stops saying Sending once a try can no longer answer", () => {
    const at = (m: number) => new Date(Date.now() - m * 60_000).toISOString();
    expect(["sending", "sending", "sent", "not_sent"].map((status, i) => welcomeTryUnanswered(status, at([14, 16, 60, 60][i]), Date.now()))).toEqual([false, true, false, false]);
    expect(welcomeTryUnanswered("sending", null, Date.now())).toBe(true);
  });
});
