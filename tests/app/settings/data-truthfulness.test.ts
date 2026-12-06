import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { exportSpec } from "@/lib/export/resource-registry";

// Product claims must not outrun the product (security review findings #6, #7,
// #8, and the #4 backup overclaim).
//
// These are deliberately SOURCE tests over a handful of DANGEROUS SEMANTIC
// STRINGS, not page snapshots. A snapshot breaks on every copy edit and teaches
// people to re-bless it; these fail only when a specific untrue claim comes
// back. Each one names the claim it forbids and why it was untrue.

const REPO = path.resolve(__dirname, "../../..");
const read = (p: string) => readFileSync(path.join(REPO, p), "utf8");

const DATA_PAGE = read("app/(app)/settings/data/page.tsx");
const DATA_ACTIONS = read("app/(app)/settings/data/actions.ts");
const PRIVACY = read("app/privacy/page.tsx");
const TERMS = read("app/terms/page.tsx");

describe("#7 — data residency claims cannot contradict the Privacy Policy", () => {
  // The Privacy Policy states the database is Supabase on AWS US-East-1
  // (Northern Virginia). The settings page simultaneously said "Hone stores
  // this data in Canada" and "Data hosted in Canada". Both cannot be true.
  it("the Privacy Policy still names the real hosting region", () => {
    expect(PRIVACY).toMatch(/US-East-1/);
    expect(PRIVACY).toMatch(/United States/);
  });

  it("no active product surface claims data is hosted or stored in Canada", () => {
    for (const [name, src] of [
      ["settings/data/page.tsx", DATA_PAGE],
      ["settings/data/actions.ts", DATA_ACTIONS],
    ] as const) {
      expect(src, `${name} must not claim Canadian hosting`).not.toMatch(
        /hosted in Canada|stored in Canada|stores this data in Canada/i,
      );
    }
  });

  it("the data page points at the Privacy Policy for hosting instead of naming one country", () => {
    expect(DATA_PAGE).toMatch(/may process this data outside\s+Canada/);
    expect(DATA_PAGE).toMatch(/\/privacy/);
  });
});

describe("#6 — retention promises match current capability", () => {
  // Neither an automatic 30-day hard purge nor a 90-day backup purge is
  // implemented: there is no retention job anywhere in the tree, and
  // vercel.json registers no purge cron.
  it("the Privacy Policy does not promise a timed hard-delete or backup purge", () => {
    expect(PRIVACY).not.toMatch(/then hard-deleted from active systems/i);
    expect(PRIVACY).not.toMatch(/[Bb]ackups are purged within/i);
  });

  it("the Terms do not promise a timed backup purge either", () => {
    expect(TERMS).not.toMatch(/[Bb]ackups containing Your Data are purged within/i);
    expect(TERMS).not.toMatch(/we will delete Client Data within 30\s*\n?\s*days/i);
  });

  it("both documents say plainly that no automatic timed purge runs today", () => {
    // JSX wraps prose across lines, so match on whitespace rather than a
    // single-line phrase — otherwise a reflow silently disarms this guard.
    const noTimedPurge = /do not currently\s+operate an automatic timed purge/i;
    expect(PRIVACY).toMatch(noTimedPurge);
    expect(TERMS).toMatch(noTimedPurge);
  });

  it("archiving is distinguished from permanent erasure", () => {
    expect(PRIVACY).toMatch(/[Aa]rchiv/);
    expect(PRIVACY).toMatch(/not the same as permanent erasure/i);
  });

  it("legal / professional retention obligations are acknowledged", () => {
    expect(PRIVACY).toMatch(/record-retention/i);
  });

  it("neither document claims a documented deletion PROCESS that does not exist", () => {
    // There is no operator deletion runbook in docs/runbooks/ — they are all
    // migration rollouts — so "actioned through our deletion process" was
    // itself an overclaim, just a smaller one than the 30/90-day promise.
    for (const [name, src] of [
      ["privacy", PRIVACY],
      ["terms", TERMS],
    ] as const) {
      expect(src, `${name} must not cite a deletion process`).not.toMatch(
        /our deletion process/i,
      );
    }
  });

  it("both use the conservative review-and-respond wording instead", () => {
    // JSX reflows prose freely, so every gap here must tolerate a line break —
    // a guard that a re-wrap can disarm is not a guard.
    const reviewAndRespond =
      /review\s+permanent-deletion\s+requests[\s\S]{0,90}respond\s+based\s+on\s+what\s+can\s+be\s+deleted/i;
    expect(PRIVACY).toMatch(reviewAndRespond);
    expect(TERMS).toMatch(reviewAndRespond);
  });

  it("no replacement deadline was invented", () => {
    // The point of #6 was not "pick a different number".
    expect(PRIVACY).not.toMatch(/within \d+ days of (deletion|termination|request)/i);
  });
});

