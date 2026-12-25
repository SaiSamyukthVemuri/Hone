import { Suspense, type ReactNode } from "react";
import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { isAdmin } from "@/lib/admin";
import { EndIdentityForm } from "@/components/end-identity-form";
import { adminMono, adminSans } from "@/app/_fonts/admin-fonts";
import { SafeAnalytics } from "@/app/_components/SafeAnalytics";
import { AdminShell } from "./admin-shell";
import { FOCUS_RING, NAV_ROW_FEEDBACK, cx } from "@/components/ui/control-base";
import { sampleShown } from "@/lib/admin/business/book-reads";
import { onSyntheticKappa } from "@/lib/sms/kappa-simulation";
import { signOut } from "../(app)/dashboard/actions";
import { AttentionBadge } from "./attention-badge";
import { SampleSwitch } from "./sample-controls";
import "./admin.css";

const FOOT_ROW = cx("flex min-h-[44px] w-full cursor-pointer items-center rounded-md px-3 text-left text-sm text-fg-muted pointer-fine:min-h-9", NAV_ROW_FEEDBACK);

export default async function AdminLayout({
  children,
}: {
  children: ReactNode;
}) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");
  if (!isAdmin(user)) redirect("/dashboard");
  const kappa = onSyntheticKappa();
  const sample = kappa ? await sampleShown() : null;
  const fullName = typeof user.user_metadata?.full_name === "string" ? user.user_metadata.full_name.trim() : "";

  return (
    <div className={cx("admin", adminSans.variable, adminMono.variable)}>
      <AdminShell
        place={kappa ? "Kappa test site" : null}
        aside={sample ? <SampleSwitch shown={sample} /> : null}
        name={fullName || user.email!.split("@")[0]!}
        email={user.email!}
        newStudio={
          <Link href="/admin/studios/new" className={cx("flex h-[2.625rem] items-center justify-center gap-3.5 rounded-md bg-accent text-sm font-bold text-on-accent hover:bg-accent-hover active:bg-accent-active", FOCUS_RING)}>
            <span aria-hidden="true">+</span>New studio
          </Link>
        }
        badge={<Suspense fallback={null}><AttentionBadge /></Suspense>}
        foot={
          <>
            <Link href="/dashboard" prefetch={false} className={FOOT_ROW}>
              Exit to Hone
            </Link>
            <EndIdentityForm action={signOut}>
              <button type="submit" className={FOOT_ROW}>
                Sign out
              </button>
            </EndIdentityForm>
          </>
        }
      >
        {children}
      </AdminShell>
      <SafeAnalytics />
    </div>
  );
}
