export type PublicMenu = {
  studioId: string;
  slug: string;
  surface: "booking_form" | "waitlist_journey" | "closed_notice" | "unknown_notice" | "setup_notice";
  currency: "CAD" | "USD";
  services: readonly {
    studioId: string;
    name: string;
    price_cents: number | null;
    default_duration_minutes: number | null;
  }[];
};

const handoff = { kind: "staff" } as const;

export function publicAnswer(
  studioId: string,
  menu: PublicMenu | null,
  topic: unknown,
) {
  if (!studioId.trim() || !menu || menu.studioId !== studioId ||
      !/^[a-z0-9][a-z0-9-]*$/.test(menu.slug)) return handoff;

  if (topic === "new-client") {
    const path = "/book/" + menu.slug;
    switch (menu.surface) {
      case "booking_form": return { kind: "check-availability", path } as const;
      case "waitlist_journey": return { kind: "join-waitlist", path } as const;
      case "closed_notice": return { kind: "closed" } as const;
      default: return handoff;
    }
  }

  if (topic !== "service-menu" || menu.surface !== "booking_form" ||
      !menu.services.length || !["CAD", "USD"].includes(menu.currency)) return handoff;

  const services = [];
  for (const row of menu.services) {
    const { name, price_cents: cents, default_duration_minutes: minutes } = row;
    if (row.studioId !== studioId || !name.trim() ||
        (cents !== null && (!Number.isSafeInteger(cents) || cents < 0)) ||
        (minutes !== null && (!Number.isSafeInteger(minutes) || minutes <= 0))) return handoff;
    services.push({
      name: name.trim(),
      price: cents === null ? null : new Intl.NumberFormat("en-CA", {
        style: "currency", currency: menu.currency, currencyDisplay: "code",
      }).format(cents / 100),
      minutes,
    });
  }
  return { kind: "menu", services } as const;
}
