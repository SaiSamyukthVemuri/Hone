"use server";

import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { studioQuestions, QUESTION_VERSION } from "@/lib/intake/studio-questions";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";
import { createAdminClient } from "@/lib/supabase/admin-server";

export async function saveStudioQuestions(value: unknown, revision: string | null) {
  const { studio, practitioner } = await getCurrentPractitionerWithStudio();
  if (practitioner.role !== "owner" || !practitioner.active) {
    return { error: "Only an active studio owner can change intake questions." };
  }
  const questions = studioQuestions(value);
  if (!questions || (revision !== null && (typeof revision !== "string" || !QUESTION_VERSION.test("studio_" + revision)))) {
    return { error: "Check that each question has a unique label of 1–200 characters." };
  }

  const nextRevision = randomUUID();
  const changes = { revision: nextRevision, questions };
  const table = createAdminClient().from("studio_intake_questions");
  const write = revision === null
    ? table.insert({ studio_id: studio.id, ...changes })
    : table.update(changes).eq("studio_id", studio.id).eq("revision", revision);
  const { data, error } = await write.select("revision").maybeSingle();
  if (error && error.code !== "23505") {
    return { error: "Couldn’t save your questions. Please try again." };
  }
  if (!data || error) return { error: "Someone updated this form. Refresh to see the latest version." };

  revalidatePath("/settings/forms/intake-preview");
  return { revision: nextRevision };
}
