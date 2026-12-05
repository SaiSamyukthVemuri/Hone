import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// 0421 (HON-146): source contract. Behaviour, and that every No-preference
// surface shows exactly what the command accepts, are proved in
// tests/db/no-preference-availability.db.test.ts.
//
// NO isRepoMax pin: 0418-0420 are claimed by open PRs, so a pin here goes red in
// composition (see 0408's and 0375's tests).
const UP = readFileSync("supabase/migrations/0421_no_preference_eligible_availability.sql", "utf8");
const DOWN = readFileSync("supabase/rollbacks/0421_no_preference_eligible_availability.down.sql", "utf8");
const code = (s: string) => s.replace(/--[^\n]*/g, "");
const topLevel = (s: string) => code(s).replace(/\$\$[\s\S]*?\$\$/g, "$$$$");
const body = (src: string, name: string) => {
  const i = src.indexOf(`create or replace function public.${name}(`);
  expect(i, name).toBeGreaterThan(-1);
  return src.slice(i, src.indexOf("\n$$;", i) + 4);
};
const source = (file: string, name: string) => body(readFileSync(`supabase/migrations/${file}`, "utf8"), name);
const squash = (s: string) => code(s).replace(/\s+/g, " ").trim();

const VALIDATOR = "validate_public_booking_slot";
const DISPLAY = "public_no_preference_slot_candidates";
const DISPLAY_SIG = "public.public_no_preference_slot_candidates(uuid, uuid, date[], integer)";
const VALIDATOR_SIG = "public.validate_public_booking_slot(uuid, uuid, uuid, timestamptz, timestamptz)";

// The 0421 lines, exactly. Removing them must give back 0170's validator.
const ADDED_CHECK = `  -- 0421 (HON-146): on a capacity-off studio a time is bookable only if at
  -- least one ELIGIBLE practitioner can take the whole service then: the
  -- any-available resolver's rule (0222), whose per-practitioner check is
  -- validate_public_booking_slot_v2 (their effective window, 0417, and the
  -- studio-wide reservations). Capacity-on studios are unchanged.
  if not v_capacity
     and public.resolve_public_any_available_practitioner(
           p_studio_id, p_service_id, p_starts_at, p_ends_at
         ) is null
  then
    return 'time_unavailable';
  end if;

`;

const LEGACY = "create_public_appointment";
const V2 = "create_public_appointment_v2";
const LEGACY_SIG = "public.create_public_appointment(uuid, uuid, uuid, timestamptz, text, text, text)";
const V2_SIG = "public.create_public_appointment_v2(uuid, uuid, uuid, timestamptz, text, text, text, uuid)";

// The commands' 0421 edits, exactly, as [0421 text, the source's text]. Undoing
// them must give back 0170's and 0416's bodies byte for byte, so nothing else in
// either command changed.
const LEGACY_EDITS: Array<[string, string]> = [
  [
`  v_capacity    boolean; -- 0421
`,
    ``,
  ],
  [
`  select s.timezone, coalesce(s.public_booking_horizon_months, 3),
         coalesce(s.practitioner_capacity_enabled, false) -- 0421
    into v_tz, v_horizon, v_capacity                      -- 0421
`,
    `  select s.timezone, coalesce(s.public_booking_horizon_months, 3)
    into v_tz, v_horizon
`,
  ],
  [
`  -- 0421 (HON-146): on a capacity-off studio the practitioner is assigned after
  -- the availability check below (which then checks the studio's rules and that
  -- someone eligible can take the whole service), never the owner by default.
  if not v_capacity then
    v_owner_id := null;
  end if;

`,
    ``,
  ],
  [
`
  -- 0421 (HON-146, Sam 5 Dec): ASSIGNMENT ON A CAPACITY-OFF STUDIO. An eligible
  -- practitioner who can take the whole service: the any-available resolver's
  -- pick (0222: 7-day load, then the oldest last public assignment), under the
  -- studio lock and the appointment rows locked above, in this transaction.
  -- Nobody: refused. Capacity-on studios keep the sole-active-owner rule above.
  if not v_capacity then
    v_owner_id := public.resolve_public_any_available_practitioner(
      p_studio_id, p_service_id, v_starts_at, v_ends_at
    );
    if v_owner_id is null then
      return query select 'time_unavailable'::text, null::uuid, null::timestamptz,
                          null::timestamptz, null::integer, null::uuid, null::timestamptz;
      return;
    end if;
  end if;
`,
    ``,
  ],
  [
`
  -- 0421: the resolver's rotation sees this assignment (as 0416 does for v2).
  if not v_capacity then
    update public.practitioners
       set last_public_assignment_at = v_created_at
     where id = v_owner_id
       and studio_id = p_studio_id;
  end if;
`,
    ``,
  ],
];

