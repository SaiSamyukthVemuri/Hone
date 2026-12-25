import "server-only";
import { cookies } from "next/headers";
import { onSyntheticKappa } from "@/lib/sms/kappa-simulation";

export const SAMPLE_COOKIE = "hone_admin_sample";

export async function sampleState(): Promise<{ offered: boolean; on: boolean }> {
  if (!onSyntheticKappa()) return { offered: false, on: false };
  return { offered: true, on: (await cookies()).get(SAMPLE_COOKIE)?.value !== "off" };
}
