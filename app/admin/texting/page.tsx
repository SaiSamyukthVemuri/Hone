import { requirePlatformAdmin } from "@/lib/auth/require-platform-admin";
import { loadPaidNumbers, loadSharedTexting, loadTextingRows } from "@/lib/admin/texting-reads";
import { TextingView } from "./texting-view";

export const dynamic = "force-dynamic";
export const metadata = { title: "Texting · Admin", robots: { index: false, follow: false } };

export default async function TextingPage() {
  await requirePlatformAdmin();
  // Constraint: no Suspense here. React can lose the redraw after a press while a part still loads.
  const canada = await loadSharedTexting();
  const [rows, numbers] = await Promise.all([loadTextingRows(canada), loadPaidNumbers()]);
  return <TextingView canada={canada} rows={rows} numbers={numbers} />;
}
