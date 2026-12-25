import "server-only";
import { cookies } from "next/headers";
import { onSyntheticKappa } from "@/lib/sms/kappa-simulation";

export const SAMPLE_COOKIE = "hone_admin_sample";

export async function sampleState(): Promise<{ offered: boolean; on: boolean; chosen: boolean }> {
  if (!onSyntheticKappa()) return { offered: false, on: false, chosen: false };
  const choice = (await cookies()).get(SAMPLE_COOKIE)?.value;
  return { offered: true, on: choice !== "off", chosen: choice === "on" };
}
