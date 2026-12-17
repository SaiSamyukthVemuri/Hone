// Golden path: portal. The spec is tests/golden/models/portal.model.ts.
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { latestCheckValues, tsDeclaration } from "../../scripts/golden-paths.mjs";
import { buildConsentTemplateSnapshot } from "../../lib/consent/template-snapshot";
import { check, mutate } from "./machine";
import { RESPONSES, consentModel, consume, magicLinkModel, sign, type ConsentWorld, type LinkWorld, type SignGuard } from "./models/portal.model";

const VERIFY = ["app/portal/verify/[token]/actions.ts", "verifyPortalMagicLinkAction"] as const;
const ISSUE = ["lib/portal/magic-link.ts", "issuePortalMagicLink"] as const;
const SIGN = ["lib/consent/sign-consent-form.ts", "recordConsentSignature"] as const;

const links = check(magicLinkModel);
const consent = check(consentModel);

/** The text from `from` up to the first `to` after it; fails the test when either is missing. */
const between = (text: string, from: RegExp, to: RegExp) => {
  const a = text.search(from);
  expect(a, `${from} not found`).toBeGreaterThanOrEqual(0);
  const rest = text.slice(a);
  const b = rest.search(to);
  expect(b, `${to} not found after ${from}`).toBeGreaterThan(0);
  return rest.slice(0, b);
};
const before = (text: string, first: RegExp, second: RegExp) => {
  const a = text.search(first);
  const b = text.search(second);
  expect(a, `${first} not found`).toBeGreaterThanOrEqual(0);
  expect(b, `${second} not found`).toBeGreaterThanOrEqual(0);
  expect(a, `${first} must come before ${second}`).toBeLessThan(b);
};

describe("portal spec: every reachable state", () => {
  it("magic link: holds every invariant and every action can fire", () => {
    expect(links.violation, links.violation?.trace.join("\n")).toBeNull();
    expect([...links.fired].sort()).toEqual(magicLinkModel.actions.map((a) => a.name).sort());
    expect(links.states).toBeGreaterThan(300);
  });
  it("consent: holds every invariant and every action can fire", () => {
    expect(consent.violation, consent.violation?.trace.join("\n")).toBeNull();
    expect([...consent.fired].sort()).toEqual(consentModel.actions.map((a) => a.name).sort());
    expect(consent.states).toBeGreaterThan(1000);
  });
});