describe("#4b — the manifest does not overclaim completeness", () => {
  const ACTIONS = DATA_ACTIONS;

  it("nothing says the manifest alone confirms the export is complete", () => {
    for (const [name, src] of [
      ["data page", DATA_PAGE],
      ["ZIP README", ACTIONS],
    ] as const) {
      expect(src, `${name} must not claim manifest proves completeness`).not.toMatch(
        /confirm the export is complete/i,
      );
    }
  });

  it("the manifest separates rows-exported from source-side checks", () => {
    expect(ACTIONS).toMatch(/files: manifestCounts/);
    expect(ACTIONS).toMatch(/source_count_checks/);
    // The old key name merged the two ideas into one word.
    expect(ACTIONS).not.toMatch(/completeness_checks:/);
  });

  it("a failed count query reads as 'unavailable', never as verified", () => {
    expect(ACTIONS).toMatch(/"unavailable"/);
    expect(ACTIONS).toMatch(/unavailable_reason/);
    // A boolean `verified` flag could be read as "false = mismatch"; the
    // three-way status cannot be misread that way.
    expect(ACTIONS).not.toMatch(/verified: c\.expected !== null/);
  });

  it("point-in-time inconsistency is stated, not implied", () => {
    expect(ACTIONS).toMatch(/NOT\s*\n?\s*point-in-time consistent|not point-in-time/i);
    expect(ACTIONS).toMatch(/completeness_contract/);
    expect(DATA_PAGE).toMatch(/not point-in-time consistent/i);
  });
});

