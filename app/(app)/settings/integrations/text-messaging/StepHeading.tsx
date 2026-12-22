"use client";

import { useEffect, useLayoutEffect, useRef, type ReactNode, type RefObject } from "react";

let headingTakesFocus = false;
export const moveFocusToNextHeading = () => {
  headingTakesFocus = true;
};

// Constraint: focus follows the owner to each new step, including one the server's answer puts on the page.
export function StepHeading({ id, moved, children }: { id?: string; moved?: RefObject<boolean>; children: ReactNode }) {
  const ref = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (headingTakesFocus || moved?.current) ref.current?.focus();
    headingTakesFocus = false;
  }, [moved]);
  useLayoutEffect(() => {
    const heading = ref.current;
    return () => {
      if (heading && document.activeElement === heading) headingTakesFocus = true;
    };
  }, []);
  return (
    <h3 ref={ref} id={id} tabIndex={-1} className="text-base font-semibold outline-hidden">
      {children}
    </h3>
  );
}
