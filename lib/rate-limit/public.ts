import { createHash } from "crypto";
import { Ratelimit } from "@upstash/ratelimit";
import { Redis } from "@upstash/redis";
import {
  MOBILE_VERIFICATION_LIMITS,
  PROOF_REQUEST_LIMITS,
} from "@/lib/waitlist/delivery/policy";
import { thrownErrorClass } from "@/lib/logging/error-class";

export type RateLimitResult =
  | { allowed: true }
  | { allowed: false; retryAfterSeconds: number };

export const RATE_LIMIT_MESSAGE =
  "Too many requests right now. Please wait a moment and try again.";

function hashId(value: string): string {
  return createHash("sha256").update(value).digest("hex").slice(0, 32);
}

export function clientIpFromHeaders(h: Headers): string {
  const real = h.get("x-real-ip");
  if (real && real.trim()) return real.trim();
  const fwd = h.get("x-forwarded-for");
  if (fwd) {
    const first = fwd.split(",")[0]?.trim();
    if (first) return first;
  }
  return "unknown_ip";
}

function currentEnvironment(): string {
  return process.env.VERCEL_ENV ?? process.env.NODE_ENV ?? "unknown";
}
function isProduction(): boolean {
  return process.env.VERCEL_ENV === "production";
}

let loggedEnvMissing = false;
function logEnvMissingOnce(): void {
  if (loggedEnvMissing) return;
  loggedEnvMissing = true;
  const payload = JSON.stringify({
    event: "ratelimit_disabled_env_missing",
    environment: currentEnvironment(),
    timestamp: new Date().toISOString(),
  });
  if (isProduction()) console.error(payload);
  else console.warn(payload);
}

let cachedRedis: Redis | null | undefined;
function getRedis(): Redis | null {
  if (cachedRedis !== undefined) return cachedRedis;
  const url = process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN;
  cachedRedis = url && token ? new Redis({ url, token }) : null;
  if (cachedRedis === null) logEnvMissingOnce();
  return cachedRedis;
}

let cachedSlots: Ratelimit | null | undefined;
let cachedBookIp: Ratelimit | null | undefined;
let cachedBookEmail: Ratelimit | null | undefined;

function slotsLimiter(): Ratelimit | null {
  if (cachedSlots !== undefined) return cachedSlots;
  const redis = getRedis();
  cachedSlots = redis
    ? new Ratelimit({
        redis,
        limiter: Ratelimit.slidingWindow(60, "60 s"),
        prefix: "rl:public_slots",
        analytics: false,
      })
    : null;
  return cachedSlots;
}

function bookIpLimiter(): Ratelimit | null {
  if (cachedBookIp !== undefined) return cachedBookIp;
  const redis = getRedis();
  cachedBookIp = redis
    ? new Ratelimit({
        redis,
        limiter: Ratelimit.slidingWindow(5, "10 m"),
        prefix: "rl:public_book_ip",
        analytics: false,
      })
    : null;
  return cachedBookIp;
}

function bookEmailLimiter(): Ratelimit | null {
  if (cachedBookEmail !== undefined) return cachedBookEmail;
  const redis = getRedis();
  cachedBookEmail = redis
    ? new Ratelimit({
        redis,
        limiter: Ratelimit.slidingWindow(3, "1 h"),
        prefix: "rl:public_book_email",
        analytics: false,
      })
    : null;
  return cachedBookEmail;
}

function retryAfterSeconds(resetUnixMs: number): number {
  return Math.max(1, Math.ceil((resetUnixMs - Date.now()) / 1000));
}

const BACKEND_LOG_THROTTLE_MS = 60_000;
const lastBackendLogAt = new Map<string, number>();

