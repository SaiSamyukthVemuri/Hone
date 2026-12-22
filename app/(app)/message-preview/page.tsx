import { Suspense } from "react";

import { OwnerOnlyNotice } from "@/components/settings/view-heading";
import { PendingLink } from "@/components/pending-link";
import { buttonClasses } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { ErrorState } from "@/components/ui/feedback-state";
import { PageHeader } from "@/components/ui/page-header";
import { getNewClientAdmissionMode, invitedBookingRefusalKind } from "@/lib/booking/new-client-admission";
import { getActiveServices } from "@/lib/booking/queries";
import { resolveTimeFormat, utcInstantFromLocal } from "@/lib/booking/tz";
import { consentRequestEmailEnabled } from "@/lib/consent/consent-request-gate";
import { dateBounds, readChoices } from "@/lib/message-preview/choices";
import { describeJourney } from "@/lib/message-preview/copy";
import { buildJourney } from "@/lib/message-preview/journey";
import { isValidTimeZone } from "@/lib/studios/new-studio";
import { outboundSmsFence } from "@/lib/sms/twilio";
import { inferStripeLivemode } from "@/lib/stripe/server";
import { requirePractitionerWithStudio } from "@/lib/supabase/queries";
import type { Studio } from "@/lib/types/database";
import { JourneyChoices } from "./JourneyChoices";
import { JourneySkeleton } from "./JourneySkeleton";
import { JourneyView } from "./JourneyView";

export const metadata = { title: "Message preview" };

type Search = Record<string, string | string[] | undefined>;

async function Preview({ studio, search }: { studio: Studio; search: Search }) {
  if (!isValidTimeZone(studio.timezone)) {
    return <ErrorState title="Your studio's time zone could not be read." description="Hone needs it to work out when messages go." retry={{ href: "/settings/studio/details" }} retryLabel="Studio details" />;
  }
  const loaded = await Promise.all([getActiveServices(studio.id, { includePrices: false }), getNewClientAdmissionMode(studio)]).catch(() => null);
  if (!loaded) {
    return <ErrorState title="Your services could not be loaded." description="Nothing was changed or sent." retry={{ href: "/message-preview" }} />;
  }
  const [services, admission] = loaded;
  const nowMs = Date.now();
  const choices = readChoices(search, services.map((s) => s.id), nowMs, studio.timezone);
  const service = choices && services.find((s) => s.id === choices.serviceId);
  if (!choices || !service) {
    return (
      <EmptyState
        title="Add a service first."
        description="The preview shows the messages for one of your services."
        headingLevel={2}
        action={<PendingLink href="/settings/services" pendingLabel="Loading services…" className={buttonClasses({ variant: "primary" })}>Add a service</PendingLink>}
      />
    );
  }
  const journey = buildJourney({
    studio,
    admission: admission.ok ? admission.mode : "unknown",
    invitedMayBook: (await invitedBookingRefusalKind(admission)) === null,
    service: { name: service.name, modality: service.modality, hasPreCare: Boolean(service.pre_care_instructions?.trim()) },
    path: choices.path,
    startsAtMs: utcInstantFromLocal(choices.date, choices.time, studio.timezone).getTime(),
    nowMs,
    intake: choices.intake,
    agreedToTexts: choices.agreedToTexts,
    textsHeld: !outboundSmsFence().allowed,
    canAsk: { toSign: consentRequestEmailEnabled(), recordedReceipt: !inferStripeLivemode() },
  });
  const view = describeJourney(journey, choices.path, { timezone: studio.timezone, timeFormat: resolveTimeFormat(studio) });
  return (
    <JourneyChoices choices={choices} services={services.map(({ id, name }) => ({ id, name }))} bounds={dateBounds(nowMs, studio.timezone)}>
      <JourneyView view={view} />
    </JourneyChoices>
  );
}

export default async function MessagePreviewPage({ searchParams }: { searchParams: Promise<Search> }) {
  const { practitioner, studio } = await requirePractitionerWithStudio();
  if (practitioner.role !== "owner") {
    return <OwnerOnlyNotice>Only studio owners can see the message preview.</OwnerOnlyNotice>;
  }
  const search = await searchParams;
  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Message preview"
        description="The messages a client gets for one visit, from your settings now. This is only a preview. Nothing is sent. It assumes the client has an email address and a mobile number. Sign-in links and portal messages are not listed."
      />
      <Suspense fallback={<JourneySkeleton />}>
        <Preview studio={studio} search={search} />
      </Suspense>
    </div>
  );
}
