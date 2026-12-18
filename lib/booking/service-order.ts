export type OrderableService = {
  id: string;
  name: string;
  sort_order: number;
  active: boolean;
};

export function compareServicePosition<T extends OrderableService>(a: T, b: T): number {
  if (a.sort_order !== b.sort_order) return a.sort_order - b.sort_order;
  const byName = a.name.localeCompare(b.name);
  if (byName !== 0) return byName;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

export function sortServicesForSettings<T extends OrderableService>(
  services: ReadonlyArray<T>,
): T[] {
  return [...services].sort(
    (a, b) => Number(b.active) - Number(a.active) || compareServicePosition(a, b),
  );
}

export function sortVisibleServices<T extends OrderableService>(
  services: ReadonlyArray<T>,
): T[] {
  return services.filter((s) => s.active).sort(compareServicePosition);
}

export type ServiceMove = "top" | "up" | "down" | "bottom";

export const SERVICE_MOVES: ReadonlyArray<ServiceMove> = ["top", "up", "down", "bottom"];

export function isServiceMove(value: unknown): value is ServiceMove {
  return typeof value === "string" && (SERVICE_MOVES as readonly string[]).includes(value);
}

export function applyServiceMove<T extends { id: string }>(
  ordered: ReadonlyArray<T>,
  serviceId: string,
  move: ServiceMove,
): T[] {
  const list = [...ordered];
  const idx = list.findIndex((s) => s.id === serviceId);
  if (idx === -1) return list;
  const target =
    move === "top"
      ? 0
      : move === "bottom"
        ? list.length - 1
        : move === "up"
          ? Math.max(0, idx - 1)
          : Math.min(list.length - 1, idx + 1);
  if (target === idx) return list;
  const [moved] = list.splice(idx, 1);
  list.splice(target, 0, moved);
  return list;
}

export function availableMoves(position: number, total: number): Record<ServiceMove, boolean> {
  const canUp = position > 0;
  const canDown = position >= 0 && position < total - 1;
  return { top: canUp, up: canUp, down: canDown, bottom: canDown };
}

export function normalizedSortOrder(position: number): number {
  return (position + 1) * 10;
}
