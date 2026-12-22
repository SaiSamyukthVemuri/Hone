import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
import {
  archiveAdvice,
  coveredBy,
  describePair,
  duplicatesHref,
  evidenceToken,
  findDuplicatePairs,
  isEvidenceToken,
  isPair,
  maskedRows,
  pairKey,
  pairLine,
  parseDuplicateParams,
  SHARED_NUMBER_LIMIT,
  splitKeptSeparate,
  type ReviewClient,
} from "@/lib/clients/duplicate-review";
import { findPossibleDuplicateClient } from "@/lib/clients/possible-duplicate";
import { normalizePhoneForSms } from "@/lib/sms/phone";

const C = (n: number) => `0b0e6c1e-0000-4000-8000-${String(n).padStart(12, "0")}`;
const client = (n: number, over: Partial<ReviewClient> = {}): ReviewClient => {
  const row = { id: C(n), name: `Person ${n}`, preferred_name: null, phone: null, email: null, date_of_birth: null, created_at: `2026-01-${String((n % 28) + 1).padStart(2, "0")}T12:00:00Z`, ...over };
  return { sms_phone: normalizePhoneForSms(row.phone), ...row };
};
const PHONE = "(416) 555-0100";
const kinds = (...clients: ReviewClient[]) => findDuplicatePairs(clients).pairs.map((p) => p.kind);

describe("which clients are paired", () => {
  it("pairs exactly the clients the add and edit warning would name", async () => {
    const pick = <T,>(i: number, from: readonly T[]): T => from[i % from.length]!;
    const clients = Array.from({ length: 60 }, (_, i) =>
      client(i + 1, {
        name: pick(i, ["Ana Lee", " ana  LEE ", "Bo Diaz", "Cy Roe", "Di Fox", "Ed Kay", "Bo Diaz"]),
        phone: i % 3 === 0 ? pick(i, [null, "12"]) : `416 555 01${String((i * 7) % 17).padStart(2, "0")}`,
        date_of_birth: pick(i * 3, [null, "1990-01-02", "1985-05-06", "1971-11-30", "2001-07-08"]),
      }),
    );
    expect(findDuplicatePairs(clients).sharedNumbers).toEqual([]);
    const db = {
      from: () => {
        let rows = clients.map((c) => ({ ...c, archived_at: null }) as Record<string, unknown>);
        const q = {
          select: () => q,
          eq: (k: string, v: string) => ((rows = k === "studio_id" ? rows : rows.filter((r) => r[k] === v)), q),
          gt: (k: string, v: string) => ((rows = rows.filter((r) => String(r[k]) > v)), q),
          order: () => q,
          range: async () => ({ data: rows, error: null }),
        };
        return q;
      },
    };
    const warned = new Set<string>();
    for (const c of clients) {
      const check = await findPossibleDuplicateClient(db as never, "s", { name: c.name, phone: c.phone, dateOfBirth: c.date_of_birth });
      if (check.kind === "match") for (const d of check.duplicates) if (d.clientId !== c.id) warned.add(pairKey(c.id, d.clientId));
    }
    expect(warned.size).toBeGreaterThan(20);
    expect(findDuplicatePairs(clients).pairs.map((p) => pairKey(p.a.id, p.b.id)).sort()).toEqual([...warned].sort());
  });
  it("a name alone, a birthday alone, or two blanks are not a pair", () => {
    expect(describePair(client(1, { name: "Ana Lee" }), client(2, { name: "Ana Lee" }))).toBeNull();
    expect(describePair(client(1, { date_of_birth: "1990-01-02" }), client(2, { date_of_birth: "1990-01-02" }))).toBeNull();
    expect(describePair(client(1, { name: " " , date_of_birth: "1990-01-02" }), client(2, { name: "", date_of_birth: "1990-01-02" }))).toBeNull();
    expect(describePair(client(1, { phone: PHONE }), client(1, { phone: PHONE }))).toBeNull();
  });
  it("puts the likeliest pairs first and a family that shares a phone last", () => {
    const pairs = findDuplicatePairs([
      client(1, { name: "Mum Fox", phone: PHONE, date_of_birth: "1980-01-01" }),
      client(2, { name: "Kid Fox", phone: PHONE, date_of_birth: "2010-01-01" }),
      client(3, { name: "Ana Lee", date_of_birth: "1990-01-02" }),
      client(4, { name: "ana lee", date_of_birth: "1990-01-02" }),
    ]).pairs;
    expect(pairs.map((p) => p.kind)).toEqual(["likely", "family"]);
  });
  it("different dates of birth are never called the same person", () => {
    const dob = { date_of_birth: "1980-01-01" };
    expect(kinds(client(1, { name: "Al Roe", phone: PHONE, ...dob }), client(2, { name: "Al Roe", phone: PHONE, date_of_birth: "2010-01-01" }))).toEqual(["possible"]);
    expect(kinds(client(1, { name: "Al Roe", phone: PHONE, ...dob }), client(2, { name: "Al Roe", phone: PHONE }))).toEqual(["likely"]);
    expect(kinds(client(1, { name: "Al Roe", phone: PHONE, ...dob }), client(2, { name: "Di Roe", phone: PHONE, ...dob }))).toEqual(["possible"]);
  });
  it("a number used by many clients is reported once, and a repeated name on it is still paired", () => {
    const many = Array.from({ length: SHARED_NUMBER_LIMIT + 1 }, (_, i) => client(i + 1, { phone: PHONE }));
    const crowd = findDuplicatePairs([...many, client(20, { name: "person 1", phone: PHONE })]);
    expect(crowd.sharedNumbers).toHaveLength(1);
    expect(crowd.sharedNumbers[0]!.clients).toHaveLength(SHARED_NUMBER_LIMIT + 2);
    expect(crowd.sharedNumbers[0]!.lastFour).toBe("0100");
    expect(crowd.pairs.map((p) => [p.a.id, p.b.id])).toEqual([[C(1), C(20)]]);
    expect(findDuplicatePairs(many.slice(1)).sharedNumbers).toEqual([]);
  });
});

