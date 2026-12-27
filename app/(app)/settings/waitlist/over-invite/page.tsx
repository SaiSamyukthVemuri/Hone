import { OwnerOnlyNotice } from "@/components/settings/view-heading";
import { OverInviteForm } from "@/components/waitlist/over-invite-form";
import { OverInviteBatches, RefreshBatchStatus, type BatchView } from "@/components/waitlist/over-invite-batches";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { requirePractitionerWithStudio } from "@/lib/supabase/queries";
import { createClient } from "@/lib/supabase/server";
import { addDays, localDateString } from "@/lib/booking/tz";
import { computeConsultationFit } from "@/lib/waitlist/send-time-fit";
import { newBatchKey } from "@/lib/waitlist/over-invite-selection";
import { previewSelection } from "@/lib/waitlist/over-invite-port";
import { asReader, loadShownProgress } from "@/lib/waitlist/over-invite-shown";
import type { Candidate } from "@/lib/waitlist/recipient-chooser";
import { retryFailedDeliveriesAction, retryUnknownDeliveriesAction, sendOverInviteAction, stopBatchAction } from "./actions";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const READ_PAGE = 1000;
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

async function waitingNames(studioId: string): Promise<Candidate[] | null> {
  const supabase = await createClient();
  const out: Candidate[] = [];
  for (let from = 0; ; from += READ_PAGE) {
    const { data, error } = await supabase
      .from("new_client_waitlist_entries")
      .select("id,name")
      .eq("studio_id", studioId)
      .eq("status", "waiting")
      .order("joined_at", { ascending: true })
      .order("id", { ascending: true })
      .range(from, from + READ_PAGE - 1);
    if (error) return null;
    for (const r of data ?? []) out.push({ entryId: String(r.id), name: typeof r.name === "string" && r.name ? r.name : "Unnamed" });
    if (!data || data.length < READ_PAGE) return out;
  }
}

async function batchViews(studioId: string): Promise<BatchView[] | null> {
  const supabase = asReader(await createClient());
  const batches = await loadShownProgress(supabase, studioId).catch(() => null);
  if (!batches) return null;
  return batches.map((b) => ({
    id: b.id,
    confirmedAt: b.confirmed_at,
    quantity: b.quantity,
    fitShown: b.fit_shown,
    liveShown: b.live_shown,
    progress: b.progress,
  }));
}

export default async function OverInvitePage({
  searchParams,
}: {
  searchParams?: Promise<{ service?: string | string[]; days?: string | string[]; weekdays?: string | string[] }>;
}) {
  const { practitioner, studio } = await requirePractitionerWithStudio();
  if (practitioner.role !== "owner" || !practitioner.user_id) {
    return <OwnerOnlyNotice>Only studio owners can invite beyond the estimate.</OwnerOnlyNotice>;
  }
  const params = (await searchParams) ?? {};
  const open = await batchViews(studio.id);
  const batchesPanel = open === null ? (
    <div className="flex flex-col gap-2">
      <p role="alert">We couldn&apos;t load your invitation history. Check the status before sending more invitations.</p>
      <RefreshBatchStatus />
    </div>
  ) : (
    <OverInviteBatches batches={open} retryAction={retryFailedDeliveriesAction} stopAction={stopBatchAction} unknownRetryAction={retryUnknownDeliveriesAction} renderedAt={Date.now()} />
  );
  const supabase = await createClient();
  const { data: services } = await supabase.from("services").select("id,name,active").eq("studio_id", studio.id).order("name");
  const list = (services ?? []).filter((s) => s.active !== false);
  const serviceId = first(params.service);
  const daysRaw = first(params.days) ?? "7";
  const weekdaysRaw = first(params.weekdays) ?? "";
  const days = /^\d{1,3}$/.test(daysRaw) ? Number(daysRaw) : 7;
  const weekdays = weekdaysRaw && /^[0-6](,[0-6])*$/.test(weekdaysRaw) ? [...new Set(weekdaysRaw.split(",").map(Number))].sort() : null;
  const chosenService = serviceId && UUID.test(serviceId) ? list.find((s) => s.id === serviceId) : undefined;

  const chooser = (
    <form method="get" className="flex flex-wrap items-end gap-3 text-sm">
      <label className="flex flex-col gap-1">
        Service
        <select name="service" defaultValue={chosenService?.id ?? ""} className="min-h-11 rounded-md border px-2">
          <option value="" disabled>
            Choose a service
          </option>
          {list.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </select>
      </label>
      <label className="flex flex-col gap-1">
        Days offered
        <input name="days" type="number" min={1} max={365} defaultValue={days} className="min-h-11 w-24 rounded-md border px-2" />
      </label>
      <button type="submit" className="min-h-11 rounded-md border px-3">
        Show numbers
      </button>
    </form>
  );

  if (!chosenService || days < 1 || days > 365) {
    return (
      <main className="flex flex-col gap-4 p-4">
        <h1 className="text-xl font-semibold">Invite beyond the estimate</h1>
        {batchesPanel}
        {chooser}
      </main>
    );
  }

  const start = localDateString(new Date(), studio.timezone ?? "UTC");
  const end = addDays(start, days - 1);
  const admin = createAdminClient();
  const [fit, live, names] = await Promise.all([
    computeConsultationFit({ admin, studioId: studio.id, serviceId: chosenService.id, windowDays: days, allowedWeekdays: weekdays }),
    previewSelection(admin, { studioId: studio.id, actorUserId: practitioner.user_id, entryIds: [], startDate: start, endDate: end, allowedWeekdays: weekdays }),
    waitingNames(studio.id),
  ]);
  if (!fit.ok || !live.ok || live.result !== "ok" || names === null) {
    return (
      <main className="flex flex-col gap-4 p-4">
        <h1 className="text-xl font-semibold">Invite beyond the estimate</h1>
        {batchesPanel}
        {chooser}
        <p role="alert">We couldn&apos;t load the numbers just now. Nothing was sent. Please try again.</p>
      </main>
    );
  }
  return (
    <main className="flex flex-col gap-4 p-4">
      <h1 className="text-xl font-semibold">Invite beyond the estimate</h1>
      {batchesPanel}
      {chooser}
      <OverInviteForm
        action={sendOverInviteAction}
        candidates={names}
        fit={fit.fit}
        active={live.liveCount}
        expiringSoon={live.expiringWithin24h}
        batchKey={newBatchKey()}
        scope={{ serviceId: chosenService.id, windowDays: days, allowedWeekdays: weekdays }}
        serviceName={chosenService.name}
      />
    </main>
  );
}
