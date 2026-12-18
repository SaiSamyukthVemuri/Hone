import type { SmsSenderIdentity } from "./destination-block";
import { resolveStudioSmsSender } from "./studio-sender";

export async function loadStudioNoticeSender(studioId: string): Promise<SmsSenderIdentity | null> {
  try {
    const { createAdminClient } = await import("@/lib/supabase/admin-server");
    const sender = await resolveStudioSmsSender(createAdminClient(), studioId);
    return sender.ok ? { messagingServiceSid: sender.messagingServiceSid, senderE164: sender.senderE164 } : null;
  } catch {
    return null;
  }
}
