import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TEMPLATES } from "@/lib/email/render/registry";
import type { PublishedSnapshot } from "@/lib/email/render/send-resolver";
import type { TemplateContent } from "@/lib/email/render/types";

const NOW = new Date("2026-10-22T12:00:00.000Z");
const studio = { id: "studio", name: "Sample Studio", address: "1 Sample Street, Toronto, ON", slug: "sample-studio", timezone: "America/Toronto", owner_email: "owner@harness.local", postcare_contact_email: null, show_treatment_time_to_clients: false, send_24h_reminders: true, send_2h_reminders: true, send_intake_reminders: true, client_cancellation_enabled: true, client_reschedule_enabled: true };
const reminder = {
  appointment: { id: "appointment", studio_id: "studio", client_id: "client", status: "confirmed", starts_at: "2026-10-23T12:00:00.000Z", ends_at: "2026-10-23T13:00:00.000Z", duration_minutes: 60, service_id: null, practitioner_id: null },
  client: { id: "client", name: "Jordan Sample", email: "client@harness.local" },
  studio, service: null, practitioner: null, treatmentTime: null, intake: null, attachments: null,
};
const intakeOnly = { kind: "reminder_24h", clientEmail: "client@harness.local", studioName: "Sample Studio", timezone: "America/Toronto", startsAt: "2026-10-23T12:00:00.000Z", intake: { id: "intake", status: "in_progress" }, replyTo: null, attachments: null };

function published(key: "appointment_reminder" | "intake_reminder", subject: string): PublishedSnapshot {
  const content: TemplateContent = { ...TEMPLATES[key].defaultContent(), subject: [{ type: "text", text: subject }] };
  return { activated: true, version: 3, content, override: null, branding: null, logoUrl: null };
}

async function build(projection: unknown, snapshot: PublishedSnapshot | null, addressVisibility: unknown = "both") {
  const { parseEmailOperationRender } = await import("@/lib/email/operation-state");
  const { buildAppointmentEmailOperationPayload } = await import("@/lib/email/send-appointment");
  const parsed = parseEmailOperationRender(projection);
  expect(parsed).not.toBeNull();
  const contact = { address: studio.address, address_visibility: addressVisibility, owner_email: studio.owner_email, postcare_contact_email: null };
  return buildAppointmentEmailOperationPayload(parsed!, "reminder_24h", "appointment", addressVisibility, undefined, true, false,
    snapshot ? { read: { ok: true, snapshot }, now: NOW, studioContact: contact, appointment: { startsAt: new Date("2026-10-23T12:00:00.000Z"), endsAt: new Date("2026-10-23T13:00:00.000Z"), durationMinutes: 60, serviceName: "Electrolysis", practitionerName: null } } : undefined)!;
}

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_APP_ORIGIN", "https://example.invalid");
  vi.stubEnv("APPOINTMENT_SIGNING_SECRET", "synthetic-appointment-secret-32-bytes");
  vi.stubEnv("INTAKE_SIGNING_SECRET", "synthetic-intake-secret-32-bytes-xx");
});
afterEach(() => { vi.unstubAllEnvs(); });

