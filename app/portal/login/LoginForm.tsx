"use client";

import { useSubmissionId } from "@/components/use-submission-id";

import { useState, useTransition } from "react";
import { requestPortalMagicLinkAction } from "./actions";

export function PortalLoginForm({
  studioSlug = null,
}: {
  studioSlug?: string | null;
}) {
  const [email, setEmail] = useState("");
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const beginSubmission = useSubmissionId();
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
    const completeSubmission = beginSubmission(fd);
    startTransition(async () => {
      const r = await requestPortalMagicLinkAction(fd);
      if (r.ok) {
        completeSubmission();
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
          className="min-h-12 w-full rounded-xl border border-[#cfd0c8] bg-white px-4 py-2.5 text-[16px] focus-visible:border-[#171914] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#171914]"
        />
      </label>
      <div className="flex flex-col gap-3">
        <button
          type="submit"
          disabled={pending}
          className="self-start inline-flex min-h-12 items-center justify-center rounded-full px-7 py-3 text-[15px] font-medium disabled:opacity-50"
          style={{
            backgroundColor: "#0A0A0A",
            color: "#FAFAF7",
          }}
        >
          {pending ? "Sending…" : "Send secure link"}
        </button>
        {message && (
          <p
            className="text-[14px] leading-relaxed"
            style={{ color: "#0A0A0A" }}
            role="status"
          >
            {message}
          </p>
        )}
        {error && (
          <p className="text-[13px] text-red-600" role="alert">
            {error}
          </p>
        )}
      </div>
    </form>
  );
}