const V2_EDITS: Array<[string, string]> = [
  [
`  v_capacity    boolean;               -- 0421
  v_assign_late boolean := false;      -- 0421
`,
    ``,
  ],
  [
`                or coalesce(s.practitioner_capacity_booking_enabled, false)),
         coalesce(s.practitioner_capacity_enabled, false) -- 0421
    into v_tz, v_horizon, v_booking_on, v_choice_on, v_capacity -- 0421
`,
    `                or coalesce(s.practitioner_capacity_booking_enabled, false))
    into v_tz, v_horizon, v_booking_on, v_choice_on
`,
  ],
  [
`  elsif not v_capacity then
    -- 0421 (HON-146): No preference on a capacity-off studio is assigned after
    -- the availability check, as in create_public_appointment.
    v_assign_late := true;
`,
    ``,
  ],
  [
`
  -- 0421 (HON-146): the resolver's pick among eligible practitioners who can
  -- take the whole service, in this transaction under the studio lock; nobody:
  -- refused, never the owner by default.
  if v_assign_late then
    v_owner_id := public.resolve_public_any_available_practitioner(
      p_studio_id, p_service_id, v_starts_at, v_ends_at
    );
    if v_owner_id is null then
      return query select 'time_unavailable'::text, null::uuid, null::timestamptz,
                          null::timestamptz, null::integer, null::uuid, null::timestamptz;
      return;
    end if;
  end if;
`,
    ``,
  ],
  [
`  if (v_booking_on or v_assign_late) and v_owner_id is not null then -- 0421
`,
    `  if v_booking_on and v_owner_id is not null then
`,
  ],
];

const undo = (s: string, edits: Array<[string, string]>) =>
  edits.reduce((acc, [now, was]) => {
    expect(acc.split(now).length - 1, now.slice(0, 70)).toBe(1);
    return acc.replace(now, was);
  }, s);

