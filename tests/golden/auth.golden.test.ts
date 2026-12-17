// Golden path: auth (invited, signs in, accepts, lands in their studio). The spec is tests/golden/models/auth.model.ts.
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { latestCheckValues, latestSqlFunction } from "../../scripts/golden-paths.mjs";
import { check, mutate, type Machine } from "./machine";
import {
  OUTCOMES,
  STATUSES,
  UNREACHABLE_OUTCOMES,
  adminAccept,
  authModel as model,
  destinationFor,
  invite,
  link,
  pendingFor,
  reconcile,
  setStatus,
  statusesOf,
  type World,
} from "./models/auth.model";

// The routing rule is exercised against the REAL resolvePostSignInDestination with the desk flag OFF and a user who is not
// receptionist-only (the same mock seams tests/lib/auth/post-sign-in.test.ts uses).
vi.mock("@/lib/desk/flag", () => ({ isDeskEnabled: () => false }));
vi.mock("@/lib/auth/receptionist-landing", () => ({ receptionistOnlyLandsOnDesk: async () => false }));
import { resolvePostSignInDestination, sameOriginDestination } from "@/lib/auth/post-sign-in";

// One exhaustive run feeds every assertion below. "observe" never yields a successor: it records which RPC outcome each
// reachable state would produce, so the reachable-outcome set comes from the same exploration.
const seenOutcomes = new Set<string>();
const observed: Machine<World> = {
  ...model,
  actions: [...model.actions, { name: "observe", next: (w) => (seenOutcomes.add(reconcile(w).outcome), seenOutcomes.add(adminAccept(w).outcome), []) }],
};
const full = check(observed, { statusOf: statusesOf });
const fns = ["reconcile_my_pending_invitation", "admin_accept_pending_invitation", "link_invited_membership"] as const;
const sqlOf = (name: string) => {
  const f = latestSqlFunction(name);
  if (!f) throw new Error(`no SQL definition for ${name}`);
  return f.text;
};

describe("auth spec: every reachable state", () => {
  it("holds every invariant and every action can fire", () => {
    expect(full.violation, full.violation?.trace.join("\n")).toBeNull();
    expect([...full.fired].sort()).toEqual(model.actions.map((a) => a.name).sort());
    expect(full.states).toBeGreaterThan(1000);
  });

  it("every RPC outcome except the index-guarded 'ambiguous' is reachable", () => {
    const seen = new Set(seenOutcomes);
    seen.delete("raised");
    expect([...seen].sort()).toEqual(OUTCOMES.filter((o) => !(UNREACHABLE_OUTCOMES as readonly string[]).includes(o)).sort());
  });
});

