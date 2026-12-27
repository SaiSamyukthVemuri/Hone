#!/usr/bin/env node

export const BROWSER_GROUPS = {
  smoke: {
    description: "fastest proof the app boots, auth works and the memory loop records",
    specs: ["core-memory-loop.spec.ts", "safe-willow-contract.spec.ts"],
  },
  sessions: {
    description: "sessions / treatment-memory charting",
    specs: [
      "ui06-dashboard-chrome.spec.ts",
      "charting-usability-polish.spec.ts",
      "care-provided.spec.ts",
      "charting-new-view.spec.ts",
      "unsaved-block-draft-restore.spec.ts",
      "client-budget-context.spec.ts",
      "clinical-notes.spec.ts",
      "press-during-page-change.spec.ts",
      "start-visit-warnings.spec.ts",
      "conditional-numbing-notes.spec.ts",
      "machine-first-charting.spec.ts",
      "machine-create-mode-journey.spec.ts",
      "machine-real-3g.spec.ts",
      "machine-switch-discards-draft.spec.ts",
      "machine-one-selector.spec.ts",
      "xcell-multiplex-visit.spec.ts",
      "multiplex-no-machine.spec.ts",
      "multiplex-new-area-ipad.spec.ts",
      "multiplex-copied-area-ipad.spec.ts",
      "machine-switches-senior-ipad.spec.ts",
      "default-machine-unit.spec.ts",
      "machine-mode-then-save.spec.ts",
      "machine-initial-save-retry.spec.ts",
      "copy-settings-machine-readings.spec.ts",
      "custom-area-commit.spec.ts",
      "galvanic-intensity-retirement.spec.ts",
      "multi-area-charting.spec.ts",
      "session-start-01-modality-ack.spec.ts",
      "session-start-01-latency-measure.spec.ts",
      "multi-area-charting-release.spec.ts",
      "observation-chips-loading.spec.ts",
      "observation-chips-save-cycle.spec.ts",
      "picoblend-precision.spec.ts",
      "probe-inventory-linkage-mobile.spec.ts",
      "probe-lot-history-autofill-mobile.spec.ts",
      "probe-lot-scope-and-copy-mobile.spec.ts",
      "probe-reselect-v11.spec.ts",
      "sterile-lot-used-up.spec.ts",
      "whole-session-copy.spec.ts",
      "blend-machine-order-mobile.spec.ts",
      "finish-appointment-mobile.spec.ts",
      "combined-today-workflow.spec.ts",
      "dashboard-memory-visibility.spec.ts",
      "dashboard-rebook-chart.spec.ts",
      "dashboard-treatment-memory-inline.spec.ts",
      "dashboard-current-client-card-status.spec.ts",
      "dashboard-day-navigation.spec.ts",
      "dashboard-selected-day-prep.spec.ts",
      "dashboard-all-pinned-notes.spec.ts",
      "dashboard-closed-row.spec.ts",
      "dashboard-last-treatment-closed.spec.ts",
      "dashboard-visit-card-actions.spec.ts",
      "dashboard-phone-overflow.spec.ts",
      "dashboard-attention-dismissal.spec.ts",
      "kept-checkout-press.spec.ts",
      "before-today-imported.spec.ts",
      "point-of-care-memory.spec.ts",
      "repeat-client-fast-charting.spec.ts",
      "multi-studio-session-start.spec.ts",
      "multi-studio-stale-tab.spec.ts",
    ],
  },
  intake: {
    description: "client intake capture and practitioner review",
    specs: [
      "intake-review-integrity.spec.ts",
      "intake-electrolysis-acknowledgement.spec.ts",
      "practitioner-assisted-intake.spec.ts",
      "intake-live-consent-forms.spec.ts",
      "intake-review-consent-visibility.spec.ts",
      "intake-diabetes-thyroid-subtypes.spec.ts",
      "intake-identity-journey.spec.ts",
    ],
  },
  portal: {
    description: "client portal and tokenised links",
    specs: [
      "ui05-native-confirm-retirement.spec.ts",
      "appointment-token-hash.spec.ts",
      "public-cancel-policy-change.spec.ts",
      "portal-consent-signing-integrity.spec.ts",
      "portal-rebook.spec.ts",
      "portal-cards-reschedule-notifications.spec.ts",
      "portal-v6-booking-steps.spec.ts",
      "portal-intake-reveal.spec.ts",
      "hon283-one-open-intake.spec.ts",
      "qa-p8-portal-journeys.spec.ts",
      "portal-rollout.spec.ts",
      "portal-session-identity.spec.ts",
      "personal-notes-bullets-mobile.spec.ts",
      "pinned-note-edit-mobile.spec.ts",
    ],
  },
  booking: {
    description: "public booking and appointment lifecycle",
    specs: [
      "ui01g-cluster-b-touch-floor.spec.ts",
      "client-booking-outside-hours.spec.ts",
      "any-available-booking.spec.ts",
      "same-day-warning.spec.ts",
      "studio-clock-old-browser.spec.ts",
      "book-next-available-fast.spec.ts",
      "public-booking-after-staff-change.spec.ts",
      "public-reschedule-v2.spec.ts",
      "ui03-blocked-reason.spec.ts",
      "manual-override-buffer-booking.spec.ts",
      "move-appointment-custom-time.spec.ts",
      "move-appointment-mobile-submit.spec.ts",
      "move-appointment-responsive.spec.ts",
      "move-dialog-feedback.spec.ts",
      "edit-appointment.spec.ts",
      "safe-willow-appointment-lifecycle.spec.ts",
      "create-plan-from-appointment.spec.ts",
      "new-client-waitlist.spec.ts",
      "waitlist-invitation-delivery-status.spec.ts",
      "waitlist-over-invite.spec.ts",
      "recipient-chooser-feedback.spec.ts",
      "waitlist-invite-anyway.spec.ts",
      "hon109-waitlist-lazy-rows.spec.ts",
      "settings-booking-error-param.spec.ts",
      "settings-booking-copy-mobile.spec.ts",
      "team-invite-receptionist.spec.ts",
      "settings-action-errors-mobile.spec.ts",
      "confirm-dialogs-mobile.spec.ts",
      "receptionist-onboarding-flow.spec.ts",
      "public-booking-error-containment.spec.ts",
      "public-booking-slot-read-failure.spec.ts",
      "twilio-egress-fake.spec.ts",
    ],
  },
  calendar: {
    description: "calendar surfaces, services and colours",
    specs: [
      "service-calendar-color-mobile.spec.ts",
      "service-discard-while-saving.spec.ts",
      "service-order-and-colors.spec.ts",
      "disinfectant-notification.spec.ts",
      "appointment-prep-memory.spec.ts",
      "calendar-week-starts-sunday.spec.ts",
      "calendar-find-time-window.spec.ts",
      "desk-calendar.spec.ts",
      "desk-finder-and-isolation.spec.ts",
      "receptionist-repeat-signin.spec.ts",
      "review-assignments-navigation.spec.ts",
      "review-link-solo-owner.spec.ts",
      "calendar-own-first.spec.ts",
      "calendar-day-layout.spec.ts",
      "calendar-feed-feedback.spec.ts",
      "quick-book-feedback.spec.ts",
      "appointment-detail-feedback.spec.ts",
      "appointment-notes-conflict.spec.ts",
      "calendar-day-layout-single.spec.ts",
      "team-day-view.spec.ts",
      "notifications-live-bell.spec.ts",
      "personal-sounds.spec.ts",
      "hon48-five-user-booking.spec.ts",
      "hon48-five-user-moves-blocks.spec.ts",
      "hon48-five-user-denial.spec.ts",
      "hon48-returning-client-lookup.spec.ts",
      "hon48-tablet-phone-selection.spec.ts",
      "hon48-week-month-per-user.spec.ts",
      "hon48-commit-visibility-timing.spec.ts",
    ],
  },
  owner_admin: {
    description: "owner/admin, onboarding, studio setup and capacity",
    specs: [
      "books-acceptance.spec.ts",
      "cancellation-fee-rules.spec.ts",
      "studio-country-currency.spec.ts",
      "tax-setup-guided.spec.ts",
      "us-toll-free-signup.spec.ts",
      "kappa-texting-setup.spec.ts",
      "canadian-texting.spec.ts",
      "commissions.spec.ts",
      "insurance.spec.ts",
      "disabled-button-feedback.spec.ts",
      "invitation-reconciliation.spec.ts",
      "invite-only.spec.ts",
      "email-code-sign-in.spec.ts",
      "studio-signup-alert.spec.ts",
      "paid-signup-purchase.spec.ts",
      "practitioner-journey.spec.ts",
      "practitioner-settings-boundary.spec.ts",
      "fett-photos-thumbnail-recovery.spec.ts",
      "treatment-image-upload-formats.spec.ts",
      "fett-photo-labels.spec.ts",
      "fett-photo-privacy.spec.ts",
      "fett-photo-upload-retry.spec.ts",
      "fett-client-portrait.spec.ts",
      "fett-session-photos-handoff.spec.ts",
      "owner-practice-capacity.spec.ts",
      "owner-only-catalog-edit.spec.ts",
      "client-profile-feedback.spec.ts",
      "client-profile-tabs.spec.ts",
      "hon306-booking-attribution.spec.ts",
      "client-profile-design.spec.ts",
      "financials-next-week.spec.ts",
      "statements-month-navigation.spec.ts",
      "owner-client-receipts.spec.ts",
      "unified-receipts.spec.ts",
      "portal-receipts-by-method.spec.ts",
      "portal-part-paid.spec.ts",
      "print-layout.spec.ts",
      "authenticated-route-error-containment.spec.ts",
      "dat-002-read-failure-refusal.spec.ts",
      "records-feedback.spec.ts",
      "records-rows-feedback.spec.ts",
      "perceived-speed.spec.ts",
      "hon109-analytics-feedback.spec.ts",
      "hon109-analytics-filters-applied.spec.ts",
      "resp-client-intake-01-nav-ack.spec.ts",
      "ui-r01-interaction-foundations.spec.ts",
      "ui-r02-danger-press.spec.ts",
      "section-press.spec.ts",
      "ux01-quick-wins.spec.ts",
      "ui02-status-text-equivalent.spec.ts",
      "ui04-unarchive-pending.spec.ts",
      "clients-directory-journey.spec.ts",
      "clients-directory-without-groups.spec.ts",
      "client-profile-save.spec.ts",
      "client-note-drafts.spec.ts",
      "client-form-feedback.spec.ts",
      "client-form-saved-inline.spec.ts",
      "fett-photos-touch-floor.spec.ts",
      "new-studio-wizard.spec.ts",
      "onboarding.spec.ts",
      "quick-import.spec.ts",
      "welcome-email-admin.spec.ts",
      "consent-templates-feedback.spec.ts",
      "consent-ask-to-sign.spec.ts",
      "email-template-two-tabs.spec.ts",
      "admin-nav-feedback.spec.ts",
      "availability-hours-editor.spec.ts",
      "availability-feedback.spec.ts",
      "pending-states-mobile.spec.ts",
      "webkit-time-input-key-probe.spec.ts",
      "practitioner-availability-compat.spec.ts",
      "assigned-practitioner-mail.spec.ts",
      "practitioner-booking-studio-b.spec.ts",
      "practitioner-quick-book-studio-b.spec.ts",
      "practitioner-reassignment-studio-b.spec.ts",
      "practitioner-schedule-owner.spec.ts",
      "practitioner-schedule-studio-b.spec.ts",
      "my-availability.spec.ts",
      "practitioner-hours-switch.spec.ts",
    ],
  },
  marketing: {
    description: "public marketing site",
    specs: [
      "marketing-homepage.spec.ts",
      "marketing-pages.spec.ts",
      "public-pages-contact-faq-mobile.spec.ts",
      "marketing-homepage-film.spec.ts",
      "public-lead-forms.spec.ts",
      "back-to-top.spec.ts",
    ],
  },
  responsive: {
    description: "cross-cutting responsive behaviour",
    specs: [
      "mobile-ux.spec.ts",
      "header-cluster-fit.spec.ts",
      "signout-session-destruction.spec.ts",
      "signout-acknowledgement.spec.ts",
      "hon124-nav-booking-mobile.spec.ts",
      "hon124-hover-states.spec.ts",
    ],
  },
  google: {
    description: "Google Calendar surfaces (fake Google)",
    specs: ["google-calendar-connection.spec.ts", "google-calendar-integrations.spec.ts"],
  },
};

