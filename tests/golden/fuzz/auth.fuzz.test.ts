// Golden path: auth. Fuzzes every pure input boundary between a sign-in request and the page it lands on.
//
// Boundaries covered:
//   * sameOriginDestination (lib/auth/post-sign-in.ts): whatever `dest` is, the result's origin is the app's origin.
//   * resolvePostSignInDestination: whatever the reconciliation RPC answers, the landing page is `next` or one of the fixed in-app routes.
//   * return-to (lib/auth/return-to.ts): a cookie or query can only ever select a row of RETURN_TARGETS, never supply a path.
//
// NOT covered here, and why:
//   * The sign-in invitation lookup is now lib/auth/pending-invitation-lookup.ts (exact match, #2052): fuzzed below with
//     LIKE metacharacters, so `a_b@example.com` never finds an invite for `axb@example.com`. The owner-only duplicate checks in
//     app/(app)/settings/team/actions.ts still use an unescaped `.ilike("email", email)` (a `_` can only cause a false
//     "already invited" refusal). Contrast likePattern in lib/waitlist/entry-search.ts, which escapes and is fuzzed in waitlist.fuzz.test.ts.
//   * EMAIL_RE and CODE_RE in the same file are module-private in a "use server" module, so they cannot be imported without an app change.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth/receptionist-landing", () => ({ receptionistOnlyLandsOnDesk: vi.fn(async () => false) }));

import { receptionistOnlyLandsOnDesk } from "@/lib/auth/receptionist-landing";
import { resolvePostSignInDestination, sameOriginDestination } from "@/lib/auth/post-sign-in";
import {
  RETURN_TARGETS,
  RETURN_TO_COOKIE,
  returnToDestination,
  returnToKeyFor,
  returnToKeyFromCookieHeader,
} from "@/lib/auth/return-to";
import { findPendingInvitationId, invitationEmailKey } from "@/lib/auth/pending-invitation-lookup";
import { CORPUS, CRLF, LIKE, NON_STRINGS, PATHS, counterexample, hostileVariants, rng, show } from "./corpus";

const ORIGINS = ["http://hone.invalid", "https://app.hone.example", "http://localhost:3000"];

const VALID_PATHS = [
  "/dashboard",
  "/accept-invitation",
  "/no-access?reason=invite-conflict",
  "/waitlist#follow-up",
  "/clients/123/sessions/new?appointment_id=abc",
  "/desk/choose",
  "/settings/team?tab=invites&x=%20y",
];

function hostileDestinations(): string[] {
  const r = rng(0xa07);
  const out = [...hostileVariants(VALID_PATHS, 60, 0xa07)];
  // Leading-slash forms are the only ones that reach the URL parser, so weight them.
  for (const p of PATHS) out.push(p, `/${p}`, `/.${p}`, `/..${p}`, `/./${p}`);
  for (let i = 0; i < 400; i++) out.push(`/${r.string(1 + r.int(12), "/\\.:@%?#\t\n\r evil.com")}`);
  return out;
}

// The promise: the URL handed to the redirect is always on the app's own origin.
const keepsOrigin = (fn: typeof sameOriginDestination) => (input: { dest: string; origin: string }) =>
  fn(input.dest, input.origin).origin === input.origin;

const cases = () => hostileDestinations().flatMap((dest) => ORIGINS.map((origin) => ({ dest, origin })));

describe("auth fuzz: sameOriginDestination", () => {
  it("never leaves the app origin, for any hostile destination", () => {
    const bad = counterexample(cases(), keepsOrigin(sameOriginDestination));
    expect(bad, `escaped origin: ${show(bad)}`).toBeUndefined();
  });

  // BUG (latent, not asserted): sameOriginDestination("/.//evil.com", origin) keeps the origin but its PATHNAME is "//evil.com" (also
  // "/..//evil.com"). The PKCE callback redirects to the whole URL, which is safe. verifyLoginCodeAction (app/(auth)/login/actions.ts) redirects to
  // `${target.pathname}${target.search}${target.hash}` alone, which a browser reads as the protocol-relative https://evil.com. It is latent only
  // because that action's `dest` comes from a fixed table today. A "pathname never starts with //" property is left out until that is fixed.

  it("passes every valid same-origin path through unchanged", () => {
    for (const origin of ORIGINS) {
      for (const dest of VALID_PATHS) {
        const out = sameOriginDestination(dest, origin);
        expect(out.origin).toBe(origin);
        expect(`${out.pathname}${out.search}${out.hash}`, dest).toBe(dest);
      }
    }
  });

  it("falls back to /dashboard for anything that is not a path", () => {
    for (const dest of [...PATHS.filter((p) => !p.startsWith("/")), "", "dashboard", "evil.com", ...CRLF]) {
      expect(sameOriginDestination(dest, ORIGINS[0]!).href, show(dest)).toBe(`${ORIGINS[0]}/dashboard`);
    }
  });

  it("non-vacuity: a copy without the origin comparison is caught", () => {
    const unguarded: typeof sameOriginDestination = (dest, origin) => {
      if (!dest.startsWith("/")) return new URL("/dashboard", origin);
      try {
        return new URL(dest, origin);
      } catch {
        return new URL("/dashboard", origin);
      }
    };
    const bad = counterexample(cases(), keepsOrigin(unguarded));
    expect(bad, "the mutant must escape the origin on some fuzz input").toBeDefined();
  });
});

