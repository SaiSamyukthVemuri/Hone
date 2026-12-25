"use server";

import { revalidatePath } from "next/cache";
import { isDay } from "@/lib/admin/business/period";
import type { Sample, SampleStudioState } from "@/lib/admin/business/sample";
import { loadSample } from "@/lib/admin/business/book-reads";
import { pauseBilling, resumeBilling, type PauseResult } from "@/lib/admin/billing-pause";
import { isSampleStudio, sampleImpact } from "@/lib/admin/studio-page";
import { keepSampleState } from "@/lib/admin/sample-state";
import { logAdminAction } from "@/lib/audit/admin-actions";
import { signedInRecently } from "@/lib/auth/recent-sign-in";
import { tellOwner } from "@/lib/commercial/access-notice";
import { commercialOperator, runCommand, type Operator } from "@/lib/commercial/server";
import { STUDIO_ID_SHAPE } from "@/lib/studio/owned-studio";

export type ControlState = { ok: boolean; message: string; field?: string; signIn?: boolean } | null;
type Start = { operator: Operator; studioId: string; name: string; reason: string; sample: Sample | null };

const text = (form: FormData, name: string) => String(form.get(name) ?? "").trim();
const wrong = (message: string, field?: string): ControlState => ({ ok: false, message, field });
const FAILED = "This did not work and nothing changed. Try again.";
const CHANGED = "This studio changed since you opened the page. Load it again and look once more.";
const done = (message: string): ControlState => { revalidatePath("/admin", "layout"); return { ok: true, message }; };
const by = () => new Date().toISOString();

// Security: every control passes here: the administrator first, then reason, typed name and recent sign-in.
async function start(form: FormData, action: string, needs: { identity: boolean; name: boolean; reason?: false }): Promise<{ stop: ControlState; go?: undefined } | { go: Start; stop?: undefined }> {
  const studioId = text(form, "studio");
  const operator = await commercialOperator(action, studioId || null);
  let name: string | null = null;
  let sample: Sample | null = null;
  if (isSampleStudio(studioId)) {
    sample = await loadSample();
    name = sample?.book.studios.find((s) => s.id === studioId)?.name ?? null;
  } else if (STUDIO_ID_SHAPE.test(studioId)) {
    const { data, error } = await operator.admin.from("studios").select("name").eq("id", studioId).maybeSingle();
    if (error) return { stop: wrong(FAILED) };
    name = (data as { name: string } | null)?.name ?? null;
  }
  if (name === null) return { stop: wrong(CHANGED) };
  const reason = text(form, "reason");
  if (needs.reason !== false && (reason.length < 1 || reason.length > 500)) return { stop: wrong("Write down why, in 500 characters at most.", "reason") };
  if (needs.name && text(form, "name") !== name.trim()) return { stop: wrong("Type the name exactly as it is written.", "name") };
  if (needs.identity && !(await signedInRecently())) {
    await logAdminAction({ actorUserId: operator.id, actorEmail: operator.email, action, targetType: "studio", targetId: studioId, outcome: "blocked", metadata: { reason: "sign_in_not_recent" } });
    return { stop: { ok: false, signIn: true, message: "Confirm that it is you. Sign out, sign in again and come back within 15 minutes." } };
  }
  return { go: { operator, studioId, name, reason, sample } };
}

const keepSample = ({ operator, studioId, sample }: Start, action: string, change: SampleStudioState) => keepSampleState(operator, sample!, studioId, action, change);

const PAUSE: Record<PauseResult, string> = {
  paused: "Billing is paused. Nothing is charged until you resume it.", resumed: "Billing runs again. The next renewal is charged as usual.",
  unknown: "Stripe did not answer, so it is not sure yet. Try again. A second try cannot do it twice.", refused: "Stripe did not accept this, so billing is as it was.",
  no_subscription: "This studio has no running subscription.", already: "Billing is paused already.", changed: CHANGED,
  not_here: "Pausing works with Stripe test mode only for now, so billing is as it was.", failed: FAILED,
};

