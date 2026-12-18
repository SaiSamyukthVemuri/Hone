import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { isRepoMax } from "./helpers/migration-state";
import { isActiveBooking } from "@/lib/dashboard/owner-capacity-model";

// 0552 (HON-223): SOURCE contract. Behaviour is proved on a real database by tests/db/rebooking-reminders-0552.db.test.ts.

const UP = readFileSync("supabase/migrations/0552_client_rebooking_reminders.sql", "utf8");
const DOWN = readFileSync("supabase/rollbacks/0552_client_rebooking_reminders.down.sql", "utf8");
const V0098 = readFileSync("supabase/migrations/0098_intake_reminder_columns.sql", "utf8");
const code = (s: string) => s.split("\n").map((l) => l.replace(/--.*$/, "")).join("\n");
const U = code(UP);

function fnBody(src: string, name: string): string {
  const start = src.indexOf(`create or replace function public.${name}(`);
  expect(start, name).toBeGreaterThan(-1);
  const end = src.indexOf("$$;", src.indexOf("as $$", start));
  return src.slice(start, end + 3);
}

describe("0552 is shaped like a sealed migration", () => {
  it("opens its own transaction and arms lock_timeout inside it, up and down", () => {
    for (const f of [UP, DOWN]) {
      expect(f).toMatch(/^begin;$/m);
      expect(f).toMatch(/^commit;$/m);
      expect(f.indexOf("begin;")).toBeLessThan(f.indexOf("set local lock_timeout = '5s'"));
    }
  });
  it("is the repository maximum while nothing sits above it", () => {
    expect(isRepoMax("0552")).toBe(true);
  });
});

