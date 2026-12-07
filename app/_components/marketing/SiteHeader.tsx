import Link from "next/link";
import { isSelfServeCheckoutEnabled } from "@/lib/subscriptions/plans";
import { PRIMARY_NAV, WALKTHROUGH, ANALYTICS_EVENTS } from "@/lib/marketing/content";
import { Container, CTAButton } from "./primitives";
import { MobileNav } from "./MobileNav";
import { ProductMenu } from "./ProductMenu";
import { MK_FONT_DISPLAY } from "./tokens";

const NAV_LINK =
  "inline-flex min-h-11 items-center text-[0.9375rem] font-medium text-ink transition-colors duration-[var(--hone-duration-ui)] hover:text-mineral focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[color:var(--color-mineral)]";

export function SiteHeader({ cta = true }: { cta?: boolean } = {}) {
  const selfServe = isSelfServeCheckoutEnabled(process.env);
  const rest = PRIMARY_NAV.filter((i) => i.label !== "Product");

  return (
    <header className="sticky top-0 z-40 border-b border-[color:var(--color-hairline)] bg-paper">
      <Container>
        <div className="flex h-16 items-center justify-between">
          <Link
            href="/"
            className="inline-flex min-h-11 items-center text-[1.375rem] font-bold text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[color:var(--color-mineral)]"
            style={{ fontFamily: MK_FONT_DISPLAY }}
          >
            Hone
          </Link>

          <nav className="hidden items-center gap-7 lg:flex" aria-label="Primary">
            <ProductMenu />

            {rest.map((item) => (
              <Link key={item.href} href={item.href} className={NAV_LINK}>
                {item.label}
              </Link>
            ))}

            {cta || selfServe ? (
              <CTAButton
                href={selfServe ? "/pricing" : WALKTHROUGH.href}
                variant="outline"
                event={ANALYTICS_EVENTS.primaryCtaClick}
              >
                {selfServe ? "Sign up" : WALKTHROUGH.primaryLabelShort}
              </CTAButton>
            ) : null}
          </nav>

          <MobileNav selfServe={selfServe} />
        </div>
      </Container>
    </header>
  );
}