describe("0421 is shaped like a sealed migration", () => {
  it("opens its own transaction and arms lock_timeout inside it, up and down", () => {
    for (const f of [UP, DOWN]) {
      expect(f).toMatch(/^begin;$/m);
      expect(f).toMatch(/^commit;$/m);
      expect(f.indexOf("begin;")).toBeLessThan(f.indexOf("set local lock_timeout"));
    }
  });

  it("changes no table, trigger, policy, index, type or row", () => {
    for (const f of [UP, DOWN]) {
      expect(topLevel(f)).not.toMatch(/\b(create|drop|alter)\s+(table|trigger|policy|index|type)\b/i);
      expect(topLevel(f)).not.toMatch(/\b(insert\s+into|update\s+public|delete\s+from)\b/i);
    }
  });

  it("the validator is 0170's verbatim plus one capacity read and the eligible-practitioner check, just before 'ok'", () => {
    const before = source("0170_public_appointment_command.sql", VALIDATOR);
    const after = body(UP, VALIDATOR);
    expect(after).toContain(ADDED_CHECK + "  return 'ok';\nend;\n$$;");
    const restored = after
      .replace(ADDED_CHECK, "")
      .replace("  v_capacity    boolean; -- 0421\n", "")
      .replace(
        "  select s.timezone, greatest(coalesce(s.buffer_minutes, 0), 0),\n         coalesce(s.practitioner_capacity_enabled, false) -- 0421\n    into v_tz, v_buffer, v_capacity                        -- 0421\n",
        "  select s.timezone, greatest(coalesce(s.buffer_minutes, 0), 0)\n    into v_tz, v_buffer\n",
      );
    expect(restored).toBe(before);
  });

  it("the display function's eligible practitioners are the resolver's, clause for clause", () => {
    const resolver = source("0222_public_practitioner_booking_command.sql", "resolve_public_any_available_practitioner");
    const rule = (s: string, end: string) => {
      const i = s.indexOf("where pr.studio_id = p_studio_id");
      expect(i).toBeGreaterThan(-1);
      return squash(s.slice(i, s.indexOf(end, i)));
    };
    expect(rule(body(UP, DISPLAY), "),\n    dates as")).toBe(rule(resolver, "order by"));
    // A practitioner's times are their own candidate list (0417), the one
    // validate_public_booking_slot_v2 checks membership against.
    expect(body(UP, DISPLAY)).toMatch(/public\.public_booking_slot_candidates_for_practitioner\(\s*p_studio_id, dt\.d, p_duration_minutes, e\.id\s*\)/);
    // ...and never a time the studio itself would not offer.
    expect(body(UP, DISPLAY)).toMatch(/public\.public_booking_slot_candidates\(\s*p_studio_id, dt\.d, p_duration_minutes\s*\)/);
  });

  it("create_public_appointment is 0170's verbatim plus the assignment step; the pick follows the availability check", () => {
    const after = body(UP, LEGACY);
    expect(undo(after, LEGACY_EDITS)).toBe(source("0170_public_appointment_command.sql", LEGACY));
    expect(after.indexOf("public.resolve_public_any_available_practitioner(")).toBeGreaterThan(
      after.indexOf("v_avail := public.validate_public_booking_slot("),
    );
  });

  it("create_public_appointment_v2 is 0416's verbatim plus the same step for No preference on a capacity-off studio", () => {
    const after = body(UP, V2);
    expect(undo(after, V2_EDITS)).toBe(source("0416_public_practitioner_choice.sql", V2));
    expect(after.indexOf("if v_assign_late then")).toBeGreaterThan(after.indexOf("if v_avail <> 'ok' then"));
  });

  it("both commands refuse with 'time_unavailable' (the app's 'no longer available'), never 'no_practitioner_available'", () => {
    for (const name of [LEGACY, V2]) {
      const added = (name === LEGACY ? LEGACY_EDITS : V2_EDITS).map(([now]) => now).join("");
      expect(added, name).toContain("'time_unavailable'::text");
      expect(added, name).not.toContain("no_practitioner_available");
    }
  });

  it("every function 0421 defines is service_role only; the display function is stable and pins its search_path", () => {
    for (const sig of [DISPLAY_SIG, VALIDATOR_SIG, LEGACY_SIG, V2_SIG]) {
      for (const role of ["public", "anon", "authenticated", "service_role"]) {
        expect(UP).toContain(`revoke execute on function ${sig} from ${role};`);
      }
      expect(UP).toContain(`grant execute on function ${sig} to service_role;`);
      expect(UP).not.toMatch(new RegExp(`grant execute on function ${sig.replace(/[()[\]]/g, "\\$&")} to (anon|authenticated|public)`));
    }
    const display = body(UP, DISPLAY);
    expect(display).toMatch(/\nstable\nsecurity definer\nset search_path = ''\n/);
  });

  it("the down file restores the validator and both commands verbatim, re-asserts their grants and drops the display function", () => {
    expect(body(DOWN, VALIDATOR)).toBe(source("0170_public_appointment_command.sql", VALIDATOR));
    expect(body(DOWN, LEGACY)).toBe(source("0170_public_appointment_command.sql", LEGACY));
    expect(body(DOWN, V2)).toBe(source("0416_public_practitioner_choice.sql", V2));
    for (const sig of [VALIDATOR_SIG, LEGACY_SIG, V2_SIG]) {
      for (const role of ["public", "anon", "authenticated", "service_role"]) {
        expect(DOWN).toContain(`revoke execute on function ${sig} from ${role};`);
      }
      expect(DOWN).toContain(`grant execute on function ${sig} to service_role;`);
    }
    expect(DOWN).toContain(`drop function if exists ${DISPLAY_SIG};`);
  });
});
