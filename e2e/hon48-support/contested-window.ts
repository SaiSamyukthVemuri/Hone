// Security: this does not prove the two submits contended; a serial run reaches the same end state.
export type ContestedWindowOutcome = {
  bookings: number;
  rules: number;
  occurrenceReservations: number;
  overlappingReservations: number;
};
export function contestedWindowFailures(o: ContestedWindowOutcome): string[] {
  const failures: string[] = [];
  if (o.rules > 1) failures.push(`${o.rules} rules were saved for one submit`);
  if (o.occurrenceReservations !== o.rules) {
    failures.push(
      `a saved rule must hold exactly its occurrence reservation and a refused rule none: rules=${o.rules}, occurrence reservations=${o.occurrenceReservations}`,
    );
  }
  const holders = o.bookings + o.occurrenceReservations;
  if (holders !== 1) {
    failures.push(`exactly one of the booking and the break must hold the contested window, found ${holders} (bookings=${o.bookings}, break occurrences=${o.occurrenceReservations})`);
  }
  if (o.overlappingReservations !== 0) failures.push(`the window is held twice: ${o.overlappingReservations} overlapping reservation pair(s)`);
  return failures;
}
