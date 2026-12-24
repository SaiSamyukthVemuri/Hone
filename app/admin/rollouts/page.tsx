import { redirect } from "next/navigation";
import { requirePlatformAdmin } from "@/lib/auth/require-platform-admin";

export const dynamic = "force-dynamic";

export default async function RolloutsPage() {
  await requirePlatformAdmin();
  redirect("/admin");
}
