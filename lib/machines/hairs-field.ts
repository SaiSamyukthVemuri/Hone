const NO_HAIR_COUNT = [/senior[- ]3g/i, /junior[- ]3g/i];

export function hairsTreatedApplies(model: string | null | undefined): boolean {
  if (!model) return true;
  return !NO_HAIR_COUNT.some((re) => re.test(model));
}