function logBackendUnavailable(routeClass: string, err: unknown): void {
  const now = Date.now();
  const last = lastBackendLogAt.get(routeClass) ?? 0;
  if (now - last < BACKEND_LOG_THROTTLE_MS) return;
  lastBackendLogAt.set(routeClass, now);
  try {
    console.error(
      JSON.stringify({
        event: "ratelimit_backend_unavailable",
        routeClass,
        environment: currentEnvironment(),
        errorClass: thrownErrorClass(err),
        timestamp: new Date().toISOString(),
      }),
    );
  } catch {
    console.error("ratelimit_backend_unavailable", routeClass);
  }
}

function logRateLimitExceeded(
  routeClass: string,
  retry: number,
  limitType?: string,
): void {
  console.warn(
    JSON.stringify({
      event: "ratelimit_exceeded",
      routeClass,
      ...(limitType ? { limitType } : {}),
      retryAfterSeconds: retry,
      environment: currentEnvironment(),
      timestamp: new Date().toISOString(),
    }),
  );
}

export const STUDIO_DAILY_INVITATION_LIMIT = 50;

let cachedStudioInvitations: Ratelimit | null | undefined;
function studioInvitationsLimiter(): Ratelimit | null {
  if (cachedStudioInvitations !== undefined) return cachedStudioInvitations;
  const redis = getRedis();
  cachedStudioInvitations = redis
    ? new Ratelimit({
        redis,
        limiter: Ratelimit.slidingWindow(STUDIO_DAILY_INVITATION_LIMIT, "24 h"),
        prefix: "rl:studio_invitations",
        analytics: false,
      })
    : null;
  return cachedStudioInvitations;
}

// Security: counts invitation emails sent, so a revoked invitation still uses up the studio's daily allowance.
export async function limitStudioInvitations(studioId: string): Promise<RateLimitResult> {
  const limiter = studioInvitationsLimiter();
  if (!limiter) return { allowed: true };
  try {
    const { success, reset } = await limiter.limit(studioId);
    if (success) return { allowed: true };
    const retry = retryAfterSeconds(reset);
    logRateLimitExceeded("studio_invitations", retry);
    return { allowed: false, retryAfterSeconds: retry };
  } catch (err) {
    logBackendUnavailable("studio_invitations", err);
    return { allowed: true };
  }
}

export async function limitPublicSlots(args: {
  headers: Headers;
  slug: string;
}): Promise<RateLimitResult> {
  const limiter = slotsLimiter();
  if (!limiter) return { allowed: true };
  const ip = clientIpFromHeaders(args.headers);
  try {
    const { success, reset } = await limiter.limit(`${hashId(ip)}:${args.slug}`);
    if (success) return { allowed: true };
    const retry = retryAfterSeconds(reset);
    logRateLimitExceeded("public_slots", retry);
    return { allowed: false, retryAfterSeconds: retry };
  } catch (err) {
    logBackendUnavailable("public_slots", err);
    return { allowed: true };
  }
}

export async function limitPublicBooking(args: {
  headers: Headers;
  slug: string;
  email: string | null;
}): Promise<RateLimitResult> {
  const ipLimiter = bookIpLimiter();
  const emailLimiter = bookEmailLimiter();
  if (!ipLimiter || !emailLimiter) return { allowed: true };
  const ip = clientIpFromHeaders(args.headers);
  try {
    const ipRes = await ipLimiter.limit(`${hashId(ip)}:${args.slug}`);
    if (!ipRes.success) {
      const retry = retryAfterSeconds(ipRes.reset);
      logRateLimitExceeded("public_book", retry, "ip");
      return { allowed: false, retryAfterSeconds: retry };
    }
    if (args.email) {
      const emailRes = await emailLimiter.limit(
        `${hashId(args.email)}:${args.slug}`,
      );
      if (!emailRes.success) {
        const retry = retryAfterSeconds(emailRes.reset);
        logRateLimitExceeded("public_book", retry, "email");
        return { allowed: false, retryAfterSeconds: retry };
      }
    }
    return { allowed: true };
  } catch (err) {
    logBackendUnavailable("public_book", err);
    return { allowed: true };
  }
}