export async function closeStudioAction(_before: ControlState, form: FormData): Promise<ControlState> {
  const kind = text(form, "kind") === "archived" ? "archived" : "suspended";
  const { go, stop } = await start(form, kind === "archived" ? "studio_archived" : "studio_suspended", { identity: true, name: true });
  if (!go) return stop;
  const billing = text(form, "billing");
  if (!["pause", "continue", "none"].includes(billing)) return wrong("Choose what should happen to billing.", "billing");
  const said = kind === "archived" ? "The studio is archived. Its records are kept." : "Access is suspended.";
  if (go.sample) {
    const known = go.sample.states[go.studioId]?.closure;
    if (known && (known.kind === kind || kind === "suspended")) return wrong(CHANGED);
    if (sampleImpact(go.sample, go.studioId).subscriptionRuns !== (billing !== "none")) return wrong("Choose what should happen to billing.", "billing");
    const change: SampleStudioState = { closure: { kind, billing: billing as "pause", reason: go.reason, at: by(), by: go.operator.email }, ...(billing === "pause" ? { pause: { reason: go.reason, at: by() } } : {}) };
    return (await keepSample(go, kind === "archived" ? "studio_archived" : "studio_suspended", change)) ? done(said) : wrong(FAILED);
  }
  const answer = await runCommand(go.operator, "close_studio_access", { p_studio: go.studioId, p_kind: kind, p_billing: billing, p_reason: go.reason }, { action: kind === "archived" ? "studio_archived" : "studio_suspended", id: go.studioId });
  if (answer.status === "choose_billing") return wrong("Choose what should happen to billing.", "billing");
  if (answer.status !== "closed") return wrong(answer.status === "failed" ? FAILED : CHANGED);
  const pause = billing === "pause" ? await pauseBilling(go.operator, go.studioId, go.reason) : null;
  const paused = pause === "paused" || pause === "already";
  // Constraint: the email says what happened to billing, so it is written after the answer of Stripe.
  const told = kind === "suspended" ? " " + (await tellOwner(go.operator, {
    kind: "access_suspended", closure: String(answer.closure), studioId: go.studioId, studioName: go.name,
  })) : "";
  if (!pause) return done(said + told);
  if (paused) return done(said + " Billing is paused." + told);
  revalidatePath("/admin", "layout");
  return wrong(`${said} Billing is not paused yet. ${PAUSE[pause]}${told}`);
}

// Constraint: a request that stopped after the suspension left no email. The database refuses a second one.
export async function tellOwnerAction(_before: ControlState, form: FormData): Promise<ControlState> {
  const { go, stop } = await start(form, "studio_access_notice_queued", { identity: false, name: false, reason: false });
  if (!go) return stop;
  const closure = text(form, "closure");
  if (go.sample || !STUDIO_ID_SHAPE.test(closure)) return wrong(CHANGED);
  const { data, error } = await go.operator.admin.from("hone_studio_closures").select("id").eq("id", closure).eq("studio_id", go.studioId).eq("kind", "suspended").is("ended_at", null).maybeSingle();
  if (error) return wrong(FAILED);
  if (!data) return wrong(CHANGED);
  return done(await tellOwner(go.operator, { kind: "access_suspended", closure, studioId: go.studioId, studioName: go.name }));
}

const REOPEN: Record<string, string> = {
  seats_do_not_fit: "The plan now has fewer seats than the team that would come back. Remove a team member first, or change the plan.",
  front_desk_seat_limit_reached: "There are fewer front desk seats than receptionists who would come back. Remove a receptionist first, or add a seat.",
  front_desk_not_enabled: "Front Desk is off for this studio, so its receptionists cannot come back. Turn it on for this studio, or remove them first.",
  deletion_approved: "Withdraw the approved deletion first.", changed: CHANGED,
};

export async function reopenStudioAction(_before: ControlState, form: FormData): Promise<ControlState> {
  const { go, stop } = await start(form, "studio_reinstated", { identity: true, name: false });
  if (!go) return stop;
  const said = "Access is back for the people who had it. Billing is as it was, so check it below.";
  if (go.sample) {
    if (!go.sample.states[go.studioId]?.closure) return wrong(CHANGED);
    if (go.sample.states[go.studioId]?.deletion?.state === "approved") return wrong("Withdraw the approved deletion first.");
    return (await keepSample(go, "studio_reinstated", { closure: null })) ? done(said) : wrong(FAILED);
  }
  const closure = text(form, "closure");
  if (!STUDIO_ID_SHAPE.test(closure)) return wrong(CHANGED);
  const { status } = await runCommand(go.operator, "reopen_studio_access", { p_closure: closure, p_reason: go.reason }, { action: "studio_reinstated", id: go.studioId });
  if (status === "reopened") {
    return done(said + " " + (await tellOwner(go.operator, { kind: "access_reopened", closure, studioId: go.studioId, studioName: go.name })));
  }
  return wrong(REOPEN[status] ?? FAILED);
}

const MEMBER: Record<string, string> = {
  last_owner: "This is the last owner. A studio always needs one.", has_future_appointments: "This person has booked visits ahead. The owner has to move or cancel them first.",
  already: "This person has no access any more.", not_found: CHANGED,
};
export async function removeMemberAction(_before: ControlState, form: FormData): Promise<ControlState> {
  const { go, stop } = await start(form, "studio_member_removed", { identity: true, name: false });
  if (!go) return stop;
  const [kind, member] = text(form, "member").split(":");
  if ((kind !== "practitioner" && kind !== "receptionist") || !member) return wrong("Choose a person.", "member");
  if (go.sample) {
    const people = go.sample.book.people!.filter((p) => p.studioId === go.studioId);
    const person = people.find((p) => p.key === member);
    if (!person) return wrong(MEMBER.already!);
    if (person.role === "owner" && people.filter((p) => p.role === "owner").length === 1) return wrong(MEMBER.last_owner!, "member");
    return (await keepSample(go, "studio_member_removed", { removed: [...(go.sample.states[go.studioId]?.removed ?? []), member] })) ? done("This person no longer has access to this studio.") : wrong(FAILED);
  }
  if (!STUDIO_ID_SHAPE.test(member)) return wrong("Choose a person.", "member");
  const { status } = await runCommand(go.operator, "remove_studio_member_by_hone", { p_studio: go.studioId, p_kind: kind, p_member: member, p_reason: go.reason }, { action: "studio_member_removed", id: go.studioId });
  return status === "removed" ? done("This person no longer has access to this studio.") : wrong(MEMBER[status] ?? FAILED, status === "last_owner" ? "member" : undefined);
}

