import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { isAdmin } from "@/lib/admin";
import { EndIdentityForm } from "@/components/end-identity-form";
import { SafeAnalytics } from "@/app/_components/SafeAnalytics";
import { signOut } from "../(app)/dashboard/actions";
import { buttonClasses } from "@/components/ui/button";
import { NAV_ROW_FEEDBACK, cx } from "@/components/ui/control-base";
import { AdminNav } from "./admin-nav";

const FOOT_ROW = cx("flex min-h-[44px] w-full cursor-pointer items-center rounded-md px-3 text-left text-sm text-fg-muted pointer-fine:min-h-9", NAV_ROW_FEEDBACK);

export default async function AdminLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");
  if (!isAdmin(user)) redirect("/dashboard");

  return (
    <div className="min-h-screen bg-canvas text-fg lg:grid lg:grid-cols-[14rem_minmax(0,1fr)]">
      <header className="border-b border-line bg-surface lg:border-b-0 lg:border-r">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-2 lg:sticky lg:top-0 lg:h-screen lg:flex-col lg:flex-nowrap lg:items-stretch lg:gap-4 lg:px-3 lg:py-4">
          <p className="flex items-center gap-2 px-1 text-base font-semibold tracking-tight lg:px-3">
            Hone
            <span className="rounded-full bg-accent px-2 py-0.5 text-[11px] font-medium leading-4 text-on-accent">Admin</span>
          </p>
          <Link href="/admin/studios/new" className={buttonClasses({ size: "sm", className: "order-last w-full sm:order-none sm:w-auto lg:w-full" })}>
            New studio
          </Link>
          <AdminNav>
            <div className="mt-2 flex flex-col gap-0.5 border-t border-line pt-2 lg:mt-auto">
              <p className="truncate px-3 py-1 text-xs text-fg-muted" title={user.email}>{user.email}</p>
              <Link href="/dashboard" className={FOOT_ROW}>
                Exit to app
              </Link>
              <EndIdentityForm action={signOut}>
                <button type="submit" className={FOOT_ROW}>
                  Sign out
                </button>
              </EndIdentityForm>
            </div>
          </AdminNav>
        </div>
      </header>
      <main className="mx-auto w-full min-w-0 max-w-6xl px-4 py-6 md:px-8 md:py-8">
        {children}
      </main>
      <SafeAnalytics />
    </div>
  );
}
