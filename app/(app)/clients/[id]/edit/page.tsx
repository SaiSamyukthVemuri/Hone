import Link from "next/link";
import { notFound } from "next/navigation";
import {
  getClientById,
  requirePractitionerWithStudio,
} from "@/lib/supabase/queries";
import { ClientForm, type ClientFormValues } from "@/components/client-form";
import { baselineFromRow } from "@/lib/clients/profile-baseline";
import { clientDisplayName, type WithPreferredName } from "@/lib/clients/identity";
import { readLegalIdentity } from "@/lib/clients/legal-identity";
import { LegalIdentityForm } from "@/components/legal-identity-form";
import { RevealOnOpen } from "@/components/reveal-on-open";
import { clientDetailInputId, focusedClientDetail } from "@/lib/record-keeping/detail-gaps";
import { createClient } from "@/lib/supabase/server";
import { pauseClientAction, resumeClientAction, updateClientAction, unarchiveClientAction } from "../actions";
import { ArchiveClientControl } from "./ArchiveClientControl";
import { UnarchiveClientForm } from "../../UnarchiveClientForm";

export default async function EditClientPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { id } = await params;
  const focusField = focusedClientDetail((await searchParams)?.focus);
  const { studio } = await requirePractitionerWithStudio();
  const data = await getClientById(studio.id, id);
  if (!data) notFound();

  const c = data.client;
  const preferredName = (c as WithPreferredName).preferred_name ?? "";
  const initial: ClientFormValues = {
    name: c.name ?? "",
    preferred_name: preferredName,
    pronouns: c.pronouns ?? "",
    date_of_birth: c.date_of_birth ?? "",
    phone: c.phone ?? "",
    email: c.email ?? "",
    address: c.address ?? "",
    fitzpatrick_type:
      c.fitzpatrick_type != null ? String(c.fitzpatrick_type) : "",
    allergies: c.allergies ?? "",
    emergency_contact_name: c.emergency_contact_name ?? "",
    emergency_contact_phone: c.emergency_contact_phone ?? "",
  };

  const isArchived = c.archived_at != null;
  const isPaused = c.paused_at != null;

  const legal = await readLegalIdentity(await createClient(), id);

  return (
    <div className="mx-auto flex max-w-2xl flex-col gap-8">
      <div>
        <Link
          href={`/clients/${id}`}
          className="min-w-0 [overflow-wrap:anywhere] text-sm text-neutral-500 hover:text-neutral-900 dark:hover:text-neutral-100"
        >
          ← {clientDisplayName({ name: c.name, preferred_name: preferredName })}
        </Link>
        <h1 className="mt-2 text-3xl font-semibold tracking-tight">Edit client</h1>
      </div>

      <ClientForm
        action={updateClientAction}
        initialValues={initial}
        submitLabel="Save changes"
        pendingLabel="Saving…"
        cancelHref={`/clients/${id}`}
        hiddenFields={{ client_id: id }}
        baseline={baselineFromRow(c as unknown as Record<string, unknown>)}
        saveAnywayLabel="Save changes anyway"
        softSave
      />
      {focusField && <RevealOnOpen targetId={clientDetailInputId(focusField)} />}

      {legal.ok ? (
        <LegalIdentityForm
          clientId={id}
          initial={{
            given: legal.value?.legal_given_name ?? "",
            middle: legal.value?.legal_middle_name ?? "",
            family: legal.value?.legal_family_name ?? "",
          }}
          stored={
            legal.value
              ? {
                  given: legal.value.legal_given_name ?? null,
                  middle: legal.value.legal_middle_name ?? null,
                  family: legal.value.legal_family_name ?? null,
                }
              : null
          }
        />
      ) : (
        <p className="rounded-lg border border-neutral-200 p-4 text-sm text-neutral-500 dark:border-neutral-800">
          The legal name could not be loaded right now. Reload the page to try again.
        </p>
      )}

      {!isArchived && (
        <section id="client-pause" tabIndex={-1} className="flex scroll-mt-24 flex-col gap-3 border-t border-neutral-200 pt-6 dark:border-neutral-800">
          <h2 className="text-base font-medium text-neutral-900 dark:text-neutral-100">
            {isPaused ? "Paused client" : "Pause this client"}
          </h2>
          <p className="text-sm text-neutral-600 dark:text-neutral-400">
            {isPaused
              ? "This client can still book, and stays off the rebooking list until you resume them."
              : "For a client taking a break. They can still book and use the portal, and they stay off the rebooking list until resumed."}
          </p>
          <UnarchiveClientForm
            action={isPaused ? resumeClientAction : pauseClientAction}
            clientId={id}
            variant="secondary"
            busyLabel={isPaused ? "Resuming…" : "Pausing…"}
            failureMessage={isPaused ? "Could not resume this client. Check your connection and try again." : "Could not pause this client. Check your connection and try again."}
          >
            {isPaused ? "Resume client" : "Pause client"}
          </UnarchiveClientForm>
        </section>
      )}

      <section id="client-archive" tabIndex={-1} className="flex scroll-mt-24 flex-col gap-3 border-t border-neutral-200 pt-6 dark:border-neutral-800">
        <h2 className="text-base font-medium text-neutral-900 dark:text-neutral-100">
          {isArchived ? "Archived client" : "Archive this client"}
        </h2>
        {isArchived ? (
          <>
            <p className="text-sm text-neutral-600 dark:text-neutral-400">
              This client is hidden from active lists, search, and the
              dashboard birthday surface. Historical records still
              exist (past appointments, sessions, intake, audit) and
              are reachable from this page.
            </p>

            <UnarchiveClientForm action={unarchiveClientAction} clientId={id} variant="secondary" busyLabel="Unarchiving…">
              Unarchive client
            </UnarchiveClientForm>
          </>
        ) : (
          <>
            <p className="text-sm text-neutral-600 dark:text-neutral-400">
              Removes the client from active lists and search. Use this
              for test clients and duplicate entries. Historical
              records (past appointments, sessions, intake, audit) are
              preserved and remain reachable from this page. Real
              client deletion is not supported.
            </p>
            <ArchiveClientControl clientId={id} clientName={clientDisplayName({ name: c.name, preferred_name: preferredName })} />
          </>
        )}
      </section>
    </div>
  );
}
