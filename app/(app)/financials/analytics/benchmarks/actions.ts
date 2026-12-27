"use server";

import { revalidatePath } from "next/cache";
import { requirePractitionerWithStudio } from "@/lib/supabase/queries";
import { createClient } from "@/lib/supabase/server";

export async function changeBenchmarkParticipation(
  expectedStudio: string,
  revision: number,
  _previous: string,
  form: FormData,
): Promise<string> {
  if (process.env.HONE_BENCHMARKS_ENABLED !== "true") return "Benchmarks are unavailable.";
  const { practitioner, studio } = await requirePractitionerWithStudio();
  if (practitioner.role !== "owner") return "Only a studio owner can change participation.";
  if (studio.id !== expectedStudio || !Number.isSafeInteger(revision) || revision < 0) {
    return "This page is out of date. Refresh before changing participation.";
  }

  const decision = form.get("decision");
  if (decision !== "join" && decision !== "leave") return "Choose whether to participate.";
  if (decision === "join" && form.get("agree") !== "v1") return "Confirm the sharing terms to join.";

  const db = await createClient();
  const { data, error } = await db.rpc("set_benchmark_participation", {
    p_studio: studio.id, p_join: decision === "join", p_revision: revision, p_notice: 1,
  });
  if (error?.code === "40001") return "Another owner changed participation. Refresh to see the current choice.";
  if (error || data !== revision + 1) return "We couldn’t confirm this change. Refresh to check participation.";
  revalidatePath("/financials/analytics/benchmarks");
  return "";
}
