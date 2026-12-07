// global `@theme` colours, not marketing-scoped, so it renders the same there.
export function SkipLink() {
  return (
    <a
      href="#main-content"
      className="sr-only print:hidden focus:not-sr-only focus:absolute focus:left-4 focus:top-3 focus:z-50 focus:rounded-[8px] focus:bg-ink focus:px-4 focus:py-2 focus:text-[0.9375rem] focus:font-semibold focus:text-paper focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[color:var(--color-mineral)]"
    >
      Skip to main content
    </a>
  );
}
