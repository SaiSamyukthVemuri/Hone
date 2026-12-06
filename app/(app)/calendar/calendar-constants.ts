// Plain, server-safe calendar grid constants.
//
// IMPORTANT: these live here and NOT in DayColumn.tsx. DayColumn.tsx is a
// "use client" module, so a Server Component (calendar/page.tsx) that
// imports a value from it receives a client-reference proxy, not the
// actual number. That broke the time rail: page.tsx built its label loop
// with `Array.from({ length: HOUR_END - HOUR_START })`, and with
// HOUR_END/HOUR_START as client-reference proxies the arithmetic yielded
// a non-numeric length → 0 children → a rail that rendered but was empty.
// (Same class of bug as the formatDayHeader/formatHourLabel boundary
// issue fixed earlier.) Keeping the constants in a plain module lets both
// the server page and the client DayColumn import real numbers.

// The values live in lib/calendar/grid-geometry.ts, shared with the receptionist
// desk grid; this module keeps the calendar's existing import path.
export { HOUR_START, HOUR_END, ROW_HEIGHT_PX, ROW_MINUTES, VISIBLE_MINUTES, GRID_HEIGHT } from "@/lib/calendar/grid-geometry";
