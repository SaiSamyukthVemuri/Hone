import { createAdminClient } from "@/lib/supabase/admin-server";
import { requirePractitionerWithStudio } from "@/lib/supabase/queries";
import {
  OwnerOnlyNotice,
  SettingsViewHeading,
  STUDIO_WIDE_SCOPE,
} from "@/components/settings/view-heading";
import { TrackingProviderSelector } from "../../tracking/TrackingProviderSelector";
import {
  clearTrackingTokenAction,
  saveTrackingProviderConfigAction,
} from "../../tracking/actions";

type ProviderRow = {
  provider: string;
  enabled: boolean;
  browser_tag_id: string | null;
  test_event_code: string | null;
  server_token_last4: string | null;
  token_status: string;
};

export default async function MarketingAnalyticsPage() {
  const { practitioner, studio } = await requirePractitionerWithStudio();
  if (practitioner.role !== "owner") {
    return <OwnerOnlyNotice>Only studio owners can manage marketing &amp; analytics tracking.</OwnerOnlyNotice>;
  }

  const admin = createAdminClient();
  const { data } = await admin
    .from("studio_tracking_providers")
    .select(
      "provider, enabled, browser_tag_id, test_event_code, server_token_last4, token_status",
    )
    .eq("studio_id", studio.id);
  const meta =
    (data as ProviderRow[] | null)?.find((r) => r.provider === "meta") ?? null;

  return (
    <section className="flex flex-col gap-8">
      <SettingsViewHeading
        title="Marketing & analytics"
        scope={STUDIO_WIDE_SCOPE}
      >
        Optional. Connect your studio-owned marketing and analytics providers to
        measure bookings from your website and ads. Your provider accounts,
        pixels, and tokens are yours: Hone stores each token encrypted and only
        ever sends a minimal, non-clinical booking event, and only when a client
        has agreed to marketing tracking. Off unless you enable it.
        Meta is available now. Additional providers can be added later. This is
        a provider-agnostic integration, not a Meta-only
        feature. Choose a provider below to see its setup instructions.
      </SettingsViewHeading>

      <TrackingProviderSelector
        metaCurrent={
          meta
            ? {
                enabled: meta.enabled,
                browserTagId: meta.browser_tag_id,
                testEventCode: meta.test_event_code,
                tokenLast4: meta.server_token_last4,
                tokenStatus: meta.token_status,
              }
            : null
        }
        saveAction={saveTrackingProviderConfigAction}
        clearTokenAction={clearTrackingTokenAction}
      />
    </section>
  );
}
