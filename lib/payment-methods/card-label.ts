export function savedCardLabel(card: { brand: string; last4: string } | null | undefined): string | null {
  if (!card?.last4) return null;
  const brand = card.brand ? card.brand.charAt(0).toUpperCase() + card.brand.slice(1) : "Card";
  return `${brand} ending in ${card.last4}`;
}
