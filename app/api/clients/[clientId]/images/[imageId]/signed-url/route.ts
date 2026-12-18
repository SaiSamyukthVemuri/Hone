import { NextResponse, type NextRequest } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";
import {
  IMAGE_NOT_AVAILABLE,
  signTreatmentImageUrl,
} from "@/app/(app)/clients/[id]/images/sign-treatment-image";

export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NO_STORE = { "Cache-Control": "no-store, private" } as const;

function json(status: number, body: Record<string, string>) {
  return NextResponse.json(body, { status, headers: NO_STORE });
}

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ clientId: string; imageId: string }> },
) {
  const { clientId, imageId } = await params;
  const variant = request.nextUrl.searchParams.get("variant");
  if (variant !== "thumb" && variant !== "original") {
    return json(400, { error: "bad_request" });
  }

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return json(401, { error: "unauthenticated" });

  let studioId: string;
  try {
    ({
      studio: { id: studioId },
    } = await getCurrentPractitionerWithStudio());
  } catch {
    return json(403, { error: "forbidden" });
  }

  if (!UUID.test(clientId) || !UUID.test(imageId)) {
    return json(404, { error: IMAGE_NOT_AVAILABLE });
  }
  const result = await signTreatmentImageUrl(
    studioId,
    { imageId, clientId, variant },
    "/api/clients/[clientId]/images/[imageId]/signed-url",
  );
  if (!result.ok) return json(404, { error: IMAGE_NOT_AVAILABLE });
  return json(200, { url: result.url });
}
