/**
 * GOLDEN SPEC: a client opens the portal from a magic link and signs a consent form.
 *
 * Models (no RPCs on this path: direct service-role writes):
 *   lib/portal/magic-link.ts issuePortalMagicLink ............. portal flag checked, random token, only its SHA-256 stored, TTL
 *   app/portal/verify/[token]/actions.ts verifyPortalMagicLinkAction
 *     read side ...... lookup by token_hash, refuse consumed / expired, refuse archived or re-addressed client, refuse portal off
 *     consume side ... ONE conditional UPDATE: consumed_at is null AND expires_at > now; only the winner gets a session
 *   lib/consent/sign-consent-form.ts recordConsentSignature
 *     archived re-check, four-clause template lookup (id + studio + is_live + status=active),
 *     render-time hash comparand (title, body, version), separate form_type comparand, server-owned photo response, INSERT only
 *   0060 client_consent_signatures_response_check .............. the response domain
 *
 * The verify POST is split into its read and its conditional consume, with time, the portal flag and the
 * client's archive able to move in between, and two concurrent POSTs per link: that is the race the
 * conditional UPDATE exists for. Without the split, dropping `.is("consumed_at", null)` or
 * `.gt("expires_at", ...)` from the UPDATE would break nothing in the model.
 *
 * NOT an invariant, recorded as found: the portal flag and the client's archive are read BEFORE the
 * conditional UPDATE and not re-checked inside it, so a flag flip or an archive landing between the two
 * can still burn the link and create a session. The session is harmless while archived because every
 * session read (lib/portal/session.ts) and recordConsentSignature re-check archived_at; the portal flag
 * is re-read by the portal pages. The model lets both happen and asserts only what the code guarantees.
 *
 * Two machines, because their product is too large to explore under the 3 s test budget and they share
 * nothing but the session: `magicLinkModel` proves how a session comes to exist, `consentModel` takes a
 * live session as an input it can gain and lose at any time. Bounds: two links with two concurrent verify
 * POSTs each; two template versions and two signatures.
 */
import type { Machine } from "../machine";

export const RESPONSES = ["accepted", "denied"] as const;
export type Response = (typeof RESPONSES)[number];
export const FORM_TYPES = ["general", "photo_consent"] as const;
export type FormType = (typeof FORM_TYPES)[number];

const MAX_LINKS = 2;
const MAX_INFLIGHT = 2;
const MAX_VERSION = 2;
const MAX_SIGS = 2;

export interface Link {
  consumed: boolean;
  /** expires_at has passed */
  expired: boolean;
  /** verify POSTs that passed the read-side checks and have not yet run the conditional UPDATE */
  inflight: number;
  /** sessions this link created */
  sessions: number;
  /** a session was created from this link after its expires_at */
  grantedAfterExpiry: boolean;
}

export interface LinkWorld {
  links: Link[];
  portalOn: boolean;
  archived: boolean;
}

const setLink = (w: LinkWorld, i: number, patch: Partial<Link>): LinkWorld => ({ ...w, links: w.links.map((l, j) => (j === i ? { ...l, ...patch } : l)) });
const eachLink = (w: LinkWorld, f: (l: Link, i: number) => LinkWorld | null): LinkWorld[] => w.links.flatMap((l, i) => f(l, i) ?? []);
const freshLink = (): Link => ({ consumed: false, expired: false, inflight: 0, sessions: 0, grantedAfterExpiry: false });

/**
 * The conditional UPDATE: .update({ consumed_at }).eq(id).is("consumed_at", null).gt("expires_at", now).
 * Zero rows bounces the POST with no session. `guards` exists only for must-fail mutants.
 */
export function consume(l: Link, guards: { consumedAtIsNull: boolean; notExpired: boolean } = { consumedAtIsNull: true, notExpired: true }): Partial<Link> {
  const rows = (!guards.consumedAtIsNull || !l.consumed) && (!guards.notExpired || !l.expired);
  if (!rows) return { inflight: l.inflight - 1 };
  return { inflight: l.inflight - 1, consumed: true, sessions: l.sessions + 1, grantedAfterExpiry: l.grantedAfterExpiry || l.expired };
}

export const magicLinkModel: Machine<LinkWorld> = {
  name: "portal-magic-link",
  init: [{ links: [], portalOn: true, archived: false }],
  actions: [
    // issuePortalMagicLink: studioPortalAccess first; a portal-off studio gets no link
    { name: "issueLink", next: (w) => (w.portalOn && w.links.length < MAX_LINKS ? [{ ...w, links: [...w.links, freshLink()] }] : []) },
    { name: "linkExpires", next: (w) => eachLink(w, (l, i) => (!l.expired ? setLink(w, i, { expired: true }) : null)) },
    {
      name: "verifyRead",
      next: (w) => eachLink(w, (l, i) => (!l.consumed && !l.expired && !w.archived && w.portalOn && l.inflight < MAX_INFLIGHT ? setLink(w, i, { inflight: l.inflight + 1 }) : null)),
    },
    { name: "verifyConsume", next: (w) => eachLink(w, (l, i) => (l.inflight === 0 ? null : setLink(w, i, consume(l)))) },
    { name: "togglePortal", next: (w) => [{ ...w, portalOn: !w.portalOn }] },
    { name: "toggleArchive", next: (w) => [{ ...w, archived: !w.archived }] },
  ],
  invariants: [
    { name: "LinkGrantsAtMostOneSession", holds: (w) => w.links.every((l) => l.sessions <= 1) },
    { name: "ExpiredLinkNeverGrants", holds: (w) => w.links.every((l) => !l.grantedAfterExpiry) },
    { name: "SessionOnlyFromConsumedLink", holds: (w) => w.links.every((l) => l.sessions === (l.consumed ? 1 : 0)) },
  ],
};

