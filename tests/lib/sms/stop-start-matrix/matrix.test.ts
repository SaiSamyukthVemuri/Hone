import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { passesConsentGate } from "@/lib/sms/consent-gate";
import {
  honeSuppressionAllowsSend,
  isPhoneSuppressedPhoneWide,
  selectHoneSuppressionTargets,
  type SuppressionCandidate,
} from "@/lib/sms/suppression";
import { isHelpKeyword, isStopKeyword } from "@/lib/sms/twilio";
import type { SmsType } from "@/lib/types/database";
import { MATRIX, PR1_SEAMS, type MatrixRow } from "./matrix";

// Executes the rows of ./matrix.ts whose seams exist at base 8314841c3, and turns every other row into an `it.todo` naming what it
// waits on. Pure: no database, no provider, synthetic numbers only. The integrity block at the bottom keeps the table and this file
// from drifting: a row marked executable must have a case here, and a case here must belong to an executable row.

const executed = new Set<string>();
/** Registers a case under a matrix row id so the integrity check can see it. */
function row(id: string, title: string, fn: () => void) {
  executed.add(id);
  it(`${id} ${title}`, fn);
}

const ALL_ON = { id: "studio-a", send_confirmation_sms: true, send_24h_sms_reminders: true, send_2h_sms_reminders: true };
const APPOINTMENT_TEXTS: SmsType[] = ["confirmation", "reminder_24h", "reminder_2h"];
const CONSENTED = { phone: "+16475550101", sms_consent_at: "2026-11-01T12:00:00Z", sms_opted_out_at: null };
const STOPPED = { ...CONSENTED, sms_opted_out_at: "2026-12-01T09:00:00Z" };

const cand = (over: Partial<SuppressionCandidate> = {}): SuppressionCandidate => ({
  id: "c1",
  studio_id: "studio-a",
  phone: "+16475550101",
  sms_opted_out_at: null,
  ...over,
});

describe("parse", () => {
  const STOP_FAMILY = ["STOP", "STOPALL", "UNSUBSCRIBE", "CANCEL", "END", "QUIT"];
  const WRAPPERS = [(w: string) => w, (w: string) => w.toLowerCase(), (w: string) => `  ${w}  `, (w: string) => `\t${w}\n`, (w: string) => ` ${w} `, (w: string) => w[0] + w.slice(1).toLowerCase()];

  row("P1", "every STOP family word opts out in any case and with surrounding whitespace", () => {
    for (const word of STOP_FAMILY) for (const wrap of WRAPPERS) expect(isStopKeyword(wrap(word)), JSON.stringify(wrap(word))).toBe(true);
  });

  row("P1", "malformed words are not a STOP. (Trailing punctuation, P1b, and free text, P1c, are todo rows, not pinned here.)", () => {
    for (const body of ["STOPP", "S T O P", "", "   "]) expect(isStopKeyword(body), body).toBe(false);
    for (const nonString of [null, undefined]) expect(isStopKeyword(nonString)).toBe(false);
  });

  row("P2", "START, UNSTOP and YES are neither STOP nor HELP", () => {
    for (const body of ["START", "start", " UnStop ", "YES", "yes"]) {
      expect(isStopKeyword(body), body).toBe(false);
      expect(isHelpKeyword(body), body).toBe(false);
    }
  });

  row("P4", "HELP and INFO parse as HELP and never as STOP", () => {
    for (const body of ["HELP", "help", "  Info\n", "INFO"]) {
      expect(isHelpKeyword(body), body).toBe(true);
      expect(isStopKeyword(body), body).toBe(false);
    }
  });
});

describe("stop", () => {
  row("S1", "STOP blocks all three appointment texts, and the phone-wide lookup used by waitlist texts", () => {
    for (const smsType of APPOINTMENT_TEXTS) expect(passesConsentGate({ studio: ALL_ON, client: STOPPED, smsType })).toEqual({ ok: false, reason: "client_opted_out" });
    expect(honeSuppressionAllowsSend(STOPPED)).toBe(false);
    // A waitlist prospect row carrying the opt-out suppresses the number for the waitlist senders too.
    expect(isPhoneSuppressedPhoneWide({ candidates: [cand({ id: "p1", sms_opted_out_at: "2026-12-01T09:00:00Z" })], phone: "+1 (647) 555-0101" })).toBe(true);
  });

  row("S2", "a STOP from an unknown or digit-less sender selects nothing", () => {
    expect(selectHoneSuppressionTargets({ candidates: [cand()], fromPhone: "+16475559999" })).toEqual({ targets: [], alreadyOptedOutCount: 0 });
    expect(selectHoneSuppressionTargets({ candidates: [cand()], fromPhone: "" })).toEqual({ targets: [], alreadyOptedOutCount: 0 });
    expect(selectHoneSuppressionTargets({ candidates: [cand({ phone: null })], fromPhone: "+16475550101" })).toEqual({ targets: [], alreadyOptedOutCount: 0 });
  });

  row("S3", "'647-555-0101' stored and '+16475550101' inbound are the same person", () => {
    const sel = selectHoneSuppressionTargets({ candidates: [cand({ phone: "647-555-0101" })], fromPhone: "+16475550101" });
    expect(sel.targets).toEqual([{ id: "c1", studio_id: "studio-a" }]);
  });
});

