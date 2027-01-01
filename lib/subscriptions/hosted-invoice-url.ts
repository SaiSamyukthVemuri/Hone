function stripeUrl(raw: string | null, origins: readonly string[]): string | null {
  if (!raw || !URL.canParse(raw)) return null;
  const url = new URL(raw);
  return origins.includes(url.origin) && !url.username && !url.password ? url.href : null;
}

export function hostedInvoiceUrl(raw: string | null): string | null {
  return stripeUrl(raw, ["https://invoice.stripe.com"]);
}

// Constraint: Stripe signs the time of every read into this link; leave out only the time and signature.
export function withoutReadTime(hosted: string | null): string | null {
  if (!hosted) return null;
  const url = new URL(hosted);
  const link = /^(\/i\/acct_\w+\/(?:test|live)_)([\w+/=-]+)$/.exec(url.pathname);
  const invoice = link && /^(acct_\w+,_\w+),\d+/.exec(Buffer.from(link[2], "base64").toString("latin1"));
  if (link && invoice) url.pathname = link[1] + invoice[1];
  return url.href;
}

export function invoicePdfUrl(raw: string | null): string | null {
  return stripeUrl(raw, ["https://pay.stripe.com", "https://invoice.stripe.com"]);
}
