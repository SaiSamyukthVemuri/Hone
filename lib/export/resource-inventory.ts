import {
  EXPORT_RESOURCE_REGISTRY,
  type ExcludedDisposition,
  type PendingDisposition,
  type RegistryEntry,
} from "@/lib/export/resource-registry";
import { isMissingRelationError } from "@/lib/supabase/missing-relation";

const NOT_EXPORTED_0287 = "Introduced by migration 0287. NOT included in this CSV export yet. This export makes NO FINDING about how a studio would use it. ";

// Constraint: no migration file here creates these, so the registry cannot hold them.
export const RESOURCES_WITHOUT_REPO_FILE: Readonly<Record<string, ExcludedDisposition | PendingDisposition>> = {
  permission_catalog: {
    kind: "excluded",
    category: "platform",
    reason: "Introduced by migration 0287. The list of permission keys and their defaults. It is platform-wide reference data with no studio column, so it is not a studio's own record.",
  },
  permission_key_release: {
    kind: "excluded",
    category: "platform",
    reason: "Introduced by migration 0287. Which permission keys the platform has released. Platform-wide release state with no studio column, so it is not a studio's own record.",
  },
  permission_narrowings: {
    kind: "excluded",
    category: "platform",
    reason: "Introduced by migration 0287. The decision list the permission defaults were taken from. Platform-wide reference data with no studio column, so it is not a studio's own record.",
  },
  permission_audit: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 2,
    fieldReviewRequired: true,
    reason: `${NOT_EXPORTED_0287}It is pending a field review of the free-form before and after payloads and the reasons it records for each change.`,
  },
  permission_key_activation: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 2,
    fieldReviewRequired: true,
    reason: `${NOT_EXPORTED_0287}It is pending a field review of who switched on each permission and the free-form reason recorded with it.`,
  },
  permission_ship_gates: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 2,
    reason: `${NOT_EXPORTED_0287}It is pending a decision on whether a studio's own gate records belong in its export.`,
  },
  studio_permission_policy: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 2,
    reason: `${NOT_EXPORTED_0287}It is pending a decision on whether a studio's own permission policy belongs in its export.`,
  },
  studio_role_permissions: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 2,
    reason: `${NOT_EXPORTED_0287}It is pending a decision on whether a studio's own role choices belong in its export.`,
  },
};

// Constraint: a migration commits as a whole, so its first table answers for every record type listed with it.
export const RESOURCES_BY_DIVERGENT_MIGRATION = {
  "0287": ["permission_catalog", "permission_key_release", "permission_narrowings", "permission_audit", "permission_key_activation", "permission_ship_gates", "studio_permission_policy", "studio_role_permissions"],
  "0319": ["waitlist_times_feedback"],
  "0375": ["client_id_photos", "client_id_photo_consents", "client_id_photo_audit", "client_id_photo_wording_versions", "client_id_photo_pending_object_deletions", "studio_client_id_photo_settings", "studio_client_id_photo_switch_log", "storage:client-identification-photos"],
  "0443": ["payment_refund_failure_reviews"],
} as const satisfies Readonly<Record<string, readonly [string, ...string[]]>>;

export type DivergentMigration = keyof typeof RESOURCES_BY_DIVERGENT_MIGRATION;
const DIVERGENT = Object.keys(RESOURCES_BY_DIVERGENT_MIGRATION) as DivergentMigration[];

export type ResourceInventory = {
  readonly resources: readonly string[];
  readonly pending: ReadonlyArray<RegistryEntry<PendingDisposition>>;
  readonly excluded: ReadonlyArray<RegistryEntry<ExcludedDisposition>>;
};

export function inventoryFor(isApplied: (migration: DivergentMigration) => boolean): ResourceInventory {
  const absent = new Set<string>(DIVERGENT.filter((m) => !isApplied(m)).flatMap((m) => RESOURCES_BY_DIVERGENT_MIGRATION[m]));
  const present = Object.entries({ ...EXPORT_RESOURCE_REGISTRY, ...RESOURCES_WITHOUT_REPO_FILE }).filter(([resource]) => !absent.has(resource));
  return {
    resources: present.map(([resource]) => resource),
    pending: present.flatMap(([resource, disposition]) => (disposition.kind === "pending" ? [{ resource, disposition }] : [])),
    excluded: present.flatMap(([resource, disposition]) => (disposition.kind === "excluded" ? [{ resource, disposition }] : [])),
  };
}

type TableProbe = {
  from(table: string): { select(columns: string): { limit(count: number): PromiseLike<{ error: unknown }> } };
};

// Security: "permission denied" proves the table exists; any other error leaves it unknown.
async function tableExists(db: TableProbe, table: string): Promise<boolean | null> {
  try {
    const { error } = await db.from(table).select("*").limit(0);
    if (!error) return true;
    if (isMissingRelationError(error, table)) return false;
    return (error as { code?: unknown }).code === "42501" ? true : null;
  } catch {
    return null;
  }
}

export async function readResourceInventory(db: TableProbe): Promise<ResourceInventory | null> {
  const applied = new Map(
    await Promise.all(DIVERGENT.map(async (m) => [m, await tableExists(db, RESOURCES_BY_DIVERGENT_MIGRATION[m][0])] as const)),
  );
  if ([...applied.values()].includes(null)) return null;
  return inventoryFor((m) => applied.get(m) === true);
}
