import "server-only";
import { headers } from "next/headers";
import { mayRun, type Purpose } from "@/lib/tracking-consent/choice";

export function requestMayRun(purpose: Purpose, requestHeaders: Pick<Headers, "get">): boolean {
  return mayRun(purpose, { cookies: requestHeaders.get("cookie"), gpc: requestHeaders.get("sec-gpc") === "1" });
}

// Security: work without a visitor's request (a webhook, a job) has nobody who agreed, so it is a no.
export async function currentRequestMayRun(purpose: Purpose): Promise<boolean> {
  try {
    return requestMayRun(purpose, await headers());
  } catch {
    return false;
  }
}
