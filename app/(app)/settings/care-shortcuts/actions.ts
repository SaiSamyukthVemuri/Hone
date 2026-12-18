"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { requirePractitionerWithStudio } from "@/lib/supabase/queries";

export type CareShortcutResult = { ok: true } | { ok: false; error: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NOT_OWNER = "Only the studio owner can change care shortcuts.";
const MESSAGES: Record<string, string> = {
  not_owner: NOT_OWNER,
  not_found: "That shortcut no longer exists. Reload the page.",
  invalid_label: "Enter a shortcut between 1 and 80 characters.",
  duplicate: "A shortcut with that wording already exists.",
  limit: "You can have up to 20 active shortcuts. Archive one first.",
};
const STALE = "This list changed elsewhere. Reload the page and try again.";
const FAILED = "That did not save. Try again.";

type RpcAnswer = { data: unknown; error: { code?: string } | null };

function settle(answer: RpcAnswer, ok: ReadonlyArray<string>): CareShortcutResult {
  if (answer.error) return { ok: false, error: answer.error.code === "HN409" ? STALE : FAILED };
  const result = Array.isArray(answer.data) ? (answer.data[0] as { result?: string } | undefined)?.result : undefined;
  if (result && ok.includes(result)) {
    revalidatePath("/settings/care-shortcuts");
    return { ok: true };
  }
  return { ok: false, error: (result && MESSAGES[result]) ?? FAILED };
}

const str = (v: FormDataEntryValue | null) => (typeof v === "string" ? v : "");

export async function createCareShortcutAction(formData: FormData): Promise<CareShortcutResult> {
  const who = await requirePractitionerWithStudio();
  if (who.practitioner.role !== "owner") return { ok: false, error: NOT_OWNER };
  const supabase = await createClient();
  const answer = await supabase.rpc("create_studio_care_shortcut", {
    p_studio_id: who.studio.id,
    p_label: str(formData.get("label")).slice(0, 200),
  });
  return settle(answer, ["created"]);
}

export async function renameCareShortcutAction(formData: FormData): Promise<CareShortcutResult> {
  const who = await requirePractitionerWithStudio();
  if (who.practitioner.role !== "owner") return { ok: false, error: NOT_OWNER };
  const id = str(formData.get("id"));
  if (!UUID.test(id)) return { ok: false, error: FAILED };
  const supabase = await createClient();
  const answer = await supabase.rpc("rename_studio_care_shortcut", {
    p_shortcut_id: id,
    p_expected_updated_at: str(formData.get("updated_at")),
    p_label: str(formData.get("label")).slice(0, 200),
  });
  return settle(answer, ["renamed", "unchanged"]);
}

export async function setCareShortcutArchivedAction(formData: FormData): Promise<CareShortcutResult> {
  const who = await requirePractitionerWithStudio();
  if (who.practitioner.role !== "owner") return { ok: false, error: NOT_OWNER };
  const id = str(formData.get("id"));
  const archived = str(formData.get("archived"));
  if (!UUID.test(id) || (archived !== "true" && archived !== "false")) return { ok: false, error: FAILED };
  const supabase = await createClient();
  const answer = await supabase.rpc("set_studio_care_shortcut_archived", {
    p_shortcut_id: id,
    p_expected_updated_at: str(formData.get("updated_at")),
    p_archived: archived === "true",
  });
  return settle(answer, ["archived", "restored", "unchanged"]);
}

export async function reorderCareShortcutsAction(formData: FormData): Promise<CareShortcutResult> {
  const who = await requirePractitionerWithStudio();
  if (who.practitioner.role !== "owner") return { ok: false, error: NOT_OWNER };
  let ids: unknown;
  try {
    ids = JSON.parse(str(formData.get("ids")));
  } catch {
    return { ok: false, error: FAILED };
  }
  if (!Array.isArray(ids) || ids.length > 20 || !ids.every((v) => typeof v === "string" && UUID.test(v))) return { ok: false, error: FAILED };
  const supabase = await createClient();
  const answer = await supabase.rpc("reorder_studio_care_shortcuts", { p_studio_id: who.studio.id, p_ordered_ids: ids });
  return settle(answer, ["reordered"]);
}
