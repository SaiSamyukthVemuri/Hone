import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
const ACTION_PATH = path.resolve(
  __dirname,
  "../../../app/portal/consent-actions.ts",
);
const ACTION = readFileSync(ACTION_PATH, "utf8");
const CORE = readFileSync(
  path.resolve(__dirname, "../../../lib/consent/sign-consent-form.ts"),
  "utf8",
);
describe("signConsentFormAction: PR #177 refresh wiring", () => {
  it("calls the refresh helper only when template.form_type === 'card_authorization'", () => {
    expect(ACTION).toMatch(
      /if \(result\.formType === "card_authorization"\)[\s\S]{0,1500}refreshActiveCardAuthorizationPointersForSignature\(/,
    );
  });
  it("passes the just-inserted signature id (created.id) as signatureId", () => {
    expect(ACTION).toMatch(
      /refreshActiveCardAuthorizationPointersForSignature\(\{[\s\S]{0,400}signatureId:\s*result\.signatureId[\s\S]{0,400}\}\)/,
    );
  });
  it("passes the same studioId + clientId the signature was scoped to", () => {
    expect(ACTION).toMatch(
      /refreshActiveCardAuthorizationPointersForSignature\(\{[\s\S]{0,400}studioId:\s*session\.studioId[\s\S]{0,400}clientId:\s*session\.clientId[\s\S]{0,400}\}\)/,
    );
  });
});
describe("signConsentFormAction: PR #177 fail-soft contract", () => {
  it("the refresh call happens AFTER the signature insert success guard", () => {
    const insertErrIdx = ACTION.indexOf("if (!result.ok)");
    const refreshIdx = ACTION.indexOf(
      "refreshActiveCardAuthorizationPointersForSignature({",
    );
    const finalReturnIdx = ACTION.lastIndexOf(
      "return { ok: true, signatureId: result.signatureId };",
    );
    expect(insertErrIdx).toBeGreaterThan(-1);
    expect(refreshIdx).toBeGreaterThan(insertErrIdx);
    expect(finalReturnIdx).toBeGreaterThan(refreshIdx);
  });
  it("does NOT throw on refresh failure; logs structured stderr line instead", () => {
    expect(ACTION).toMatch(
      /if \(!refresh\.ok\)[\s\S]{0,800}consent_sign_pointer_refresh_failed/,
    );
    const failBlock =
      ACTION.match(
        /if \(!refresh\.ok\)[\s\S]{0,1000}\n\s*\}\s*\n\s*\}/,
      )?.[0] ?? "";
    expect(failBlock).not.toMatch(/throw\s/);
  });
  it("returns ok:true even when refresh fails (the signature is durable)", () => {
    const happyReturn = ACTION.match(
      /return \{ ok: true, signatureId: result\.signatureId \};/g,
    );
    expect((happyReturn ?? []).length).toBe(1);
  });
});
describe("signConsentFormAction: PR #177 deadlock prevention", () => {
  it("does NOT import any auth-status gate (base or charge-ready)", () => {
    expect(ACTION).not.toMatch(/import \{[^}]*getCardAuthorizationStatus/);
    expect(CORE).not.toMatch(/getCardAuthorizationStatus/);
    expect(CORE).not.toMatch(/getChargeReadyCardAuthorizationStatus/);
    expect(ACTION).not.toMatch(
      /import \{[^}]*getChargeReadyCardAuthorizationStatus/,
    );
  });
  it("does NOT gate the signature insert on any prior pointer state", () => {
    expect(ACTION).not.toMatch(/client_payment_methods/);
    expect(CORE).not.toMatch(/client_payment_methods/);
  });
});
describe("signConsentFormAction: PR #177 form_type gate (Add Card / non-card paths)", () => {
  it("non-card_authorization form_types skip the refresh path entirely", () => {
    const refreshCallCount =
      (ACTION.match(/refreshActiveCardAuthorizationPointersForSignature/g) ??
        [])
        .length;
    expect(refreshCallCount).toBe(2);
  });
});
describe("signConsentFormAction: the sign result does not wait on a page re-render", () => {
  it("does not revalidate /portal, so the action response carries no tree for the client to commit", () => {
    expect(ACTION).not.toMatch(/revalidatePath|revalidateTag/);
  });
});