const bookedWith = (n: number, email: string, over: Partial<ReviewClient> = {}) => ({ pending_email: email, first_visit_isolated_at: "2026-12-20T12:00:00Z", first_visit_match_client_id: C(n), ...over });

describe("a first visit booked with another client's email", () => {
  const saved = client(1, { name: "Ana Lee", email: "ana.lee@example.com" });
  const booked = client(2, { name: "ana lee", phone: PHONE, ...bookedWith(1, "Ana.Lee@example.com") });
  it("is a pair of its own, whichever record is first", () => {
    for (const both of [[saved, booked], [booked, saved]]) {
      const { pairs } = findDuplicatePairs(both);
      expect(pairs.map((p) => [p.a.id, p.b.id, p.kind, evidenceToken(p.signals)])).toEqual([[C(1), C(2), "likely", "name.email"]]);
      expect(pairLine(pairs[0]!)).toBe("One booked a first visit with the other's email. Same name.");
    }
  });
  it("is often family when only the email matches, because families share emails", () => {
    const child = client(2, { name: "Cody Lee", ...bookedWith(1, "ana.lee@example.com") });
    const pair = describePair(saved, child)!;
    expect(pair.kind).toBe("family");
    expect(pairLine(pair)).toBe("One booked a first visit with the other's email. Different names.");
  });
  it("is not a pair once linked, or when the other client is not on the list", () => {
    expect(describePair(saved, { ...booked, first_visit_linked_client_id: C(1) })).toBeNull();
    expect(findDuplicatePairs([booked, client(3)]).pairs).toEqual([]);
  });
  it("shows the email used to book, masked, and compares it", () => {
    const row = maskedRows(describePair(saved, booked)!)[2]!;
    expect(row.match).toBe("same");
    expect(row.values[0]).toMatch(/^a•+@example\.com$/);
    expect(row.values[1]).toMatch(/^Booked with A•+@example\.com$/);
    expect(maskedRows(describePair({ ...saved, email: "new@example.com" }, booked)!)[2]!.match).toBe("different");
  });
});

describe("which record may be archived", () => {
  const plain = (over: [Partial<ReviewClient>, Partial<ReviewClient>] = [{}, {}]) => describePair(client(1, { name: "Ana Lee", phone: PHONE, ...over[0] }), client(2, { name: "Ana Lee", phone: PHONE, ...over[1] }))!;
  const on = (...ids: number[]) => new Map(ids.map((n) => [C(n), "2026-12-01T15:00:00Z"]));
  it("never the one that holds the history or the email the other lacks, or a booked visit", () => {
    const email = { email: "ana.lee@example.com" };
    expect(archiveAdvice(plain([email, {}]), on(1), on(2))).toEqual(["Has the visit history", "Has a visit booked"]);
    expect(archiveAdvice(plain([email, {}]), on(1, 2), on())).toEqual(["Has the only email", null]);
    expect(archiveAdvice(plain([email, {}]), on(1), on(1))).toEqual(["Has a visit booked", null]);
    expect(archiveAdvice(plain(), on(1, 2), on())).toEqual([null, null]);
    expect(archiveAdvice(plain(), on(), on(2))).toEqual([null, "Has a visit booked"]);
  });
  it("not an older record with past visits while the other one is booked", () => {
    const own = [{ email: "ana.old@example.com" }, { email: "ana.new@example.com" }] as [Partial<ReviewClient>, Partial<ReviewClient>];
    expect(archiveAdvice(plain(own), on(1, 2), on(2))).toEqual(["Has past visits", "Has a visit booked"]);
    expect(archiveAdvice(plain(own), on(2), on(2))).toEqual([null, "Has a visit booked"]);
  });
  it("neither when visits could not be read", () => {
    expect(archiveAdvice(plain(), on(), null)).toEqual(["Could not check visits", "Could not check visits"]);
    expect(archiveAdvice(plain(), null, on(2))).toEqual(["Could not check visits", "Has a visit booked"]);
  });
});

