import type { Practitioner } from "@/lib/types/database";

export type PerformerOption = Pick<Practitioner, "id" | "display_name" | "email">;

export function toPerformerOptions(
  practitioners: ReadonlyArray<Practitioner>,
): PerformerOption[] {
  return practitioners.map((p) => ({
    id: p.id,
    display_name: p.display_name,
    email: p.email,
  }));
}
