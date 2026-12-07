import { questionnaireForRow, QUESTIONNAIRE_UNAVAILABLE } from "@/lib/intake/questionnaire";
import { clientDisplayName } from "@/lib/clients/identity";
import { preferredNameColumn, readWithPreferredName } from "@/lib/clients/preferred-name-read";
import { intakeRevision } from "@/lib/intake/revision";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { requirePractitionerWithStudio } from "@/lib/supabase/queries";
import { getIntakeById, getLatestIntakeForClient } from "@/lib/intake/queries";
import { AssistedIntakeEditor } from "./AssistedIntakeEditor";

export default async function AssistedIntakePage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ intake?: string }>;
}) {
  const { id } = await params;
  const sp = await searchParams;
  const requestedIntakeId =
    typeof sp.intake === "string" && sp.intake ? sp.intake : null;

  const { studio } = await requirePractitionerWithStudio();

  const supabase = await createClient();
  const { data: client, error: clientErr } = await readWithPreferredName((includePreferred) =>
    supabase
    .from("clients")
    .select(`id, ${preferredNameColumn(includePreferred)}name`)
    .eq("studio_id", studio.id)
    .eq("id", id)
    .maybeSingle<{ id: string; name: string; preferred_name?: string | null }>(),
  );
  if (clientErr) notFound();
  if (!client) notFound();

  let intake = null;
  if (requestedIntakeId) {
    const looked = await getIntakeById(studio.id, requestedIntakeId);
    if (looked && looked.client_id === id) intake = looked;
  } else {
    intake = await getLatestIntakeForClient(studio.id, id);
  }

  if (!intake || intake.status !== "in_progress") {
    redirect(`/clients/${id}/intake`);
  }

  const catalogue = questionnaireForRow(intake.questionnaire_snapshot);
  if (catalogue.kind === "invalid") return <p role="alert">{QUESTIONNAIRE_UNAVAILABLE}</p>;
  const issuedEnterable = catalogue.steps.slice(0, -1);

  const responses = (intake.responses ?? {}) as Record<string, unknown>;
  const firstStepId = issuedEnterable[0]?.id ?? 1;
  const lastEnterableId =
    issuedEnterable[issuedEnterable.length - 1]?.id ??
    firstStepId;
  const initialStep = Math.min(
    Math.max(Number(intake.current_step) || firstStepId, firstStepId),
    lastEnterableId,
  );

  if (intakeRevision(intake.revision) === null) notFound();

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-2">
        <Link
          href={`/clients/${id}/intake`}
          className="text-sm text-neutral-500 hover:text-neutral-900 dark:hover:text-neutral-100"
        >
          ← Health intake
        </Link>
        <h1 className="min-w-0 [overflow-wrap:anywhere] text-3xl font-semibold tracking-tight">
          Complete intake with {clientDisplayName(client)}
        </h1>
      </div>

      <AssistedIntakeEditor
        questionnaireSnapshot={intake.questionnaire_snapshot}
        clientId={id}
        clientName={clientDisplayName(client)}
        intakeId={intake.id}
        initialStep={initialStep}
        initialResponses={responses}
        initialRevision={intakeRevision(intake.revision)!}
      />
    </div>
  );
}
