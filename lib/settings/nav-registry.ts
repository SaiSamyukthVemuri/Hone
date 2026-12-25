import { WAITLIST_PATH } from "@/lib/waitlist/paths";
import "server-only";
import { cache } from "react";
import { commissionAccess } from "@/lib/commissions/server";
import { COMMISSION_SETTINGS_PATH } from "@/lib/commissions/words";
import { studioTaxesEnabled } from "@/lib/billing/tax/settings-card-server";
import { resolveSettingsNavWithReachable } from "./nav";

import { launchNav } from "@/app/(app)/settings/launch/nav";
import { calendarNav } from "@/app/(app)/settings/calendar/nav";
import { getNewClientAdmissionMode } from "@/lib/booking/new-client-admission";
import { newClientWaitlistCommitIsDurable } from "@/lib/booking/new-client-waitlist-durability-bridge";
import { insuranceAccess } from "@/lib/insurance/server";
import { INSURANCE_SETTINGS_PATH } from "@/lib/insurance/words";
import { createClient } from "@/lib/supabase/server";
import { hasActiveWaitlistEntries } from "@/lib/waitlist/operator-queue-presence";
import { ownerCanChoosePlan, readFreeAccessNotice } from "@/lib/commercial/owner-agreement";
import { readNewOffer } from "@/lib/commercial/new-offer";
import { readOwnerBilling } from "@/lib/subscriptions/owner-billing";
import { billingRuntimeEnabled } from "@/lib/subscriptions/plans";
import type { SettingsNavContext, SettingsNavEntry } from "./nav";

const BOTH = ["owner", "practitioner"] as const;
const OWNER = ["owner"] as const;

export const waitlistVisible: NonNullable<SettingsNavEntry["visibleWhen"]> = async (ctx) => {
  if (ctx.role !== "owner") return false;
  const hasEntries = createClient()
    .then((supabase) => hasActiveWaitlistEntries(supabase, ctx.studio.id))
    .catch(() => false);
  const admission = await getNewClientAdmissionMode(ctx.studio);
  const waitlistLive = newClientWaitlistCommitIsDurable(admission, ctx.studio.slug);
  return waitlistLive || (await hasEntries);
};

export async function showWaitlistInPrimaryNav(ctx: SettingsNavContext): Promise<boolean> {
  try {
    return (await waitlistVisible(ctx)) === true;
  } catch {
    return false;
  }
}

