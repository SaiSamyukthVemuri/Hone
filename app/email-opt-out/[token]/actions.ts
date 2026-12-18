"use server";

import { redirect } from "next/navigation";
import { readOptOutLink, recordOptOut } from "@/lib/email/optional-email-opt-out-link";

export async function confirmOptionalEmailOptOut(formData: FormData): Promise<void> {
  const token = String(formData.get("token") ?? "");
  const link = await readOptOutLink(token);
  const base = `/email-opt-out/${encodeURIComponent(token)}`;
  if (!link.ok) redirect(base);
  const recorded = await recordOptOut(link);
  redirect(`${base}?done=${recorded ? "1" : "error"}`);
}
