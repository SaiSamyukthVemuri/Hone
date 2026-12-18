
type Rpc = (fn: "front_desk_access") => PromiseLike<{ data: unknown; error: unknown }>;
export type AccessSupabase = { rpc: Rpc };

export async function frontDeskStudioIds(supabase: AccessSupabase): Promise<ReadonlySet<string>> {
  const { data, error } = await supabase.rpc("front_desk_access");
  if (error) throw new Error("Failed to load front desk access");
  if (!Array.isArray(data) || !data.every((id): id is string => typeof id === "string")) {
    throw new Error("Failed to load front desk access");
  }
  return new Set(data);
}
