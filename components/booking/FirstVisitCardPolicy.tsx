"use client";

type Policy = "optional" | "required" | "disabled";
export default function FirstVisitCardPolicy({ value, ready, disabled, onChange }: {
  value: Policy; ready: boolean; disabled: boolean; onChange(value: Policy): void;
}) {
  return (
    <fieldset disabled={disabled} className="space-y-2">
      <legend className="font-medium">Card on file for first visits</legend>
      {(["disabled", "optional", "required"] as const).map((choice) => (
        <label key={choice} className="flex items-center gap-3 py-2">
          <input type="radio" name="booking_card_policy" value={choice}
            disabled={!ready && choice !== "disabled"} checked={value === choice}
            onChange={() => onChange(choice)} />
          {{ disabled: "Do not collect", optional: "Let the client choose", required: "Require a card, including for free consultations" }[choice]}
        </label>
      ))}
      {!ready && <p role="status">Connect Stripe and publish a card authorization form before collecting cards.
        {value === "required" && " First visits cannot be confirmed until setup is complete or you change this setting."}</p>}
    </fieldset>
  );
}
