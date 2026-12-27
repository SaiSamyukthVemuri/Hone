import Link from "next/link";
import { FOOTER_GROUPS, FOOTER_LEGAL, POSITIONING } from "@/lib/marketing/content";
import { CookiePreferencesButton } from "@/app/_components/PrivacyNotice";
import { Container, Hairline } from "./primitives";
import { MK_FONT_DISPLAY } from "./tokens";

const FOOTER_LINK =
  "inline-flex min-h-11 items-center text-[0.9375rem] text-ink transition-colors duration-[var(--hone-duration-ui)] hover:text-mineral pointer-fine:min-h-8 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[color:var(--color-mineral)]";
const LEGAL_LINK =
  "inline-flex min-h-11 items-center text-[0.8125rem] text-muted underline decoration-[color:var(--color-hairline-strong)] underline-offset-4 transition-colors duration-[var(--hone-duration-ui)] hover:text-ink pointer-fine:min-h-8 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[color:var(--color-mineral)]";

export function SiteFooter() {
  const year = 2026;
  return (
    <footer className="bg-paper">
      <Hairline />
      <Container>
        <div className="grid grid-cols-2 gap-x-6 gap-y-8 py-12 lg:grid-cols-[1.4fr_repeat(3,1fr)] lg:gap-x-10">
          <div className="col-span-2 max-w-xs lg:col-span-1">
            <span
              className="text-[1.375rem] font-bold text-ink"
              style={{ fontFamily: MK_FONT_DISPLAY }}
            >
              Hone
            </span>
            <p className="mt-2 text-[0.9375rem] text-muted">{POSITIONING.keepPhrase}.</p>
          </div>

          {FOOTER_GROUPS.map((group) => (
            <nav
              key={group.title}
              aria-labelledby={`footer-group-${group.title.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`}
            >
              <p
                id={`footer-group-${group.title.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`}
                className="text-[0.875rem] font-semibold text-ink"
              >
                {group.title}
              </p>
              <ul className="mt-2">
                {group.links.map((link) => (
                  <li key={link.href}>
                    <Link href={link.href} className={FOOTER_LINK}>
                      {link.label}
                    </Link>
                  </li>
                ))}
              </ul>
            </nav>
          ))}
        </div>

        <Hairline />
        <div className="flex flex-col gap-x-6 gap-y-2 py-5 text-[0.8125rem] text-muted sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
          <p>
            © {year} Hone. {POSITIONING.category}. Operated from Canada.
          </p>
          <nav aria-label="Legal">
            <ul className="flex flex-wrap gap-x-5">
              {FOOTER_LEGAL.map((link) => (
                <li key={link.href}>
                  <Link href={link.href} className={LEGAL_LINK}>
                    {link.label}
                  </Link>
                </li>
              ))}
              <li><CookiePreferencesButton className={LEGAL_LINK} /></li>
            </ul>
          </nav>
        </div>
      </Container>
    </footer>
  );
}
