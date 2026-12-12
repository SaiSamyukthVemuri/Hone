export type SecurityHeader = { key: string; value: string };

export type SecurityHeaderEnv = "production" | "development";

export type BuildSecurityHeadersArgs = {
  env: SecurityHeaderEnv;
  supabaseUrl: string | null;
};

const STRIPE_SCRIPT_SOURCES = ["https://js.stripe.com"];
const STRIPE_FRAME_SOURCES = [
  "https://js.stripe.com",
  "https://hooks.stripe.com",
  "https://m.stripe.network",
];
const TWILIO_COMPLIANCE_FRAME_SOURCES = ["https://*.withpersona.com"];
const STRIPE_CONNECT_SOURCES = [
  "https://api.stripe.com",
  "https://r.stripe.com",
  "https://q.stripe.com",
  "https://m.stripe.network",
];

const VERCEL_SCRIPT_SOURCES = ["https://va.vercel-scripts.com"];
const VERCEL_CONNECT_SOURCES = [
  "https://va.vercel-scripts.com",
  "https://vitals.vercel-insights.com",
];

const PERMISSIONS_POLICY_VALUE = [
  "camera=()",
  "microphone=()",
  "geolocation=()",
  "payment=()",
  "usb=()",
  "serial=()",
  "bluetooth=()",
  "accelerometer=()",
  "gyroscope=()",
  "magnetometer=()",
  "interest-cohort=()",
].join(", ");

const HSTS_VALUE = "max-age=31536000; includeSubDomains";

const REFERRER_POLICY_VALUE = "strict-origin-when-cross-origin";

function supabaseConnectSrcTokens(supabaseUrl: string | null): string[] {
  if (!supabaseUrl || supabaseUrl.length === 0) {
    return ["https://*.supabase.co", "wss://*.supabase.co"];
  }
  try {
    const u = new URL(supabaseUrl);
    return [`https://${u.host}`, `wss://${u.host}`];
  } catch {
    return ["https://*.supabase.co", "wss://*.supabase.co"];
  }
}

export function buildContentSecurityPolicy(
  args: BuildSecurityHeadersArgs,
  extraFrameSources: readonly string[] = [],
): string {
  const isDev = args.env === "development";

  const scriptSrc = [
    "'self'",
    "'unsafe-inline'",
    ...(isDev ? ["'unsafe-eval'"] : []),
    ...STRIPE_SCRIPT_SOURCES,
    ...VERCEL_SCRIPT_SOURCES,
  ];

  const styleSrc = ["'self'", "'unsafe-inline'"];

  const imgSrc = ["'self'", "data:", "blob:", "https:"];

  const fontSrc = ["'self'", "data:"];

  const connectSrc = [
    "'self'",
    ...supabaseConnectSrcTokens(args.supabaseUrl),
    ...STRIPE_CONNECT_SOURCES,
    ...VERCEL_CONNECT_SOURCES,
  ];

  const frameSrc = [...STRIPE_FRAME_SOURCES, ...extraFrameSources];

  const workerSrc = ["'self'", "blob:"];

  const manifestSrc = ["'self'"];

  const mediaSrc = ["'self'", "blob:", "data:"];

  const directives: Array<[string, string[] | null]> = [
    ["default-src", ["'self'"]],
    ["base-uri", ["'self'"]],
    ["object-src", ["'none'"]],
    ["frame-ancestors", ["'none'"]],
    ["form-action", ["'self'"]],
    ["script-src", scriptSrc],
    ["style-src", styleSrc],
    ["img-src", imgSrc],
    ["font-src", fontSrc],
    ["connect-src", connectSrc],
    ["frame-src", frameSrc],
    ["worker-src", workerSrc],
    ["manifest-src", manifestSrc],
    ["media-src", mediaSrc],
    ["upgrade-insecure-requests", null],
  ];

  return directives
    .map(([name, sources]) =>
      sources === null ? name : `${name} ${sources.join(" ")}`,
    )
    .join("; ");
}

export function buildGlobalSecurityHeaders(
  args: BuildSecurityHeadersArgs,
): SecurityHeader[] {
  return [
    { key: "Strict-Transport-Security", value: HSTS_VALUE },
    { key: "X-Frame-Options", value: "DENY" },
    { key: "X-Content-Type-Options", value: "nosniff" },
    { key: "Referrer-Policy", value: REFERRER_POLICY_VALUE },
    { key: "Permissions-Policy", value: PERMISSIONS_POLICY_VALUE },
    {
      key: "Content-Security-Policy",
      value: buildContentSecurityPolicy(args),
    },
  ];
}

export function buildTokenRoutePrivacyHeaders(): SecurityHeader[] {
  return [
    { key: "X-Robots-Tag", value: "noindex, nofollow" },
    { key: "Referrer-Policy", value: "no-referrer" },
  ];
}

export const TOLL_FREE_VERIFICATION_ROUTE = "/settings/integrations/text-messaging";

export function buildTollFreeVerificationRouteHeaders(args: BuildSecurityHeadersArgs): SecurityHeader[] {
  return [
    {
      key: "Permissions-Policy",
      value: PERMISSIONS_POLICY_VALUE.replace("camera=()", 'camera=(self "https://*.withpersona.com")'),
    },
    {
      key: "Content-Security-Policy",
      value: buildContentSecurityPolicy(args, TWILIO_COMPLIANCE_FRAME_SOURCES),
    },
  ];
}
