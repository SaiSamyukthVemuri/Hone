import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";
import { IdentityRefusalError } from "@/lib/supabase/identity-refusal";
import { readGettingStartedComplete } from "@/lib/onboarding/getting-started";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store, private" } as const;

function json(status: number, body: Record<string, unknown>) {
  return NextResponse.json(body, { status, headers: NO_STORE });
}

// Constraint: a GET, not a Server Action; Next queues actions, so one on menu open delays Sign out.
export async function GET() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return json(401, { error: "unauthenticated" });

  let identity: Awaited<ReturnType<typeof getCurrentPractitionerWithStudio>>;
  try {
    identity = await getCurrentPractitionerWithStudio();
  } catch (error) {
    if (error instanceof IdentityRefusalError) return json(403, { error: "forbidden" });
    if (typeof (error as { digest?: unknown })?.digest === "string" && (error as { digest: string }).digest.startsWith("NEXT_REDIRECT")) {
      return json(401, { error: "unauthenticated" });
    }
    return json(503, { error: "unavailable" });
  }

  const { practitioner, studio } = identity;
  if (practitioner.role !== "owner") return json(403, { error: "forbidden" });

  const complete = await readGettingStartedComplete(
    { id: studio.id, name: studio.name, slug: studio.slug },
    practitioner.display_name?.trim() || practitioner.email,
    { viewerIsOwner: true },
  );
  return json(200, { complete });
}
