import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

const QUERIES_PATH = path.resolve(
  __dirname,
  "../../../lib/consent/queries.ts",
);
const QUERIES = readFileSync(QUERIES_PATH, "utf8");

const PORTAL_PAY_PATH = path.resolve(
  __dirname,
  "../../../app/portal/payment-method-actions.ts",
);
const PORTAL_PAY = readFileSync(PORTAL_PAY_PATH, "utf8");

const PORTAL_CONSENT_PATH = path.resolve(
  __dirname,
  "../../../app/portal/consent-actions.ts",
);
const PORTAL_CONSENT = readFileSync(PORTAL_CONSENT_PATH, "utf8");

const SIGN_CORE_PATH = path.resolve(
  __dirname,
  "../../../lib/consent/sign-consent-form.ts",
);
const SIGN_CORE = readFileSync(SIGN_CORE_PATH, "utf8");

const PORTAL_PAGE = readFileSync(
  path.resolve(__dirname, "../../../app/portal/page.tsx"),
  "utf8",
);
const PORTAL_FORMS = readFileSync(
  path.resolve(__dirname, "../../../app/portal/PortalConsentForms.tsx"),
  "utf8",
);
const SNAPSHOT_LIB = readFileSync(
  path.resolve(__dirname, "../../../lib/consent/template-snapshot.ts"),
  "utf8",
);

describe("portal-facing consent query (lib/consent/queries.ts)", () => {
  it("getActiveConsentTemplatesForPortal filters by is_live = true", () => {
    const fn =
      QUERIES.match(
        /export async function checkActiveConsentTemplatesForPortal[\s\S]*?\n\}/,
      )?.[0] ?? "";
    expect(fn).toMatch(/\.eq\("is_live",\s*true\)/);
  });

  it("getActiveConsentTemplatesForPortal still filters by status = 'active'", () => {
    const fn =
      QUERIES.match(
        /export async function checkActiveConsentTemplatesForPortal[\s\S]*?\n\}/,
      )?.[0] ?? "";
    expect(fn).toMatch(/\.eq\("status",\s*"active"\)/);
  });

  it("the portal query selects only safe-for-portal columns (no status, no is_live, no created_by)", () => {
    const fn =
      QUERIES.match(
        /export async function checkActiveConsentTemplatesForPortal[\s\S]*?\n\}/,
      )?.[0] ?? "";
    expect(fn).toMatch(
      /\.select\("id, title, description, body, form_type, version"\)/,
    );
    expect(fn).not.toMatch(/\.select\(.*status.*\)/);
    expect(fn).not.toMatch(/\.select\("\*"\)/);
  });

  it("getConsentTemplatesForStudio (practitioner side) does NOT filter by is_live", () => {
    const fn =
      QUERIES.match(
        /export async function checkConsentTemplatesForStudio[\s\S]*?\n\}/,
      )?.[0] ?? "";
    expect(fn).not.toMatch(/\.eq\("is_live"/);
    expect(fn).not.toMatch(/\.eq\("status"/);
  });
});

describe("portal Add Card flow (app/portal/payment-method-actions.ts via shared helper)", () => {
  const CARD_AUTH_HELPER_PATH = path.resolve(
    __dirname,
    "../../../lib/consent/current-card-authorization.ts",
  );
  const CARD_AUTH_HELPER = readFileSync(CARD_AUTH_HELPER_PATH, "utf8");

  it("the shared helper requires is_live = true on the card_authorization template lookup", () => {
    expect(CARD_AUTH_HELPER).toMatch(/\.eq\("is_live",\s*true\)/);
  });

  it("the shared helper still requires status='active' and form_type='card_authorization'", () => {
    expect(CARD_AUTH_HELPER).toMatch(/\.eq\("status",\s*"active"\)/);
    expect(CARD_AUTH_HELPER).toMatch(
      /\.eq\("form_type",\s*"card_authorization"\)/,
    );
  });

  it("the SetupIntent action delegates to the helper", () => {
    expect(PORTAL_PAY).toMatch(/getCardAuthorizationStatus/);
  });
});

