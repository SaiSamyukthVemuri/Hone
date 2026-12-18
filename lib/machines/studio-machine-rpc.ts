import "server-only";
import { createClient } from "@/lib/supabase/server";

export async function studioMachineRpc(fn: string, args?: Record<string, unknown>) {
  return (await createClient()).rpc(fn as never, args as never) as unknown as PromiseLike<{ data: unknown; error: { message?: string; code?: string } | null }>;
}
