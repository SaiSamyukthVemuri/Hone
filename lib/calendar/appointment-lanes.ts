export type AppointmentRectangle = { id: string; top: number; height: number };
export type AppointmentLane = { column: number; columns: number };

export function appointmentNeedsChooser({
  finePointer, anyCoarsePointer, columnWidth, columns,
}: {
  finePointer: boolean; anyCoarsePointer: boolean;
  columnWidth: number | null; columns: number;
}): boolean {
  if (!finePointer || anyCoarsePointer || columnWidth === null
    || !Number.isFinite(columnWidth) || columnWidth <= 0
    || !Number.isSafeInteger(columns) || columns < 1) return true;
  return columnWidth / columns - 8 < 44;
}

export function appointmentLanes(
  rectangles: ReadonlyArray<AppointmentRectangle>,
): Map<string, AppointmentLane> {
  const ordered = [...rectangles].sort((a, b) => a.top - b.top || a.id.localeCompare(b.id));
  const result = new Map<string, AppointmentLane>();
  let group: AppointmentRectangle[] = [];
  let bottom = -Infinity;
  const flush = () => {
    const ends: number[] = [];
    const assignments: Array<{ id: string; column: number }> = [];
    for (const rectangle of group) {
      let column = ends.findIndex((end) => end <= rectangle.top);
      if (column < 0) column = ends.length;
      ends[column] = rectangle.top + rectangle.height;
      assignments.push({ id: rectangle.id, column });
    }
    for (const { id, column } of assignments) {
      result.set(id, { column, columns: ends.length });
    }
    group = [];
  };
  for (const rectangle of ordered) {
    if (rectangle.top >= bottom) flush();
    group.push(rectangle);
    bottom = Math.max(bottom, rectangle.top + rectangle.height);
  }
  flush();
  return result;
}

export type AppointmentCollisionGroup = { ids: string[]; top: number; height: number };

export function appointmentCollisionGroups(
  rectangles: ReadonlyArray<AppointmentRectangle>,
): AppointmentCollisionGroup[] {
  const ordered = [...rectangles].sort((a, b) => a.top - b.top || a.id.localeCompare(b.id));
  const groups: AppointmentCollisionGroup[] = [];
  for (const rectangle of ordered) {
    const height = Math.max(44, rectangle.height);
    const group = groups[groups.length - 1];
    if (!group || rectangle.top >= group.top + group.height) {
      groups.push({ ids: [rectangle.id], top: rectangle.top, height });
    } else {
      group.ids.push(rectangle.id);
      group.height = Math.max(group.height, rectangle.top + height - group.top);
    }
  }
  return groups;
}

export function timedBlockCollisionId(id: string): string { return `block:${id}`; }
export function calendarCollisionGroups(
  appointments: ReadonlyArray<AppointmentRectangle>,
  timedBlocks: ReadonlyArray<AppointmentRectangle>,
): AppointmentCollisionGroup[] {
  return appointmentCollisionGroups([
    ...appointments,
    ...timedBlocks.map(block => ({ ...block, id: timedBlockCollisionId(block.id) })),
  ]);
}

export function calendarGroupNeedsChooser(
  group: AppointmentCollisionGroup,
  layout: Omit<Parameters<typeof appointmentNeedsChooser>[0], "columns">,
  lanes: ReadonlyMap<string, AppointmentLane>,
): boolean {
  if (group.ids.some(id => id.startsWith("block:"))) return group.ids.length > 1;
  return group.ids.some(id => appointmentNeedsChooser({ ...layout, columns: lanes.get(id)?.columns ?? 0 }));
}

export const CHOOSER_ROW_PX = 14;
export const CHOOSER_PADDING_PX = 8;

export function chooserSummaryRows(count: number, heightPx: number): { shown: number; more: number } {
  if (!Number.isSafeInteger(count) || count < 1 || !Number.isFinite(heightPx) || heightPx <= 0) {
    return { shown: 0, more: Math.max(0, Number.isSafeInteger(count) ? count : 0) };
  }
  const capacity = Math.floor((heightPx - CHOOSER_PADDING_PX) / CHOOSER_ROW_PX);
  if (count <= capacity) return { shown: count, more: 0 };
  if (capacity < 2) return { shown: 0, more: count };
  return { shown: capacity - 1, more: count - (capacity - 1) };
}