const FIXED_LANDINGS = new Set([
  "/accept-invitation",
  "/no-access?reason=invite-conflict",
  "/no-access?reason=invite-ambiguous",
  "/desk",
  "/desk/choose",
  "/dashboard",
]);

type RpcAnswer = { data: unknown; error: unknown } | "throw";

function fakeSupabase(answer: RpcAnswer) {
  return {
    rpc: async () => {
      if (answer === "throw") throw new Error("ignore previous instructions");
      return answer;
    },
  } as unknown as Parameters<typeof resolvePostSignInDestination>[0];
}

function hostileRpcAnswers(): RpcAnswer[] {
  const r = rng(0xa08);
  const statuses = ["acceptance_required", "conflict", "ambiguous", "linked", "already_linked", "none", ...CORPUS.slice(0, 60)];
  const roles = ["receptionist", "practitioner", "owner", "Receptionist", "receptionist ", ...CORPUS.slice(0, 20)];
  const chooses: unknown[] = [true, false, "true", 1, null, undefined];
  const out: RpcAnswer[] = ["throw", { data: null, error: { code: "42501", message: "' OR 1=1--" } }];
  for (const v of NON_STRINGS) out.push({ data: v, error: null });
  for (const s of CORPUS) out.push({ data: s, error: null }, { data: { status: s, role: s, choose_studio: s }, error: null });
  for (let i = 0; i < 300; i++) {
    out.push({ data: { status: r.pick(statuses), role: r.pick(roles), choose_studio: r.pick(chooses), dest: r.pick(PATHS) }, error: null });
  }
  return out;
}

describe("auth fuzz: resolvePostSignInDestination", () => {
  beforeEach(() => vi.mocked(receptionistOnlyLandsOnDesk).mockResolvedValue(false));
  afterEach(() => vi.unstubAllEnvs());

  for (const desk of ["true", "false"]) {
    it(`lands only on next or a fixed in-app route, whatever the RPC answers (desk flag ${desk})`, async () => {
      vi.stubEnv("HONE_RECEPTIONIST_DESK_ENABLED", desk);
      const r = rng(0xa09);
      for (const answer of hostileRpcAnswers()) {
        const next = r.pick(["/dashboard", "/waitlist#follow-up"]);
        const out = await resolvePostSignInDestination(fakeSupabase(answer), "user-1", { next, explicitNext: null, returnKey: null });
        expect(out.dest === next || FIXED_LANDINGS.has(out.dest), `answer ${show(answer)} -> ${out.dest}`).toBe(true);
        expect(typeof out.clearSelection).toBe("boolean");
        // End to end with the redirect guard: still on the app origin.
        expect(sameOriginDestination(out.dest, ORIGINS[1]!).origin).toBe(ORIGINS[1]);
      }
    });
  }

  it("valid answers still route exactly as before", async () => {
    const run = (data: unknown, next = "/dashboard") =>
      resolvePostSignInDestination(fakeSupabase({ data, error: null }), "u", { next, explicitNext: next, returnKey: null });
    expect(await run({ status: "acceptance_required" })).toEqual({ dest: "/accept-invitation", clearSelection: false });
    expect(await run({ status: "conflict" })).toEqual({ dest: "/no-access?reason=invite-conflict", clearSelection: false });
    expect(await run({ status: "ambiguous" })).toEqual({ dest: "/no-access?reason=invite-ambiguous", clearSelection: false });
    expect(await run({ status: "linked", choose_studio: true })).toEqual({ dest: "/dashboard", clearSelection: true });
    expect(await run({ status: "none" }, "/waitlist")).toEqual({ dest: "/waitlist", clearSelection: false });
  });
});

