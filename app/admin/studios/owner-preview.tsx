import type { ReactNode } from "react";
import { FREE_LABEL, longDate, teamLabel } from "@/lib/commercial/statement";
import { isDuration, isPaid, planSeats, type StudioForm } from "@/lib/commercial/offer";
import { parsePlanKey, PLANS } from "@/lib/subscriptions/plans";

const Row = ({ label, children }: { label: string; children: ReactNode }) => (
  <div className="flex items-baseline justify-between gap-4 py-2 text-sm leading-[1.4375rem]"><dt className="text-fg-muted">{label}</dt><dd className="m-0 text-right font-bold">{children}</dd></div>
);

type Kind = { amount: string; under: string; rows: [string, string][]; text: string };
function describe(form: StudioForm, subscriber: boolean): Kind | null {
  const plan = parsePlanKey(form.plan);
  if (!plan || !form.arrangement) return null;
  const list = `$${PLANS[plan].unitAmount / 100}`;
  if (!isPaid(form.arrangement)) {
    const until = form.arrangement === "free_until";
    return {
      amount: "$0", under: "No charge and no tax",
      rows: [["First charge", "None"], ["Card", "Not needed"], ["Ends", until ? (/^\d{4}-\d{2}-\d{2}$/.test(form.freeThrough) ? longDate(form.freeThrough) : "Choose the last free day") : "No end date"]],
      text: until ? "Hone never charges by itself after the last free day." : FREE_LABEL[form.arrangement as keyof typeof FREE_LABEL] + ". The owner accepts, and the studio opens.",
    };
  }
  const dollar = form.arrangement === "one_dollar";
  const months = dollar && isDuration(form.duration) && form.duration !== "ongoing" ? Number(form.duration) : null;
  const price = dollar ? "$1" : list;
  return {
    amount: price, under: "Plus applicable tax",
    rows: [
      ["First charge", subscriber ? "Next renewal" : "After acceptance"], ["Renews", "Monthly at " + price],
      ...(months ? [["Then", `${list} from the ${months === 1 ? "second" : "fourth"} payment`] as [string, string]] : []), ["Ends", "When cancelled"],
    ],
    text: subscriber ? "The owner accepts in Hone. The card and the renewal day stay the same." : "The owner reviews the offer and adds a card through Stripe before billing starts.",
  };
}

export function OwnerPreview({ form, subscriber = false }: { form: StudioForm; subscriber?: boolean }) {
  const plan = parsePlanKey(form.plan);
  const kind = describe(form, subscriber);
  const seats = planSeats(form);
  return (
    <aside aria-label="Owner preview" className="grid gap-[1.3125rem]">
      <section className="rounded-lg border border-line bg-surface px-[1.3125rem] pb-5 pt-3">
        <div aria-hidden="true" className="h-1 bg-[#2454de]" />
        <div className="px-1">
          <h2 className="pt-1.5 text-[1.3125rem] font-bold leading-8 tracking-[-0.01em]">Owner preview</h2>
          <p className="break-words pt-3 text-[0.9375rem] leading-6 text-fg-muted">{form.name.trim() || "New studio"} <span aria-hidden="true">·</span> {plan ? PLANS[plan].label : "No plan yet"}</p>
          {kind ? (
            <>
              <p className="flex items-baseline gap-[1.125rem] pt-3"><span className="text-[2.5rem] font-bold leading-[3.25rem] tracking-[-0.03em]">{kind.amount}</span><span className="text-base text-fg-muted">USD / month</span></p>
              <p className="border-b border-line pb-4 text-sm leading-6 text-fg-muted">{kind.under}</p>
              <dl className="pt-3">{kind.rows.map(([label, value]) => <Row key={label} label={label}>{value}</Row>)}{seats ? <Row label="Team">{teamLabel(seats)}</Row> : null}</dl>
              <p className="pt-3 text-sm leading-[1.3125rem]">{kind.text}</p>
            </>
          ) : <p className="pt-3 text-sm leading-6 text-fg-muted">The price appears here when you choose a plan and what the studio pays.</p>}
        </div>
      </section>
      {kind && isPaid(form.arrangement) && !subscriber ? (
        <section className="rounded-lg bg-info-surface px-[1.625rem] pb-6 pt-3.5 text-sm leading-[1.375rem]">
          <h2 className="font-bold leading-6 text-info-fg">Change your mind?</h2>
          <p className="pt-1.5">Choose Free access to remove the charge before you send the invitation.</p>
        </section>
      ) : null}
    </aside>
  );
}