import { fileURLToPath } from "node:url";
import { buildImportGraph, reachingEntries } from "./import-graph.mjs";

export const EXTENDED = "__extended__";

const SHARED_PATTERNS = [
  /^\.github\/workflows\//,
  /^scripts\/(classify-changes|browser-groups|import-graph|ci-plan|test-dependencies|docs-paths|verify-prepush)\.mjs$/,
  /^e2e\/helpers\//,
  /^playwright\.config\./,
  /^lib\/supabase\//,
  /^lib\/auth\//,
  /^middleware\./,
  /^app\/layout\.tsx$/,
  /^app\/globals\.css$/,
  /^components\/(ui|layout|shell)\//,
  /^package(-lock)?\.json$/,
  /^tsconfig/,
  /^next\.config\./,
];

export const PUBLIC_BOOKING_SPECS = [
  "any-available-booking.spec.ts",
  "appointment-token-hash.spec.ts",
  "book-next-available-fast.spec.ts",
  "canadian-texting.spec.ts",
  "core-memory-loop.spec.ts",
  "dashboard-treatment-memory-inline.spec.ts",
  "hon124-nav-booking-mobile.spec.ts",
  "mobile-ux.spec.ts",
  "move-appointment-custom-time.spec.ts",
  "move-appointment-mobile-submit.spec.ts",
  "move-appointment-responsive.spec.ts",
  "new-client-waitlist.spec.ts",
  "new-studio-wizard.spec.ts",
  "onboarding.spec.ts",
  "perceived-speed.spec.ts",
  "portal-cards-reschedule-notifications.spec.ts",
  "hon283-one-open-intake.spec.ts",
  "portal-intake-reveal.spec.ts",
  "portal-rollout.spec.ts",
  "portal-session-identity.spec.ts",
  "portal-v6-booking-steps.spec.ts",
  "public-booking-after-staff-change.spec.ts",
  "public-booking-error-containment.spec.ts",
  "public-booking-slot-read-failure.spec.ts",
  "public-cancel-policy-change.spec.ts",
  "public-pages-contact-faq-mobile.spec.ts",
  "public-reschedule-v2.spec.ts",
  "qa-p8-portal-journeys.spec.ts",
  "safe-willow-appointment-lifecycle.spec.ts",
  "safe-willow-contract.spec.ts",
  "twilio-egress-fake.spec.ts",
  "ui-r01-interaction-foundations.spec.ts",
  "ui03-blocked-reason.spec.ts",
  "studio-clock-old-browser.spec.ts",
];

