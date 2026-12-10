import { MARKETING_PALETTE } from "./marketingNav";

export function EyebrowCaption({ children }: { children: React.ReactNode }) {
  return (
    <p
      className="text-[12px] font-medium uppercase"
      style={{ letterSpacing: "0.2em" }}
    >
      {children}
    </p>
  );
}

export function Hairline({ className = "" }: { className?: string }) {
  return (
    <div
      className={className}
      style={{ height: "1px", backgroundColor: MARKETING_PALETTE.rule }}
      role="separator"
      aria-hidden="true"
    />
  );
}
