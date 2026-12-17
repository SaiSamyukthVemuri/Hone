function normalizeOrigin(raw: string): string {
  return raw.replace(/\/+$/, "");
}

export function getRequiredAppOrigin(): string {
  const explicit = process.env.NEXT_PUBLIC_APP_ORIGIN;
  if (explicit && explicit.length > 0) {
    return normalizeOrigin(explicit);
  }

  const vercelUrl = process.env.VERCEL_URL;
  if (vercelUrl && vercelUrl.length > 0) {
    return normalizeOrigin(`https://${vercelUrl}`);
  }

  if (process.env.NODE_ENV !== "production") {
    return "http://localhost:3000";
  }

  throw new Error(
    "NEXT_PUBLIC_APP_ORIGIN is required in production. " +
      "Set it to https://hone.care (or the appropriate canonical hostname).",
  );
}
