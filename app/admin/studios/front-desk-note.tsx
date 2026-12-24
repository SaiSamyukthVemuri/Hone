import Link from "next/link";
import { ADMIN_ROLLOUTS } from "@/lib/rollouts/rollout-keys";

export type FrontDeskState = "available" | "off" | "unknown";

// Constraint: the link shows only while Feature rollouts lists Front Desk, so it never leads to a page without it.
const hasSwitch = (ADMIN_ROLLOUTS as readonly { key: string }[]).some(({ key }) => key === "front_desk");

export function FrontDeskNote({ state, receptionists, created = true }: { state: FrontDeskState; receptionists: number; created?: boolean }) {
  if (receptionists === 0 || state === "available") return null;
  if (state === "unknown") return <p className="text-sm text-warning-fg">Hone could not read whether Front Desk is on for this studio. Reload the page.</p>;
  return (
    <p className="text-sm text-warning-fg">
      Front Desk is still off for this studio, so the owner cannot invite a receptionist yet.{" "}
      {hasSwitch ? <>{created ? "Add it" : "After you create the studio, add it"} to Front Desk in <Link href="/admin/rollouts" className="font-medium underline underline-offset-2">Feature rollouts</Link>, with Front Desk set to Pilot.</> : "Admin has no switch for it."}
    </p>
  );
}
