import { describe, expect, it } from "vitest";
import { readFileSync, existsSync } from "node:fs";
import path from "node:path";

const ROOT = path.resolve(__dirname, "../..");

function read(rel: string): string {
  const full = path.join(ROOT, rel);
  return existsSync(full) ? readFileSync(full, "utf8") : "";
}
function code(rel: string): string {
  return read(rel)
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/.*$/gm, "$1");
}

const ACTIONS = "app/(app)/calendar/move-appointment-actions.ts";
const NOTIFY = "lib/email/notify-appointment-moved.ts";
const DIALOG = "app/(app)/calendar/MoveAppointmentDialog.tsx";
const BUTTON = "app/(app)/calendar/MoveAppointmentButton.tsx";

describe("move actions: atomic same-record move via the one RPC", () => {
  const c = code(ACTIONS);
  it("routes the move through move_or_reassign_appointment and nothing else", () => {
    expect(c).toMatch(/rpc\(\s*["']move_or_reassign_appointment["']/);
  });
  it("never cancels + rebooks — no appointment insert / cancel / delete in the move path", () => {
    expect(c).not.toMatch(/\.insert\(/);
    expect(c).not.toMatch(/\.delete\(/);
    expect(c).not.toMatch(/cancel_appointment|mark_appointment|cancelAppointment/i);
    expect(c).not.toMatch(/\.update\(\s*{/);
  });
});

describe("move actions: server-resolved tenant, never browser-supplied", () => {
  const c = code(ACTIONS);
  it("resolves studio + practitioner via getCurrentPractitionerWithStudio", () => {
    expect(c).toMatch(/getCurrentPractitionerWithStudio\(/);
  });
  it("scopes the appointment read to the server-resolved studio.id", () => {
    expect(c).toMatch(/\.eq\(\s*["']studio_id["']\s*,\s*studio\.id\s*\)/);
  });
  it("passes the server-resolved practitioner.id + studio.id to the RPC", () => {
    expect(c).toMatch(/p_actor_practitioner_id:\s*practitioner\.id/);
    expect(c).toMatch(/p_studio_id:\s*studio\.id/);
  });
});

describe("move actions: closed outcome mapping, no raw error leak", () => {
  const c = code(ACTIONS);
  it("maps a 23P01 exclusion violation to safe conflict copy", () => {
    expect(c).toMatch(/["']23P01["']/);
    expect(c).toMatch(/That time is no longer available/);
  });
  it("maps each RPC result string to a typed outcome", () => {
    for (const r of [
      "moved",
      "no_change",
      "stale_appointment",
      "not_authorized",
      "appointment_not_found",
      "appointment_not_movable",
      "invalid_time",
    ]) {
      expect(c).toContain(`"${r}"`);
    }
  });
  it("stale + no_change carry their specific copy", () => {
    expect(c).toMatch(/changed in another window/);
    expect(c).toMatch(/Choose a different appointment time/);
  });
  it("never surfaces a raw DB/RPC error message to the user", () => {
    expect(c).not.toMatch(/\.message\b/);
    expect(c).not.toMatch(/String\(\s*error\s*\)/);
  });
});

describe("move actions: origin-before-mutation, notify-after-commit ordering", () => {
  const c = code(ACTIONS);
  const idxOrigin = c.indexOf("getRequiredAppOrigin(");
  const idxRpc = c.search(/rpc\(\s*["']move_or_reassign_appointment["']/);
  const idxNotify = c.indexOf("notifyAppointmentMoved(");
  it("resolves + validates the app origin BEFORE the RPC mutation", () => {
    expect(idxOrigin).toBeGreaterThan(-1);
    expect(idxRpc).toBeGreaterThan(-1);
    expect(idxOrigin).toBeLessThan(idxRpc);
  });
  it("sends the client notification AFTER the commit", () => {
    expect(idxNotify).toBeGreaterThan(idxRpc);
  });
  it("revalidates the calendar, detail, client, and dashboard surfaces", () => {
    for (const p of ["/calendar", "/calendar/upcoming", "/dashboard"]) {
      expect(c).toContain(`revalidatePath("${p}")`);
    }
    expect(c).toMatch(/revalidatePath\(`\/calendar\/\$\{appointmentId\}`\)/);
    expect(c).toMatch(/revalidatePath\(`\/clients\/\$\{appt\.client_id\}`\)/);
  });
});

describe("move notification: best-effort, PHI-free, no confirmation-claim reuse", () => {
  const c = code(NOTIFY);
  it("is fail-open (wrapped in try/catch, returns degraded on failure)", () => {
    expect(c).toMatch(/try\s*{/);
    expect(c).toMatch(/return\s+["']degraded["']/);
  });
  it("does not reuse the one-time confirmation email/SMS claim slots", () => {
    expect(c).not.toMatch(/confirmation_sent_at|confirmation_claimed_at|confirmation_send/);
    expect(c).not.toMatch(/sendConfirmation|markConfirmation/);
  });
  it("sends no SMS for a move (email-only in this feature)", () => {
    expect(c).not.toMatch(/sendSms|sendSMS|twilio|passesConsentGate/i);
  });
  it("records only a PHI-free ops signal on failure (no client identity)", () => {
    const safe = c.match(/safeDetails:\s*{[^}]*}/)?.[0] ?? "";
    expect(safe).toMatch(/channel/);
    expect(safe).not.toMatch(/\$\{/);
    expect(safe).not.toMatch(/clientName|\bemail:|\.email\b/);
  });
});

describe("move UI: client boundary holds no service-role / admin / server-only code", () => {
  for (const rel of [DIALOG, BUTTON]) {
    it(`${path.basename(rel)} is a client component with no admin/service-role import`, () => {
      const raw = read(rel);
      expect(raw).toMatch(/^["']use client["'];/m);
      expect(raw).not.toMatch(/admin-server|createAdminClient|service_role|server-only/);
      expect(raw).not.toMatch(/SUPABASE_SERVICE_ROLE|createClient\(/);
    });
  }
  it("the dialog mutates ONLY through the two exported server actions", () => {
    const raw = read(DIALOG);
    expect(raw).toMatch(/loadMoveSlotsAction/);
    expect(raw).toMatch(/moveAppointmentAction/);
  });
});

describe("move feature: no Google Calendar / Stripe entanglement", () => {
  it("neither the action nor the notification touches Google sync or Stripe state", () => {
    for (const rel of [ACTIONS, NOTIFY]) {
      const c = code(rel);
      expect(c).not.toMatch(/calendar_event|google|gcal|worker_enabled|outbox/i);
      expect(c).not.toMatch(/stripe|paymentIntent|refund|charge/i);
    }
  });
});

describe("move: closed mode contract + owner-only custom time", () => {
  const c = code(ACTIONS);
  it("mode is a CLOSED set (available_slot | custom_time) and an unknown mode is rejected", () => {
    expect(c).toMatch(/"available_slot"\s*\|\s*"custom_time"/);
    expect(c).toMatch(/mode !== "available_slot" && mode !== "custom_time"/);
  });
  it("custom_time is authorized on the LIVE server-resolved owner role (not the browser)", () => {
    expect(c).toMatch(/mode === "custom_time"/);
    expect(c).toMatch(/practitioner\.role !== "owner"/);
    expect(c).not.toMatch(/input\.(isOwner|role|canUseCustomTime|allowOutsideAvailability|studioId|practitionerId)/);
  });
  it("custom_time requires the explicit override acknowledgement", () => {
    expect(c).toMatch(/outsideAvailabilityConfirmed/);
    expect(c).toMatch(/Confirm that you want to override regular availability/);
  });
  it("available_slot re-verifies the target against a server-recomputed slot list (by instant)", () => {
    expect(c).toMatch(/mode === "available_slot"/);
    expect(c).toMatch(/getAvailableSlots\(/);
    expect(c).toMatch(/getTime\(\) ===\s*\n?\s*targetMs|=== targetMs/);
  });
  it("canUseCustomTime is derived ONLY from the server role", () => {
    expect(c).toMatch(/canUseCustomTime\s*=\s*practitioner\.role === "owner"/);
  });
  it("still ONE dialog, ONE action, ONE RPC — no second mutation path", () => {
    expect((code(ACTIONS).match(/rpc\(\s*["']move_or_reassign_appointment["']/g) ?? []).length).toBe(1);
    const dialog = read(DIALOG);
    expect(dialog).toMatch(/moveAppointmentAction/);
    expect(dialog).toMatch(/loadMoveSlotsAction/);
    expect(dialog).not.toMatch(/admin-server|createAdminClient|service_role/);
  });
  it("custom-time UI gates the button on acknowledgement + a valid time (owner-only render)", () => {
    const dialog = read(DIALOG);
    expect(dialog).toMatch(/canUseCustomTime &&/);
    expect(dialog).toMatch(/I understand this time overrides regular availability/);
    expect(dialog).toMatch(/ackOverride/);
  });
});

describe("move follow-up leaves the PR #433 cancellation-email actor work intact", () => {
  it("cancellation-email actor code is still present", () => {
    const tpl = read("lib/email/templates/appointment.ts");
    expect(tpl).toMatch(/cancellationActorSummary/);
    expect(tpl).toMatch(/CancellationActorRole/);
    expect(tpl).toMatch(/Studio owner/);
  });
  it("cancellation-email actor tests are still present", () => {
    expect(existsSync(path.join(ROOT, "tests/lib/email/cancellation-actor.test.ts"))).toBe(true);
  });
});

describe("move dialog: footer stays painted + submit locks synchronously", () => {
  const raw = read(DIALOG);
  it("the action footer is NOT position:sticky (flex-shell, not sticky-in-overflow)", () => {
    expect(raw).not.toMatch(/sticky\s+bottom-0/);
    expect(raw).not.toMatch(/sticky\s+top-0/);
  });
  it("header + footer are shrink-0 flex children; body is the only scroll region (min-h-0)", () => {
    expect(raw).toMatch(/flex shrink-0 flex-col[^"]*border-t/);
    expect(raw).toMatch(/flex items-center justify-end gap-3/);
    expect(raw).toMatch(/min-h-0 flex-1 overflow-y-auto/);
  });
  it("submission lock is an EXPLICIT useState + one-shot ref, set synchronously (not only useTransition)", () => {
    expect(raw).toMatch(/const \[submitting, setSubmitting\] = useState\(false\)/);
    expect(raw).toMatch(/submittingRef = useRef\(false\)/);
    expect(raw).not.toMatch(/startSubmit\(/);
    expect(raw).toMatch(/if \(submittingRef\.current \|\| !canConfirm\) return/);
    expect(raw).toMatch(/submittingRef\.current = true;\s*\n\s*setSubmitting\(true\)/);
  });
  it("the submit button exposes aria-busy while submitting", () => {
    expect(raw).toMatch(/aria-busy=\{submitting\}/);
  });
});

describe("move dialog: the disabled Move button explains itself", () => {
  const raw = read(DIALOG);
  const gate = read("app/(app)/calendar/move-confirm-state.ts");
  it("renders the reason in the ALWAYS-PAINTED footer, not the scroll body", () => {
    const footer = raw.slice(raw.indexOf("flex shrink-0 flex-col"));
    expect(footer).toMatch(/data-testid="confirm-disabled-reason"/);
    expect(footer).toMatch(/\{disabledReason\}/);
  });
  it("associates the reason with the button for assistive technology", () => {
    expect(raw).toMatch(/aria-describedby=\{disabledReason \? "move-confirm-reason" : undefined\}/);
  });
  it("derives the copy from the SAME state machine as the button state", () => {
    expect(raw).toMatch(
      /const \{ canConfirm, disabledReason, reassignmentNotice, isReassign, timeChanged \} = moveConfirmState\(/,
    );
    expect((raw.match(/moveConfirmState\(/g) ?? []).length).toBe(1);
  });
  it("keeps the custom-time override an OWNER acknowledgement, not a bypass", () => {
    expect(gate).toMatch(/if \(!targetChosen\) return blocked\(MOVE_REASON\.reassignmentRequired\)/);
    expect(gate).toMatch(/if \(!ackOverride\) return blocked\(MOVE_REASON\.acknowledge\)/);
    expect(gate).toMatch(/if \(!hasSlot\) return blocked\(MOVE_REASON\.chooseSlot\)/);
  });
  it("preserves the server no_change contract instead of spending a round trip", () => {
    expect(gate).toMatch(/if \(!timeChanged && !isReassign\) return blocked\(MOVE_REASON\.noChange\)/);
  });
});

describe("move dialog: instants are compared as instants, in one place", () => {
  const raw = read(DIALOG);
  const gate = read("app/(app)/calendar/move-confirm-state.ts");

  it("the dialog compares no timestamps of its own", () => {
    expect(raw).not.toMatch(/selected\.start !== appointment\.startsAt/);
    expect(raw).not.toMatch(/const timeChanged =/);
    expect(raw).toMatch(/currentStartsAt: appointment\.startsAt/);
    expect(raw).toMatch(/proposedStartsAt,/);
  });

  it("the gate parses both sides exactly once, and fails closed", () => {
    expect(gate).toMatch(/export function isDifferentInstant/);
    expect(gate).toMatch(/const c = new Date\(current\)\.getTime\(\)/);
    expect(gate).toMatch(/const p = new Date\(proposed\)\.getTime\(\)/);
    expect(gate).toMatch(/if \(Number\.isNaN\(c\) \|\| Number\.isNaN\(p\)\) return false/);
    expect(gate).toMatch(/const timeChanged = isDifferentInstant\(currentStartsAt, proposedStartsAt\)/);
    expect((gate.match(/isDifferentInstant\(/g) ?? []).length).toBe(2);
  });

  it("never normalises the TEXT instead of parsing it", () => {
    for (const forbidden of [/\.replace\(\/Z\//, /endsWith\("Z"\)/, /"\+00:00"/, /slice\(0, *19\)/]) {
      expect(gate).not.toMatch(forbidden);
      expect(raw).not.toMatch(forbidden);
    }
  });
});