export const VITEST_TEST_FILE = /^tests\/.+\.test\.tsx?$/;

export const PUBLIC_BOOKING_PATTERNS = [/^app\/book\//, /^lib\/booking\//];

const PATH_TO_GROUP = [
  { group: "owner_admin", patterns: [/^app\/\(app\)\/(financials\/commissions|earnings|settings\/team\/commissions)\//, /^lib\/commissions\//] },
  { group: "owner_admin", patterns: [/^app\/\(app\)\/financials\/books\//, /^(lib|components)\/practice-finance\//, /^lib\/vendor\/freshbos\//] },
  { group: "intake", patterns: [/intake/i] },
  { group: "portal", patterns: [/portal/i, /pinned[-_]?note/i, /personal[-_]?note/i] },
  { group: "booking", patterns: [/booking/i, /appointments?/i, /reschedule/i, /\bbook\b/i, /treatment-plans/i] },
  { group: "sessions", patterns: [/sessions?\//i, /charting/i, /electrolysis/i, /laser/i, /session[-_]?block/i, /probe/i, /observation[-_]?chip/i, /treatment[-_]?memory/i, /clinical[-_]?note/i, /appointment[-_]?prep[-_]?memory[-_]?card/i] },
  { group: "sessions", patterns: [/^lib\/machines\/(?!legacy-machine\.ts$|profile-contract\.ts$|apilus-3g\.ts$|capture-chronology\.ts$|catalogue\.ts$|charting\.ts$|display-name\.ts$|entry-policy\.ts$|machine-queries\.ts$|profile-machine-setups\.ts$|recorded-summary\.ts$|save-attempt\.ts$|selection\.ts$|slice-gate\.ts$|validate-reading\.ts$|xcell-pur\.ts$)/, /^components\/machines\//, /^app\/\(app\)\/settings\/machines\//] },
  { group: "owner_admin", patterns: [/^app\/\(app\)\/financials\/analytics\//] },
  { group: "owner_admin", patterns: [/^app\/\(app\)\/(insurance|settings\/insurance)\//, /^(lib|components)\/insurance\//] },
  { group: "calendar", patterns: [/^app\/\(desk\)\//] },
  { group: "booking", patterns: [/^app\/\(desk\)\//] },
  { group: "calendar", patterns: [/calendar/i, /\bservices?\b/i, /disinfectant/i] },
  { group: "owner_admin", patterns: [/^app\/\(app\)\/dashboard\/capacity\//, /owner-capacity/i, /owner-practice-capacity/i, /statements-month-navigation/i, /financials-next-week/i, /^app\/\(app\)\/financials\/[^/]+\.tsx$/, /^app\/\(app\)\/financials\/overview\//, /projected-revenue/i, /^lib\/finance\/booked-ahead/, /onboarding/i, /invitation/i, /invite/i, /\badmin\b/i, /practitioner/i, /studio/i, /import/i] },
  { group: "marketing", patterns: [/^app\/\(marketing\)/, /marketing/i] },
  { group: "google", patterns: [/google[-_]?calendar/i] },
  { group: "responsive", patterns: [/mobile/i, /responsive/i] },
];

export function specsForGroups(groups) {
  if (groups.includes(EXTENDED)) return null;
  const out = new Set();
  for (const g of groups) {
    for (const s of BROWSER_GROUPS[g]?.specs ?? []) out.add(s);
  }
  return [...out].sort();
}

// Constraint: public ubuntu-24.04 runner = 4 vCPUs; the shard job nproc guard refuses fewer.
export const BROWSER_RUNNER_VCPUS = 4;

// Constraint: each worker chain (chromium + next-server + postgres) needs ~2 cores, measured.
export const BROWSER_WORKERS = Math.max(1, Math.floor(BROWSER_RUNNER_VCPUS / 2));

export const TARGETED_SPECS_PER_SHARD = 25 * BROWSER_WORKERS;

// Constraint: worst suite 56.9 min at 2 workers / 3 + 8.5 setup + native 3G = ~30.5 min < 35 ceiling.
export const EXTENDED_SHARDS = 3;

export function browserShardTotal({ extended, specCount }) {
  if (extended) return EXTENDED_SHARDS;
  const wanted = Math.ceil(specCount / TARGETED_SPECS_PER_SHARD);
  return Math.max(1, Math.min(specCount, EXTENDED_SHARDS, wanted));
}

export const VERIFIED_ROUTES = [/^app\/\(app\)\/financials\/analytics\//, /^app\/\(desk\)\//];
const REPO_ROOT = fileURLToPath(new URL("..", import.meta.url));
const graphs = new Map();
const graphFor = (root) => {
  if (!graphs.has(root)) graphs.set(root, buildImportGraph(root));
  return graphs.get(root);
};
const pathGroupsOf = (f) => {
  const g = new Set();
  if (SHARED_PATTERNS.some((re) => re.test(f))) return g;
  for (const rule of PATH_TO_GROUP) if (rule.patterns.some((re) => re.test(f))) g.add(rule.group);
  if (PUBLIC_BOOKING_PATTERNS.some((re) => re.test(f))) {
    for (const [name, def] of Object.entries(BROWSER_GROUPS)) if (def.specs.some((spec) => PUBLIC_BOOKING_SPECS.includes(spec))) g.add(name);
  }
  return g;
};

export function deriveGroupsFromGraph(file, root = REPO_ROOT) {
  if (!/^(app|components|lib|hooks)\//.test(file) || !/\.(ts|tsx)$/.test(file)) return null;
  const graph = graphFor(root);
  if (!graph.files.has(file)) return null;
  const { entries, outside } = reachingEntries(graph, file);
  if (outside.length > 0 || entries.length === 0) return null;
  if (!entries.every((e) => VERIFIED_ROUTES.some((re) => re.test(e)))) return null;
  const groups = new Set();
  for (const e of entries) {
    const g = pathGroupsOf(e);
    if (g.size === 0) return null;
    for (const x of g) groups.add(x);
  }
  return groups;
}

export function selectBrowserGroups(files, opts = {}) {
  const list = (files ?? []).map((f) => f.trim()).filter(Boolean);
  if (list.length === 0) {
    return { groups: [EXTENDED], extended: true, reason: "no detectable diff: failing safe to extended coverage" };
  }

  const NON_BROWSER = [/^docs\//, /\.md$/, /^supabase\/migrations\//, /^tests\/(db|migrations|security|audits|scripts|ci)\//, VITEST_TEST_FILE];
  if (list.every((f) => NON_BROWSER.some((re) => re.test(f)))) {
    return { groups: [], extended: false, reason: "docs / ledger / migration / unit-test-only, no browser coverage needed" };
  }
  const pathList = list.filter((f) => !VITEST_TEST_FILE.test(f));

  const shared = list.filter((f) => SHARED_PATTERNS.some((re) => re.test(f)));
  if (shared.length > 0) {
    return {
      groups: [EXTENDED],
      extended: true,
      reason: `shared browser/app infrastructure changed (${shared[0]}), a shared helper can affect any workflow, so filename proximity is not enough`,
    };
  }

  const groups = new Set();
  const why = [];
  for (const f of pathList) {
    for (const rule of PATH_TO_GROUP) {
      if (rule.patterns.some((re) => re.test(f))) {
        if (!groups.has(rule.group)) why.push(`${rule.group} <- ${f}`);
        groups.add(rule.group);
      }
    }
  }

  const publicBookingChanged = pathList.find((f) => PUBLIC_BOOKING_PATTERNS.some((re) => re.test(f)));
  if (publicBookingChanged) {
    for (const [g, def] of Object.entries(BROWSER_GROUPS)) {
      if (def.specs.some((spec) => PUBLIC_BOOKING_SPECS.includes(spec))) {
        if (!groups.has(g)) why.push(`${g} <- ${publicBookingChanged} (public booking surface)`);
        groups.add(g);
      }
    }
  }

  for (const f of list) {
    const base = f.startsWith("e2e/") ? f.slice(4) : null;
    if (!base) continue;
    for (const [g, def] of Object.entries(BROWSER_GROUPS)) {
      if (def.specs.includes(base)) {
        if (!groups.has(g)) why.push(`${g} <- ${f}`);
        groups.add(g);
      }
    }
  }

  const unattributed = list.filter((f) => {
    if (!/^(app|components|lib|hooks)\//.test(f) || PATH_TO_GROUP.some((rule) => rule.patterns.some((re) => re.test(f)))) return false;
    const derived = deriveGroupsFromGraph(f, opts.root ?? REPO_ROOT);
    if (!derived) return true;
    for (const g of derived) {
      if (!groups.has(g)) why.push(`${g} <- ${f} (import graph)`);
      groups.add(g);
    }
    return false;
  });
  if (unattributed.length > 0) {
    return {
      groups: [EXTENDED],
      extended: true,
      reason: `application code changed that matches no browser group (${unattributed[0]}), failing safe to extended coverage`,
    };
  }

  if (groups.size === 0) {
    return { groups: [], extended: false, reason: "no browser-affecting paths" };
  }

  groups.add("smoke");
  return { groups: [...groups].sort(), extended: false, reason: why.join("; ") };
}

if (process.argv[1] && process.argv[1].endsWith("browser-groups.mjs")) {
  const files = process.argv.slice(2);
  const r = selectBrowserGroups(files);
  console.log(JSON.stringify({ ...r, specs: specsForGroups(r.groups) }, null, 2));
}
