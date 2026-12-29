"use strict";

const api = process.env.NEXT_PUBLIC_SUPABASE_URL;
if (/^http:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?\/?$/.test(api)) {
  const origin = api.replace(/\/$/, "");
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- CommonJS server preload
  require("node:diagnostics_channel").subscribe("undici:request:headers", (event) => {
    const request = event?.request;
    if (request?.origin !== origin || typeof request.path !== "string") return;
    const status = event.response?.statusCode;
    if (!Number.isInteger(status) || status < 100 || status > 599) return;

    const path = request.path.split("?", 1)[0];
    if (request.method === "POST" && path === "/rest/v1/rpc/record_adjusted_appointment_settlement") {
      console.error(`[payment-e2e] adjusted-settlement ${status}`);
    } else if (request.method === "GET" && status >= 400) {
      if (path === "/auth/v1/user") console.error(`[payment-e2e] auth-user ${status}`);
      if (path === "/rest/v1/practitioners") console.error(`[payment-e2e] practitioner ${status}`);
    }
  });
}