describe("queue", () => {
  row("Q1-gate", "STOP leaves the SMS gate closed for confirmation, 24h and 2h; the unstopped twin passes", () => {
    for (const smsType of APPOINTMENT_TEXTS) {
      expect(passesConsentGate({ studio: ALL_ON, client: STOPPED, smsType })).toEqual({ ok: false, reason: "client_opted_out" });
      expect(passesConsentGate({ studio: ALL_ON, client: CONSENTED, smsType }).ok).toBe(true);
    }
  });

  row("Q2", "a stale snapshot would send; the refreshed row (what the cron re-reads before dispatch) is refused, on first fire and on a retry fire", () => {
    for (const smsType of ["reminder_24h", "reminder_2h"] as const) {
      const selectedBeforeStop = passesConsentGate({ studio: ALL_ON, client: CONSENTED, smsType });
      expect(selectedBeforeStop.ok, "the hazard: a snapshot taken before STOP passes").toBe(true);
      // STOP lands. Each fire (the first, and a retry after a definite refusal) re-reads the row and gates again.
      for (let fire = 0; fire < 2; fire++) expect(passesConsentGate({ studio: ALL_ON, client: STOPPED, smsType })).toEqual({ ok: false, reason: "client_opted_out" });
    }
  });
});

describe("duplicate", () => {
  row("D1", "the same STOP delivered twice: the second selects nothing new, so no second stamp and no second audit row", () => {
    // One row, so the case holds under either STOP scope (it does not depend on how many studios a STOP reaches).
    const rows = [cand({ id: "a" })];
    const first = selectHoneSuppressionTargets({ candidates: rows, fromPhone: "+16475550101" });
    expect(first.targets).toHaveLength(1);
    const afterFirst = rows.map((r) => ({ ...r, sms_opted_out_at: "2026-12-01T09:00:00Z" }));
    const second = selectHoneSuppressionTargets({ candidates: afterFirst, fromPhone: "+16475550101" });
    expect(second).toEqual({ targets: [], alreadyOptedOutCount: 1 });
  });
});

describe("wrong-studio", () => {
  row("W1-today", "TODAY (PR1 replaces): one STOP selects the phone's rows in every studio, whatever number it arrived on; B's gate then refuses", () => {
    const rows = [cand({ id: "a", studio_id: "studio-a" }), cand({ id: "b", studio_id: "studio-b" })];
    // The selector has no studio or To parameter at all (see suppression.ts), so the arriving number cannot narrow it.
    const sel = selectHoneSuppressionTargets({ candidates: rows, fromPhone: "+16475550101" });
    expect(sel.targets.map((t) => t.studio_id).sort()).toEqual(["studio-a", "studio-b"]);
    expect(passesConsentGate({ studio: { ...ALL_ON, id: "studio-b" }, client: STOPPED, smsType: "reminder_24h" })).toEqual({ ok: false, reason: "client_opted_out" });
  });
});

describe("matrix integrity", () => {
  const byStatus = (s: MatrixRow["status"]) => MATRIX.filter((r) => r.status === s);

  it("ids are unique", () => {
    expect(new Set(MATRIX.map((r) => r.id)).size).toBe(MATRIX.length);
  });

  it("every executable row has a case in this file, and every case belongs to an executable row", () => {
    // `executed` is filled while the describe blocks above are collected, before this case runs.
    expect([...executed].sort()).toEqual(byStatus("executable").map((r) => r.id).sort());
  });

  it("every row that waits on something names it; every ruling row states its question", () => {
    for (const r of MATRIX) {
      if (r.status === "needs-pr1-seam" || r.status === "needs-harness") expect(r.seams?.length, `${r.id} seams`).toBeGreaterThan(0);
      if (r.status === "needs-sam-ruling") expect(r.ambiguity, `${r.id} ambiguity`).toBeTruthy();
      expect(r.expect.length, `${r.id} expect`).toBeGreaterThan(0);
    }
  });

  it("every 'PR1 replaces' entry names a real test file and the test titles it quotes exist in it", () => {
    for (const r of MATRIX) for (const entry of r.prReplaces ?? []) {
      const file = entry.match(/tests\/[\w/.-]+\.test\.ts/)?.[0];
      expect(file, entry).toBeTruthy();
      const src = readFileSync(join(process.cwd(), file as string), "utf8");
      for (const m of entry.matchAll(/'([^']+)'|"([^"]+)"/g)) expect(src.includes(m[1] ?? m[2]), `${file}: ${m[1] ?? m[2]}`).toBe(true);
    }
  });

  it("every row a proposed seam claims to serve exists", () => {
    const ids = new Set(MATRIX.map((r) => r.id));
    for (const seam of PR1_SEAMS) for (const id of seam.for) expect(ids.has(id), `${seam.name} -> ${id}`).toBe(true);
  });
});

describe("waiting on PR1, a harness or a ruling", () => {
  for (const r of MATRIX.filter((x) => x.status !== "executable")) {
    it.todo(`${r.id} [${r.status}] ${r.title} :: ${(r.seams ?? [r.ambiguity ?? ""])[0]}`);
  }
});
