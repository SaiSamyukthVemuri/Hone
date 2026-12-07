import { redirect } from "next/navigation";
import { requirePractitionerWithStudio } from "@/lib/supabase/queries";

export default async function RemovedClientGroupsPage(): Promise<never> {
  await requirePractitionerWithStudio();
  redirect("/clients");
}
