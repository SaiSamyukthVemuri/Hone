"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import type { ReactNode } from "react";
import { markNotificationReadAction } from "./actions";

export function OpenNotificationLink({
  id,
  href,
  unread,
  className,
  children,
}: {
  id: string;
  href: string;
  unread: boolean;
  className?: string;
  children: ReactNode;
}) {
  const router = useRouter();
  const markRead = () => {
    if (!unread) return;
    void markNotificationReadAction(id)
      .then((result) => {
        if (result.ok && result.updated > 0) router.refresh();
      })
      .catch(() => {});
  };
  return (
    <Link
      href={href}
      className={className}
      onClick={markRead}
      onAuxClick={(event) => {
        if (event.button === 1) markRead();
      }}
    >
      {children}
    </Link>
  );
}
