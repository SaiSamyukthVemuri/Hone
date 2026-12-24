type SendsQuery = {
  select: (columns: string) => SendsQuery;
  eq: (column: string, value: unknown) => SendsQuery;
  maybeSingle: () => PromiseLike<{ data: Record<string, unknown> | null; error: unknown }>;
};

// Constraint: 0514 answers "duplicate" both for a sent email and for one it will not try again.
export async function clientEmailGaveUp(
  admin: { from: (table: string) => SendsQuery },
  studioId: string,
  templateKey: string,
  dedupeKey: string,
): Promise<boolean> {
  const { data, error } = await admin.from("client_email_sends").select("status")
    .eq("studio_id", studioId).eq("template_key", templateKey).eq("dedupe_key", dedupeKey).maybeSingle();
  return !error && typeof data?.status === "string" && data.status !== "sent";
}

export async function alertClientEmailNotSent(a: {
  studioId: string;
  templateKey: string;
  paymentReference: string;
  outcome: string;
}): Promise<void> {
  try {
    const { recordOpsAlert } = await import("@/lib/ops/alerts");
    await recordOpsAlert({
      severity: "warning",
      event: "client_payment_email_not_sent",
      message: "A client email about a payment was not sent and will not be tried again. The payment record is not affected.",
      studioId: a.studioId,
      route: "lib/email/client-email-not-sent",
      safeDetails: { email_template: a.templateKey, payment_reference: a.paymentReference, outcome: a.outcome },
      dedupeKey: `${a.templateKey}:${a.paymentReference}:${a.outcome}`,
    });
  } catch {
  }
}
