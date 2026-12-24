import "server-only";
import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";
import { IdentityRefusalError } from "@/lib/supabase/identity-refusal";

const NO_STORE = { "Cache-Control": "no-store, private" } as const;

export function privateJson(status: number, body: Record<string, unknown>) {
  return NextResponse.json(body, { status, headers: NO_STORE });
}

export async function requestViewer() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { refused: privateJson(401, { error: "unauthenticated" }) };
  try {
    return { supabase, identity: await getCurrentPractitionerWithStudio() };
  } catch (error) {
    if (error instanceof IdentityRefusalError) return { refused: privateJson(403, { error: "forbidden" }) };
    if (typeof (error as { digest?: unknown })?.digest === "string" && (error as { digest: string }).digest.startsWith("NEXT_REDIRECT")) {
      return { refused: privateJson(401, { error: "unauthenticated" }) };
    }
    return { refused: privateJson(503, { error: "unavailable" }) };
  }
}