describe("0552 grants", () => {
  const NEW = [
    "guard_rebooking_reminder_activation()",
    "record_client_optional_email_opt_out(uuid, uuid)",
    "rebooking_reminder_is_due(uuid, timestamptz)",
    "list_due_rebooking_reminders(uuid, integer)",
  ];
  it("revokes every new function by name from public, anon, authenticated and service_role", () => {
    for (const f of NEW) {
      for (const r of ["public", "anon", "authenticated", "service_role"]) {
        expect(U, `${f} from ${r}`).toContain(`revoke all on function public.${f} from ${r};`);
      }
    }
  });
  it("revokes both guard trigger functions from every role and grants them to no one", () => {
    for (const f of ["clients_optional_email_opt_out_guard()", "appointments_rebooking_reminder_claim_guard()"]) {
      for (const r of ["public", "anon", "authenticated", "service_role"]) {
        expect(U).toContain(`revoke all on function public.${f} from ${r};`);
      }
      expect(U).not.toMatch(new RegExp(`grant [^;]*${f.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
    }
  });
  it("grants the callable ones to service_role only and the trigger function to no one", () => {
    for (const f of NEW.slice(1)) expect(U).toContain(`grant execute on function public.${f} to service_role;`);
    expect(U).not.toMatch(/grant [^;]*guard_rebooking_reminder_activation/);
    expect(U).not.toMatch(/grant [^;]* to (anon|authenticated|public);/);
  });
});

describe("0552 keeps the existing claim pair intact", () => {
  for (const name of ["claim_email_send", "record_email_result"]) {
    it(`${name}: every 0098 branch is reproduced verbatim, plus one rebooking_reminder branch`, () => {
      const old = fnBody(V0098, name);
      const next = fnBody(UP, name);
      const withoutNew = next.replace(/  elsif p_email_type = 'rebooking_reminder' then[\s\S]*?(?=  else\n)/, "");
      expect(withoutNew).toBe(old);
      expect(next).toContain("elsif p_email_type = 'rebooking_reminder' then");
    });
    it(`${name}: the down file restores the 0098 body exactly`, () => {
      expect(fnBody(DOWN, name)).toBe(fnBody(V0098, name));
    });
  }
  it("the claim re-checks eligibility in the same UPDATE", () => {
    const branch = fnBody(UP, "claim_email_send").split("elsif p_email_type = 'rebooking_reminder' then")[1];
    expect(branch).toContain("and public.rebooking_reminder_is_due(p_appointment_id, v_now);");
  });
});

describe("0552 eligibility reuses the owner worklist's active statuses", () => {
  it("a later appointment ends the gap exactly when the capacity model counts it as an active booking", () => {
    const m = fnBody(UP, "rebooking_reminder_is_due").match(/later\.status in \(([^)]*)\)/);
    expect(m).not.toBeNull();
    const sqlStatuses = m![1].split(",").map((s) => s.trim().replace(/'/g, "")).sort();
    const all = ["confirmed", "completed", "cancelled", "no_show", "pending", "requested"];
    expect(sqlStatuses).toEqual(all.filter((s) => isActiveBooking({ status: s })).sort());
  });
  it("compares visit and today as studio-local dates", () => {
    const body = fnBody(UP, "rebooking_reminder_is_due");
    expect(body).toContain("(a.starts_at at time zone s.timezone)::date");
    expect(body).toContain("(p_now at time zone s.timezone)::date - (s.rebooking_reminder_weeks * 7)");
  });
});

describe("0552 setting", () => {
  it("is off by default and operator-only", () => {
    expect(U).toContain("add column if not exists send_rebooking_reminders boolean not null default false;");
    expect(U).toMatch(/before insert or update of send_rebooking_reminders\s+on public\.studios/);
    expect(U).toContain("current_user in ('anon', 'authenticated')");
  });
  it("writes no rows", () => {
    expect(U).not.toMatch(/^\s*(insert into|delete from)\b/im);
    expect(U).not.toMatch(/update public\.studios/);
    expect(U.match(/update public\.clients/g)).toHaveLength(1);
    expect(fnBody(UP, "record_client_optional_email_opt_out")).toContain("update public.clients");
  });
});

describe("0552 guards", () => {
  it("an opt-out is terminal for every role, and a browser session's opt-out is stamped by the database clock", () => {
    const g = fnBody(UP, "clients_optional_email_opt_out_guard");
    expect(g).toContain("old.optional_email_opted_out_at is not null");
    expect(g).toContain("an optional-email opt-out is terminal");
    expect(g).toContain("new.optional_email_opted_out_at := pg_catalog.now();");
    expect(U).toMatch(/before insert or update of optional_email_opted_out_at\s+on public\.clients/);
  });
  it("a browser session cannot change any rebooking claim column", () => {
    const g = fnBody(UP, "appointments_rebooking_reminder_claim_guard");
    for (const c of ["rebooking_reminder_sent_at", "rebooking_reminder_send_attempts", "rebooking_reminder_claimed_at"]) expect(g).toContain(`new.${c} is distinct from old.${c}`);
    expect(U).toMatch(/before update of rebooking_reminder_sent_at, rebooking_reminder_send_attempts, rebooking_reminder_claimed_at\s+on public\.appointments/);
  });
});

describe("0552 down", () => {
  it("refuses while any studio has the reminders on, and drops what 0552 added", () => {
    expect(DOWN.indexOf("send_rebooking_reminders)")).toBeGreaterThan(-1);
    expect(DOWN).toContain("switch them off first");
    for (const d of [
      "drop function public.list_due_rebooking_reminders(uuid, integer);",
      "drop function public.rebooking_reminder_is_due(uuid, timestamptz);",
      "drop function public.record_client_optional_email_opt_out(uuid, uuid);",
      "drop trigger studios_guard_rebooking_reminder_trg on public.studios;",
      "drop trigger clients_optional_email_opt_out_guard_trg on public.clients;",
      "drop trigger appointments_rebooking_reminder_claim_guard_trg on public.appointments;",
      "drop column optional_email_opted_out_at;",
      "drop column send_rebooking_reminders;",
    ]) expect(DOWN).toContain(d);
  });
});