const TOKEN_LIMITS = {
  cancel_view: { limit: 20, window: "5 m" },
  cancel_submit: { limit: 5, window: "5 m" },
  reschedule_view: { limit: 20, window: "5 m" },
  reschedule_slots: { limit: 60, window: "60 s" },
  reschedule_submit: { limit: 5, window: "5 m" },
  intake_save: { limit: 30, window: "5 m" },
  intake_submit: { limit: 5, window: "5 m" },
  sms_number_refresh: { limit: 20, window: "10 m" },
  sms_number_submit: { limit: 5, window: "10 m" },
  sms_answer_check: { limit: 1, window: "10 m" },
} as const;

export type TokenRouteClass = keyof typeof TOKEN_LIMITS;

const tokenLimiterCache = new Map<TokenRouteClass, Ratelimit | null>();
function tokenLimiter(routeClass: TokenRouteClass): Ratelimit | null {
  const cached = tokenLimiterCache.get(routeClass);
  if (cached !== undefined) return cached;
  const redis = getRedis();
  const cfg = TOKEN_LIMITS[routeClass];
  const limiter = redis
    ? new Ratelimit({
        redis,
        limiter: Ratelimit.slidingWindow(cfg.limit, cfg.window),
        prefix: `rl:${routeClass}`,
        analytics: false,
      })
    : null;
  tokenLimiterCache.set(routeClass, limiter);
  return limiter;
}

async function limitManagedSms(routeClass: TokenRouteClass, studioId: string): Promise<RateLimitResult> {
  const unavailable = { allowed: false, retryAfterSeconds: 60 } as const;
  if (!studioId.trim()) return unavailable;
  try {
    const limiter = tokenLimiter(routeClass);
    if (!limiter) return unavailable;
    const result = await limiter.limit("managed:" + hashId(studioId));
    if (!Number.isFinite(result.reset) || result.reset <= 0) return unavailable;
    if (result.success === true && !result.reason) return { allowed: true };
    if (result.success !== false) return unavailable;
    const retry = retryAfterSeconds(result.reset);
    logRateLimitExceeded(routeClass, retry);
    return { allowed: false, retryAfterSeconds: retry };
  } catch (err) {
    logBackendUnavailable(routeClass, err);
    return unavailable;
  }
}

export async function limitTokenRoute(args: {
  routeClass: TokenRouteClass;
  token: string;
  headers: Headers;
  managedSms?: true;
}): Promise<RateLimitResult> {
  if (args.managedSms) return limitManagedSms(args.routeClass, args.token);
  const limiter = tokenLimiter(args.routeClass);
  if (!limiter) return { allowed: true };
  const ip = clientIpFromHeaders(args.headers);
  try {
    const { success, reset } = await limiter.limit(
      `${hashId(args.token)}:${hashId(ip)}`,
    );
    if (success) return { allowed: true };
    const retry = retryAfterSeconds(reset);
    logRateLimitExceeded(args.routeClass, retry);
    return { allowed: false, retryAfterSeconds: retry };
  } catch (err) {
    logBackendUnavailable(args.routeClass, err);
    return { allowed: true };
  }
}

let cachedPortalIp: Ratelimit | null | undefined;
let cachedPortalEmail: Ratelimit | null | undefined;

function portalIpLimiter(): Ratelimit | null {
  if (cachedPortalIp !== undefined) return cachedPortalIp;
  const redis = getRedis();
  cachedPortalIp = redis
    ? new Ratelimit({
        redis,
        limiter: Ratelimit.slidingWindow(5, "10 m"),
        prefix: "rl:portal_login_ip",
        analytics: false,
      })
    : null;
  return cachedPortalIp;
}

function portalEmailLimiter(): Ratelimit | null {
  if (cachedPortalEmail !== undefined) return cachedPortalEmail;
  const redis = getRedis();
  cachedPortalEmail = redis
    ? new Ratelimit({
        redis,
        limiter: Ratelimit.slidingWindow(3, "1 h"),
        prefix: "rl:portal_login_email",
        analytics: false,
      })
    : null;
  return cachedPortalEmail;
}

