export const stripePage = (live: boolean, kind: "customers" | "subscriptions" | "invoices", id: string) => `https://dashboard.stripe.com/${live ? "" : "test/"}${kind}/${id}`;
