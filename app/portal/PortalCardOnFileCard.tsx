"use client";

import { useState } from "react";
import { PortalPaymentMethodForm } from "./PortalPaymentMethodForm";
import { TEST_MODE_CARD_NOTE } from "@/lib/payments/portal-card-copy";

type ActiveCardSummary = {
  brand: string;
  last4: string;
  expMonth: number;
  expYear: number;
};

export function PortalCardOnFileCard({
  card,
  publishableKey,
  livemode = false,
  studioName = "",
}: {
  card: ActiveCardSummary;
  publishableKey: string;
  livemode?: boolean;
  studioName?: string;
}) {
  const studio = studioName.trim() || "the studio";
  const [replacing, setReplacing] = useState(false);

  const summary = (
    <p className="text-[14px] text-[#0A0A0A]">
      Card on file: {card.brand} ending in {card.last4}, expires{" "}
      {String(card.expMonth).padStart(2, "0")}/{card.expYear}
    </p>
  );

  if (!replacing) {
    return (
      <section className="flex flex-col gap-3">
        <h3
          className="text-[11px] font-medium uppercase"
          style={{ letterSpacing: "0.18em", color: "#6B6B6B" }}
        >
          Payment method
        </h3>
        {summary}
        <p
          className="text-[12px] leading-[1.5]"
          style={{ color: "#6B6B6B" }}
        >
          Use this if your card expired, was replaced, or you want
          the studio to use a different card for authorized fees.
        </p>
        {livemode ? (
          <div
            className="flex flex-col gap-2 text-[12px] leading-[1.5]"
            style={{ color: "#6B6B6B" }}
          >
            <p className="font-medium text-[#0A0A0A]">
              Card-on-file authorization
            </p>
            <p>
              By saving a payment card on file, you authorize {studio} to charge
              that card for amounts you have agreed to pay under {studio}&apos;s
              booking, cancellation, no-show, and payment policies.
            </p>
            <p>These charges may include, where applicable:</p>
            <ul className="list-disc pl-5">
              <li>appointment or treatment charges you approve;</li>
              <li>no-show fees;</li>
              <li>late-cancellation fees;</li>
              <li>
                other fees that are clearly disclosed to you and authorized
                under the studio&apos;s policy.
              </li>
            </ul>
            <p>
              Your card will only be charged by {studio} for amounts that are
              permitted under the policy you agreed to. Hone is the software
              platform and is not the treatment provider or merchant of record.
            </p>
            <p>
              You may contact {studio} with any questions about charges, refunds,
              cancellation fees, or no-show fees.
            </p>
          </div>
        ) : (
          <p
            className="text-[12px] leading-[1.5]"
            style={{ color: "#6B6B6B" }}
          >
            {TEST_MODE_CARD_NOTE}
          </p>
        )}
        <button
          type="button"
          onClick={() => setReplacing(true)}
          className="self-start px-5 py-2 text-[12px] font-medium uppercase"
          style={{
            backgroundColor: "#0A0A0A",
            color: "#FAFAF7",
            letterSpacing: "0.1em",
          }}
        >
          Replace card
        </button>
      </section>
    );
  }

  return (
    <section className="flex flex-col gap-3">
      <h3
        className="text-[11px] font-medium uppercase"
        style={{ letterSpacing: "0.18em", color: "#6B6B6B" }}
      >
        Replace card
      </h3>
      {summary}
      <PortalPaymentMethodForm
        publishableKey={publishableKey}
        livemode={livemode}
        studioName={studioName}
        mode="replace"
        autoStart
        onCancel={() => setReplacing(false)}
      />
    </section>
  );
}
