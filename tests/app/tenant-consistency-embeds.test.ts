import { describe, expect, it } from "vitest";
import { execSync } from "node:child_process";
function grepFixed(literal: string): string {
  return execSync(
    `grep -rnF '${literal}' app lib components --include='*.ts' --include='*.tsx' 2>/dev/null || true`,
    { cwd: process.cwd() },
  )
    .toString()
    .trim();
}
describe("no column-hint embeds remain on 0094-replaced relationships", () => {
  it("no appointments-via-appointment_id hint (sessions -> appointments)", () => {
    expect(grepFixed("appointments:appointment_id(")).toBe("");
  });
  it("no clients-via-client_id alias hint (sessions/records -> clients)", () => {
    expect(grepFixed("clients:client_id(")).toBe("");
  });
  it("no sessions-via-session_id hint (session_blocks -> sessions, incl. nested)", () => {
    expect(grepFixed("session:session_id(")).toBe("");
    expect(grepFixed("sessions:session_id(")).toBe("");
  });
});
describe("no column-hint embeds remain on 0151-replaced relationships", () => {
  it("no services-via-service_id hint (appointments -> services)", () => {
    expect(grepFixed("services:service_id(")).toBe("");
    expect(grepFixed("service:service_id(")).toBe("");
  });
  it("no clients-via-client_id hint (appointments -> clients)", () => {
    expect(grepFixed("client:client_id(")).toBe("");
  });
  it("no practitioners-via-practitioner_id hint (appointments -> practitioners)", () => {
    expect(grepFixed("practitioner:practitioner_id(")).toBe("");
    expect(grepFixed("practitioners:practitioner_id(")).toBe("");
  });
});
describe("the replaced embeds now use the bare table name (composite FK resolves)", () => {
  it("session-payment-eligibility embeds appointments(...) bare", () => {
    expect(grepFixed("appointments(id, status, starts_at)")).not.toBe("");
  });
  it("record-keeping embeds clients(...) bare", () => {
    expect(grepFixed("clients(id, name, preferred_name, date_of_birth, phone, email, address)")).not.toBe("");
  });
  it("global-search embeds client:clients(name) on the APPOINTMENTS queries", () => {
    expect(grepFixed("id, starts_at, status, client:clients(name, preferred_name), service:services(name)")).not.toBe(
      "",
    );
  });
  it("the session-detail default-amount query embeds service:services(...) bare", () => {
    expect(grepFixed("service:services(name, price_cents)")).not.toBe("");
  });
});
