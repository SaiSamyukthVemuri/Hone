import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

const root = path.resolve(__dirname, "../../../");
const read = (rel: string) => readFileSync(path.join(root, rel), "utf8");
const codeOnly = (src: string) =>
  src
    .split("\n")
    .filter((l) => !/^\s*\/\//.test(l))
    .join("\n");

const BUTTON = read("app/(app)/calendar/PostcareSendButton.tsx");
const TIMELINE = read("components/client-appointment-timeline.tsx");
const QUERIES = read("lib/supabase/queries.ts");
const ACTIONS = read("app/(app)/calendar/actions.ts");

describe("appointment detail postcare status", () => {
  it("shows a clear 'Postcare sent' status when a send timestamp exists", () => {
    expect(BUTTON).toMatch(/Postcare sent/);
    expect(BUTTON).toMatch(/alreadySentAt \?/);
    expect(BUTTON).toMatch(/new Date\(alreadySentAt\)\.toLocaleString/);
  });

  it("shows an explicit unsent state when there is no send timestamp", () => {
    expect(BUTTON).toMatch(/Not sent yet/);
  });

  it("surfaces the attempt count only when more than one attempt", () => {
    expect(BUTTON).toMatch(/sendAttempts > 1 \? ` · \$\{sendAttempts\} attempts`/);
  });

  it("does NOT overclaim delivery (no 'delivered' / 'received' language)", () => {
    const visible = codeOnly(BUTTON);
    expect(visible).not.toMatch(/\bdelivered\b/i);
    expect(visible).not.toMatch(/\breceived\b/i);
  });
});

describe("per-client postcare history on the appointment timeline", () => {
  it("the timeline query selects the existing postcare columns (read-only)", () => {
    expect(QUERIES).toMatch(/postcare_email_sent_at, postcare_email_send_attempts/);
    expect(QUERIES).toMatch(/postcare_email_sent_at: a\.postcare_email_sent_at/);
    expect(QUERIES).toMatch(/postcare_email_send_attempts: a\.postcare_email_send_attempts \?\? 0/);
  });

  it("the timeline row shows 'Postcare sent' with the recorded date when present", () => {
    expect(TIMELINE).toMatch(/row\.postcare_email_sent_at &&/);
    expect(TIMELINE).toMatch(/Postcare sent/);
    expect(TIMELINE).toMatch(/iso=\{row\.postcare_email_sent_at\}/);
  });

  it("timeline postcare copy does not overclaim delivery", () => {
    const block = TIMELINE.slice(
      TIMELINE.indexOf("row.postcare_email_sent_at &&"),
      TIMELINE.indexOf("row.postcare_email_sent_at &&") + 500,
    );
    expect(block).not.toMatch(/delivered|received/i);
  });
});

describe("scope guard: read-only, action + schema untouched", () => {
  it("the postcare send action file is not modified by this PR (no new send path)", () => {
    expect(TIMELINE).not.toMatch(/sendPostcareEmailAction/);
    expect(QUERIES).not.toMatch(/sendPostcareEmailAction/);
    const confirm = BUTTON.match(/function confirm\(\)\s*\{[\s\S]*?\n {2}\}/)?.[0] ?? "";
    expect(confirm).not.toBe("");
    expect(confirm).toMatch(/send: sendPostcareEmailAction/);
    expect((BUTTON.match(/sendPostcareEmailAction/g) ?? []).length).toBe(2);
    expect(ACTIONS).toMatch(/sendPostcareEmailAction/);
  });

  it("introduces no migration / schema / RLS change", () => {
    for (const src of [BUTTON, TIMELINE, QUERIES]) {
      expect(src).not.toMatch(/alter table|create policy|create table /i);
    }
  });
});
