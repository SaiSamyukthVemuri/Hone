import "server-only";
import { logAdminAction } from "@/lib/audit/admin-actions";
import type { Operator } from "@/lib/commercial/server";
import type { Sample, SampleIssueState, SampleStudioState } from "./business/sample";

async function keep(operator: Operator, kind: "studio" | "issue", id: string, action: string, body: SampleStudioState | SampleIssueState): Promise<boolean> {
  const { data, error } = await operator.admin.rpc("keep_hone_sample_state", { p_kind: kind + "_state", p_id: id, p_body: body });
  const ok = !error && data === true;
  await logAdminAction({ actorUserId: operator.id, actorEmail: operator.email, action, targetType: kind, targetId: id, outcome: ok ? "succeeded" : "failed", metadata: { sample: true } });
  return ok;
}

export const keepSampleState = (operator: Operator, sample: Sample, studioId: string, action: string, change: SampleStudioState) => keep(operator, "studio", studioId, action, { ...sample.states[studioId], ...change });
export const keepSampleIssue = (operator: Operator, sample: Sample, cause: string, action: string, change: SampleIssueState) => keep(operator, "issue", cause, action, { ...sample.issues[cause], ...change });
