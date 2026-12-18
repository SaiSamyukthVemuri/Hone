import { requirePractitionerWithStudio } from "@/lib/supabase/queries";
import { PaymentsView } from "../PaymentsView";

export const dynamic = "force-dynamic";

export default async function PaymentsSettings_card_on_file() {
  await requirePractitionerWithStudio();
  return <PaymentsView view="card-on-file" />;
}
