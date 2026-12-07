"use client";

import * as Sentry from "@sentry/nextjs";
import { useEffect } from "react";
import {
  errorDigest,
  safeErrorReference,
} from "@/lib/reliability/route-error-reference";

export default function GlobalError({
  error,
}: {
  error: Error & { digest?: string };
}) {
  const reference = safeErrorReference(errorDigest(error));

  useEffect(() => {
    try {
      Sentry.captureException(error);
    } catch {
      // Intentionally swallowed. See app/(app)/error.tsx.
    }
  }, [error]);

  return (
    <html lang="en">
      <body
        style={{
          margin: 0,
          minHeight: "100vh",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          padding: "24px",
          backgroundColor: "#FAFAF7",
          color: "#0A0A0A",
          fontFamily:
            "ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto, sans-serif",
        }}
      >
        <main style={{ width: "100%", maxWidth: "440px" }}>
          <span
            style={{
              display: "inline-block",
              marginBottom: "28px",
              fontSize: "22px",
              fontWeight: 700,
              letterSpacing: "-0.02em",
            }}
          >
            Hone
          </span>
          <h1
            style={{
              margin: "0 0 16px",
              fontSize: "28px",
              fontWeight: 700,
              lineHeight: 1.1,
              letterSpacing: "-0.02em",
            }}
          >
            Something went wrong
          </h1>
          <p
            style={{
              margin: "0 0 12px",
              fontSize: "15px",
              lineHeight: 1.6,
              color: "#6B6B6B",
            }}
          >
            Hone could not finish loading this page.
          </p>
          <p
            style={{
              margin: "0 0 24px",
              fontSize: "15px",
              lineHeight: 1.6,
              color: "#6B6B6B",
            }}
          >
            Nothing was intentionally changed by this screen. If you were
            part-way through saving something, open the page again and check
            that it saved before you rely on it.
          </p>
          <button
            type="button"
            onClick={() => window.location.reload()}
            style={{
              padding: "10px 18px",
              fontSize: "14px",
              fontWeight: 500,
              color: "#FFFFFF",
              backgroundColor: "#0A0A0A",
              border: "1px solid #0A0A0A",
              borderRadius: "6px",
              cursor: "pointer",
            }}
          >
            Reload the page
          </button>
          {reference && (
            <p
              style={{
                margin: "24px 0 0",
                fontSize: "12px",
                fontVariantNumeric: "tabular-nums",
                color: "#6B6B6B",
              }}
              data-testid="global-error-reference"
            >
              Reference: {reference}
            </p>
          )}
        </main>
      </body>
    </html>
  );
}
