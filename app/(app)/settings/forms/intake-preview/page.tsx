import { createAdminClient } from "@/lib/supabase/admin-server";
import { ISSUED_QUESTIONNAIRE, questionnaireForRow } from "@/lib/intake/questionnaire";
import { editableForm } from "@/lib/intake/intake-form-edit";
import { requirePractitionerWithStudio } from "@/lib/supabase/queries";
import { OwnerOnlyNotice, SettingsViewHeading } from "@/components/settings/view-heading";
import { IntakeFormEditor } from "./IntakeFormEditor";
import { IntakePreview } from "./preview";
import { intakeCustomizationFor } from "./rollout";

export const metadata = { title: "Intake form preview" };

export default async function IntakePreviewPage() {
  const { practitioner, studio } = await requirePractitionerWithStudio();
  if (practitioner.role !== "owner" || !practitioner.active) {
    return (
      <OwnerOnlyNotice>
        Only studio owners can manage the studio&rsquo;s client forms. To review a
        client&rsquo;s intake or consent, open that client.
      </OwnerOnlyNotice>
    );
  }

  const [{ data, error }, customizable] = await Promise.all([
    createAdminClient()
      .from("studio_intake_form_versions")
      .select("version_number, definition")
      .eq("studio_id", studio.id)
      .order("version_number", { ascending: false })
      .limit(1)
      .maybeSingle(),
    intakeCustomizationFor(studio.id),
  ]);
  const base = questionnaireForRow(ISSUED_QUESTIONNAIRE).steps;
  const current = questionnaireForRow(data?.definition ?? ISSUED_QUESTIONNAIRE).steps;

  return (
    <section className="flex flex-col gap-8">
      <SettingsViewHeading title="Intake form preview">
        {customizable
          ? "Reword, hide or reorder questions that are not locked, and add your own."
          : "Add and reorder your own questions. Health and safety questions are locked."}
      </SettingsViewHeading>

      {error
        ? <p role="alert">The intake form is unavailable. Only the standard questions are shown.</p>
        : <IntakeFormEditor base={base} baseVersion={ISSUED_QUESTIONNAIRE.catalogue_version}
            initial={editableForm(data?.definition ?? null, base)} version={data?.version_number ?? 0} customizable={customizable} />}

      <div
        role="status"
        className="flex flex-col gap-1 rounded-md border border-blue-300 bg-blue-50 px-4 py-3 text-sm text-blue-900 dark:border-blue-700/50 dark:bg-blue-950/30 dark:text-blue-100"
      >
        <p className="font-medium">Published form. No client record will be created.</p>
        <p className="text-xs">
          To send an intake, open the client and use &ldquo;Request intake update&rdquo; on their profile.
        </p>
      </div>
      <IntakePreview steps={current} />
    </section>
  );
}
