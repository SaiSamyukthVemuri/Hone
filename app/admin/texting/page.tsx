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
  // Constraint: no Suspense here. React can lose the redraw after a press while a part still loads.
  const records = await loadTextingRecords(canada);
  return <TextingView canada={canada} sample={sample !== null} records={<TextingRecordsView records={records} />} />;
}