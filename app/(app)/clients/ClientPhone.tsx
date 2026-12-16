import { CopyButton } from "@/components/copy-button";

export function ClientPhone({ phone }: { phone: string }) {
  return (
    <div className="flex min-w-0 flex-wrap items-center">
      <CopyButton
        key={phone}
        value={phone}
        ariaLabel={`Copy phone number ${phone}`}
        variant="quiet"
        size="sm"
        className="min-w-0 max-w-full gap-2 px-0! text-left"
        revealOnFail
      >
        <span className="min-w-0 text-[13px] font-normal text-fg [overflow-wrap:anywhere]">{phone}</span>
      </CopyButton>
    </div>
  );
}
