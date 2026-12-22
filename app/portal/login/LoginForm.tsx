"use client";

import { useState, useTransition } from "react";
import { CLIENT_PRIMARY, DoneMark } from "@/components/booking/client-visit";
import { FOCUS_RING, UI_TRANSITION, cx } from "@/components/ui/control-base";
import { requestPortalMagicLinkAction } from "./actions";

export function PortalLoginForm({
  studioSlug = null,
}: {
  studioSlug?: string | null;
}) {
  const [email, setEmail] = useState("");
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function submit(e: React.FormEvent) {
    e.preventDefault();
    setMessage(null);
    setError(null);
    const fd = new FormData();
    fd.set("email", email);
    if (studioSlug) {
      fd.set("studio_slug", studioSlug);
    }
    startTransition(async () => {
      const r = await requestPortalMagicLinkAction(fd);
      if (r.ok) {
        setMessage(r.message);
        setEmail("");
      } else {
        setError(r.error);
      }
    });
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-6">
      <label className="flex flex-col gap-2">
        <span
          className="text-[13px] font-medium"
          style={{ color: "#6B6B6B" }}
        >
          Email
        </span>
        <input
          type="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          autoComplete="email"
          required
          placeholder="name@example.com"
          className={cx("min-h-12 w-full rounded-xl border border-[#cfd0c8] bg-white px-4 py-2.5 text-[16px]", FOCUS_RING, UI_TRANSITION)}
        />
      </label>
      <div className="flex flex-col gap-3">
        <button
          type="submit"
          disabled={pending}
          aria-busy={pending || undefined}
          className={cx("w-full sm:w-auto sm:self-start", CLIENT_PRIMARY)}
        >
          {pending ? "Sending…" : "Send secure link"}
        </button>
        {message && (
          <div role="status" className="flex items-center gap-3 rounded-2xl border border-[#dedfd8] bg-white p-4 text-[15px] leading-relaxed">
            <DoneMark />
            <p>{message}</p>
          </div>
        )}
        {error && (
          <p className="text-sm text-danger-fg" role="alert">
            {error}
          </p>
        )}
      </div>
    </form>
  );
}
