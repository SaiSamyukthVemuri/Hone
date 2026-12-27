"use client";

import { useFormStatus } from "react-dom";

export function StudioChoice({ name, value, studio, roleLabel }: {
  name: "studio_id";
  value: string;
  studio: string;
  roleLabel: string;
}) {
  const { pending, data } = useFormStatus();
  const opening = pending && data?.get(name) === value;
  return (
    <button
      type="submit"
      name={name}
      value={value}
      disabled={pending}
      aria-busy={opening}
      className={`flex w-full items-center justify-between gap-3 border border-neutral-950 px-5 py-3 text-left active:bg-neutral-100 enabled:hover:bg-neutral-100 ${
        opening ? "bg-neutral-950 text-white" : "text-neutral-950 disabled:opacity-60"
      }`}
    >
      <span className="min-w-0">
        <span className="block break-words text-base font-medium">{studio}</span>
        <span className={`block text-[13px] ${opening ? "text-neutral-200" : "text-neutral-600"}`}>{roleLabel}</span>
      </span>
      <span role="status" className="flex shrink-0 items-center gap-2 text-sm">
        {opening ? (
          <>
            <span aria-hidden="true" className="size-4 rounded-full border-2 border-current border-r-transparent motion-safe:animate-spin" />
            Opening…<span className="sr-only"> {studio}</span>
          </>
        ) : <span aria-hidden="true">→</span>}
      </span>
    </button>
  );
}
