import type { ReactNode } from "react";
import Link from "next/link";
import { readNewOffer } from "./new-offer";
import { ownerCanChoosePlan, readFreeAccessNotice } from "./owner-agreement";
import { HONE_CONTACT } from "./statement";

const action = "inline-flex min-h-11 items-center font-medium underline underline-offset-2";
const Line = ({ children }: { children: ReactNode }) => <aside role="status" className="mx-auto flex max-w-[86rem] flex-wrap items-center gap-x-3 px-4 py-2 text-sm md:px-8">{children}</aside>;

export async function OwnerFreeTimeNotice({ studioId }: { studioId: string }) {
  const [message, waiting] = await Promise.all([readFreeAccessNotice(studioId), readNewOffer(studioId).catch(() => null)]);
  const open = message ? await ownerCanChoosePlan().catch(() => false) : false;
  if (!message && !waiting?.offer) return null;
  return (
    <>
      {waiting?.offer ? <Line><p>Hone made you a new offer. {waiting.offer.statement.headline}</p><Link href="/settings/subscription" className={action}>Read the offer</Link></Line> : null}
      {message ? (
        <Line>
          <p>{message}</p>
          {open
            ? <Link href={waiting?.agreed ? "/settings/subscription?plan=" + waiting.agreed.plan : "/settings/subscription"} className={action}>{waiting?.agreed ? "Go to payment" : "Choose a plan"}</Link>
            : <a href={`mailto:${HONE_CONTACT}`} className={action}>To continue, write to {HONE_CONTACT}</a>}
        </Line>
      ) : null}
    </>
  );
}
