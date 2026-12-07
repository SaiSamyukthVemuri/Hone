import { PendingLink } from "@/components/pending-link";
import { SectionLabel } from "@/components/ui/section-label";

function telHref(phone: string): string {
  return `tel:${phone.replace(/[^\d+]/g, "")}`;
}

const LINK =
  "inline-flex min-h-[44px] items-center break-all text-sm text-neutral-800 underline-offset-2 hover:underline dark:text-neutral-200 md:min-h-0";

export function ContactSidebar({
  clientId,
  phone,
  email,
  address,
}: {
  clientId: string;
  phone: string | null;
  email: string | null;
  address: string | null;
}) {
  return (
    <aside
      aria-label="Contact"
      data-testid="client-profile-contact"
      className="order-last min-w-0 md:order-none"
    >
      <section className="flex flex-col gap-1 rounded-lg border border-neutral-200 p-4 dark:border-neutral-800">
        <SectionLabel as="h2" size="caption">
          Contact
        </SectionLabel>
        {phone && (
          <a href={telHref(phone)} className={LINK}>
            {phone}
          </a>
        )}
        {email && (
          <a href={`mailto:${email}`} className={LINK}>
            {email}
          </a>
        )}
        {address && <p className="whitespace-pre-line text-sm text-neutral-500">{address}</p>}
        {!phone && !email && !address && <p className="text-sm text-neutral-500">Not recorded</p>}
        <PendingLink
          href={`/clients/${clientId}/edit`}
          className="mt-1 inline-flex min-h-[44px] w-fit items-center text-xs text-neutral-500 underline hover:text-neutral-900 dark:hover:text-neutral-100 md:min-h-0"
        >
          Edit contact
        </PendingLink>
      </section>
    </aside>
  );
}
