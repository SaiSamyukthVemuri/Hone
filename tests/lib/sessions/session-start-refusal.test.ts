import { describe, expect, it } from "vitest";
import {
  SESSION_START_REFUSALS,
  parseSessionStartRefusal,
  classifyAppointmentForStart,
  isAppointmentUuid,
  appointmentPath,
  sessionStartRefusalCopy,
  sessionStartRefusalHref,
} from "@/lib/sessions/session-start-refusal";
describe("session-start refusals (a booking assigned to a colleague is SAID, not thrown)", () => {
  it("parses only known codes; anything else is no refusal", () => {
    for (const code of SESSION_START_REFUSALS) expect(parseSessionStartRefusal(code)).toBe(code);
    expect(parseSessionStartRefusal("assigned_elsewhere ")).toBeNull();
    expect(parseSessionStartRefusal("<script>")).toBeNull();
    expect(parseSessionStartRefusal(undefined)).toBeNull();
    expect(parseSessionStartRefusal(["assigned_elsewhere"])).toBeNull();
  });
  it("names the assigned practitioner and only the recovery that ALWAYS exists", () => {
    const c = sessionStartRefusalCopy("assigned_elsewhere", "SYNTH-FETT Electrologist 2");
    expect(c.title).toBe("This appointment is booked with SYNTH-FETT Electrologist 2");
    expect(c.body).toMatch(/Only SYNTH-FETT Electrologist 2 can start the chart/);
    expect(c.body).toMatch(/Ask SYNTH-FETT Electrologist 2 to open it and start the chart/);
    for (const code of SESSION_START_REFUSALS) {
      for (const assigneeInactive of [false, true]) {
        const { title, body } = sessionStartRefusalCopy(code, "X", { assigneeInactive });
        expect(`${title} ${body}`).not.toMatch(/\bMove\b|reassign/i);
      }
    }
    const gone = sessionStartRefusalCopy("assigned_elsewhere", "SYNTH-FETT Electrologist 2", { assigneeInactive: true });
    expect(gone.title).toMatch(/no longer has access/);
    expect(gone.body).not.toMatch(/\bAsk\b/);
    expect(gone.body).toMatch(/without linking this appointment/);
    expect(sessionStartRefusalCopy("assigned_elsewhere", "  ").title).toBe(
      "This appointment is booked with another practitioner",
    );
    for (const code of SESSION_START_REFUSALS) {
      const { title, body } = sessionStartRefusalCopy(code, null);
      expect(title.length).toBeGreaterThan(10);
      expect(`${title} ${body}`).not.toMatch(/error|exception|failed/i);
    }
  });
  it("redirects back to the SAME client's new-session page, keeping the appointment", () => {
    const href = sessionStartRefusalHref("c-1", "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", "assigned_elsewhere");
    expect(href).toBe("/clients/c-1/sessions/new?appointment_id=aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa&refused=assigned_elsewhere");
  });
});
describe("no existence oracle: another studio's or an unseen appointment answers EXACTLY like a nonexistent id", () => {
  const ctx = { studioId: "studio", clientId: "client", practitionerId: "me" };
  const same = { studio_id: "studio", client_id: "client", practitioner_id: "colleague", practitioner: { display_name: "Colleague Name", active: true } };
  it("a nonexistent/unseen appointment, and one in ANOTHER studio, give the identical decision (code, no name)", () => {
    const missing = classifyAppointmentForStart(null, ctx);
    const otherStudio = classifyAppointmentForStart({ ...same, studio_id: "someone-elses-studio" }, ctx);
    expect(otherStudio).toEqual(missing);
    expect(missing).toEqual({ refusal: "appointment_missing", assignedName: null, assigneeInactive: false });
  });
  it("the other studio's practitioner name and ids never reach the decision, even when the row carries them", () => {
    const d = classifyAppointmentForStart({ ...same, studio_id: "someone-elses-studio", client_id: "other-client" }, ctx);
    expect(JSON.stringify(d)).not.toMatch(/Colleague Name|someone-elses-studio|other-client|colleague/);
  });
  it("the copy for both is the same words, with no name and no time", () => {
    const a = sessionStartRefusalCopy(classifyAppointmentForStart(null, ctx).refusal!, null);
    const b = sessionStartRefusalCopy(classifyAppointmentForStart({ ...same, studio_id: "x" }, ctx).refusal!, null);
    expect(b).toEqual(a);
    expect(JSON.stringify(a)).not.toMatch(/\d{1,2}:\d{2}|Colleague/);
  });
  it("the redirect (action side) is byte-identical for nonexistent, not-visible and other-studio ids", () => {
    const href = (id: string) => sessionStartRefusalHref("client", id, classifyAppointmentForStart(null, ctx).refusal!);
    const other = (id: string) => sessionStartRefusalHref("client", id, classifyAppointmentForStart({ ...same, studio_id: "x" }, ctx).refusal!);
    expect(other("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa")).toBe(href("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"));
  });
  it("only an appointment in THIS studio may say more: another client's, or a colleague's (the name appears only then)", () => {
    expect(classifyAppointmentForStart({ ...same, client_id: "other" }, ctx).refusal).toBe("other_client");
    const d = classifyAppointmentForStart(same, ctx);
    expect(d.refusal).toBe("assigned_elsewhere");
    expect(d.assignedName).toBe("Colleague Name");
  });
  it("'other_studio' no longer exists as a code or a copy branch", () => {
    expect((SESSION_START_REFUSALS as readonly string[]).includes("other_studio")).toBe(false);
    expect(parseSessionStartRefusal("other_studio")).toBeNull();
  });
});
describe("a malformed appointment id is answered as missing, before any lookup, and never reaches a path", () => {
  const BAD = ["not-a-uuid", "../../etc/passwd", "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/../x", "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa?x=1", "%2e%2e", "<script>", ""];
  it("isAppointmentUuid accepts only a UUID", () => {
    expect(isAppointmentUuid("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa")).toBe(true);
    for (const b of BAD) expect(isAppointmentUuid(b)).toBe(false);
    expect(isAppointmentUuid(undefined)).toBe(false);
    expect(isAppointmentUuid(["aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"])).toBe(false);
  });
  it("appointmentPath never builds a path from a malformed id", () => {
    for (const b of BAD) expect(appointmentPath(b)).toBe("/calendar");
    expect(appointmentPath("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa")).toBe("/calendar/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa");
  });
  it("the refusal redirect never echoes a malformed id", () => {
    for (const b of BAD) {
      const href = sessionStartRefusalHref("client", b, "appointment_missing");
      expect(href).toBe("/clients/client/sessions/new?appointment_id=invalid&refused=appointment_missing");
    }
  });
});
