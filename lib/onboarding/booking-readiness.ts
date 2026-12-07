import type { NewClientReadiness } from "@/lib/booking/new-client-readiness";
import { OWNER_CHOICE_KEYS } from "@/lib/dashboard/setup-card-model";
import type { OnboardingBookingReadiness } from "./steps";

export function onboardingBookingReadiness(r: NewClientReadiness): OnboardingBookingReadiness {
  if (r.status === "ready") return { state: "ready" };
  if (r.status === "unknown") return { state: "unknown" };
  const structural = r.blockers.filter((b) => !OWNER_CHOICE_KEYS.has(b.key));
  if (structural.length > 0) {
    const first = structural[0];
    return { state: "blocked", next: { label: first.label, href: first.href } };
  }
  if (r.unavailable.length > 0) return { state: "unknown" };
  return { state: "ready" };
}
