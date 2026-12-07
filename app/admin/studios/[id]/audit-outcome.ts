import type { WelcomeEmailResult } from "@/lib/email/send-welcome";
import type { AdminActionOutcome } from "@/lib/audit/admin-actions";

export function auditOutcomeFor(status: WelcomeEmailResult): AdminActionOutcome {
  switch (status) {
    case "sent":
      return "succeeded";
    case "failed":
      return "failed";
    case "not_configured":
    case "already_in_progress": // no-op, a live attempt owns the claim
      return "blocked";
  }
}