export const SETTINGS_NAV: ReadonlyArray<SettingsNavEntry> = [
  ...launchNav,
  {
    id: "getting-started",
    group: "setup",
    label: "Getting started",
    href: "/getting-started",
    roles: OWNER,
    order: 20,
  },
  {
    id: "profile",
    group: "personal",
    label: "Profile",
    href: "/settings/profile",
    roles: BOTH,
    children: [
      { id: "profile-details", label: "Personal details", href: "/settings/profile" },
      { id: "profile-availability", label: "My availability", href: "/settings/my-availability" },
      { id: "profile-sounds", label: "Sounds", href: "/settings/sounds" },
    ],
    order: 10,
  },
  ...calendarNav,
  {
    id: "studio",
    group: "studio",
    label: "Studio",
    href: "/settings/studio",
    roles: OWNER,
    children: [
      { id: "studio-details", label: "Studio details", href: "/settings/studio/details" },
      { id: "studio-email", label: "Email notifications", href: "/settings/studio/email" },
      { id: "studio-client-portal", label: "Client portal", href: "/settings/studio/client-portal" },
      { id: "studio-client-self-service", label: "Client self-service", href: "/settings/studio/client-self-service" },
    ],
    order: 10,
  },
  {
    id: "forms",
    group: "studio",
    label: "Forms & postcare",
    href: "/settings/forms",
    roles: OWNER,
    children: [
      { id: "forms-postcare", label: "Postcare", href: "/settings/forms/postcare", roles: OWNER },
      { id: "forms-intake-preview", label: "Intake form preview", href: "/settings/forms/intake-preview", roles: OWNER },
      { id: "forms-cancellation-policy", label: "Cancellation and no-show policy", href: "/settings/forms/cancellation-policy", roles: OWNER },
    ],
    order: 20,
  },
  { id: "messages-overview", group: "studio", label: "Client messages", href: "/settings/messages", roles: OWNER, order: 24 },
  { id: "studio-email-templates", group: "studio", label: "Email templates", href: "/settings/messages/email-templates", roles: OWNER, order: 25 },
  { id: "team", group: "studio", label: "Team", href: "/settings/team", roles: OWNER, order: 30 },
  {
    id: "commissions",
    group: "studio",
    label: "Commissions",
    href: COMMISSION_SETTINGS_PATH,
    roles: OWNER,
    visibleWhen: async ({ studio }) => (await commissionAccess(studio.id)).available,
    reachableWhenHidden: false,
    order: 31,
  },
  {
    id: "booking",
    group: "studio",
    label: "Booking",
    href: "/settings/booking",
    roles: OWNER,
    children: [
      { id: "booking-link", label: "Booking link", href: "/settings/booking/link" },
      { id: "booking-window", label: "Booking window", href: "/settings/booking/window" },
    ],
    order: 40,
  },
  {
    id: "waitlist",
    group: "studio",
    label: "Waitlist",
    href: WAITLIST_PATH,
    roles: OWNER,
    visibleWhen: waitlistVisible,
    order: 50,
  },
  { id: "availability", group: "studio", label: "Availability", href: "/settings/availability", roles: OWNER, order: 60 },
  { id: "services", group: "studio", label: "Services", href: "/settings/services", roles: OWNER, order: 70 },
  { id: "machines", group: "studio", label: "Machines", href: "/settings/machines", roles: OWNER, order: 80 },
  { id: "care-shortcuts", group: "studio", label: "Care shortcuts", href: "/settings/care-shortcuts", roles: OWNER, order: 85 },
  { id: "consent", group: "studio", label: "Consent forms", href: "/settings/consent", roles: OWNER, order: 90 },
  {
    id: "insurance",
    group: "studio",
    label: "Insurance",
    href: INSURANCE_SETTINGS_PATH,
    roles: OWNER,
    visibleWhen: async ({ studio }) => (await insuranceAccess(studio.id)).available,
    reachableWhenHidden: false,
    order: 95,
  },
  {
    id: "payments",
    group: "studio",
    label: "Payments",
    href: "/settings/payments",
    roles: OWNER,
    children: [
      { id: "payments-setup", label: "Payment setup", href: "/settings/payments/setup" },
      { id: "payments-country", label: "Country & currency", href: "/settings/payments/country" },
      {
        id: "payments-taxes",
        label: "Taxes",
        href: "/settings/payments/taxes",
        roles: OWNER,
        visibleWhen: ({ studio }) => studioTaxesEnabled(studio.id),
      },
      { id: "payments-card-on-file", label: "Card-on-file readiness", href: "/settings/payments/card-on-file" },
      { id: "payments-fees", label: "Cancellation & no-show fees", href: "/settings/payments/fees" },
    ],
    order: 100,
  },
  {
    id: "subscription",
    group: "studio",
    label: "Subscription",
    href: "/settings/subscription",
    roles: OWNER,
    visibleWhen: async ({ studio }) => {
      if (billingRuntimeEnabled(process.env)) {
        const { billing, error } = await readOwnerBilling(studio.id);
        if (billing || error) return true;
      }
      return (await ownerCanChoosePlan()) || (await readFreeAccessNotice(studio.id)) !== null || (await readNewOffer(studio.id)).offer !== null;
    },
    reachableWhenHidden: false,
    order: 105,
  },
  {
    id: "integrations",
    group: "studio",
    label: "Integrations",
    href: "/settings/integrations",
    roles: OWNER,
    children: [
      { id: "integrations-google", label: "Google Calendar", href: "/settings/integrations/google-calendar" },
      { id: "integrations-sms", label: "Text messages", href: "/settings/integrations/text-messaging" },
      { id: "integrations-marketing", label: "Marketing & analytics", href: "/settings/integrations/marketing" },
    ],
    order: 110,
  },
  { id: "import", group: "studio", label: "Import", href: "/settings/import", roles: OWNER, order: 130 },
  { id: "data", group: "studio", label: "Data", href: "/settings/data", roles: OWNER, order: 140 },
  { id: "support-access", group: "studio", label: "Support access", href: "/settings/support-access", roles: OWNER, order: 150 },
];

export const getSettingsNavigation = cache(
  (role: SettingsNavContext["role"], studio: SettingsNavContext["studio"]) =>
    resolveSettingsNavWithReachable(SETTINGS_NAV, { role, studio }),
);
