export type PilotSurface =
  | "before_today"
  | "daily_prep"
  | "follow_up_assistant";

export type PilotIntent = "useful" | "not_useful" | "general";

export const PILOT_FEEDBACK_EMAIL = "hello@hone.care";

const SURFACE_LABELS: Record<PilotSurface, string> = {
  before_today: "Before Today",
  daily_prep: "Daily Prep Brief",
  follow_up_assistant: "Follow-up Assistant",
};

export function pilotSurfaceLabel(surface: PilotSurface): string {
  return SURFACE_LABELS[surface];
}

export function buildPilotFeedbackMailto(
  surface: PilotSurface,
  intent: PilotIntent,
): string {
  const label = SURFACE_LABELS[surface];
  let subject: string;
  let bodyLines: string[];

  switch (intent) {
    case "useful":
      subject = `Hone feedback: ${label}`;
      bodyLines = [`Surface: ${label}`, "Feedback: useful", "", "(Add any details here.)"];
      break;
    case "not_useful":
      subject = `Hone feedback: ${label}`;
      bodyLines = [`Surface: ${label}`, "Feedback: not really", "", "(Add any details here.)"];
      break;
    case "general":
      subject = `Hone feedback: ${label}`;
      bodyLines = [`Surface: ${label}`, "", "(Add any details here.)"];
      break;
  }

  const query = `subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(
    bodyLines.join("\n"),
  )}`;
  return `mailto:${PILOT_FEEDBACK_EMAIL}?${query}`;
}