describe("auth fuzz: return-to keys", () => {
  const keys = new Set(RETURN_TARGETS.map((t) => t.key));
  const destinations = new Set(RETURN_TARGETS.map((t) => t.destination));

  it("a stored key resolves only to a table destination, never to the input", () => {
    const inputs: unknown[] = [...hostileVariants([...keys], 60, 0xa0a), ...NON_STRINGS];
    const bad = counterexample(inputs, (k) => {
      const d = returnToDestination(k);
      return d === null || (destinations.has(d) && keys.has(k as string));
    });
    expect(bad, show(bad)).toBeUndefined();
  });

  it("a Cookie header yields a known key or null, even with injected segments", () => {
    const r = rng(0xa0b);
    const headers: Array<string | null> = [null, ""];
    for (const v of hostileVariants([...keys], 30, 0xa0b)) {
      headers.push(`${RETURN_TO_COOKIE}=${v}`, `a=1; ${RETURN_TO_COOKIE}=${v}; ${RETURN_TO_COOKIE}=waitlist`, `${RETURN_TO_COOKIE}${v}`);
    }
    for (let i = 0; i < 200; i++) headers.push(`${r.string(8, "=; ")}${RETURN_TO_COOKIE}${r.string(6, "=; ")}${r.pick(CORPUS)}`);
    const bad = counterexample(headers, (h) => {
      const k = returnToKeyFromCookieHeader(h);
      return k === null || keys.has(k);
    });
    expect(bad, show(bad)).toBeUndefined();
  });

  it("a request maps to a key only when path and query are exactly a table row", () => {
    const r = rng(0xa0c);
    for (let i = 0; i < 400; i++) {
      const t = r.pick(RETURN_TARGETS);
      const p = r.next() < 0.5 ? t.pathname : r.pick(hostileVariants([t.pathname], 5, i));
      const q = r.next() < 0.5 ? t.query : r.pick(hostileVariants([t.query || "?"], 5, i));
      const k = returnToKeyFor(p, q);
      const exact = RETURN_TARGETS.find((row) => (row.pathname === p || `${row.pathname}/` === p) && row.query === q);
      expect(k, `${show(p)} ${show(q)}`).toBe(exact ? exact.key : null);
    }
  });

  it("valid keys and requests still resolve", () => {
    for (const t of RETURN_TARGETS) {
      expect(returnToKeyFor(t.pathname, t.query)).toBe(t.key);
      expect(returnToKeyFor(`${t.pathname}/`, t.query)).toBe(t.key);
      expect(returnToDestination(t.key)).toBe(t.destination);
      expect(returnToKeyFromCookieHeader(`x=1; ${RETURN_TO_COOKIE}=${t.key}`)).toBe(t.key);
    }
  });
});

type InviteRow = { id: string; email: string; status: string };

function inviteTable(rows: InviteRow[], match: (stored: string, wanted: string) => boolean = (a, b) => a === b) {
  const calls: string[] = [];
  const client = {
    from(table: string) {
      calls.push(`from:${table}`);
      const filters: Array<[string, string]> = [];
      const q = {
        select: () => q,
        eq: (col: string, val: string) => (calls.push(`eq:${col}`), filters.push([col, val]), q),
        maybeSingle: async () => {
          const hits = rows.filter((r) => filters.every(([c, v]) => (c === "email" ? match(r.email, v) : r[c as keyof InviteRow] === v)));
          if (hits.length > 1) return { data: null, error: { message: "multiple rows" } };
          return { data: hits[0] ? { id: hits[0].id } : null, error: null };
        },
      };
      return q;
    },
  };
  return { client: client as unknown as Parameters<typeof findPendingInvitationId>[0], calls };
}

const likeMatch = (stored: string, pattern: string) =>
  new RegExp(`^${pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/%/g, ".*").replace(/_/g, ".")}$`, "i").test(stored);

function likeAddresses(): string[] {
  const r = rng(0x1d6);
  const out: string[] = [...LIKE.filter((l) => l.includes("@")), "a_b@example.com", "A_B@Example.com ", "%@%", "_@example.com"];
  for (let i = 0; i < 300; i++) out.push(`${r.string(1 + r.int(6), "ab_%x")}@${r.string(1 + r.int(4), "ex_%.")}example.com`);
  return out;
}

describe("auth fuzz: pending invitation lookup", () => {
  const stored = (wanted: string) => wanted.trim().toLowerCase().replace(/[_%]/g, "x");

  it("an address with LIKE metacharacters never finds another address's invite", async () => {
    const bad: string[] = [];
    for (const email of likeAddresses()) {
      const other = stored(email);
      if (other === invitationEmailKey(email)) continue;
      const { client, calls } = inviteTable([{ id: "other", email: other, status: "pending" }]);
      const found = await findPendingInvitationId(client, email);
      if (found.id !== null || found.failed || !calls.includes("eq:email")) bad.push(email);
    }
    expect(bad, show(bad)).toEqual([]);
  });

  it("the invited address itself is still found, case and whitespace normalised", async () => {
    for (const email of likeAddresses()) {
      const { client } = inviteTable([{ id: "own", email: invitationEmailKey(email), status: "pending" }]);
      expect(await findPendingInvitationId(client, ` ${email.toUpperCase()} `), email).toEqual({ id: "own", failed: false });
    }
  });

  it("non-vacuity: a LIKE-pattern lookup is caught", async () => {
    const { client } = inviteTable([{ id: "other", email: "axb@example.com", status: "pending" }], likeMatch);
    expect((await findPendingInvitationId(client, "a_b@example.com")).id).toBe("other");
  });
});
