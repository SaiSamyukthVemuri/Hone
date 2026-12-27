import Link from "next/link";
import { ClientForm } from "@/components/client-form";
import { TEXT_LINK_FEEDBACK, cx } from "@/components/ui/control-base";
import { requirePractitionerWithStudio } from "@/lib/supabase/queries";
import { createClientAction } from "./actions";

export default async function NewClientPage() {
  await requirePractitionerWithStudio();
  return (
    <div className="mx-auto flex max-w-2xl flex-col gap-6">
      <div>
        <Link
          href="/clients"
          className={cx("inline-flex min-h-11 items-center text-sm text-fg-muted pointer-fine:min-h-0", TEXT_LINK_FEEDBACK)}
        >
          ← Clients
        </Link>
        <h1 className="mt-2 text-3xl font-semibold tracking-tight">New client</h1>
      </div>

      <ClientForm
        action={createClientAction}
        submitLabel="Save client"
        pendingLabel="Saving…"
        cancelHref="/clients"
      />
    </div>
  );
}