const MARKETING_FORM_LIMITS = {
  ip: { limit: 5, window: "1 h" },
  email: { limit: 2, window: "1 d" },
} as const;

type MarketingForm = "waitlist" | "demo";

const marketingLimiterCache = new Map<string, Ratelimit | null>();
function marketingLimiter(
  form: MarketingForm,
  dimension: "ip" | "email",
): Ratelimit | null {
  const cacheKey = `${form}:${dimension}`;
  const cached = marketingLimiterCache.get(cacheKey);
  if (cached !== undefined) return cached;
  const redis = getRedis();
  const cfg = MARKETING_FORM_LIMITS[dimension];
  const limiter = redis
    ? new Ratelimit({
        redis,
        limiter: Ratelimit.slidingWindow(cfg.limit, cfg.window),
        prefix: `rl:${form}_${dimension}`,
        analytics: false,
      })
    : null;
  marketingLimiterCache.set(cacheKey, limiter);
  return limiter;
}

async function limitMarketingForm(
  form: MarketingForm,
  args: { headers: Headers; email: string },
): Promise<RateLimitResult> {
  return limitIpThenEmail(form, marketingLimiter(form, "ip"), marketingLimiter(form, "email"), args);
}

async function limitIpThenEmail(
  form: string,
  ipLimiter: Ratelimit | null,
  emailLimiter: Ratelimit | null,
  args: { headers: Headers; email: string },
): Promise<RateLimitResult> {
  if (!ipLimiter || !emailLimiter) return { allowed: true };
  const ip = clientIpFromHeaders(args.headers);
  try {
    const ipRes = await ipLimiter.limit(hashId(ip));
    if (!ipRes.success) {
      const retry = retryAfterSeconds(ipRes.reset);
      logRateLimitExceeded(form, retry, "ip");
      return { allowed: false, retryAfterSeconds: retry };
    }
    const emailRes = await emailLimiter.limit(hashId(args.email));
    if (!emailRes.success) {
      const retry = retryAfterSeconds(emailRes.reset);
      logRateLimitExceeded(form, retry, "email");
      return { allowed: false, retryAfterSeconds: retry };
    }
    return { allowed: true };
  } catch (err) {
    logBackendUnavailable(form, err);
    return { allowed: true };
  }
}

const PRACTITIONER_SIGN_IN_LIMITS = {
  link: {
    ip: { limit: 40, window: "10 m" },
    pair: { limit: 6, window: "15 m" },
    email: { limit: 20, window: "1 h" },
    browser: { limit: 10, window: "1 h" },
  },
  code: {
    ip: { limit: 60, window: "10 m" },
    email: { limit: 10, window: "15 m" },
    browser: { limit: 10, window: "15 m" },
  },
} as const;

type PractitionerSignInStep = keyof typeof PRACTITIONER_SIGN_IN_LIMITS;
type PractitionerSignInBucket = "ip" | "pair" | "email" | "browser";

export type PractitionerSignInLimitArgs = { headers: Headers; email: string; browserId?: string | null; refuseWhenDown?: boolean };

const LIMITER_DOWN: RateLimitResult = { allowed: false, retryAfterSeconds: 60 };

const practitionerSignInLimiterCache = new Map<string, Ratelimit | null>();
function practitionerSignInLimiter(step: PractitionerSignInStep, bucket: PractitionerSignInBucket): Ratelimit | null {
  const cacheKey = `${step}:${bucket}`;
  const cached = practitionerSignInLimiterCache.get(cacheKey);
  if (cached !== undefined) return cached;
  const limits: Partial<Record<PractitionerSignInBucket, { limit: number; window: Parameters<typeof Ratelimit.slidingWindow>[1] }>> = PRACTITIONER_SIGN_IN_LIMITS[step];
  const cfg = limits[bucket];
  const redis = getRedis();
  const limiter = redis && cfg
    ? new Ratelimit({
        redis,
        limiter: Ratelimit.slidingWindow(cfg.limit, cfg.window),
        prefix: `rl:practitioner_sign_in_${step}_${bucket}`,
        analytics: false,
      })
    : null;
  practitionerSignInLimiterCache.set(cacheKey, limiter);
  return limiter;
}

