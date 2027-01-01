import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { countVersion, fileForVersion } from "./helpers/migration-state";

// Source contract for 0495. Behaviour is proved on a real database by tests/db/first-visit-returning-client-link.db.test.ts.
const sql = readFileSync("supabase/migrations/0495_first_visit_returning_client_link.sql", "utf8");
const down = readFileSync("supabase/rollbacks/0495_first_visit_returning_client_link.down.sql", "utf8");
const link = sql.slice(sql.indexOf("create function public.link_first_visit_to_verified_client"), sql.indexOf("-- Existing isolated clients"));

describe("0495 first-visit returning-client link", () => {
  it("applies before the app ships, in its own transaction with lock_timeout", () => {
    expect(sql).toMatch(/^-- ORDER: apply this BEFORE the application change ships$/m);
    for (const f of [sql, down]) {
      expect(f).toMatch(/^begin;$/m);
      expect(f).toMatch(/^commit;$/m);
      expect(f.indexOf("begin;")).toBeLessThan(f.indexOf("set local lock_timeout = '5s'"));
    }
  });

  it("keeps the link command to the service role and the match trigger internal", () => {
    expect(sql).toContain("revoke all on function public.link_first_visit_to_verified_client(uuid, uuid) from public, anon, authenticated, service_role;");
    expect(sql).toContain("grant execute on function public.link_first_visit_to_verified_client(uuid, uuid) to service_role;");
    expect(sql).toContain("revoke all on function public.clients_first_visit_match() from public, anon, authenticated, service_role;");
    for (const grant of sql.match(/^grant [^;]*;/gm) ?? []) expect(grant).toMatch(/ to service_role;$/);
  });

  it("links only a verified, active client that holds the address to its own isolated bookings", () => {
    expect(link).toMatch(/c\.archived_at is null and c\.email is not null/);
    expect(link).toMatch(/c\.first_visit_match_client_id = p_client_id/);
    expect(link).toMatch(/lower\(btrim\(c\.pending_email\)\) = v_email/);
    expect(link).toMatch(/c\.studio_id = p_studio_id/);
  });

  it("never moves money, cards, clinical records, signatures or intake, and leaves bookings in progress alone", () => {
    for (const t of ["appointment_payments", "payment_charge_attempts", "client_payment_methods", "client_stripe_customers", "stripe_customer_provisioning_attempts", "public.sessions"]) {
      expect(link).toContain(t);
    }
    expect(link).toContain("'booking_in_progress'");
    expect(link.indexOf("'needs_staff'")).toBeLessThan(link.indexOf("update public.appointments"));
    expect(link).not.toMatch(/update public\.(client_consent_signatures|client_intake_forms|client_payment_methods|client_stripe_customers|appointment_payments|sessions)\b/);
    expect(sql).not.toMatch(/delete\s+from\s+public\.clients/i);
  });

  it("clears the destination's first-booking state only when a booking moved", () => {
    expect(link).toMatch(/if cardinality\(v_moved\) > 0 then\s+update public\.clients c set awaiting_first_booking = false\s+where c\.id = p_client_id/);
  });

  it("has a rollback that removes what it adds", () => {
    for (const name of ["link_first_visit_to_verified_client", "clients_first_visit_match", "first_visit_match_client_id", "first_visit_linked_client_id", "first_visit_linked_at"]) {
      expect(down).toContain(name);
    }
  });

  it("keeps link provenance when the rollback runs after any client was linked", () => {
    const guard = down.slice(down.indexOf("if not exists (select 1 from public.clients where first_visit_linked_client_id is not null)"));
    expect(guard.length).toBeGreaterThan(0);
    for (const col of ["first_visit_linked_client_id", "first_visit_linked_at"]) {
      const drop = `drop column if exists ${col};`;
      expect(down.indexOf(drop)).toBeGreaterThan(down.indexOf("if not exists (select 1 from public.clients where first_visit_linked_client_id is not null)"));
      expect(down.indexOf(drop)).toBeLessThan(down.indexOf("end if;"));
    }
  });

  it("is the only source migration at 0495", () => {
    expect(countVersion("0495")).toBe(1);
    expect(fileForVersion("0495")).toBe("0495_first_visit_returning_client_link.sql");
  });
});