describe("portal spec is tied to the real code", () => {
  it("signature response domain equals client_consent_signatures_response_check", () => {
    expect(latestCheckValues({ constraint: "client_consent_signatures_response_check", table: "client_consent_signatures", column: "response" })?.values).toEqual([...RESPONSES].sort());
  });

  it("verify looks the link up by token hash and refuses consumed, expired, archived, re-addressed and portal-off before consuming", async () => {
    const fn = (await tsDeclaration(...VERIFY))!;
    expect(fn).toMatch(/const tokenHash = hashToken\(token\)/);
    expect(fn).toMatch(/\.from\("client_portal_magic_links"\)\s*\.select\([^)]*\)\s*\.eq\("token_hash", tokenHash\)/);
    expect(fn).toMatch(/link\.consumed_at != null \|\| !\(Date\.parse\(link\.expires_at\) > Date\.now\(\)\)/);
    expect(fn).toMatch(/clientRow\.archived_at != null/);
    expect(fn).toMatch(/clientRow\.normalized_email !== link\.email_normalized/);
    before(fn, /studioPortalAccess\(admin, link\.studio_id\)/, /\.update\(\{\s*consumed_at:/);
  });

  it("verify consumes with ONE conditional update (consumed_at is null AND not expired), and only its winner gets a session", async () => {
    const fn = (await tsDeclaration(...VERIFY))!;
    const update = between(fn, /\.from\("client_portal_magic_links"\)\s*\.update\(/, /;/);
    expect(update).toMatch(/\.update\(\{\s*consumed_at: new Date\(\)\.toISOString\(\)\s*\}\)/);
    expect(update).toMatch(/\.eq\("id", link\.id\)/);
    expect(update).toMatch(/\.is\("consumed_at", null\)/);
    expect(update).toMatch(/\.gt\("expires_at", new Date\(\)\.toISOString\(\)\)/);
    before(fn, /!consumedRows \|\| consumedRows\.length === 0/, /createPortalSession\(/);
  });

  it("issue checks the portal flag first, stores only the SHA-256 of the token, and sets the TTL", async () => {
    const fn = (await tsDeclaration(...ISSUE))!;
    before(fn, /studioPortalAccess\(admin, input\.studioId\)/, /\.insert\(/);
    expect(fn).toMatch(/const tokenHash = hashToken\(rawToken\)/);
    const insert = between(fn, /\.insert\(\{/, /\}\)/);
    expect(insert).toMatch(/token_hash: tokenHash/);
    expect(insert).not.toMatch(/rawToken/);
    expect(insert).toMatch(/expires_at: expiresAt\.toISOString\(\)/);
    expect(fn).toMatch(/input\.ttlMs \?\? PORTAL_MAGIC_LINK_TTL_MS/);
  });

  it("signing re-checks archive, resolves the template by the four clauses, and compares hash then form type before the insert", async () => {
    const fn = (await tsDeclaration(...SIGN))!;
    expect(fn).toMatch(/client\.archived_at != null/);
    expect(fn).toMatch(/\.from\("consent_form_templates"\)\s*\.select\([^)]*\)\s*\.eq\("id", templateId\)\s*\.eq\("studio_id", identity\.studioId\)\s*\.eq\("is_live", true\)\s*\.eq\("status", "active"\)/);
    before(fn, /client\.archived_at != null/, /\.insert\(/);
    before(fn, /snapshot\.templateHash !== renderedTemplateHash/, /\.insert\(/);
    before(fn, /template\.form_type !== renderedFormType/, /\.insert\(/);
    const insert = between(fn, /\.from\("client_consent_signatures"\)\s*\.insert\(\{/, /\}\)/);
    expect(insert).toMatch(/template_version: snapshot\.templateVersion/);
    expect(insert).toMatch(/template_hash: snapshot\.templateHash/);
    expect(insert).toMatch(/response,/);
    expect(fn).toMatch(/template\.form_type === "photo_consent"/);
  });

  it("the template hash moves with title, body and version, which is what the model's version stands for", () => {
    const base = { title: "Consent", body: "Body", version: 1 };
    const h = (t: typeof base) => buildConsentTemplateSnapshot(t).templateHash;
    expect(h(base)).toBe(h({ ...base }));
    expect(h({ ...base, version: 2 })).not.toBe(h(base));
    expect(h({ ...base, body: "Edited" })).not.toBe(h(base));
    expect(h({ ...base, title: "Edited" })).not.toBe(h(base));
  });

  it("no code path updates, upserts or deletes a consent signature (the model has no such action)", () => {
    const hits: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const p = path.join(dir, name);
        if (statSync(p).isDirectory()) walk(p);
        else if (/\.tsx?$/.test(name)) {
          const src = readFileSync(p, "utf8");
          if (src.includes("client_consent_signatures") && /\.from\(\s*["']client_consent_signatures["']\s*\)\s*\.(update|upsert|delete)\(/.test(src)) hits.push(p);
        }
      }
    };
    walk("lib");
    walk("app");
    expect(hits).toEqual([]);
  });
});

describe("broken specs must fail: the checker catches each bug class", () => {
  const consumeWith = (g: Parameters<typeof consume>[1]) => (w: LinkWorld) => w.links.flatMap((l, i) => (l.inflight === 0 ? [] : [{ ...w, links: w.links.map((x, j) => (j === i ? { ...x, ...consume(x, g) } : x)) }]));
  const signWithout = (g: SignGuard) => (w: ConsentWorld) => RESPONSES.flatMap((c) => sign(w, c, g) ?? []);
  const cases: [string, ReturnType<typeof mutate<LinkWorld>> | ReturnType<typeof mutate<ConsentWorld>>, string][] = [
    ["consume without consumed_at is null: two racing POSTs both win", mutate(magicLinkModel, "verifyConsume", consumeWith({ consumedAtIsNull: false, notExpired: true })), "LinkGrantsAtMostOneSession"],
    ["consume without the expiry clause: a link that expired after the read still grants", mutate(magicLinkModel, "verifyConsume", consumeWith({ consumedAtIsNull: true, notExpired: false })), "ExpiredLinkNeverGrants"],
    ["signing skips the render-time hash", mutate(consentModel, "sign", signWithout("hash")), "SignatureBindsToRenderedVersion"],
    ["signing skips the form_type comparand: a photo DENY is stored as accepted", mutate(consentModel, "sign", signWithout("formType")), "PhotoChoiceHonoured"],
    ["signing skips the archived re-check", mutate(consentModel, "sign", signWithout("archived")), "NoSignatureWhileArchived"],
    ["signing skips the is_live / active lookup", mutate(consentModel, "sign", signWithout("lookup")), "OnlyLiveTemplatesAreSigned"],
  ];
  it.each(cases)("%s", (_name, mutant, invariant) => {
    const r = check(mutant as never);
    expect(r.violation?.invariant).toBe(invariant);
  });
});
