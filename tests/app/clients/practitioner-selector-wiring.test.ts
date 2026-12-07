import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
const root = path.resolve(__dirname, "../../..");
const read = (rel: string) => readFileSync(path.join(root, rel), "utf8");
const BOOK = read("app/(app)/clients/[id]/BookAppointment.tsx");
const ACTIONS = read("app/(app)/clients/[id]/booking-actions.ts");
const PAGE = read("app/(app)/clients/[id]/page.tsx");
describe("target-aware slot loader + eligible-practitioners action", () => {
  it("the slot loader accepts a practitionerId and passes the capacity flag + target to the slot engine", () => {
    expect(ACTIONS).toMatch(/practitionerId\?: string \| null/);
    expect(ACTIONS).toMatch(/practitioner_capacity_enabled: studio\.practitioner_capacity_enabled/);
    expect(ACTIONS).toMatch(/practitioner\.role === "owner" && params\.practitionerId/);
    expect(ACTIONS).toMatch(/practitionerHoursOn\(studio\) \? target : null/);
  });
  it("the slot loader never leaks a raw DB message", () => {
    expect(ACTIONS).not.toMatch(/error:\s*serviceErr\.message/);
    expect(ACTIONS).toMatch(/booking_slot_db_error:/);
  });
  it("the eligible-practitioners action is owner-only (either capacity mode) and returns display names only", () => {
    expect(ACTIONS).toMatch(/export async function fetchEligiblePractitionersAction/);
    expect(ACTIONS).toMatch(/practitioner\.role !== "owner"/);
    expect(ACTIONS).toMatch(/if \(studio\.practitioner_capacity_enabled !== true\) \{[\s\S]*?\.eq\("active", true\)/);
    expect(ACTIONS).toMatch(/return \{ ok: true, practitioners: \[\] \}/);
    expect(ACTIONS).toMatch(/\.eq\("studio_id", studio\.id\)/);
    expect(ACTIONS).toMatch(/displayName: p\.display_name/);
    expect(ACTIONS).not.toMatch(/\.select\([^)]*email/);
  });
  it("1A: validates the requested target (active same-studio + service-eligible) with safe codes, no enumeration", () => {
    expect(ACTIONS).toMatch(/\.from\("practitioners"\)[\s\S]{0,160}\.eq\("active", true\)/);
    expect(ACTIONS).toMatch(/\.from\("service_practitioners"\)[\s\S]{0,160}\.eq\("service_id", params\.serviceId\)/);
    expect(ACTIONS).toMatch(/code: "invalid_practitioner"/);
    expect(ACTIONS).toMatch(/code: "practitioner_not_eligible"/);
    expect(ACTIONS).toMatch(/code: "could_not_load_times"/);
    expect(ACTIONS).toMatch(/That practitioner isn't available\./);
  });
});
describe("BookAppointment — fail-closed selector + latest-request-wins (Item 6 1B/1C)", () => {
  it("1B: an eligible-lookup error clears target/slots and never falls back to self slots", () => {
    expect(BOOK).toMatch(/setEligibleError\(r\.error\)/);
    expect(BOOK).toMatch(/setTarget\(""\)/);
    expect(BOOK).toMatch(/if \(!nextTarget\) \{[\s\S]{0,220}return;/);
    expect(BOOK).toMatch(/const targetValid = !showSelector \|\| eligible\.some\(\(p\) => p\.id === target\)/);
    expect(BOOK).toMatch(/canConfirm =\s*\n?\s*targetValid &&/);
  });
  it("1C: latest-request-wins guards on both eligible + slot requests", () => {
    expect(BOOK).toMatch(/const eligibleReq = useRef\(0\)/);
    expect(BOOK).toMatch(/const slotReq = useRef\(0\)/);
    expect(BOOK).toMatch(/if \(req !== slotReq\.current\) return/);
    expect(BOOK).toMatch(/if \(req !== eligibleReq\.current\) return/);
  });
});
describe("BookAppointment — owner selector, member self-only, confirmation", () => {
  it("shows the selector ONLY for an owner (either capacity mode)", () => {
    expect(BOOK).toMatch(/const showSelector = isOwner;/);
    expect(BOOK).toMatch(/\{showSelector && \(/);
    expect(BOOK).toMatch(/fetchEligiblePractitionersAction/);
  });
  it("changing the practitioner refreshes target-specific slots and clears the picked time", () => {
    expect(BOOK).toMatch(/function handleTarget/);
    expect(BOOK).toMatch(/loadSlots\(serviceId, date, v\)/);
    expect(BOOK).toMatch(/setPickedSlot\(null\)/);
    expect(BOOK).toMatch(/practitionerId: showSelector \? nextTarget : undefined/);
  });
  it("submits practitioner_id only when a capacity-ON owner has a target; members send none", () => {
    expect(BOOK).toMatch(/if \(showSelector && target\) fd\.set\("practitioner_id", target\)/);
  });
  it("documents + implements the default-target rule (preserve valid → current owner → first eligible)", () => {
    expect(BOOK).toMatch(/function resolveDefaultTarget/);
    expect(BOOK).toMatch(/if \(list\.some\(\(p\) => p\.id === current\)\) return current/);
    expect(BOOK).toMatch(/if \(list\.some\(\(p\) => p\.id === currentPractitionerId\)\) return currentPractitionerId/);
    expect(BOOK).toMatch(/return list\[0\]\?\.id \?\? ""/);
  });
  it("confirmation shows the assigned practitioner (display name)", () => {
    expect(BOOK).toMatch(/With \{assignedName\}/);
    expect(BOOK).toMatch(/assignedName = showSelector/);
  });
  it("the page threads the capacity flag + current practitioner identity", () => {
    expect(PAGE).toMatch(/practitionerCapacityEnabled=\{studio\.practitioner_capacity_enabled === true\}/);
    expect(PAGE).toMatch(/currentPractitionerId=\{practitioner\.id\}/);
    expect(PAGE).toMatch(/currentPractitionerName=\{practitioner\.display_name\}/);
  });
});