export async function pauseBillingAction(_before: ControlState, form: FormData): Promise<ControlState> {
  const { go, stop } = await start(form, "billing_pause_asked", { identity: false, name: false });
  if (!go) return stop;
  if (go.sample) {
    if (!sampleImpact(go.sample, go.studioId).subscriptionRuns) return wrong(PAUSE.no_subscription);
    return (await keepSample(go, "billing_pause_paused", { pause: { reason: go.reason, at: by() } })) ? done(PAUSE.paused) : wrong(FAILED);
  }
  const result = await pauseBilling(go.operator, go.studioId, go.reason);
  if (result === "paused") return done(PAUSE.paused);
  revalidatePath("/admin", "layout");
  return wrong(PAUSE[result]);
}

export async function resumeBillingAction(_before: ControlState, form: FormData): Promise<ControlState> {
  const { go, stop } = await start(form, "billing_pause_ended", { identity: false, name: false });
  if (!go) return stop;
  if (go.sample) return (await keepSample(go, "billing_pause_ended", { pause: null })) ? done(PAUSE.resumed) : wrong(FAILED);
  const result = await resumeBilling(go.operator, go.studioId, go.reason);
  if (result === "resumed") return done(PAUSE.resumed);
  revalidatePath("/admin", "layout");
  return wrong(PAUSE[result]);
}

export async function requestDeletionAction(_before: ControlState, form: FormData): Promise<ControlState> {
  const { go, stop } = await start(form, "studio_deletion_requested", { identity: true, name: true });
  if (!go) return stop;
  const keepUntil = text(form, "keepUntil");
  const note = text(form, "note");
  if (!isDay(keepUntil) || keepUntil < new Date().toISOString().slice(0, 10)) return wrong("Choose the last day the records must be kept.", "keepUntil");
  if (note.length < 1 || note.length > 1000) return wrong("Write down which rule or agreement sets that day.", "note");
  const said = "The request is saved. Nothing is deleted. A second administrator has to approve it.";
  if (go.sample) {
    if (go.sample.states[go.studioId]?.deletion) return wrong("There is an open request already.");
    return (await keepSample(go, "studio_deletion_requested", { deletion: { state: "requested", reason: go.reason, keepUntil, note, at: by(), by: go.operator.email } })) ? done(said) : wrong(FAILED);
  }
  const { status } = await runCommand(go.operator, "request_studio_deletion", { p_studio: go.studioId, p_reason: go.reason, p_keep_until: keepUntil, p_retention_note: note }, { action: "studio_deletion_requested", id: go.studioId });
  return status === "requested" ? done(said) : wrong(status === "already" ? "There is an open request already." : status === "keep_until_past" ? "Choose a day from today on." : FAILED, status === "keep_until_past" ? "keepUntil" : undefined);
}

const DECIDED: Record<string, string> = { approved: "The request is approved. Hone still deletes nothing by itself.", declined: "The request is declined.", withdrawn: "The request is withdrawn." };
const REFUSED: Record<string, string> = {
  needs_second_person: "You made this request, so another administrator has to decide.", archive_first: "Archive the studio first.",
  open_obligations: "The studio still has a running subscription, an unpaid invoice or booked visits. Settle them first.", changed: CHANGED,
};
export async function decideDeletionAction(_before: ControlState, form: FormData): Promise<ControlState> {
  const decision = text(form, "decision");
  if (!Object.hasOwn(DECIDED, decision)) return wrong(FAILED);
  const { go, stop } = await start(form, "studio_deletion_" + decision, { identity: true, name: false });
  if (!go) return stop;
  if (go.sample) {
    if (!go.sample.states[go.studioId]?.deletion) return wrong(CHANGED);
    if (decision !== "withdrawn") return wrong(REFUSED.needs_second_person!);
    return (await keepSample(go, "studio_deletion_withdrawn", { deletion: null })) ? done(DECIDED.withdrawn!) : wrong(FAILED);
  }
  const request = text(form, "request");
  if (!STUDIO_ID_SHAPE.test(request)) return wrong(CHANGED);
  const { status } = await runCommand(go.operator, "decide_studio_deletion", { p_request: request, p_decision: decision, p_note: go.reason }, { action: "studio_deletion_" + decision, id: go.studioId });
  return DECIDED[status] ? done(DECIDED[status]) : wrong(REFUSED[status] ?? FAILED);
}
