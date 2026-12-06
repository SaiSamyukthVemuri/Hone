import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(__dirname, "..", "..", "..");
const read = (rel: string) => readFileSync(join(ROOT, rel), "utf8");

const SECTION = "components/appointment/postcare-section.tsx";
const CALENDAR = "app/(app)/calendar/[id]/page.tsx";
const SESSION = "app/(app)/clients/[id]/sessions/[sessionId]/page.tsx";

describe("B8 — PostcareSection gates the send control on completion", () => {
  const src = read(SECTION);
  const code = src
    .split("\n")
    .filter((l) => !/^\s*\/\//.test(l) && !/^\s*\*/.test(l) && !/^\s*\{?\/\*/.test(l))
    .join("\n");

  it("REQUIRES a server-derived appointmentStatus", () => {
    expect(src).toMatch(/appointmentStatus: string \| null;/);
    expect(src, "the prop must not be optional").not.toMatch(/appointmentStatus\?:/);
  });

  it("renders the completed-only explanation instead of the send control", () => {
    expect(src).toMatch(/data-testid="postcare-not-completed"/);
    expect(src).toMatch(/Available after the appointment is completed\./);
  });

  it("the not-completed branch precedes the send control", () => {
    const gate = src.indexOf('data-testid="postcare-not-completed"');
    const button = src.indexOf("<PostcareSendButton");
    expect(gate).toBeGreaterThan(-1);
    expect(button).toBeGreaterThan(-1);
    expect(gate, "the completed-only branch must come before the send button").toBeLessThan(
      button,
    );
  });

  it("only 'completed' reaches the send control — and NULL does not escape", () => {
    expect(src).toMatch(/props\.appointmentStatus !== "completed"/);
    expect(
      code,
      "a `!= null` guard would let an unresolved status reach the send control",
    ).not.toMatch(/appointmentStatus != null/);
    expect(code).not.toMatch(/appointmentStatus !== null/);
    expect(code).not.toMatch(/appointmentStatus \?\? "completed"/);
    expect(code).not.toMatch(/appointmentStatus === "confirmed"/);
    expect(code).not.toMatch(/appointmentStatus !== "cancelled"/);
  });

  it("a NULL status FAILS CLOSED, and is not inferred from anything else", () => {
    const gate = code.match(/aftercareConfigured && props\.appointmentStatus !== "completed"/);
    expect(gate, "the gate must be a bare inequality with no null exemption").not.toBeNull();
    const gateLine = code.split("\n").find((l) => l.includes('appointmentStatus !== "completed"')) ?? "";
    expect(gateLine).not.toMatch(/postcareEmailSentAt|sent_at/);
  });

  it("configuration and no-email states still take precedence", () => {
    const noEmail = src.indexOf('data-testid="postcare-no-client-email"');
    const gate = src.indexOf('data-testid="postcare-not-completed"');
    expect(noEmail).toBeGreaterThan(-1);
    expect(noEmail, "no-email state is reported first").toBeLessThan(gate);
    expect(src).toMatch(/aftercareConfigured && props\.appointmentStatus !== "completed"/);
  });
});

describe("B8 — both mount points pass the authoritative status", () => {
  it.each([
    [CALENDAR, /appointmentStatus=\{typedStatus\}/],
    [SESSION, /appointmentStatus=\{apptContext\?\.status \?\? null\}/],
  ])("%s forwards a server-derived status", (file, pattern) => {
    const src = read(file);
    expect(src).toMatch(/<PostcareSection/);
    expect(src, `${file} must pass appointmentStatus`).toMatch(pattern);
  });

  it("the calendar page no longer claims status is not a gate", () => {
    const src = read(CALENDAR);
    expect(src).not.toMatch(/Status is NOT a gate/);
    expect(src).toMatch(/postcare is\s*\n?\s*completed-only/);
  });
});
