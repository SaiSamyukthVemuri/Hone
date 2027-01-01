import Link from "next/link";
import { buttonClasses } from "@/components/ui/button";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { loadAnyOpenHold } from "@/lib/booking/holds";

export async function PortalOpenHoldNotice({ studioId, clientId }: { studioId: string; clientId: string }) {
  const held = await loadAnyOpenHold(createAdminClient(), { studioId, clientId });
  if (!held) return null;
  return (
    <div data-testid="portal-open-hold" className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line bg-success-surface p-4 text-success-fg">
      <p className="text-sm">You have a time reserved. Finish your forms to confirm it.</p>
      <Link href={`/book/${held.slug}/visit/finish?hold=${held.holdId}`} className={buttonClasses({ variant: "primary" })}>
        Finish booking
      </Link>
    </div>
  );
}
