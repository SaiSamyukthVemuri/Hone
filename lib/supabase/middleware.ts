import { createServerClient, type CookieOptions } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { isAdmin } from "@/lib/admin";
import { isDeskEnabled, isDeskPath } from "@/lib/desk/flag";
import { PREVIOUS_POLICY_PATHS } from "@/lib/legal/policy-dates";
import { RETURN_TO_COOKIE, RETURN_TO_COOKIE_MAX_AGE_SECONDS, returnToKeyFor } from "@/lib/auth/return-to";
import { WAITLIST_TEXTS_RECONSENT_PATH } from "@/lib/waitlist/paths";

export async function updateSession(request: NextRequest) {
  let supabaseResponse = NextResponse.next({ request });

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(
          cookiesToSet: { name: string; value: string; options: CookieOptions }[],
        ) {
          cookiesToSet.forEach(({ name, value }) =>
            request.cookies.set(name, value),
          );
          supabaseResponse = NextResponse.next({ request });
          cookiesToSet.forEach(({ name, value, options }) =>
            supabaseResponse.cookies.set(name, value, options),
          );
        },
      },
    },
  );

  // Security: token checked locally; loadRequestIdentity re-verifies with getUser() before data reads.
  const { data: claimsData } = await supabase.auth.getClaims();
  const claims = claimsData?.claims;
  const user =
    claims && typeof claims.sub === "string" && claims.sub !== ""
      ? { id: claims.sub, email: typeof claims.email === "string" ? claims.email : null }
      : null;

  const { pathname } = request.nextUrl;
  const isPublicRoute =
    pathname === "/" ||
    pathname === "/login" ||
    pathname === "/signup" ||
    pathname.startsWith("/auth/") ||
    pathname === "/pricing" ||
    pathname === "/demo" ||
    pathname === "/privacy" ||
    pathname === "/terms" ||
    Object.values<string>(PREVIOUS_POLICY_PATHS).includes(pathname) ||
    pathname === "/sms-consent" ||
    pathname === "/sms-terms" ||
    pathname === "/electrolysis-software" ||
    pathname === "/features/treatment-memory" ||
    pathname === "/features/booking-calendar" ||
    pathname === "/features/charting-records" ||
    pathname === "/resources" ||
    pathname.startsWith("/resources/") ||
    pathname === "/sitemap.xml" ||
    pathname === "/robots.txt" ||
    pathname === "/monitoring" ||
    pathname === "/ingest" ||
    pathname.startsWith("/ingest/") ||
    pathname === "/opengraph-image" ||
    pathname === "/icon" ||
    pathname === "/apple-icon" ||
    pathname.startsWith("/book/") ||
    pathname.startsWith("/cancel/") ||
    pathname.startsWith("/intake/") ||
    pathname.startsWith("/manage/") ||
    pathname.startsWith("/invitation/") ||
    pathname.startsWith("/text-consent/") ||
    pathname.startsWith(`${WAITLIST_TEXTS_RECONSENT_PATH}/`) ||
    // Security: portal routes are a separate auth realm; their pages check the portal session server-side.
    pathname === "/portal" ||
    pathname === "/portal/login" ||
    pathname === "/portal/profile-photo" ||
    pathname.startsWith("/portal/verify/") ||
    /^\/portal\/signup\/[^/]+$/.test(pathname) ||
    /^\/portal\/documents\/(consent|intake)\/[^/]+$/.test(pathname) ||
    /^\/portal\/receipts\/(charge_attempt|visit_external_payment|settlement)\/[^/]+(\/download)?$/.test(pathname) ||
    pathname.startsWith("/reschedule/") ||
    pathname.startsWith("/calendar-feed/") ||
    pathname.startsWith("/api/cron/") ||
    pathname === "/api/stripe/webhook" ||
    pathname === "/api/billing/webhook" ||
    pathname === "/api/stripe/webhook-us" ||
    pathname === "/api/twilio/inbound-sms" ||
    pathname === "/api/twilio/message-status";

  if (!user && !isPublicRoute) {
    const url = request.nextUrl.clone();
    url.pathname = "/login";
    const redirect = NextResponse.redirect(url);
    const returnKey = returnToKeyFor(pathname, request.nextUrl.search);
    if (returnKey) {
      redirect.cookies.set(RETURN_TO_COOKIE, returnKey, {
        httpOnly: true,
        sameSite: "lax",
        secure: request.nextUrl.protocol === "https:",
        path: "/",
        maxAge: RETURN_TO_COOKIE_MAX_AGE_SECONDS,
      });
    }
    return redirect;
  }

  const isDeskRoute = isDeskEnabled() && isDeskPath(pathname);

  // Security: an authenticated user with no active practitioner row is not admitted (invite-only).
  if (
    user &&
    !isPublicRoute &&
    !isDeskRoute &&
    pathname !== "/subscription-paused" &&
    pathname !== "/no-access" &&
    pathname !== "/accept-invitation" &&
    pathname !== "/open-studio"
  ) {
    const isAdminRoute =
      pathname === "/admin" || pathname.startsWith("/admin/");
    if (!(isAdminRoute && isAdmin(user))) {
      // Constraint: a user may be active in several studios; never use maybeSingle here.
      const { data: memberships } = await supabase
        .from("practitioners")
        .select("studio_id")
        .eq("user_id", user.id)
        .eq("active", true);
      const activeStudioIds = (memberships ?? []).map(
        (m) => m.studio_id as string,
      );
      const selectedStudioId = request.cookies.get(
        "hone_selected_studio",
      )?.value;
      const hasValidSelection =
        selectedStudioId != null && activeStudioIds.includes(selectedStudioId);
      const usable =
        activeStudioIds.length === 1 ||
        (activeStudioIds.length > 1 && hasValidSelection);
      if (!usable) {
        const url = request.nextUrl.clone();
        url.pathname = "/no-access";
        if (activeStudioIds.length > 1) {
          url.searchParams.set("reason", "multiple-studios");
        }
        const redirectResponse = NextResponse.redirect(url);
        // Security: clear a stale or forged studio selection.
        if (selectedStudioId != null && !hasValidSelection) {
          redirectResponse.cookies.delete("hone_selected_studio");
        }
        return redirectResponse;
      }
    }
  }

  return supabaseResponse;
}
