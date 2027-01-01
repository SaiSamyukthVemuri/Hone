import { TEXT_LINK_FEEDBACK, cx } from "@/components/ui/control-base";

const LINK = cx("inline-flex min-h-11 max-w-full items-center underline decoration-line-strong underline-offset-4 pointer-fine:min-h-7", TEXT_LINK_FEEDBACK);

export function ContactLinks({ phone, email }: { phone: string | null; email: string | null }) {
  const number = phone?.trim();
  const address = email?.trim();
  if (!number && !address) return null;
  const dial = number?.replace(/[\s().-]/g, "") ?? "";
  const canCall = /^\+?\d+$/.test(dial);
  const canEmail = /^[^\s@]+@[^\s@?]+$/.test(address ?? "");
  return (
    <div data-testid="client-contact-links" className="flex min-w-0 flex-wrap items-center gap-x-4 text-sm text-fg-muted [overflow-wrap:anywhere]">
      {number && (canCall ? <a href={`tel:${dial}`} className={LINK}>{`Call ${number}`}</a> : <span>{number}</span>)}
      {address && (canEmail ? <a href={`mailto:${encodeURIComponent(address).replaceAll("%40", "@")}`} className={LINK}>{`Email ${address}`}</a> : <span>{address}</span>)}
    </div>
  );
}
