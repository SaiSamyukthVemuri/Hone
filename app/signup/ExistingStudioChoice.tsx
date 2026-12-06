import Link from "next/link";
import { Button } from "@/components/ui/button";
import { readOwnerBilling } from "@/lib/subscriptions/owner-billing";
import { PLANS, type PlanKey } from "@/lib/subscriptions/plans";
import { openOwnedStudio } from "./existing-actions";

type Owned = { studioId: string; studioName: string };

// Sam (6 Dec): a signed-in owner who chose a plan is never sent back to their studio silently. Each studio they own is
// listed with an explicit choice; the chosen plan travels with whichever path they take.
export async function ExistingStudioChoice({ plan, studios }: { plan: PlanKey; studios: Owned[] }) {
  const label = PLANS[plan].label;
  const rows = await Promise.all(
    studios.map(async (s) => ({ ...s, billing: (await readOwnerBilling(s.studioId)).billing })),
  );
  return (
    <main className="mx-auto grid min-h-screen max-w-md content-center gap-5 px-6">
      <h1 className="text-3xl font-semibold">You already have a Hone studio</h1>
      <p>
        You chose the {label} plan · US${PLANS[plan].unitAmount / 100}/month. Choose what to do next. Nothing changes
        until you confirm.
      </p>
      {rows.map(({ studioId, studioName, billing }) => (
        <section key={studioId} className="grid gap-3 rounded border p-4">
          <h2 className="font-semibold">{studioName}</h2>
          <form action={openOwnedStudio}>
            <input type="hidden" name="studio_id" value={studioId} />
            <input type="hidden" name="plan" value={plan} />
            <input type="hidden" name="next" value="dashboard" />
            <Button type="submit">Open {studioName}</Button>
          </form>
          {!billing ? (
            <p className="text-sm">
              {studioName}&rsquo;s plan was arranged with Hone. Email hello@hone.care to change it.
            </p>
          ) : billing.plan === plan && billing.status === "active" ? (
            <p className="text-sm">
              {studioName} is already on the {label} plan.
            </p>
          ) : billing.status === "active" ? (
            <form action={openOwnedStudio}>
              <input type="hidden" name="studio_id" value={studioId} />
              <input type="hidden" name="plan" value={plan} />
              <input type="hidden" name="next" value="plan" />
              <Button type="submit" variant="primary">
                Change {studioName} to {label}
              </Button>
              <p className="mt-1 text-sm">You review the change in Settings, Subscription before it applies.</p>
            </form>
          ) : (
            <p className="text-sm">
              Its subscription needs attention first.{" "}
              <Link href="/settings/subscription" className="underline">
                Manage the subscription
              </Link>
            </p>
          )}
        </section>
      ))}
    </main>
  );
}
