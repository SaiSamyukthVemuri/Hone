"use client";

import { useEffect } from "react";
import { enterBlockDraftScope } from "@/lib/sessions/block-draft-scope";

export function BlockDraftScope({ scope }: { scope: string }) {
  useEffect(() => enterBlockDraftScope(scope), [scope]);
  return null;
}
