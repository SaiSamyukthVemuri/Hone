import { createHash, randomUUID } from "node:crypto";

export type ThreadHeaders = { "Message-ID": string; References?: string };

const DOMAIN = /^[a-z0-9-]+(\.[a-z0-9-]+)+$/;

function senderDomain(from: string): string {
  const domain = from.slice(from.lastIndexOf("@") + 1).replace(/>$/, "").toLowerCase();
  if (!DOMAIN.test(domain)) throw new Error("threading: sender has no usable domain");
  return domain;
}

export function bookingThreadRoot(appointmentId: string, from: string): string {
  const digest = createHash("sha256").update(`hone-thread:${appointmentId}`, "utf8").digest("hex").slice(0, 32);
  return `<booking.${digest}@${senderDomain(from)}>`;
}

// Constraint: no In-Reply-To ever; only a booking's own emails share a References root.
export function threadHeaders(input: { from: string; appointmentId: string | null; id?: string }): ThreadHeaders {
  const id = input.id ?? randomUUID();
  const headers: ThreadHeaders = { "Message-ID": `<${id}@${senderDomain(input.from)}>` };
  if (input.appointmentId) headers.References = bookingThreadRoot(input.appointmentId, input.from);
  return headers;
}