function practitionerSignInBuckets(
  step: PractitionerSignInStep,
  args: PractitionerSignInLimitArgs,
): Array<{ bucket: PractitionerSignInBucket; key: string }> {
  if (args.browserId) return [{ bucket: "browser", key: hashId(`${args.browserId}|${args.email}`) }];
  const ip = clientIpFromHeaders(args.headers);
  const buckets: Array<{ bucket: PractitionerSignInBucket; key: string }> = [{ bucket: "ip", key: hashId(ip) }];
  if ("pair" in PRACTITIONER_SIGN_IN_LIMITS[step]) buckets.push({ bucket: "pair", key: hashId(`${ip}|${args.email}`) });
  buckets.push({ bucket: "email", key: hashId(args.email) });
  return buckets;
}

// Security: a signed browser uses only its browser+address bucket and skips the IP, pair and address caps.
async function limitPractitionerSignIn(
  step: PractitionerSignInStep,
  args: PractitionerSignInLimitArgs,
): Promise<RateLimitResult> {
  const routeClass = `practitioner_sign_in_${step}`;
  const checks = practitionerSignInBuckets(step, args).map((c) => ({ ...c, limiter: practitionerSignInLimiter(step, c.bucket) }));
  const whenDown = args.refuseWhenDown ? LIMITER_DOWN : { allowed: true as const };
  if (checks.some((c) => c.limiter === null)) return whenDown;
  try {
    for (const check of checks) {
      const res = await check.limiter!.limit(check.key);
      if (!res.success) {
        const retry = retryAfterSeconds(res.reset);
        logRateLimitExceeded(routeClass, retry, check.bucket);
        return { allowed: false, retryAfterSeconds: retry };
      }
    }
    return { allowed: true };
  } catch (err) {
    logBackendUnavailable(routeClass, err);
    return whenDown;
  }
}

export function limitPractitionerSignInLink(args: PractitionerSignInLimitArgs): Promise<RateLimitResult> {
  return limitPractitionerSignIn("link", args);
}

// Security: unsigned guesses share one address cap across all IPs; a signed browser skips it for its own bucket.
export function limitPractitionerSignInCode(args: PractitionerSignInLimitArgs): Promise<RateLimitResult> {
  return limitPractitionerSignIn("code", args);
}

export async function limitWaitlistSubmit(args: {
  headers: Headers;
  email: string;
}): Promise<RateLimitResult> {
  return limitMarketingForm("waitlist", args);
}

const NEW_CLIENT_WAITLIST_LIMITS = {
  ip: { limit: 5, window: "1 h" },
  email: { limit: 3, window: "1 d" },
} as const;

const newClientWaitlistLimiterCache = new Map<string, Ratelimit | null>();
function newClientWaitlistLimiter(dimension: "ip" | "email"): Ratelimit | null {
  const cached = newClientWaitlistLimiterCache.get(dimension);
  if (cached !== undefined) return cached;
  const redis = getRedis();
  const cfg = NEW_CLIENT_WAITLIST_LIMITS[dimension];
  const limiter = redis
    ? new Ratelimit({
        redis,
        limiter: Ratelimit.slidingWindow(cfg.limit, cfg.window),
        prefix: `rl:new_client_waitlist_${dimension}`,
        analytics: false,
      })
    : null;
  newClientWaitlistLimiterCache.set(dimension, limiter);
  return limiter;
}

