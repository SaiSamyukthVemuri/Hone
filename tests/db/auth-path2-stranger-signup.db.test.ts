import { afterAll, describe, expect, it } from "vitest";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { adminQuery, closePool } from "./helpers/harness";
import { E2E_SERVICE_ROLE_KEY, E2E_SUPABASE_URL, E2E_WEB_SERVER_ENV } from "../../e2e/helpers/local-env";
import { listMessageIds, waitForMagicLink } from "../../e2e/helpers/mail";

const ANON = E2E_WEB_SERVER_ENV.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const ON = process.env.AUTH_HOOK_PHASE === "post";
const REDIRECT = process.env.AUTH_PATH2_REDIRECT ?? "http://localhost:3111/auth/callback";
const evidence: Record<string, unknown> = {};
afterAll(async () => {
  if (process.env.AUTH_PATH2_EVIDENCE) writeFileSync(process.env.AUTH_PATH2_EVIDENCE, JSON.stringify(evidence, null, 2));
  await closePool();
});

type Json = Record<string, unknown>;
async function gotrue(path: string, body: Json, key = ANON) {
  const r = await fetch(`${E2E_SUPABASE_URL}/auth/v1/${path}`, {
    method: "POST",
    headers: { apikey: key, Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: r.status, body: (await r.json().catch(() => ({}))) as Json };
}
const addr = (t: string) => `p2-${t}-${randomUUID().slice(0, 8)}@harness.local`;
const STRANGER_PW = `Stranger-${randomUUID()}`;
const hasToken = (b: Json) => typeof b.access_token === "string";
const claims = (jwt: string) => JSON.parse(Buffer.from(jwt.split(".")[1], "base64url").toString("utf8")) as { sub: string; amr?: { method: string }[] };
const userId = async (email: string) =>
  (await adminQuery("select id, email_confirmed_at is not null as confirmed from auth.users where lower(email)=lower($1)", [email])).rows[0] as { id: string; confirmed: boolean };
const storedPasswordMatches = async (email: string) =>
  (await adminQuery("select encrypted_password = extensions.crypt($2, encrypted_password) as ok from auth.users where lower(email)=lower($1)", [email, STRANGER_PW])).rows[0].ok as boolean;
const pkce = () => {
  const verifier = randomBytes(48).toString("base64url");
  return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
};

async function strangerSignup(email: string, opts: { redirect?: boolean; challenge?: string } = {}) {
  const q = opts.redirect ? `?redirect_to=${encodeURIComponent(REDIRECT)}` : "";
  const body: Json = { email, password: STRANGER_PW };
  if (opts.challenge) Object.assign(body, { code_challenge: opts.challenge, code_challenge_method: "s256" });
  const r = await gotrue(`signup${q}`, body);
  expect([200, 201], JSON.stringify(r.body).slice(0, 200)).toContain(r.status);
  expect(hasToken(r.body), "the stranger's signup itself returns no session (Confirm email ON)").toBe(false);
  return r;
}
async function victimClicks(email: string, seen: string[]) {
  const link = await waitForMagicLink(email, REDIRECT, { excludeIds: seen });
  const r = await fetch(link, { redirect: "manual" });
  return new URL(r.headers.get("location") ?? "", "http://invalid.local");
}
async function strangerPasswordGrant(email: string) {
  const r = await gotrue("token?grant_type=password", { email, password: STRANGER_PW });
  return { status: r.status, token: hasToken(r.body), message: (r.body.msg ?? r.body.message ?? r.body.error_description ?? null) as string | null };
}

describe.runIf(ON)("path 2 on real GoTrue with the 0556 hook ON and Confirm email ON", () => {
  it("by CODE: the owner confirms the stranger's account with an email code; the stranger's password grant is refused", async () => {
    const email = addr("code");
    await strangerSignup(email);
    const l = await gotrue("admin/generate_link", { type: "magiclink", email }, E2E_SERVICE_ROLE_KEY);
    expect(l.status, "setup: generate_link").toBe(200);
    const v = await gotrue("verify", { type: "email", email, token: l.body.email_otp as string });
    expect(hasToken(v.body), "the owner's code sign-in issues a session").toBe(true);
    const u = await userId(email);
    expect(u.confirmed).toBe(true);
    expect(claims(v.body.access_token as string).sub).toBe(u.id);
    const stored = await storedPasswordMatches(email);
    const g = await strangerPasswordGrant(email);
    evidence.byCode = { ownerAmr: claims(v.body.access_token as string).amr, strangerPasswordStillStored: stored, strangerGrant: g };
    expect(g.token).toBe(false);
    expect(g.status).toBe(403);
  });

  it("by LINK (implicit, no redirect chosen): the session lands in the clicker's redirect fragment only; the stranger's password grant is refused", async () => {
    const email = addr("link");
    const seen = await listMessageIds(email);
    await strangerSignup(email);
    const loc = await victimClicks(email, seen);
    const frag = new URLSearchParams(loc.hash.slice(1));
    expect(frag.get("access_token"), `redirect: ${loc.origin}${loc.pathname}`).toBeTruthy();
    const u = await userId(email);
    expect(claims(frag.get("access_token")!).sub).toBe(u.id);
    const g = await strangerPasswordGrant(email);
    evidence.byLink = { redirectOrigin: loc.origin, clickerAmr: claims(frag.get("access_token")!).amr, strangerPasswordStillStored: await storedPasswordMatches(email), strangerGrant: g };
    expect(g.token).toBe(false);
    expect(g.status).toBe(403);
  });

  it("(i) IMPLICIT with the stranger's own allowed redirect_to: tokens only in the clicked redirect fragment, none to the stranger", async () => {
    const email = addr("impl");
    const seen = await listMessageIds(email);
    const s = await strangerSignup(email, { redirect: true });
    const loc = await victimClicks(email, seen);
    const frag = new URLSearchParams(loc.hash.slice(1));
    expect(`${loc.origin}${loc.pathname}`).toBe(REDIRECT);
    expect(frag.get("access_token")).toBeTruthy();
    expect(loc.search, "tokens travel in the fragment, never the query").not.toMatch(/access_token/);
    const g = await strangerPasswordGrant(email);
    evidence.strangerRedirectImplicit = { signupStatus: s.status, signupHadToken: hasToken(s.body), redirect: `${loc.origin}${loc.pathname}`, clickerAmr: claims(frag.get("access_token")!).amr, strangerGrant: g };
    expect(g.token).toBe(false);
    expect(g.status).toBe(403);
  });

  it("(i) PKCE with the stranger's verifier: the clicker cannot redeem the code without the verifier, a code-less stranger gets nothing", async () => {
    const email = addr("pkce");
    const seen = await listMessageIds(email);
    const { challenge } = pkce();
    await strangerSignup(email, { redirect: true, challenge });
    const loc = await victimClicks(email, seen);
    const code = loc.searchParams.get("code");
    expect(code, `redirect: ${loc.origin}${loc.pathname}`).toBeTruthy();
    expect(loc.hash, "PKCE puts no token in the fragment").not.toMatch(/access_token/);
    const u = await userId(email);
    const clicker = await gotrue("token?grant_type=pkce", { auth_code: code, code_verifier: pkce().verifier });
    const noCode = await gotrue("token?grant_type=pkce", { auth_code: randomUUID(), code_verifier: pkce().verifier });
    const g = await strangerPasswordGrant(email);
    evidence.strangerRedirectPkce = {
      confirmedByClick: u.confirmed,
      clickerWithoutVerifier: { status: clicker.status, token: hasToken(clicker.body) },
      strangerWithoutCode: { status: noCode.status, token: hasToken(noCode.body) },
      strangerGrant: g,
    };
    expect(hasToken(clicker.body)).toBe(false);
    expect(hasToken(noCode.body)).toBe(false);
    expect(g.token).toBe(false);
    expect(g.status).toBe(403);
  });

  it("(i) PKCE, MEASURED: what a stranger who also obtained the redirected code would get", async () => {
    const email = addr("pkcec");
    const seen = await listMessageIds(email);
    const { verifier, challenge } = pkce();
    await strangerSignup(email, { redirect: true, challenge });
    const loc = await victimClicks(email, seen);
    const r = await gotrue("token?grant_type=pkce", { auth_code: loc.searchParams.get("code"), code_verifier: verifier });
    evidence.pkceCodePlusVerifier = { status: r.status, token: hasToken(r.body), amr: hasToken(r.body) ? claims(r.body.access_token as string).amr : null };
    expect(r.status).toBeGreaterThan(0);
  });
});
