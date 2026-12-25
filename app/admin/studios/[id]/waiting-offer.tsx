"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition, type ReactNode } from "react";
import { actionClass } from "@/components/admin/kit";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { FormattedDateTime } from "@/components/formatted-date-time";
import type { WaitingOffer as Offer } from "@/lib/admin/studio-page";
import { retryOfferPriceAction, withdrawCurrentOfferAction } from "./agreement-actions";

const LOST = "No answer from Hone. Reload the page to see what happened.";
const Box = ({ title, children, action }: { title: string; children: ReactNode; action: ReactNode }) => (
  <section aria-label={title} className="mt-5 flex flex-wrap items-center justify-between gap-x-6 gap-y-3 rounded-lg border border-line bg-info-surface px-4 py-3 sm:px-6">
    <div className="min-w-0 text-sm leading-6"><h2 className="font-bold text-info-fg">{title}</h2>{children}</div>{action}
  </section>
);

export function WaitingOffer({ studioId, offer }: { studioId: string; offer: Offer }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const withdraw = () => start(async () => {
    const { status } = await withdrawCurrentOfferAction(studioId, offer.id).catch(() => ({ status: "lost" as const }));
    if (status === "withdrawn") { setOpen(false); return router.refresh(); }
    setError(status === "lost" ? LOST : status === "changed" ? "The owner answered or the offer changed. Reload the page." : "That did not work. Nothing was changed. Try again.");
  });
  return (
    <>
      <Box title="An offer is waiting for the owner" action={<button type="button" onClick={() => { setError(null); setOpen(true); }} className={actionClass("light", "px-5")}>Withdraw offer</button>}>
        <p>{offer.headline}</p>
        <p className="text-fg-muted">Made <FormattedDateTime iso={offer.at} format="date" />. The owner accepts it in Settings, Subscription. Nothing changes before that.</p>
      </Box>
      <ConfirmDialog open={open} title="Withdraw the offer?" description="The owner can no longer accept it. The studio keeps what it has now." confirmLabel="Withdraw" tone="danger" pending={pending} error={error} onConfirm={withdraw} onCancel={() => setOpen(false)} />
    </>
  );
}

export function PriceWaiting({ studioId }: { studioId: string }) {
  const router = useRouter();
  const [said, setSaid] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const retry = () => start(async () => {
    const { status } = await retryOfferPriceAction(studioId).catch(() => ({ status: "lost" as const }));
    if (status === "applied" || status === "none") return router.refresh();
    setSaid(status === "lost" ? LOST : status === "late" ? "The owner accepted this more than a day ago, so Hone no longer sets it by itself. Look at the subscription in Stripe. If the price is not there, make the offer again." : status === "not_here" ? "This works in Stripe test mode only for now." : "Stripe did not confirm it. Try again. A second try cannot do it twice.");
  });
  return (
    <Box title="The agreed price is not in Stripe yet" action={<button type="button" onClick={retry} disabled={pending} className={actionClass("light", "px-5")}>{pending ? "Asking Stripe" : "Try again"}</button>}>
      <p>The owner accepted a new price, and Stripe has not confirmed it. Until it does, the next renewal uses the old price.</p>
      {said ? <p role="alert" className="text-danger-fg">{said}</p> : null}
    </Box>
  );
}