export async function limitNewClientBookingWaitlist(args: {
  headers: Headers;
  studioId: string;
  email: string;
}): Promise<RateLimitResult> {
  const ipLimiter = newClientWaitlistLimiter("ip");
  const emailLimiter = newClientWaitlistLimiter("email");
  if (!ipLimiter || !emailLimiter) return { allowed: true };
  const ip = clientIpFromHeaders(args.headers);
  try {
    const ipRes = await ipLimiter.limit(`${hashId(ip)}:${args.studioId}`);
    if (!ipRes.success) {
      const retry = retryAfterSeconds(ipRes.reset);
      logRateLimitExceeded("new_client_waitlist", retry, "ip");
      return { allowed: false, retryAfterSeconds: retry };
    }
    const emailRes = await emailLimiter.limit(`${hashId(args.email)}:${args.studioId}`);
    if (!emailRes.success) {
      const retry = retryAfterSeconds(emailRes.reset);
      logRateLimitExceeded("new_client_waitlist", retry, "email");
      return { allowed: false, retryAfterSeconds: retry };
    }
    return { allowed: true };
  } catch (err) {
    logBackendUnavailable("new_client_waitlist", err);
    return { allowed: true };
  }
}

export async function limitDemoRequestSubmit(args: {
  headers: Headers;
  email: string;
}): Promise<RateLimitResult> {
  return limitMarketingForm("demo", args);
}

async function limitPortalKey(kind: "ip" | "email", value: string): Promise<RateLimitResult> {
  const limiter = kind === "ip" ? portalIpLimiter() : portalEmailLimiter();
  if (!limiter) return { allowed: true };
  try {
    const result = await limiter.limit(hashId(value));
    if (result.success) return { allowed: true };
    const retry = retryAfterSeconds(result.reset);
    logRateLimitExceeded("portal_login", retry, kind);
    return { allowed: false, retryAfterSeconds: retry };
  } catch (err) {
    logBackendUnavailable("portal_login", err);
    return { allowed: true };
  }
}

export function limitPortalLinkIp(headers: Headers): Promise<RateLimitResult> {
  return limitPortalKey("ip", clientIpFromHeaders(headers));
}

export function limitPortalLinkRecipient(email: string): Promise<RateLimitResult> {
  return limitPortalKey("email", email);
}

export async function limitPortalMagicLink(args: {
  headers: Headers;
  email: string;
}): Promise<RateLimitResult> {
  const ip = await limitPortalLinkIp(args.headers);
  return ip.allowed ? limitPortalLinkRecipient(args.email) : ip;
}

let cachedPractitionerClient: Ratelimit | null | undefined;
function practitionerClientLimiter(): Ratelimit | null {
  if (cachedPractitionerClient !== undefined) return cachedPractitionerClient;
  const redis = getRedis();
  cachedPractitionerClient = redis
    ? new Ratelimit({
        redis,
        limiter: Ratelimit.slidingWindow(3, "1 h"),
        prefix: "rl:practitioner_client_email",
        analytics: false,
      })
    : null;
  return cachedPractitionerClient;
}

export async function limitPractitionerClientEmail(args: {
  action: string;
  practitionerId: string;
  clientId: string;
}): Promise<RateLimitResult> {
  const limiter = practitionerClientLimiter();
  if (!limiter) return { allowed: true };
  try {
    const { success, reset } = await limiter.limit(
      `${hashId(args.action)}:${hashId(args.practitionerId)}:${hashId(args.clientId)}`,
    );
    if (success) return { allowed: true };
    const retry = retryAfterSeconds(reset);
    logRateLimitExceeded("practitioner_client_email", retry);
    return { allowed: false, retryAfterSeconds: retry };
  } catch (err) {
    logBackendUnavailable("practitioner_client_email", err);
    return { allowed: true };
  }
}

