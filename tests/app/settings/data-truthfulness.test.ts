import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { execSync } from "node:child_process";
import path from "node:path";
import { exportSpec } from "@/lib/export/resource-registry";
const REPO = path.resolve(__dirname, "../../..");
const read = (p: string) => readFileSync(path.join(REPO, p), "utf8");
const DATA_PAGE = read("app/(app)/settings/data/page.tsx");
const DATA_ACTIONS = read("app/(app)/settings/data/actions.ts");
const PRIVACY = read("app/privacy/page.tsx");
const TERMS = read("app/terms/page.tsx");
describe("#7 — data residency claims cannot contradict the Privacy Policy", () => {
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
  it("the Privacy Policy does not promise a timed hard-delete or backup purge", () => {
    expect(PRIVACY).not.toMatch(/then hard-deleted from active systems/i);
    expect(PRIVACY).not.toMatch(/[Bb]ackups are purged within/i);
  });
  it("the Terms do not promise a timed backup purge either", () => {
    expect(TERMS).not.toMatch(/[Bb]ackups containing Your Data are purged within/i);
    expect(TERMS).not.toMatch(/we will delete Client Data within 30\s*\n?\s*days/i);
  });
  it("both documents say plainly that no automatic timed purge runs today", () => {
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
    const reviewAndRespond =
      /review\s+permanent-deletion\s+requests[\s\S]{0,90}respond\s+based\s+on\s+what\s+can\s+be\s+deleted/i;
    expect(PRIVACY).toMatch(reviewAndRespond);
    expect(TERMS).toMatch(reviewAndRespond);
  });
  it("no replacement deadline was invented", () => {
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
    expect(ACTIONS).not.toMatch(/completeness_checks:/);
  });
  it("a failed count query reads as 'unavailable', never as verified", () => {
    expect(ACTIONS).toMatch(/"unavailable"/);
    expect(ACTIONS).toMatch(/unavailable_reason/);
    expect(ACTIONS).not.toMatch(/verified: c\.expected !== null/);
  });
  it("point-in-time inconsistency is stated, not implied", () => {
    expect(ACTIONS).toMatch(/NOT\s*\n?\s*point-in-time consistent|not point-in-time/i);
    expect(ACTIONS).toMatch(/completeness_contract/);
    expect(DATA_PAGE).toMatch(/not point-in-time consistent/i);
  });
});
// One census for both the census test and the live-billing text guard, so the two cannot disagree.
const SUBSCRIPTION_CENSUS = String.raw`subscriptions\.create|stripe_subscription|customer\.subscription|invoice\.payment_failed`;
const subscriptionCensusHits = (): string[] =>
  execSync(`grep -rlE "${SUBSCRIPTION_CENSUS}" app lib || true`, { cwd: REPO, encoding: "utf8" })
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
// Present-tense wording that would describe online subscription billing as live.
const LIVE_BILLING_CLAIMS: RegExp[] = [
  /Subscriptions\s+are\s+billed\s+in\s+advance/i,
  /\bis\s+billed\s+monthly\b/i,
  /\brenews\s+automatically\b/i,
  /If\s+you\s+subscribe\s+to\s+a\s+plan\s+online/i,
  /subscription\s+settings/i,
  /\byou\s+can\s+cancel\b/i,
  /\bcan\s+cancel\s+the\s+subscription\b/i,
  /\bcancel\s+(it\s+|the\s+subscription\s+)?online\b/i,
  /Stripe,?\s+for\s+(Hone\s+)?subscription\s+billing/i,
  /Stripe,?\s+(handles|processes|is\s+used\s+for)[^.]{0,30}(subscription|Hone&rsquo;s\s+own)\s+billing/i,
];
describe("#8 — the Terms do not describe automated Hone subscription billing as live", () => {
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
    expect(TERMS).toMatch(/Online plans and self-service checkout are not yet\s+available/);
  });
  it("studio-to-client Stripe payments are explicitly NOT changed", () => {
    expect(TERMS).toMatch(/separate from the payments your studio takes from its own clients/i);
  });
  it("the subscription census assumption is still true", () => {
    expect(subscriptionCensusHits(), "subscription machinery appeared; revisit Terms section 8").toEqual([]);
  });
  it("while the census finds no subscription code, neither page describes online billing as live (HON-216)", () => {
    expect(subscriptionCensusHits(), "subscription machinery appeared; revisit Terms section 8 and Privacy").toEqual([]);
    for (const [name, src] of [
      ["terms", TERMS],
      ["privacy", PRIVACY],
    ] as const) {
      for (const claim of LIVE_BILLING_CLAIMS) {
        expect(src, `${name} describes online billing as live: ${claim}`).not.toMatch(claim);
      }
    }
  });
});
describe("#4 — the export is not sold as a database backup", () => {
  it("the data page never calls the ZIP a backup", () => {
    expect(DATA_PAGE).not.toMatch(/use this as a backup/i);
    expect(DATA_PAGE).not.toMatch(/keep it\s*\n?\s*as a backup/i);
  });
  it("the data page says what it actually is", () => {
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
    expect(DATA_ACTIONS).toMatch(/from "@\/lib\/supabase\/server"/);
  });
  it("pagination did not smuggle in a second client", () => {
    const PAGINATE = read("lib/export/paginate.ts");
    const imports = PAGINATE.match(/^\s*import .*$/gm) ?? [];
    expect(imports, "the helper must stay dependency-free").toEqual([]);
    expect(PAGINATE).not.toMatch(/createClient|createAdminClient/);
  });
});
describe("#9 — reminder scheduler: proven runtime and unproven ownership stay separate claims", () => {
  const CRON_DOC = read("docs/08_EMAIL_SMS_AND_CRON.md");
  const CURRENT_STATE = read("docs/production/current-state.md");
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
    expect(CURRENT_STATE).not.toMatch(/reminder delivery is verified in production/i);
  });
});
