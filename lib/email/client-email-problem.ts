import type { EmailSendResult } from "./send-appointment";

export const CLIENT_EMAIL_PROBLEMS = ["not_sent", "unconfirmed", "closed", "no_address"] as const;
export type ClientEmailProblem = (typeof CLIENT_EMAIL_PROBLEMS)[number];

export const CLIENT_EMAIL_PROBLEM_COPY: Record<ClientEmailProblem, string> = {
  not_sent: "The client was not emailed. Please let them know yourself.",
  unconfirmed: "We couldn’t confirm that the client’s email went out. Please check that they know.",
  closed: "No new email went to the client. One may already have been sent, or this change can’t be emailed.",
  no_address: "There is no confirmed email address for this client, so no email went out. Please let them know yourself.",
};

export function clientEmailProblem(result: EmailSendResult): ClientEmailProblem | null {
  if (result.ok) return null;
  if (result.notice) return result.notice === "closed" ? "closed" : "not_sent";
  const neverSent = result.definiteNoticeRefusal || result.error === "not_configured" ||
    result.error === "no_recipient" || result.error === "invalid_recipient";
  return neverSent ? "not_sent" : "unconfirmed";
}

export function readClientEmailProblem(value: string | string[] | undefined): ClientEmailProblem | null {
  return CLIENT_EMAIL_PROBLEMS.find((problem) => problem === value) ?? null;
}