const waitlistProofLimiterCache = new Map<string, Ratelimit | null>();
function waitlistProofLimiter(
  dimension: "invitation" | "ip",
): Ratelimit | null {
  const cached = waitlistProofLimiterCache.get(dimension);
  if (cached !== undefined) return cached;
  const redis = getRedis();
  const cfg = PROOF_REQUEST_LIMITS[dimension];
  const limiter = redis
    ? new Ratelimit({
        redis,
        limiter: Ratelimit.slidingWindow(cfg.limit, cfg.window),
        prefix: `rl:waitlist_proof_${dimension}`,
        analytics: false,
      })
    : null;
  waitlistProofLimiterCache.set(dimension, limiter);
  return limiter;
}

export async function limitWaitlistProofRequest(args: {
  headers: Headers;
  studioId: string;
  invitationId: string;
}): Promise<RateLimitResult> {
  const invitationLimiter = waitlistProofLimiter("invitation");
  const ipLimiter = waitlistProofLimiter("ip");
  if (!invitationLimiter || !ipLimiter) return { allowed: true };
  const ip = clientIpFromHeaders(args.headers);
  try {
    const invRes = await invitationLimiter.limit(
      `${args.invitationId}:${args.studioId}`,
    );
    if (!invRes.success) {
      const retry = retryAfterSeconds(invRes.reset);
      logRateLimitExceeded("waitlist_proof", retry, "invitation");
      return { allowed: false, retryAfterSeconds: retry };
    }
    const ipRes = await ipLimiter.limit(`${hashId(ip)}:${args.studioId}`);
    if (!ipRes.success) {
      const retry = retryAfterSeconds(ipRes.reset);
      logRateLimitExceeded("waitlist_proof", retry, "ip");
      return { allowed: false, retryAfterSeconds: retry };
    }
    return { allowed: true };
  } catch (err) {
    logBackendUnavailable("waitlist_proof", err);
    return { allowed: true };
  }
}

const mobileVerificationLimiterCache = new Map<string, Ratelimit | null>();
function mobileVerificationLimiter(
  operation: "start" | "check",
  dimension: "entry" | "ip",
): Ratelimit | null {
  const key = `${operation}_${dimension}`;
  const cached = mobileVerificationLimiterCache.get(key);
  if (cached !== undefined) return cached;
  const redis = getRedis();
  const cfg = MOBILE_VERIFICATION_LIMITS[operation][dimension];
  const limiter = redis
    ? new Ratelimit({
        redis,
        limiter: Ratelimit.slidingWindow(cfg.limit, cfg.window),
        prefix: `rl:waitlist_mobile_verification_${key}`,
        analytics: false,
      })
    : null;
  mobileVerificationLimiterCache.set(key, limiter);
  return limiter;
}

export async function limitMobileVerificationIp(
  operation: "start" | "check",
  args: { headers: Headers },
): Promise<RateLimitResult> {
  const limiter = mobileVerificationLimiter(operation, "ip");
  if (!limiter) return { allowed: true };
  const routeClass = `waitlist_mobile_verification_${operation}_ip`;
  try {
    const res = await limiter.limit(hashId(clientIpFromHeaders(args.headers)));
    if (!res.success) {
      const retry = retryAfterSeconds(res.reset);
      logRateLimitExceeded(routeClass, retry, "ip");
      return { allowed: false, retryAfterSeconds: retry };
    }
    return { allowed: true };
  } catch (err) {
    logBackendUnavailable(routeClass, err);
    return { allowed: true };
  }
}

export async function limitMobileVerificationEntry(
  operation: "start" | "check",
  args: { studioId: string; entryId: string },
): Promise<RateLimitResult> {
  const limiter = mobileVerificationLimiter(operation, "entry");
  if (!limiter) return { allowed: true };
  const routeClass = `waitlist_mobile_verification_${operation}_entry`;
  try {
    const res = await limiter.limit(`${args.entryId}:${args.studioId}`);
    if (!res.success) {
      const retry = retryAfterSeconds(res.reset);
      logRateLimitExceeded(routeClass, retry, "entry");
      return { allowed: false, retryAfterSeconds: retry };
    }
    return { allowed: true };
  } catch (err) {
    logBackendUnavailable(routeClass, err);
    return { allowed: true };
  }
}
