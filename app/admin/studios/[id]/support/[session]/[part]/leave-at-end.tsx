"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";

export function LeaveAtEnd({ at, to }: { at: string; to: string }) {
  const router = useRouter();
  useEffect(() => {
    const timer = setTimeout(() => router.replace(to), Math.max(0, Date.parse(at) - Date.now()));
    return () => clearTimeout(timer);
  }, [at, to, router]);
  return null;
}
