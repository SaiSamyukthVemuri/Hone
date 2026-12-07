export function draftScope(practitionerId: string, studioId: string): string {
  return `${practitionerId}:${studioId}`;
}