describe("shared signing core (lib/consent/sign-consent-form.ts)", () => {
  it("the per-template lookup before signing requires is_live = true", () => {
    expect(SIGN_CORE).toMatch(/\.eq\("is_live",\s*true\)/);
  });

  it("the lookup still requires status='active'", () => {
    expect(SIGN_CORE).toMatch(/\.eq\("status",\s*"active"\)/);
  });

  it("BOTH server lookups are scoped to the caller-resolved studio", () => {
    const scoped =
      SIGN_CORE.match(/\.eq\("studio_id",\s*identity\.studioId\)/g) ?? [];
    expect(scoped).toHaveLength(2);
  });

  it("the clients re-check gates on archived_at before any write", () => {
    expect(SIGN_CORE).toMatch(/from\("clients"\)/);
    expect(SIGN_CORE).toMatch(/client\.archived_at != null/);
  });
});

describe("the render surface supplies the comparand", () => {
  it("the portal page derives the hash server-side with the canonical helper", () => {
    expect(PORTAL_PAGE).toMatch(
      /import \{ withRenderedTemplateHash \} from "@\/lib\/consent\/template-snapshot"/,
    );
    expect(PORTAL_PAGE).toMatch(/\.map\(\s*withRenderedTemplateHash,?\s*\)/);
  });

  it("the sign form posts BOTH comparands back", () => {
    expect(PORTAL_FORMS).toMatch(
      /fd\.set\("rendered_template_hash",\s*template\.renderedTemplateHash\)/,
    );
    expect(PORTAL_FORMS).toMatch(
      /fd\.set\("rendered_form_type",\s*template\.form_type\)/,
    );
  });

  it("the wrapper forwards BOTH comparands to the core", () => {
    expect(PORTAL_CONSENT).toMatch(/formData\.get\("rendered_template_hash"\)/);
    expect(PORTAL_CONSENT).toMatch(/formData\.get\("rendered_form_type"\)/);
    expect(PORTAL_CONSENT).toMatch(/renderedTemplateHash,/);
    expect(PORTAL_CONSENT).toMatch(/renderedFormType,/);
  });

  it("the render helper routes through buildConsentTemplateSnapshot", () => {
    expect(SNAPSHOT_LIB).toMatch(
      /export function withRenderedTemplateHash[\s\S]{0,400}buildConsentTemplateSnapshot\(template\)\.templateHash/,
    );
  });
});

describe("portal sign action (app/portal/consent-actions.ts)", () => {
  it("delegates the ceremony to the shared core", () => {
    expect(PORTAL_CONSENT).toMatch(
      /import \{ recordConsentSignature \} from "@\/lib\/consent\/sign-consent-form"/,
    );
    expect(PORTAL_CONSENT).toMatch(/await recordConsentSignature\(\{/);
  });

  it("runs NO consent_form_templates lookup of its own", () => {
    expect(PORTAL_CONSENT).not.toMatch(/from\("consent_form_templates"\)/);
    expect(PORTAL_CONSENT).not.toMatch(/from\("client_consent_signatures"\)/);
  });

  it("passes NO allowedFormTypes, so the portal still signs every live type", () => {
    expect(PORTAL_CONSENT).not.toMatch(/allowedFormTypes/);
  });
});

describe("practitioner-facing photo-consent status uses the PORTAL boundary", () => {
  const photoView =
    QUERIES.match(
      /export async function getPortalPhotoConsentsForPractitionerView[\s\S]*?\n\}/,
    )?.[0] ?? "";
  const imagesState =
    QUERIES.match(
      /export async function getPhotoConsentStateForClient[\s\S]*?\n\}/,
    )?.[0] ?? "";

  it("the View-intake portal status filters is_live = true", () => {
    expect(photoView).not.toBe("");
    expect(photoView).toMatch(/\.eq\("is_live",\s*true\)/);
    expect(photoView).toMatch(/\.eq\("status",\s*"active"\)/);
  });

  it("the Treatment-Images photo status filters is_live = true", () => {
    expect(imagesState).not.toBe("");
    expect(imagesState).toMatch(/\.eq\("is_live",\s*true\)/);
    expect(imagesState).toMatch(/\.eq\("status",\s*"active"\)/);
  });

  it("the View-intake status does NOT collapse live forms with limit(1)", () => {
    expect(photoView).not.toMatch(/\.limit\(1\)/);
    expect(photoView).not.toMatch(/maybeSingle\(\)/);
  });

  it("it orders templates like the portal does, not by version", () => {
    expect(photoView).toMatch(/\.order\("created_at",\s*\{\s*ascending:\s*true\s*\}\)/);
  });
});
