import { type NextRequest, NextResponse } from "next/server";
import { getRequiredAppOrigin } from "@/lib/app-origin";
import { OAUTH_CALLBACK_PATH } from "@/lib/google-calendar/config";
import { assertE2eFakeGoogleAllowed } from "@/lib/google-calendar/e2e/fake-google-guard";
import { recordFakeAuthorizeRequest } from "@/lib/google-calendar/e2e/fake-google-provider";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest): Promise<NextResponse> {
  try {
    assertE2eFakeGoogleAllowed(process.env);
  } catch {
    return new NextResponse("Not found", { status: 404 });
  }

  const params = request.nextUrl.searchParams;
  const state = params.get("state");
  if (!state) return new NextResponse("Bad request", { status: 400 });

  recordFakeAuthorizeRequest(params.get("scope"));

  const callback = new URL(OAUTH_CALLBACK_PATH, getRequiredAppOrigin());
  callback.searchParams.set("code", `fake-code-${state.slice(0, 12)}`);
  callback.searchParams.set("state", state);
  return NextResponse.redirect(callback);
}
