import type { ReactNode } from "react";
import Link from "next/link";
import { requireReceptionistWithStudio } from "@/lib/desk/guard";
import { signOutFromGate } from "@/app/(auth)/no-access/actions";
import { BlockDraftScope } from "@/components/block-draft-scope";
import { draftScope } from "@/lib/note-drafts/scope";
import { PageStudioGuard } from "@/components/page-studio-guard";
import { chooseDeskStudioAction } from "@/lib/desk/choose-actions";
import { deskPageStudioStatusAction } from "./desk/page-studio-actions";

export const dynamic = "force-dynamic";
export const metadata = { title: "Front desk", robots: { index: false, follow: false } };

export default async function DeskLayout({ children }: { children: ReactNode }) {
  const identity = await requireReceptionistWithStudio();
  return (
    <div className="min-h-screen bg-white text-neutral-900 dark:bg-neutral-950 dark:text-neutral-100">
      <BlockDraftScope scope={draftScope(identity.receptionistId, identity.studioId)} />
      <PageStudioGuard
        key={identity.studioId}
        studioId={identity.studioId}
        studioName={null}
        checkAction={deskPageStudioStatusAction}
        switchBackAction={chooseDeskStudioAction}
      />
      <header className="border-b border-neutral-200 dark:border-neutral-800">
        <div className="mx-auto flex max-w-screen-2xl flex-wrap items-center justify-between gap-3 px-4 py-3">
          <div className="flex items-center gap-5">
            <span className="text-base font-semibold">Front desk</span>
            <nav aria-label="Desk" className="flex gap-4 text-sm">
              <Link href="/desk" prefetch={false} className="inline-flex min-h-11 items-center hover:underline">
                Schedule
              </Link>
            </nav>
          </div>
          <div className="flex items-center gap-3 text-sm">
            <span className="text-neutral-500">{identity.displayName}</span>
            <form action={signOutFromGate}>
              <button type="submit" className="inline-flex min-h-11 items-center rounded-md border border-neutral-300 px-3 dark:border-neutral-700">
                Sign out
              </button>
            </form>
          </div>
        </div>
      </header>
      <main className="mx-auto max-w-screen-2xl px-4 py-6">{children}</main>
    </div>
  );
}