describe("#8 — the Terms do not describe automated Hone subscription billing as live", () => {
  // Census at this baseline found ZERO Hone-to-studio subscription machinery:
  // no subscriptions.create, no stripe_subscription / subscription_id, no
  // entitlements, no dunning, no customer.subscription or
  // invoice.payment_failed handling. The only `checkout.sessions` reference is
  // a guard script that FORBIDS Stripe Checkout.
  it("no live subscription lifecycle is claimed", () => {
    expect(TERMS).not.toMatch(/Subscriptions are billed in advance/i);
    expect(TERMS).not.toMatch(
      /If your payment fails, we may suspend your account/i,
    );
  });

  it("the current commercial posture is stated instead", () => {
    expect(TERMS).toMatch(
      /no automated Hone subscription billing system at this time/i,
    );
    expect(TERMS).toMatch(/agreed directly with you as a\s*\n?\s*participating studio/i);
  });

  it("studio-to-client Stripe payments are explicitly NOT changed", () => {
    // Section 8 governs what the studio pays Hone. The separate product — what
    // the studio charges its own clients — must not be swept up by this edit.
    expect(TERMS).toMatch(/separate from the payments your studio takes from its own clients/i);
  });

  // PROPOSED (HON-70, pending Sam; reviewed with the payments-gate commit).
  //
  // Terms section 8 says there is no automated Hone subscription billing system
  // "at this time". That stays TRUE while the HON-70 machinery is flag-OFF and
  // its webhook route fails closed. The census therefore permits subscription
  // machinery in EXACTLY two places and keeps catching it anywhere else. It does
  // NOT rewrite the Terms: restating section 8 before activation is Sam's.
  const CENSUS = String.raw`subscriptions\.create|stripe_subscription|customer\.subscription|invoice\.payment_failed`;
  const FLAG_OFF_MACHINERY = ["lib/subscriptions/", "app/api/billing/webhook/"];
  const censusHits = (grepOutput: string): string[] =>
    grepOutput
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean)
      .filter((f) => !FLAG_OFF_MACHINERY.some((prefix) => f.startsWith(prefix)));

  it("the subscription census assumption is still true", async () => {
    // If someone later builds real subscription billing OUTSIDE the two flag-off
    // locations, this test should fail so the Terms get restored rather than
    // left understating the product.
    const { execSync } = await import("node:child_process");
    const raw = execSync(`grep -rlE "${CENSUS}" app lib || true`, { cwd: REPO, encoding: "utf8" });
    expect(censusHits(raw), "subscription machinery appeared outside the flag-off HON-70 locations; revisit Terms section 8").toEqual([]);
  });

  it("activation tripwire: only the reviewed files outside lib/subscriptions/ import it (Insurance C-1b)", async () => {
    // The old census failed the moment anyone wired billing into the app. The
    // prefix exemption removed that, so pin the importer set instead. Adding an
    // importer is a deliberate, reviewed edit of THIS list.
    const REVIEWED_IMPORTERS = [
      "app/(app)/calendar/actions.ts",
      "app/(app)/layout.tsx",
      "app/(app)/settings/subscription/actions.ts",
      "app/(app)/settings/subscription/invoice-history.tsx",
      "app/(app)/settings/subscription/page.tsx",
      "app/(app)/settings/subscription/subscription-controls.tsx",
      // HON-88 owner seat usage and invitation feedback, with no payment writes.
      "app/(app)/settings/team/InviteForm.tsx",
      "app/(app)/settings/team/actions.ts",
      "app/(app)/settings/team/page.tsx",
      "app/(auth)/login/layout.tsx",
      "app/(auth)/no-access/checkout-action.ts",
      "app/(auth)/no-access/page.tsx",
      "app/(desk)/desk/booking-actions.ts",
      // Marketing reads the flag to select the signup entry point.
      "app/_components/marketing/SiteHeader.tsx",
      "app/api/billing/webhook/route.ts",
      "app/api/cron/subscription-changes/route.ts",
      "app/api/cron/subscription-emails/route.ts",
      "app/page.tsx",
      // HON-70 UI head (PROPOSED, flag-gated): the plan links and the account step.
      "app/pricing/page.tsx",
      // Sam (6 Dec): a signed-in owner who picked a plan chooses: open their studio or change its plan (read-only status).
      "app/signup/ExistingStudioChoice.tsx",
      "app/signup/SignupForm.tsx",
      "app/signup/actions.ts",
      "app/signup/existing-actions.ts",
      "app/signup/page.tsx",
      // Sam (6 Dec, #1878): the Welcome to Hone email names the studio's plan (labels and allowance only, no payment writes).
      "lib/email/send-studio-welcome.ts",
      // The operator's resend and the admin create action send the same email (the plan type only).
      "lib/email/send-welcome.ts",
      "lib/email/templates/studio-welcome.ts",
      // The neutral staff text for the billing lock (the database refuses only NEW bookings and sessions).
      // HON-84 one-email contract: the signup alert reads the paid wording for a paid studio (read-only, no payment writes).
      "lib/platform-alerts/signup-alert-server.ts",
      "lib/sessions/session-command-errors.ts",
      "lib/settings/nav-registry.ts",
    ];
    const { execSync } = await import("node:child_process");
    const raw = execSync(
      `grep -rlE "(from|import\\()\\s*[\\"'](@/lib/subscriptions|(\\.\\./)+subscriptions|(\\.\\./)+lib/subscriptions)" app lib components middleware.ts || true`,
      { cwd: REPO, encoding: "utf8" },
    );
    const importers = raw.split("\n").map((l) => l.trim()).filter(Boolean)
      .filter((f) => !f.startsWith("lib/subscriptions/")).sort();
    expect(importers).toEqual(REVIEWED_IMPORTERS);
  });

  it("anti-vacuity: the importer grep really finds the one known importer", async () => {
    const src = readFileSync(path.join(REPO, "app/api/billing/webhook/route.ts"), "utf8");
    expect(src).toMatch(/from\s+["']@\/lib\/subscriptions\//);
  });

  it("anti-vacuity: the census still sees the permitted machinery, and still flags the same shape anywhere else", async () => {
    const { execSync } = await import("node:child_process");
    const raw = execSync(`grep -rlE "${CENSUS}" app lib || true`, { cwd: REPO, encoding: "utf8" });
    // The exemption is doing real work: the permitted locations DO match the grep.
    expect(raw).toMatch(/^lib\/subscriptions\//m);
    // And a hit anywhere else is kept, including a look-alike path prefix.
    expect(censusHits("app/foo/bar.ts\nlib/billing/x.ts\nlib/subscriptions-extra/y.ts\napp/api/billing/other/route.ts")).toEqual([
      "app/foo/bar.ts",
      "lib/billing/x.ts",
      "lib/subscriptions-extra/y.ts",
      "app/api/billing/other/route.ts",
    ]);
    expect(censusHits("lib/subscriptions/webhook.ts\napp/api/billing/webhook/route.ts")).toEqual([]);
  });

  it("the permitted machinery is dormant: the flag defaults OFF and the webhook route 404s with it off", async () => {
    const { isSelfServeCheckoutEnabled } = await import("@/lib/subscriptions/plans");
    expect(isSelfServeCheckoutEnabled({})).toBe(false);
    expect(isSelfServeCheckoutEnabled({ HONE_SELF_SERVE_CHECKOUT_ENABLED: "TRUE" })).toBe(false);
    const { POST } = await import("@/app/api/billing/webhook/route");
    const saved = process.env.HONE_SELF_SERVE_CHECKOUT_ENABLED;
    delete process.env.HONE_SELF_SERVE_CHECKOUT_ENABLED;
    try {
      expect((await POST(new Request("http://localhost/api/billing/webhook", {method:"POST"}))).status).toBe(404);
    } finally {
      if (saved !== undefined) process.env.HONE_SELF_SERVE_CHECKOUT_ENABLED = saved;
    }
  });

  it("the Terms are NOT edited by this change: section 8 still says there is no automated subscription billing", () => {
    expect(TERMS).toMatch(/no automated Hone subscription billing system at this time/i);
  });
});

describe("#4 — the export is not sold as a database backup", () => {
  it("the data page never calls the ZIP a backup", () => {
    expect(DATA_PAGE).not.toMatch(/use this as a backup/i);
    expect(DATA_PAGE).not.toMatch(/keep it\s*\n?\s*as a backup/i);
  });

  it("the data page says what it actually is", () => {
    // TRUTH-01A. "a portable copy of your supported studio records" was
    // technically hedged and practically read as "your records". The page now
    // says NAMED SUBSET in as many words, and lists what is missing.
    expect(DATA_PAGE).toMatch(/copy of the\s*\n?\s*studio records listed below/i);
    expect(DATA_PAGE).toMatch(/NAMED SUBSET, not everything Hone holds/);
    expect(DATA_PAGE).toMatch(/not a transactional database backup/i);
  });

  it("the ZIP README says the same thing", () => {
    expect(DATA_ACTIONS).toMatch(/not a transactional database backup/i);
    expect(DATA_ACTIONS).not.toMatch(
      /This export contains all client records, sessions, entries/,
    );
  });

  it("the Included list names the sources that were added later", () => {
    // Record-keeping and clinical notes are exported but were missing from the
    // list, so the page under-described what the ZIP actually contains.
    // TRUTH-01A. The list is GENERATED from the export resource registry, so
    // the page renders one bullet per exported file and can no longer
    // under-describe the ZIP by omission. The pins move to the descriptions
    // that generate it.
    expect(DATA_PAGE).toMatch(/included\.map\(/);
    expect(exportSpec("client_clinical_notes").description).toMatch(
      /consultation notes/i,
    );
    expect(exportSpec("record_keeping_sterile_items").description).toMatch(
      /Sterile-supply inspection log/i,
    );
    expect(exportSpec("record_keeping_exposure_incidents").description).toMatch(
      /Exposure-incident log/i,
    );
    expect(DATA_PAGE).toMatch(/manifest\.json/);
  });
});

describe("export privilege posture is unchanged (E7, E8)", () => {
  it("E7 — the owner-only gate is still enforced", () => {
    expect(DATA_ACTIONS).toMatch(/practitioner\.role !== "owner"/);
    expect(DATA_ACTIONS).toMatch(/You do not have permission to export data\./);
  });

  it("E8 — the export never widens to a service-role / admin client", () => {
    for (const forbidden of [
      "createAdminClient",
      "admin-server",
      "service_role",
      "SUPABASE_SERVICE_ROLE_KEY",
    ]) {
      expect(
        DATA_ACTIONS,
        `export must not reach for ${forbidden}; exposure incidents are owner-only via RLS`,
      ).not.toContain(forbidden);
    }
    // Positive control: it really does use the RLS-scoped authenticated client.
    expect(DATA_ACTIONS).toMatch(/from "@\/lib\/supabase\/server"/);
  });

  it("pagination did not smuggle in a second client", () => {
    // Assert on IMPORTS, not on any occurrence of the word. A first version of
    // this test used `.not.toContain("supabase")` and failed on a COMMENT
    // citing supabase/config.toml — a guard a comment can satisfy is a guard
    // that proves nothing about the code.
    const PAGINATE = read("lib/export/paginate.ts");
    const imports = PAGINATE.match(/^\s*import .*$/gm) ?? [];
    expect(imports, "the helper must stay dependency-free").toEqual([]);
    expect(PAGINATE).not.toMatch(/createClient|createAdminClient/);
  });
});

describe("#9 — reminder scheduler: proven runtime and unproven ownership stay separate claims", () => {
  const CRON_DOC = read("docs/08_EMAIL_SMS_AND_CRON.md");
  const CURRENT_STATE = read("docs/production/current-state.md");

  // PR OPS-01 closed the RUNTIME half of this finding with dated production
  // evidence (three observed 200s at ~15-minute spacing). The HUMAN half —
  // who owns the third-party scheduler account — is not closable by any probe
  // and must never be folded into the same claim.
  it("the two claims are stated separately, not merged", () => {
    expect(CRON_DOC).toMatch(/PROVEN RUNTIME FACTS/);
    expect(CRON_DOC).toMatch(/OPERATOR \/ HUMAN FACTS STILL TO VERIFY/);
  });

  it("the runtime evidence is dated and attributed to a production SHA", () => {
    expect(CRON_DOC).toMatch(/2026-08-12/);
    expect(CRON_DOC).toMatch(/773dbc7008b5/);
    for (const stamp of ["23:00:19Z", "23:15:10Z", "23:30:14Z"]) {
      expect(CRON_DOC).toContain(stamp);
    }
  });

  it("the objective verification checklist still covers every operator fact", () => {
    for (const item of [
      /owner named|primary account owner/i,
      /Backup owner/i,
      /single enabled job|exactly one enabled reminder job/i,
      /CRON_SECRET/,
      /Alert owner|alerting ownership named/i,
      /Reminder scheduler.{0,40}Healthy/i,
    ]) {
      expect(CRON_DOC).toMatch(item);
    }
  });

  it("no ownership fact is recorded as verified", () => {
    const register =
      CRON_DOC.match(
        /#### Scheduler ownership register[\s\S]*?Never record a credential/,
      )?.[0] ?? "";
    expect(register).not.toBe("");
    expect(register).toMatch(/☐ unverified/);
    expect(register).not.toMatch(/☑|\[x\]/i);
  });

  it("current-state does not overclaim: runtime proven, ownership unattested", () => {
    expect(CURRENT_STATE).toMatch(/production operation PROVEN 2026-08-12/i);
    expect(CURRENT_STATE).toMatch(/ownership (still )?unverified|ownership unattested/i);
    // the old blanket "verified in production" claim must not reappear
    expect(CURRENT_STATE).not.toMatch(/reminder delivery is verified in production/i);
  });
});
