import "server-only";

export type EditSameDayGateInput = {
  studioId: string;
  clientId: string;
  timezone: string;
  proposedStart: Date;
  durationMinutes: number;
  excludeAppointmentId: string;
  ack: string | null;
};

export type EditSameDayGate = { kind: "proceed" } | { kind: "warn"; warning: unknown };

// Constraint: HON-301 replaces this body with checkSameDay(createClient(), { ...input, audience: "staff" }).
export async function editSameDayGate(input: EditSameDayGateInput): Promise<EditSameDayGate> {
  void input;
  return { kind: "proceed" };
}
