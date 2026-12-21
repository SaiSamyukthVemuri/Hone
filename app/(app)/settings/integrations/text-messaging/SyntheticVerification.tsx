"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";

// Security: A synthetic inquiry never opens the provider iframe or authorizes a sender.
export function SyntheticVerification({ title, close }: { title: string; close: () => void }) {
  const [status, setStatus] = useState<"Draft" | "Pending" | "Needs changes" | "Approved">("Draft");
  return (
    <section className="flex flex-col gap-3 rounded-lg border border-line p-5">
      <h3 className="text-sm font-semibold">{title} simulation</h3>
      <p className="text-sm">Test studio only. This preview stays in this tab. It sends nothing and cannot enable texting.</p>
      <p role="status">{status}</p>
      {status === "Draft" && <Button type="button" onClick={() => setStatus("Pending")}>Simulate submission</Button>}
      {status === "Pending" && <>
        <Button type="button" onClick={() => setStatus("Approved")}>Simulate approval</Button>
        <Button type="button" variant="secondary" onClick={() => setStatus("Needs changes")}>Simulate rejection</Button>
      </>}
      {status === "Needs changes" && <>
        <p>Check that the studio name matches its registration before resubmitting.</p>
        <Button type="button" onClick={() => setStatus("Pending")}>Simulate resubmission</Button>
      </>}
      <Button type="button" variant="secondary" onClick={close}>Close simulation</Button>
    </section>
  );
}
