import { createContext, useContext, type ComponentProps } from "react";

import { go, usePendingHref } from "./route";

const LinkHref = createContext("");

export function useLinkStatus() {
  const href = useContext(LinkHref);
  return { pending: usePendingHref() === href && href !== "" };
}

export default function Link({ href, prefetch: _prefetch, replace: _replace, scroll: _scroll, onClick, children, ...rest }: ComponentProps<"a"> & { href: string; prefetch?: unknown; replace?: unknown; scroll?: unknown }) {
  return (
    <a
      {...rest}
      href={href}
      onClick={(e) => {
        onClick?.(e);
        if (e.defaultPrevented) return;
        e.preventDefault();
        go(String(href));
      }}
    >
      <LinkHref.Provider value={String(href)}>{children}</LinkHref.Provider>
    </a>
  );
}
