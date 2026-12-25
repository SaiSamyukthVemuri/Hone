import { NextResponse } from "next/server";

import { INSURANCE_BUCKET, LINK_SECONDS } from "@/lib/insurance/files";
import { isUuid } from "@/lib/insurance/input";
import { insuranceAccess } from "@/lib/insurance/server";
import { createClient } from "@/lib/supabase/server";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";

const PRIVATE = { "Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer" };
const gone = () => new NextResponse("This file isn't available.", { status: 404, headers: PRIVATE });

// Security: the file is noted as opened before a link is made, and the link works for one minute.
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { studio } = await getCurrentPractitionerWithStudio();
  if (!isUuid(id) || (await insuranceAccess(studio.id)).role === null) return gone();
  const supabase = await createClient();
  const noted = await supabase.rpc("insurance_note_use", { p_studio_id: studio.id, p_subject: "insurance_documents", p_id: id, p_action: "opened" });
  if (noted.error || noted.data !== "saved") return gone();
  const { data, error } = await supabase.storage.from(INSURANCE_BUCKET).createSignedUrl(`${studio.id}/${id}`, LINK_SECONDS);
  if (error || !data) return gone();
  return NextResponse.redirect(data.signedUrl, { status: 303, headers: PRIVATE });
}
