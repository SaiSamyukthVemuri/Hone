import Link from "next/link";
import { ownerCanChoosePlan, readFreeAccessNotice } from "./owner-agreement";
import { HONE_CONTACT } from "./statement";

const action = "inline-flex min-h-11 items-center font-medium underline underline-offset-2";

export async function OwnerFreeTimeNotice({ studioId }: { studioId: string }) {
  const message = await readFreeAccessNotice(studioId);
  if (!message) return null;
  const open = await ownerCanChoosePlan().catch(() => false);
  return (
    <aside role="status" className="mx-auto flex max-w-[86rem] flex-wrap items-center gap-x-3 px-4 py-2 text-sm md:px-8">
      <p>{message}</p>
      {open
        ? <Link href="/settings/subscription" className={action}>Choose a plan</Link>
        : <a href={`mailto:${HONE_CONTACT}`} className={action}>To continue, write to {HONE_CONTACT}</a>}
    </aside>
  );
}
