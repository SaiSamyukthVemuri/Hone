import Link from "next/link";
import type { ReactNode } from "react";
import { FOCUS_RING, cx } from "@/components/ui/control-base";

const STEPS = ["Account", "Review", "Payment"] as const;
export type SignupStep = 1 | 2 | 3;

function Steps({ current }: { current: SignupStep }) {
  return (
    <ol aria-label="Sign-up steps" className="flex items-center gap-2 text-xs sm:text-sm">
      {STEPS.map((name, at) => {
        const step = at + 1;
        const done = step < current;
        const here = step === current;
        return (
          <li key={name} aria-current={here ? "step" : undefined} className={cx("flex min-w-0 items-center gap-2", at > 0 && "flex-1")}>
            {at > 0 && <span aria-hidden="true" className={cx("h-px min-w-3 flex-1", step <= current ? "bg-fg" : "bg-line-strong")} />}
            <span
              aria-hidden="true"
              className={cx(
                "flex size-6 shrink-0 items-center justify-center rounded-full border text-xs font-medium tabular-nums",
                here || done ? "border-accent bg-accent text-on-accent" : "border-line-strong bg-surface text-fg-muted",
              )}
            >
              {done ? "✓" : step}
            </span>
            <span className={here ? "font-medium text-fg" : "text-fg-muted"}>
              {name}
              {done && <span className="sr-only"> (done)</span>}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

export function SignupFrame({ step, title, intro, wide = false, children, footer }: {
  step?: SignupStep; title: string; intro?: ReactNode; wide?: boolean; children?: ReactNode; footer?: ReactNode;
}) {
  return (
    <main className="min-h-screen bg-canvas px-4 py-8 text-fg sm:px-6 sm:py-14">
      <div className={cx("mx-auto grid w-full gap-7", wide ? "max-w-[560px]" : "max-w-[420px]")}>
        <Link href="/" className={cx("font-[var(--font-fraunces)] justify-self-center rounded-sm text-2xl font-medium leading-none tracking-tight", FOCUS_RING)}>
          Hone
        </Link>
        {step && <Steps current={step} />}
        <div className="grid gap-2">
          <h1 className="font-[var(--font-fraunces)] text-3xl font-medium leading-tight tracking-tight text-balance">{title}</h1>
          {intro && <p className="text-sm leading-relaxed text-fg-muted">{intro}</p>}
        </div>
        {children}
        {footer && <div className="border-t border-line pt-5 text-sm text-fg-muted">{footer}</div>}
      </div>
    </main>
  );
}
