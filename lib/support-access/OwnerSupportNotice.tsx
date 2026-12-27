import Link from "next/link";
import { FormattedDateTime } from "@/components/formatted-date-time";
import { readSupportNotice } from "./owner";

export async function OwnerSupportNotice({ studioId, timeZone }: { studioId: string; timeZone: string }) {
  const notice = await readSupportNotice(studioId);
  if (!notice) return null;
  return (
    <aside role="status" className="mx-auto flex max-w-[86rem] flex-wrap items-center gap-x-3 px-4 py-2 text-sm md:px-8">
      <p>{notice.state === "waiting" ? "Hone support asks to look at parts of your studio. Nothing is open until you allow it." : <>Hone support can look at parts of your studio until <FormattedDateTime iso={notice.endsAt} timeZone={timeZone} />.</>}</p>
      <Link href="/settings/support-access" className="inline-flex min-h-11 items-center font-medium underline underline-offset-2">{notice.state === "waiting" ? "Answer" : "See or stop it"}</Link>
    </aside>
  );
}