describe("Keep separate", () => {
  const a = client(1, { name: "Ana Lee", phone: PHONE });
  const b = client(2, { name: "Bea Lee", phone: PHONE });
  const stored = (token: string) => [{ itemKey: pairKey(b.id, a.id), instanceToken: token }];
  it("is remembered whichever way round the pair is, and only for that pair", () => {
    const { pairs } = findDuplicatePairs([a, b, client(3, { phone: PHONE })]);
    const { review, separate } = splitKeptSeparate(pairs, [...stored("phone"), { itemKey: `follow_up:${a.id}`, instanceToken: "phone" }]);
    expect(separate.map((p) => [p.a.id, p.b.id])).toEqual([[a.id, b.id]]);
    expect(review).toHaveLength(2);
  });
  it("comes back when something new matches, and stays when less does", () => {
    const twin = { date_of_birth: "1990-01-02" };
    const now = findDuplicatePairs([{ ...a, ...twin }, { ...b, ...twin }]).pairs;
    expect(splitKeptSeparate(now, stored("phone")).review).toHaveLength(1);
    expect(splitKeptSeparate(findDuplicatePairs([a, b]).pairs, stored("phone.dob")).separate).toHaveLength(1);
  });
  it("accepts only a real pair and a token Hone can write", () => {
    expect(isPair(a.id, b.id)).toBe(true);
    for (const [x, y] of [[a.id, a.id], [a.id, "nope"], [null, b.id]]) expect(isPair(x, y)).toBe(false);
    for (const p of findDuplicatePairs([a, b, { ...a, id: C(9) }]).pairs) expect(isEvidenceToken(evidenceToken(p.signals))).toBe(true);
    for (const t of ["email", "phone.name.dob.email", "name.dob"]) expect(isEvidenceToken(t)).toBe(true);
    for (const t of ["", "name", "dob", "email.phone", "phone.", "phone.phone", "PHONE", null]) expect(isEvidenceToken(t)).toBe(false);
    expect(coveredBy(["phone", "dob"], "phone")).toBe(false);
    expect(coveredBy(["phone", "email"], "phone")).toBe(false);
    expect(pairKey(a.id, b.id)).toMatch(/^[A-Za-z0-9:_.-]{1,200}$/);
  });
});

describe("what is shown", () => {
  const a = client(1, { name: "Ana Lee", preferred_name: "Annie Lee", phone: PHONE, email: "ana.lee@example.com", date_of_birth: "1990-01-02" });
  it("masks the phone, email and birthday, and says what could not be compared", () => {
    const pair = describePair(a, client(2, { name: "Bea Lee", phone: "+1 416 555 0100", date_of_birth: null }))!;
    const rows = maskedRows(pair);
    expect(rows.map((r) => [r.label, r.match])).toEqual([["Phone", "same"], ["Date of birth", "unknown"], ["Email", "unknown"]]);
    expect(rows[0]!.values).toEqual(["Ends in 0100", "Ends in 0100"]);
    expect(rows[1]!.values).toEqual(["Born 1990", "None saved"]);
    expect(JSON.stringify(rows)).not.toMatch(/ana\.lee|416|01-02/);
  });
  it("a phone Hone cannot read is called saved, not missing", () => {
    const x = client(3, { name: "Cy Roe", phone: "12", date_of_birth: "1990-01-02" });
    expect(maskedRows(describePair(x, client(4, { name: "Cy Roe", date_of_birth: "1990-01-02" }))!)[0]).toEqual({ label: "Phone", values: ["Saved", "None saved"], match: "unknown" });
  });
  it("explains a match the preferred names would hide", () => {
    expect(pairLine(describePair(a, client(2, { name: "Ana Lee", phone: PHONE }))!)).toBe("Same name and phone. They go by different preferred names.");
    expect(pairLine(describePair(a, client(2, { name: "Bo Roe", preferred_name: "Annie Lee", phone: PHONE }))!)).toBe("Same phone, but different names. They are shown with the same preferred name.");
  });
  it("reads the address bar safely", () => {
    expect(parseDuplicateParams({ show: "separate", page: "3" })).toEqual({ show: "separate", page: 3 });
    for (const page of ["0", "-1", "x", "1.5"]) expect(parseDuplicateParams({ show: "all", page })).toEqual({ show: "review", page: 1 });
    expect(duplicatesHref("separate", 2)).toBe("/clients/duplicates?show=separate&page=2");
    expect(duplicatesHref()).toBe("/clients/duplicates");
  });
});