describe("auth spec is tied to the real code", () => {
  it("status domain equals the pending_invitations_status_check constraint", () => {
    expect(latestCheckValues({ constraint: "pending_invitations_status_check", table: "pending_invitations", column: "status" })?.values).toEqual([...STATUSES].sort());
  });

  it("the model's status edges equal the writes the SQL and the team action make", () => {
    const sqlEdges = new Set<string>();
    for (const name of fns) {
      for (const m of sqlOf(name).matchAll(/update\s+public\.pending_invitations\s+set\s+status\s*=\s*'(\w+)'/gi)) sqlEdges.add(`pending->${m[1]}`);
    }
    // link_invited_membership trusts its row argument; both callers select it `status = 'pending' ... for update`.
    for (const name of ["reconcile_my_pending_invitation", "admin_accept_pending_invitation"]) {
      expect(sqlOf(name), name).toMatch(/status\s*=\s*'pending'\s*for\s+update/);
    }
    // Every application write to pending_invitations.status, under app/ and lib/.
    const walk = (dir: string): string[] =>
      readdirSync(dir).flatMap((f) => {
        const p = path.join(dir, f);
        return statSync(p).isDirectory() ? walk(p) : /\.tsx?$/.test(f) ? [p] : [];
      });
    const tsWrites: string[] = [];
    for (const file of [...walk("app"), ...walk("lib")]) {
      const src = readFileSync(file, "utf8");
      if (!src.includes("pending_invitations")) continue;
      for (const m of src.matchAll(/\.from\("pending_invitations"\)\s*\.update\(\{\s*status:\s*"(\w+)"\s*\}\)([^;]*);/g)) {
        expect(m[2], file).toMatch(/\.eq\("status",\s*"pending"\)/);
        sqlEdges.add(`pending->${m[1]}`);
        tsWrites.push(file);
      }
    }
    expect(tsWrites).toEqual([path.join("app/(app)/settings/team/actions.ts")]);
    expect([...full.edges].sort()).toEqual([...sqlEdges].sort());
  });

  it("the RPC outcome literals equal the model's outcomes", () => {
    const lits = new Set(fns.flatMap((n) => [...sqlOf(n).matchAll(/'status',\s*'(\w+)'/g)].map((m) => m[1])));
    expect([...lits].sort()).toEqual([...OUTCOMES].sort());
  });

  it("the uniqueness the model relies on is still declared and never dropped", () => {
    const all = readdirSync("supabase/migrations").filter((f) => f.endsWith(".sql")).map((f) => readFileSync(path.join("supabase/migrations", f), "utf8")).join("\n");
    expect(readFileSync("supabase/migrations/0007_pending_invitations.sql", "utf8")).toMatch(/pending_invitations_email_pending_unique\s+on public\.pending_invitations \(lower\(email\)\)\s+where status = 'pending'/);
    expect(all).not.toMatch(/drop\s+index[^;]*pending_invitations_email_pending_unique/i);
    expect(readFileSync("supabase/migrations/0001_init.sql", "utf8")).toMatch(/unique \(studio_id, user_id\)/);
    expect(readFileSync("supabase/migrations/0216_receptionist_membership_foundation.sql", "utf8")).toMatch(/studio_receptionists_studio_user_key unique \(studio_id, user_id\)/);
    expect(all).toMatch(/raise exception 'receptionist_is_active_practitioner'/);
  });

  it("reconcile links only with current-version consent and never activates an inactive row", () => {
    const fn = sqlOf("reconcile_my_pending_invitation");
    expect(fn).toMatch(/terms_version = public\.current_terms_version\(\)/);
    expect(fn).toMatch(/privacy_version = public\.current_privacy_version\(\)/);
    expect(fn).toMatch(/if v_same\.active then[\s\S]*?'already_linked'[\s\S]*?end if;\s*return jsonb_build_object\('status', 'acceptance_required'/);
    expect(fn).toMatch(/lower\(email\) = lower\(v_email\) and status = 'pending'/);
  });

  it("explicit acceptance accepts only the caller's verified email, checks conflict, and links in place", () => {
    const fn = sqlOf("admin_accept_pending_invitation");
    expect(fn).toMatch(/select email into v_email from auth\.users where id = p_user_id/);
    expect(fn).toMatch(/lower\(email\) = lower\(v_email\) and status = 'pending'/);
    expect(fn).toMatch(/if found and v_same\.active then/);
    expect(fn).toMatch(/user_id is distinct from p_user_id\s+and active/);
    const linker = sqlOf("link_invited_membership");
    expect(linker).toMatch(/studio_membership_kind_lock/);
    expect(linker).toMatch(/where studio_id = p_invite\.studio_id and user_id = p_uid\s+limit 1;\s*if found then\s*update public\.practitioners/);
    expect(linker).toMatch(/where sr\.studio_id = p_invite\.studio_id and sr\.user_id = p_uid\s+for update;\s*if found then\s*update public\.studio_receptionists/);
  });

  it("the team invite action refuses an active practitioner address and a duplicate pending invite", () => {
    const src = readFileSync("app/(app)/settings/team/actions.ts", "utf8");
    expect(src).toMatch(/\.from\("practitioners"\)[\s\S]{0,120}\.eq\("studio_id", studioId\)\s*\.ilike\("email", email\)\s*\.eq\("active", true\)/);
    expect(src).toMatch(/\.from\("pending_invitations"\)[\s\S]{0,80}\.eq\("studio_id", studioId\)\s*\.ilike\("email", email\)\s*\.eq\("status", "pending"\)/);
  });
});

describe("post-sign-in destination: never off-origin", () => {
  const origin = "https://app.example.test";
  const hostile = [
    "//evil.example",
    "/\\evil.example",
    "/\\/evil.example",
    "/\t/evil.example",
    "/\n/evil.example",
    "///evil.example",
    "\\\\evil.example",
    "https://evil.example/dashboard",
    "/%2F%2Fevil.example",
    "/..//evil.example",
    "javascript:alert(1)",
    " //evil.example",
    "",
  ];

  it("sameOriginDestination keeps every hostile input on the origin", () => {
    for (const d of hostile) expect(sameOriginDestination(d, origin).origin, JSON.stringify(d)).toBe(origin);
  });

  it("a naive resolver fails the same corpus (the corpus is not vacuous)", () => {
    const naive = (d: string, o: string) => new URL(d || "/dashboard", o);
    expect(hostile.filter((d) => naive(d, origin).origin !== origin).length).toBeGreaterThan(0);
  });

  it("the real resolver routes every RPC outcome exactly as the model says, to a same-origin path", async () => {
    for (const outcome of OUTCOMES) {
      for (const chooseStudio of [false, true]) {
        const client = { rpc: vi.fn(async () => ({ data: { status: outcome, choose_studio: chooseStudio, role: "practitioner" }, error: null })) };
        const got = await resolvePostSignInDestination(client as never, "u1", { next: "/dashboard", explicitNext: null, returnKey: null });
        expect(got, `${outcome}/${chooseStudio}`).toEqual(destinationFor(outcome, chooseStudio));
        expect(got.dest).toMatch(/^\/(?!\/)/);
        const url = sameOriginDestination(got.dest, origin);
        expect(url.origin).toBe(origin);
        expect(url.pathname + url.search).toBe(got.dest);
      }
    }
  });

  it("both sign-in entry points pass the resolver's answer through sameOriginDestination", () => {
    for (const file of ["app/(auth)/auth/callback/route.ts", "app/(auth)/login/actions.ts"]) {
      const src = readFileSync(file, "utf8");
      expect(src, file).toMatch(/resolvePostSignInDestination\(/);
      expect(src, file).toMatch(/sameOriginDestination\(dest,/);
    }
  });
});

describe("broken specs must fail: the checker catches each bug class", () => {
  const ME = "a" as const;
  // Accept a revoked invitation addressed to the caller as if it were pending.
  const acceptRevoked = (w: World) =>
    w.invites.flatMap((inv, i) => {
      if (inv.email !== ME || inv.status !== "revoked") return [];
      const pend = { ...w, invites: w.invites.map((x, j) => (j === i ? { ...x, status: "pending" as const } : x)) };
      const r = link(pend, i, "current");
      return r.world ? [{ ...r.world, invites: r.world.invites.map((x, j) => (j === i ? { ...setStatus(inv, "accepted"), acceptedEmail: ME, activeAtAccept: x.activeAtAccept } : x)) }] : [];
    });
  // Accept ANY pending invitation, whatever address it names.
  const ignoreEmail = (w: World) => w.invites.flatMap((inv, i) => (inv.status === "pending" && inv.email !== ME ? [link(w, i, "current").world ?? []].flat() : []));
  const cases: [string, Machine<World>, string][] = [
    ["invite ignores the global pending index", mutate(model, "invite", (w) => [0, 1].flatMap((s) => (invite(w, s as 0 | 1, "b", "practitioner", { pendingIndex: false }) ?? []))), "AtMostOnePendingPerEmail"],
    ["a revoked invitation can still be accepted", mutate(model, "adminAccept:linked", acceptRevoked), "RevokedOrAcceptedIsFinal"],
    ["acceptance ignores the email", mutate(model, "adminAccept:linked", ignoreEmail), "AcceptedMatchesEmail"],
    [
      "linker inserts a second row instead of updating in place",
      mutate(model, "adminAccept:linked", (w) => pendingFor(w, ME).flatMap((i) => link(w, i, "current", { inPlace: false }).world ?? [])),
      "OneRowPerStudioAndKind",
    ],
    ["linker skips the practitioner/receptionist kind guard", mutate(model, "adminAccept:linked", (w) => pendingFor(w, ME).flatMap((i) => link(w, i, "current", { kindGuard: false }).world ?? [])), "NoDualActiveKind"],
    [
      "reconcile links without reusable consent",
      mutate(model, "reconcile:linked", (w) => pendingFor(w, ME).flatMap((i) => (w.other === w.invites[i].studio ? [] : link(w, i, "none").world ?? []))),
      "ActiveMembershipHasCurrentConsent",
    ],
  ];
  it.each(cases)("%s", (_name, mutant, invariant) => {
    const r = check(mutant);
    expect(r.violation?.invariant).toBe(invariant);
  });
});
