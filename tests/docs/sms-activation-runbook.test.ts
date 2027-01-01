import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
// @ts-expect-error -- a plain .mjs operator script with no type declarations
import { FIRST_STEP, releaseMigrations } from "../../scripts/rehearse-texting-continuity.mjs";
const ROOT = path.resolve(__dirname, "../..");
const RUNBOOK = readFileSync(path.join(ROOT, "docs/runbooks/sms-p0-activation.md"), "utf8");
function section(heading: RegExp): string {
  const start = RUNBOOK.search(heading);
  expect(start, `missing section ${heading}`).toBeGreaterThan(-1);
  const rest = RUNBOOK.slice(start + 1);
  const next = rest.search(/\n## /);
  return next === -1 ? RUNBOOK.slice(start) : RUNBOOK.slice(start, start + 1 + next);
}
const ORDER = () => section(/^## 0\. Order/m);
const APPLY = () => section(/^## 1b\. Apply and verify `0208`/m);
describe("§0 names every SMS migration with its gate", () => {
  it("every SMS migration in the repository appears in the order table", () => {
    const smsMigrations = readdirSync(path.join(ROOT, "supabase/migrations"))
      .filter((name) => /sms/i.test(name) && /^\d{4}_/.test(name))
      .map((name) => name.slice(0, 4))
      .filter((version) => Number(version) >= 206);
    expect(smsMigrations).toEqual(expect.arrayContaining(["0206", "0207", "0208"]));
    for (const version of smsMigrations) {
      expect(ORDER(), `§0 does not name ${version}`).toContain(`\`${version}\``);
    }
  });
});
describe("the order of the texting release is one order, with the shortest pause", () => {
  const numbers = (text: string) => [...text.matchAll(/`(\d{4})`/g)].map((m) => m[1]!);
  const first = numbers(/^1\. \*\*First step, with the workers running, apply 11 files:\*\* (.+?)\. How/m.exec(RUNBOOK)?.[1] ?? "");
  const running = numbers(/^3\. \*\*Second step, with the workers running, apply 20 files:\*\* (.+?)\. Use/m.exec(RUNBOOK)?.[1] ?? "");
  const paused = numbers(/^5\. \*\*With the workers paused, apply 4 files:\*\* (.+?)\. `0737`/m.exec(RUNBOOK)?.[1] ?? "");
  const order = [...first, ...running, ...paused];
  it("names exactly the rows from 0409 on, none twice, with only 0507 and what needs it in the pause, and each file exists", () => {
    const rows = [...ORDER().matchAll(/^\| \d+[a-z]? \| .*? \| \*\*(.+?)\*\* \|/gm)].flatMap((m) => [...m[1].matchAll(/`(\d{4})`/g)].map((n) => n[1]));
    const after = RUNBOOK.split("\n").find((l) => l.startsWith("**A small release after it (row")) ?? "";
    const later = numbers(/Apply (.+?), then merge/.exec(after)?.[1] ?? "");
    expect([first, running.length, paused]).toEqual([FIRST_STEP, 20, ["0507", "0737", "0738", "0740"]]);
    for (const list of [first, running, later]) expect(list).toEqual([...list].sort());
    expect([...order, ...later].sort()).toEqual([...new Set(rows)].filter((version) => version >= "0409").sort());
    const files = readdirSync(path.join(ROOT, "supabase/migrations")).map((name) => name.slice(0, 4));
    for (const version of [...order, ...later]) expect(files).toContain(version);
  });
  it("is the order the rehearsal applies and, while the release is pending, the order of its receipt", () => {
    const files = readdirSync(path.join(ROOT, "supabase/migrations"));
    const others = files.filter((name) => !order.includes(name.slice(0, 4)));
    expect(releaseMigrations(others, files).map((name: string) => name.slice(0, 4))).toEqual(order);
    const pending = path.join(ROOT, "docs/production/pending-releases");
    const receipts = readdirSync(pending).filter((name) => name.endsWith(".json"))
      .map((name) => JSON.parse(readFileSync(path.join(pending, name), "utf8")).migrations?.map((file: string) => path.basename(file).slice(0, 4)) ?? []);
    for (const versions of receipts.filter((list: string[]) => list.includes("0409"))) expect(versions).toEqual(first);
    for (const versions of receipts.filter((list: string[]) => list.includes("0507"))) expect(versions).toEqual([...running, ...paused]);
  });
  it("applies the eleven files §1d names, and repeats the STOP copy between the two steps", () => {
    const package1d = numbers(/^(`0409`.+?), in that order, as one approved package\.$/m.exec(section(/^## 1d\. /m))?.[1] ?? "");
    expect(package1d).toEqual(first);
    expect(RUNBOOK).toMatch(/^2\. \*\*Right before the second step, repeat the STOP copy\*\* of §1d/m);
    expect(section(/^## 1d\. /m)).toContain("**Required before the next texting release: repeat the STOP copy.**");
  });
  it("says that the pause stops every studio's reminder emails for good and that a failed reminder is not tried again", () => {
    expect(RUNBOOK).toMatch(/reminder \*\*emails\*\* of every studio, also of studios that never text/);
    expect(RUNBOOK).toContain("Nothing catches up on the emails");
    expect(RUNBOOK).toContain("**A reminder that already failed is not tried again.**");
    expect(RUNBOOK).toContain("--privacy-check");
  });
});
describe("§1b applies and verifies 0208 before the merge", () => {
  it("is ordered before the SMS-01 merge and deploy", () => {
    expect(APPLY()).toMatch(/BEFORE the SMS-01 merge and deploy/);
  });
});
describe("the header states what is done", () => {
  it("no longer claims nothing has been done", () => {
    expect(RUNBOOK).not.toMatch(/NOTHING BELOW HAS BEEN DONE/);
    expect(RUNBOOK).toMatch(/\*\*Done:\*\*/);
    expect(RUNBOOK).toMatch(/\*\*Pending:\*\*/);
  });
});
describe("the launch gate lists Hone's shared number before the first studio is provisioned", () => {
  const GATE = () => section(/^## 2a\. LAUNCH GATE/m);
  it("is a section between the configuration check and the first live test", () => {
    const at = RUNBOOK.search(/^## 2a\. LAUNCH GATE/m);
    expect(at).toBeGreaterThan(RUNBOOK.search(/^## 2\. Configuration check/m));
    expect(at).toBeLessThan(RUNBOOK.search(/^## 3\. Controlled live test/m));
  });
  it("registers the number AND the Messaging Service, exact E.164, with the script, before any provisioning", () => {
    expect(GATE()).toMatch(/before the first studio is provisioned/i);
    expect(GATE()).toContain("node scripts/sms-platform-number.mjs --actor <your handle> --phone <the shared number, E.164> --service <its Messaging Service id>");
    expect(GATE()).toMatch(/E\.164 exactly/);
  });
  it("reads both back read-only and compares them exactly; a miss stops the launch", () => {
    expect(GATE()).toContain("select phone_e164, messaging_service_sid, actor, created_at from public.sms_platform_numbers order by id;");
    expect(GATE()).toContain("db query --linked");
    expect(GATE()).toMatch(/do not provision any studio/i);
  });
  it("the 0427 order row points to the gate", () => {
    expect(ORDER().split("\n").find((l) => l.includes("`0427`")) ?? "").toContain("§2a");
  });
});

describe("§2b states the shared-number STOP carry truthfully (HON-93, 0427/0458)", () => {
  const flat = RUNBOOK.replace(/\s+/g, " ");
  it("a STOP on the shared number carries to a studio's own number when it is approved; it does not claim the reverse is untouched", () => {
    expect(flat).not.toContain("never touches the shared number, or the reverse");
    expect(flat).toContain("A STOP to a studio's own number never touches the shared number.");
    expect(flat).toContain("a STOP still standing on the shared number is copied onto a studio's own number when that number is approved");
    expect(flat).toContain("a START to the new number lifts it for that number only");
  });
});

describe("rolling back past this release after 0428: the precondition is the operator pause, which the owner cannot undo", () => {
  const PENDING = path.join(ROOT, "docs/production/pending-releases");
  const RECEIPTS = readdirSync(PENDING).filter((name) => name.endsWith(".json"))
    .map((name) => readFileSync(path.join(PENDING, name), "utf8"))
    .filter((text) => text.includes("0476_waitlist_texts_agreement_sender.sql"));
  const row = () => ORDER().split("\n").find((l) => l.includes("**`0428`**")) ?? "";
  const rollback = () => RUNBOOK.split("\n").find((l) => l.startsWith("- **Below this release after `0428` is applied")) ?? "";
  it("requires the sender read before the waitlist release and protects recorded choices on rollback", () => {
    for (const text of RECEIPTS) {
      const receipt = JSON.parse(text);
      expect(receipt.deploy_before_apply).toBe("requires_apply_first");
      expect(receipt.migrations.map((name: string) => path.basename(name).slice(0, 4))).toEqual(expect.arrayContaining(["0476"]));
      expect(receipt.deploy_before_apply_reason).toMatch(/eleven files of #2776 \(.*0428.*\) are applied and merged first/);
    }
    expect(row()).toMatch(/after `0427`.*verify `0428`.*verify `0476`.*before merging/i);
    expect(row()).not.toContain("Deploy first");
    expect(rollback()).toContain("0476");
    expect(rollback()).toContain("export");
  });
  it("the 0428 order row, the rollback note and the receipt of the application that reads those choices name set_studio_sms_pause", () => {
    for (const text of [row(), rollback(), ...RECEIPTS]) expect(text).toContain("set_studio_sms_pause");
  });
  it("none of them leans on the owner's waitlist switch", () => {
    for (const text of [row(), rollback(), ...RECEIPTS]) {
      expect(text).not.toMatch(/waitlist text switch off|pauses? waitlist texts/i);
      expect(text).toMatch(/owner can turn it back on/);
    }
  });
  it("both runbook lines say rolling 0428 itself back is refused until those studios are paused", () => {
    for (const text of [row(), rollback()]) expect(text).toContain("refused (55000)");
  });
});

describe("a STOP Hone could not record has a retry and a manual step", () => {
  it("names the inbound URL's 5xx retry override and the critical alert's by-hand hold", () => {
    expect(RUNBOOK).toContain("#rc=3&rp=ct,5xx");
    expect(RUNBOOK).toMatch(/Critical \(paged\)[\s\S]*record_sms_stop_holds\('<MessageSid>'/);
  });
});

describe("quiet hours cover waitlist invitations, not confirmations or join texts", () => {
  it("says an invitation in quiet hours is email only, never texted later, and names the skip", () => {
    expect(RUNBOOK).toMatch(/A waitlist invitation issued outside the window goes by \*\*email only\*\*/);
    expect(RUNBOOK).toContain("`skipped` / `quiet_hours` and is never sent later");
    expect(RUNBOOK).toMatch(/Booking confirmations and waitlist join acknowledgements stay immediate/);
  });
});
