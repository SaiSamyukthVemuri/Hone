import type { ReactNode } from "react";
import { AdminHeader, Notice, SectionHead } from "@/components/admin/kit";
import { FormattedDateTime } from "@/components/formatted-date-time";
import { countText } from "@/lib/admin/business/format";
import type { SharedTextingOverview } from "@/lib/admin/texting-reads";
import { CanadaSwitch } from "./texting-controls";

export function TextingView({ canada, sample, records }: { canada: SharedTextingOverview | null; sample: boolean; records: ReactNode }) {
  return (
    <>
      <AdminHeader title="Texting" facts={["Which studios can text their clients", "What they use"]} />
      {sample ? <Notice tone="info" title="These are the test site's own records.">The sample data does not cover this page.</Notice> : null}
      <section aria-label="Canada" data-testid="canada-switch" className="mt-6">
        <SectionHead title={canada ? `Canada is ${canada.isOpen ? "open" : "closed"}` : "Canada"} />
        {canada ? <Canada canada={canada} /> : <Notice tone="danger" title="Whether Canada is open could not be read. Reload to try again." />}
      </section>
      {records}
    </>
  );
}

function Canada({ canada: { isOpen, changedAt, studiosIfOpen } }: { canada: SharedTextingOverview }) {
  const studios = countText(studiosIfOpen, "studio");
  return (
    <div className="flex max-w-prose flex-col gap-3 pt-2 text-sm">
      {isOpen ? (
        <>
          <p>New Canadian studios text from Hone&apos;s shared number by themselves once their plan runs. Nobody approves them. A studio that was here before turns its texts on in Settings.</p>
          <p className="font-bold">Stopping ends the texts of {studios} at once. Their emails go on.</p>
        </>
      ) : (
        <>
          <p>No Canadian studio texts from Hone&apos;s shared number, except the one that did before. When you open it, new Canadian studios start by themselves, and studios that are here today stay silent until their owner turns texts on.</p>
          <p className="font-bold">{studiosIfOpen === 0 ? "No studio starts texting when you open it." : `${studios} ${studiosIfOpen === 1 ? "starts" : "start"} texting again when you open it.`}</p>
        </>
      )}
      <CanadaSwitch key={String(isOpen)} open={isOpen} studios={studiosIfOpen} />
      {changedAt ? <p className="text-fg-muted">Last changed <FormattedDateTime iso={changedAt} /></p> : null}
    </div>
  );
}
