import { Suspense } from "react";
import { loadSample } from "@/lib/admin/business/book-reads";
import { loadSharedTexting, loadTextingRecords } from "@/lib/admin/texting-reads";
import { requirePlatformAdmin } from "@/lib/auth/require-platform-admin";
import { TextingRecordsView } from "./texting-records";
import { TextingView } from "./texting-view";

export const dynamic = "force-dynamic";
export const metadata = { title: "Texting · Admin", robots: { index: false, follow: false } };

export default async function TextingPage() {
  await requirePlatformAdmin();
  const [canada, sample] = await Promise.all([loadSharedTexting(), loadSample()]);
  const records = <Suspense fallback={<p role="status" className="mt-8 text-sm text-fg-muted">Reading the state of each studio…</p>}><Records canada={canada} /></Suspense>;
  return <TextingView canada={canada} sample={sample !== null} records={records} />;
}

const Records = async ({ canada }: { canada: Awaited<ReturnType<typeof loadSharedTexting>> }) => <TextingRecordsView records={await loadTextingRecords(canada)} />;
