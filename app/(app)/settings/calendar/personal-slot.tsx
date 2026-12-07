import type { ReactNode } from "react";
import type { Practitioner, Studio } from "@/lib/types/database";

export type PersonalCalendarViewProps = {
  practitioner: Practitioner;
  studio: Studio;
};

export type PersonalCalendarView = {
  slug: string;
  label: string;
  Content: (props: PersonalCalendarViewProps) => Promise<ReactNode> | ReactNode;
};

export type PersonalCalendarSlot = {
  views: ReadonlyArray<PersonalCalendarView>;
};

export const personalCalendarSlot: PersonalCalendarSlot | null = null;
