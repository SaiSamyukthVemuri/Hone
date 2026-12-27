import type { PressGuard } from "@/components/use-press-guard";

export function PressStatus({ press }: { press: PressGuard }) {
  return (
    <span role="status" className={press.refusal ? "mt-2 block text-sm" : "sr-only"}>
      {press.refusal}
      <span className="sr-only"> {press.announcement}</span>
    </span>
  );
}
