import Link from "next/link";
import { TEXT_LINK_FEEDBACK } from "@/components/ui/control-base";

export function AppFooter() {
  return (
    <footer className="mt-16 border-t border-neutral-200 px-4 py-6 text-xs md:px-8 text-neutral-500 print:hidden dark:border-neutral-800 dark:text-neutral-400">
      <div className="mx-auto flex max-w-[82rem] flex-wrap items-center justify-between gap-2">
        <span>© 2026 Hone</span>
        <span className="flex flex-wrap gap-x-3 gap-y-1">
          <Link
            href="/privacy"
            className={TEXT_LINK_FEEDBACK}
          >
            Privacy
          </Link>
          <Link
            href="/terms"
            className={TEXT_LINK_FEEDBACK}
          >
            Terms
          </Link>
          <a
            href="mailto:privacy@hone.care"
            className={TEXT_LINK_FEEDBACK}
          >
            privacy@hone.care
          </a>
        </span>
      </div>
    </footer>
  );
}
