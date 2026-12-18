import { requirePractitionerWithStudio } from "@/lib/supabase/queries";
import { PaymentsView } from "../PaymentsView";

export const dynamic = "force-dynamic";

export default async function PaymentsSettings_setup() {
  await requirePractitionerWithStudio();
  return <PaymentsView view="setup" />;
}
