"use client";

import { startTransition, useEffect } from "react";
import { useRouter } from "next/navigation";
import { checkCarrierAnswerAction } from "./actions";

export function CheckForAnswer() {
  const router = useRouter();
  useEffect(() => {
    startTransition(async () => {
      const out = await checkCarrierAnswerAction().catch(() => null);
      if (out?.ok) router.refresh();
    });
  }, [router]);
  return null;
}
