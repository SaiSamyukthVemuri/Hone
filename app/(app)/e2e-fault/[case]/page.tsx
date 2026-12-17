import { notFound, redirect } from "next/navigation";
import { requirePractitionerWithStudio } from "@/lib/supabase/queries";
import {
  asRouteFaultCase,
  assertRouteFaultNotRequestedInDeployment,
  E2E_ROUTE_FAULT_CANARY,
  E2E_ROUTE_FAULT_UNMARKED_MESSAGE,
  isE2eRouteFaultEnabled,
  shouldFailOnceForToken,
} from "@/lib/reliability/e2e-route-fault";
import { ClientFault } from "./ClientFault";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Fault injection",
  robots: { index: false, follow: false },
};

export default async function E2eFaultPage({
  params,
  searchParams,
}: {
  params: Promise<{ case: string }>;
  searchParams: Promise<{ token?: string }>;
}) {
  assertRouteFaultNotRequestedInDeployment(process.env);

  if (!isE2eRouteFaultEnabled(process.env)) notFound();

  await requirePractitionerWithStudio();

  const { case: rawCase } = await params;
  const faultCase = asRouteFaultCase(rawCase);
  if (!faultCase) notFound();

  if (faultCase === "not-found") notFound();
  if (faultCase === "redirect") redirect("/dashboard");

  const faultMessage = `Failed to load fault fixture: ${E2E_ROUTE_FAULT_CANARY}`;

  if (faultCase === "server-throw") {
    throw new Error(faultMessage);
  }

  if (faultCase === "unmarked-throw") {
    throw new Error(E2E_ROUTE_FAULT_UNMARKED_MESSAGE);
  }

  if (faultCase === "once") {
    const { token } = await searchParams;
    if (!token) notFound();
    if (shouldFailOnceForToken(token)) {
      throw new Error(faultMessage);
    }
  }

  return (
    <div>
      <h1 className="text-2xl font-semibold tracking-tight">Fault fixture</h1>
      <p className="mt-3 text-sm text-neutral-600 dark:text-neutral-400">
        This route rendered normally.
      </p>
      <p className="mt-2 text-sm" data-testid="fault-fixture-ok">
        fault-fixture-rendered
      </p>
      {faultCase === "client-throw" && <ClientFault message={faultMessage} />}
    </div>
  );
}
