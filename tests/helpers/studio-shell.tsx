import type { ReactElement } from "react";

/** What the signed-in layout puts around a page. */
export function inStudio(_timeZone: string, page: ReactElement): ReactElement {
  return page;
}
