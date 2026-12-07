export function withReference(subject: string, ref: string): string {
  return `${subject} · Ref ${ref.trim()}`;
}