/** What the client's browser rendered: the comparands it posts back. */
export interface Render {
  version: number;
  formType: FormType;
}

/** One client_consent_signatures row, with the facts at the moment it was written. */
export interface Sig {
  version: number;
  renderedVersion: number;
  response: Response;
  /** what the client actually chose (only meaningful for a photo-consent render) */
  choice: Response;
  renderedFormType: FormType;
  clientArchived: boolean;
  templateSignable: boolean;
}

export interface ConsentWorld {
  /** a client_portal_sessions cookie that is neither revoked nor expired (it outlives an archive by design) */
  sessionLive: boolean;
  archived: boolean;
  template: { version: number; formType: FormType; live: boolean };
  render: Render | null;
  sigs: Sig[];
}

/** The four-clause lookup: is_live and status = 'active' collapsed to one flag. */
const signable = (w: ConsentWorld) => w.template.live;

export type SignGuard = "archived" | "lookup" | "hash" | "formType";

/**
 * recordConsentSignature, given the posted comparands and the client's choice. Returns null when it refuses.
 * `drop` removes one guard: it exists only so the test can build must-fail mutants from the same code.
 */
export function sign(w: ConsentWorld, choice: Response, drop: SignGuard | null = null): ConsentWorld | null {
  const r = w.render;
  if (r === null || w.sigs.length >= MAX_SIGS) return null;
  if (!w.sessionLive) return null; // the portal action resolves identity from the session first
  if (drop !== "archived" && w.archived) return null; // the archived re-check
  if (drop !== "lookup" && !signable(w)) return null; // four-clause lookup
  if (drop !== "hash" && r.version !== w.template.version) return null; // stale_template: hash of (title, body, version)
  if (drop !== "formType" && r.formType !== w.template.formType) return null; // stale_form_type
  if (r.formType !== "photo_consent" && choice !== "accepted") return null; // a non-photo form offers no choice
  const response: Response = w.template.formType === "photo_consent" ? choice : "accepted";
  const sig: Sig = { version: w.template.version, renderedVersion: r.version, response, choice, renderedFormType: r.formType, clientArchived: w.archived, templateSignable: signable(w) };
  return { ...w, sigs: [...w.sigs, sig] };
}

export const consentModel: Machine<ConsentWorld> = {
  name: "portal-consent",
  init: FORM_TYPES.map((formType) => ({ sessionLive: false, archived: false, template: { version: 1, formType, live: true }, render: null, sigs: [] })),
  actions: [
    // magicLinkModel's verifyConsume; the session ends by logout (revoked_at) or its 7-day expires_at
    { name: "sessionStarts", next: (w) => (!w.sessionLive ? [{ ...w, sessionLive: true }] : []) },
    { name: "sessionEnds", next: (w) => (w.sessionLive ? [{ ...w, sessionLive: false }] : []) },
    { name: "toggleArchive", next: (w) => [{ ...w, archived: !w.archived }] },
    {
      name: "render",
      next: (w) => (w.sessionLive && !w.archived && signable(w) ? [{ ...w, render: { version: w.template.version, formType: w.template.formType } }] : []),
    },
    // updateConsentTemplateAction rewrites title/body and always bumps version
    { name: "editTemplate", next: (w) => (w.template.version < MAX_VERSION ? [{ ...w, template: { ...w.template, version: w.template.version + 1 } }] : []) },
    // a same-studio member can PATCH form_type directly (0057 grants UPDATE with no column list): the hash does not move
    { name: "patchFormType", next: (w) => [{ ...w, template: { ...w.template, formType: w.template.formType === "general" ? "photo_consent" : "general" } }] },
    { name: "toggleLive", next: (w) => [{ ...w, template: { ...w.template, live: !w.template.live } }] },
    { name: "sign", next: (w) => RESPONSES.flatMap((c) => sign(w, c) ?? []) },
  ],
  invariants: [
    { name: "ResponseInDomain", holds: (w) => w.sigs.every((s) => (RESPONSES as readonly string[]).includes(s.response)) },
    { name: "SignatureBindsToRenderedVersion", holds: (w) => w.sigs.every((s) => s.version === s.renderedVersion) },
    { name: "PhotoChoiceHonoured", holds: (w) => w.sigs.every((s) => s.renderedFormType !== "photo_consent" || s.response === s.choice) },
    { name: "NoSignatureWhileArchived", holds: (w) => w.sigs.every((s) => !s.clientArchived) },
    { name: "OnlyLiveTemplatesAreSigned", holds: (w) => w.sigs.every((s) => s.templateSignable) },
  ],
};
