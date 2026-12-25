import "server-only";
import { logAdminAction } from "@/lib/audit/admin-actions";
import type { Operator } from "@/lib/commercial/server";
import type { Sample, SampleStudioState } from "./business/sample";

export async function keepSampleState(operator: Operator, sample: Sample, studioId: string, action: string, change: SampleStudioState): Promise<boolean> {
  const { data, error } = await operator.admin.rpc("keep_hone_sample_state", { p_kind: "studio_state", p_id: studioId, p_body: { ...sample.states[studioId], ...change } });
  const ok = !error && data === true;
  await logAdminAction({ actorUserId: operator.id, actorEmail: operator.email, action, targetType: "studio", targetId: studioId, outcome: ok ? "succeeded" : "failed", metadata: { sample: true } });
  return ok;
}
