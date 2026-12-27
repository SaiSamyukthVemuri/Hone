import Link from "next/link";
import { notFound } from "next/navigation";
import { FormattedDateTime } from "@/components/formatted-date-time";
import { PageHeader } from "@/components/ui/page-header";
import { requirePlatformAdmin } from "@/lib/auth/require-platform-admin";
import { STUDIO_ID_SHAPE } from "@/lib/studio/owned-studio";
import { openSupportPart, type OpenedPart, type PartData } from "@/lib/support-access/operator";
import { SUPPORT_PARTS, isSupportPart } from "@/lib/support-access/support";
import { MessagesPart, SchedulePart, SettingsPart } from "./parts";
import { WhileOpen } from "./while-open";

export const dynamic = "force-dynamic";
export const metadata = { title: "Support access · Admin", robots: { index: false, follow: false } };

const CLOSED: Record<Exclude<OpenedPart["status"], "open">, string> = {
  waiting: "The owner has not answered yet.",
  refused: "The owner refused this request.",
  withdrawn: "Hone took this request back.",
  unanswered: "The owner did not answer in 7 days, so the request ended.",
  stopped: "This access was stopped.",
  ended: "The time is over.",
  not_found: "This studio has no such request.",
  other_operator: "Only the person who asked can open this.",
  part_not_allowed: "The owner did not allow this part.",
  failed: "The answer could not be read. Reload the page.",
};

export default async function SupportPartPage({ params }: { params: Promise<{ id: string; session: string; part: string }> }) {
  await requirePlatformAdmin();
  const { id, session, part } = await params;
  if (![id, session].every((value) => STUDIO_ID_SHAPE.test(value)) || !isSupportPart(part)) notFound();
  const opened = await openSupportPart(id, session, part);
  const back = `/admin/studios/${id}/support`;
  return (
    <div className="flex max-w-4xl flex-col gap-6">
      <div>
        <Link href={back} className="text-sm text-fg-muted hover:text-fg">Support access</Link>
        <PageHeader
          className="mt-2" title={SUPPORT_PARTS[part].label}
          description={opened.status === "open" ? <>You can look until <FormattedDateTime iso={opened.endsAt} timeZone={opened.timezone} />. The owner sees that you opened this.</> : undefined}
        />
      </div>
      {opened.status !== "open" ? <p role="status" className="text-sm">{CLOSED[opened.status]}</p> : (
        <WhileOpen at={opened.endsAt} ask={`${back}/${session}/state`} to={back}>
          {part === "schedule" ? <SchedulePart data={opened.data as PartData["schedule"]} timeZone={opened.timezone} />
            : part === "settings" ? <SettingsPart data={opened.data as PartData["settings"]} />
            : <MessagesPart data={opened.data as PartData["messages"]} timeZone={opened.timezone} />}
        </WhileOpen>
      )}
    </div>
  );
}
