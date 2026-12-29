import { NextResponse } from "next/server";
import { requirePlatformAdmin } from "@/lib/auth/require-platform-admin";
import { STUDIO_ID_SHAPE } from "@/lib/studio/owned-studio";
import { supportStillOpen } from "@/lib/support-access/operator";

export const dynamic = "force-dynamic";

// Constraint: a plain read, not an action, so the page is not drawn again and no second look is written down.
export async function GET(_request: Request, { params }: { params: Promise<{ id: string; session: string }> }) {
  await requirePlatformAdmin();
  const { id, session } = await params;
  if (![id, session].every((value) => STUDIO_ID_SHAPE.test(value))) return NextResponse.json({ open: false }, { status: 404 });
  const open = await supportStillOpen(id, session);
  return NextResponse.json({ open }, { status: open === null ? 503 : 200, headers: { "Cache-Control": "no-store" } });
}
