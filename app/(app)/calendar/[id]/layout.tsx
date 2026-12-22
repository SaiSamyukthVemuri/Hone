import { Suspense, type ReactNode } from "react";

import { CancellationRecovery } from "@/components/waitlist/cancellation-recovery";
import { requirePractitionerWithStudio } from "@/lib/supabase/queries";

export default async function AppointmentLayout({ children, params }: { children: ReactNode; params: Promise<{ id: string }> }) {
  await requirePractitionerWithStudio();
  const { id } = await params;
  return (
    <div className="flex flex-col gap-6">
      <Suspense fallback={null}>
        <CancellationRecovery appointmentId={id} />
      </Suspense>
      {children}
    </div>
  );
}
