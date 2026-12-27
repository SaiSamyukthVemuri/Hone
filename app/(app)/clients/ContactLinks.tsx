const style = "inline-flex min-h-11 max-w-full items-center text-sm text-fg-muted underline decoration-line-strong underline-offset-4 [overflow-wrap:anywhere] hover:text-fg focus-visible:outline-2 pointer-fine:min-h-7";

export function ContactLinks({ phone, email }: { phone?: string | null; email?: string | null }) {
  const number = phone?.trim();
  const address = email?.trim();
  const dial = number?.replace(/[\s().-]/g, "");
  const callable = dial && /^\+?\d+$/.test(dial);
  const mail = address && /^[^\s@]+@[^\s@]+$/.test(address);
  if (!number && !address) return null;
  return (
    <div className="flex min-w-0 flex-wrap gap-x-4 text-sm text-fg-muted [overflow-wrap:anywhere]">
      {callable ? <a className={style} href={`tel:${dial}`}>{number}</a> : number && <span>{number}</span>}
      {mail ? <a className={style} href={`mailto:${encodeURIComponent(address).replace("%40", "@")}`}>{address}</a> : address && <span>{address}</span>}
    </div>
  );
}
