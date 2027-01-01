"use client";

import { useRef, useState, useTransition } from "react";
import { sendPortalLinkAction } from "./portal-link-actions";

export type PortalSendHint =
  | { kind: "idle" }
  | { kind: "sent" }
  | { kind: "error"; message: string };

const SEND_FAILED = "Could not send portal link. Please try again.";

export function usePortalLinkSend(clientId: string) {
  const [pending, startTransition] = useTransition();
  const [hint, setHint] = useState<PortalSendHint>({ kind: "idle" });
  const inFlight = useRef(false);

  function send() {
    if (inFlight.current) return;
    inFlight.current = true;
    setHint({ kind: "idle" });
    const fd = new FormData();
    fd.set("client_id", clientId);
    startTransition(async () => {
      try {
        const r = await sendPortalLinkAction(fd);
        setHint(r.ok ? { kind: "sent" } : { kind: "error", message: r.error });
      } catch {
        setHint({ kind: "error", message: SEND_FAILED });
      } finally {
        inFlight.current = false;
      }
    });
  }

  return { pending, hint, send };
}