describe("operation reminders send the studio's published wording", () => {
  it("an appointment reminder uses the published template", async () => {
    const payload = await build(reminder, published("appointment_reminder", "See you soon"));
    expect(payload.subject.startsWith("See you soon")).toBe(true);
  });

  it("an intake-only reminder uses the published template", async () => {
    const payload = await build(intakeOnly, published("intake_reminder", "Your form is waiting"));
    expect(payload.subject.startsWith("Your form is waiting")).toBe(true);
  });

  it("renders the same bytes every time, so the frozen request digest holds", async () => {
    const a = await build(reminder, published("appointment_reminder", "See you soon"));
    const b = await build(reminder, published("appointment_reminder", "See you soon"));
    expect(a).toEqual(b);
  });

  it("keeps the code wording when nothing is published", async () => {
    const code = await build(reminder, null);
    const inactive = await build(reminder, { activated: false, version: null, content: null, override: null, branding: null, logoUrl: null });
    expect(inactive).toEqual(code);
  });

  it("keeps the code wording when the switch or the templates cannot be read, as before 0506 is applied", async () => {
    const { parseEmailOperationRender } = await import("@/lib/email/operation-state");
    const { buildAppointmentEmailOperationPayload } = await import("@/lib/email/send-appointment");
    const { startSnapshotRead, readPublishedSnapshot } = await import("@/lib/email/render/send-resolver");
    const q: Record<string, unknown> = {};
    q.select = () => q;
    q.eq = () => q;
    q.maybeSingle = async () => ({ data: null, error: { code: "42703", message: "column studios.email_templates_activated_at does not exist" } });
    const read = await startSnapshotRead("studio", "appointment_reminder", (id, key) => readPublishedSnapshot(id, key, { from: () => q } as never));
    expect(read).toEqual({ ok: false });
    const published = { read, now: NOW, studioContact: { address: studio.address, address_visibility: "both", owner_email: studio.owner_email, postcare_contact_email: null } };
    const payload = buildAppointmentEmailOperationPayload(parseEmailOperationRender(reminder)!, "reminder_24h", "appointment", "both", undefined, true, false, published);
    expect(payload).toEqual(await build(reminder, null));
  });

  it("the operation sender reads the published snapshot before freezing the request", () => {
    const src = readFileSync("lib/email/send-appointment.ts", "utf8");
    const body = src.slice(src.indexOf("export async function sendAppointmentReminderOperation"));
    const read = body.indexOf("startSnapshotRead(");
    expect(read).toBeGreaterThan(-1);
    expect(read).toBeLessThan(body.indexOf("adapter.freeze("));
  });
});

describe("an operation intake reminder and the client's name", () => {
  it("greets the client by the name the operation loaded with the appointment", async () => {
    const { parseEmailOperationRender } = await import("@/lib/email/operation-state");
    const { buildAppointmentEmailOperationPayload } = await import("@/lib/email/send-appointment");
    const content: TemplateContent = TEMPLATES.intake_reminder.defaultContent();
    const [hero, ...rest] = content.sections;
    content.sections = [hero!, { id: "hi", kind: "text", title: [], body: [{ type: "paragraph", children: [{ type: "text", text: "Hello " }, { type: "field", key: "client.firstName" }] }] } as never, ...rest];
    const contact = { address: null, address_visibility: "both", owner_email: studio.owner_email, postcare_contact_email: null };
    const payload = buildAppointmentEmailOperationPayload(parseEmailOperationRender(intakeOnly)!, "reminder_24h", "appointment", "both", undefined, true, false, {
      read: { ok: true, snapshot: { activated: true, version: 3, content, override: null, branding: null, logoUrl: null } }, now: NOW, studioContact: contact,
      appointment: { startsAt: new Date("2026-10-23T12:00:00.000Z"), endsAt: new Date("2026-10-23T13:00:00.000Z"), durationMinutes: 60, serviceName: "Electrolysis", practitionerName: null },
      clientName: "Fern",
    });
    expect(payload!.text).toContain("Hello Fern");
  });

  it("the operation reads the client's name and preferred name with the intake appointment", () => {
    const src = readFileSync("lib/email/send-appointment.ts", "utf8");
    const loader = src.slice(src.indexOf("async function loadOperationIntakeAppointment"));
    expect(loader.slice(0, loader.indexOf("\n}\n"))).toMatch(/client:clients\(name, preferred_name\)/);
  });
});

describe("an operation reminder and the treatment-time line", () => {
  it("keeps the line when the studio has it on", async () => {
    const payload = await build({ ...reminder, studio: { ...studio, show_treatment_time_to_clients: true }, treatmentTime: { totalMinutes: 95, sessionCount: 3 } }, published("appointment_reminder", "See you soon"));
    expect(payload!.subject.startsWith("See you soon")).toBe(true);
    expect(payload!.text).toContain("Treatment time so far: ");
    expect(payload!.text).toContain("This will be session 4.");
  });

  it("has no line when the studio has it off", async () => {
    const payload = await build(reminder, published("appointment_reminder", "See you soon"));
    expect(payload!.text).not.toContain("Treatment time");
  });
});

