import { expect, test } from "vitest";
import { groupServicesByModality, formatServiceLabel, type ServiceMenuItem } from "@/lib/booking/format";

function service(name: string, modality: string | null, minutes = 30, order = 0): ServiceMenuItem {
  return { name, id: name, modality, default_duration_minutes: minutes, sort_order: order, price_cents: null };
}
const labels = (list: ServiceMenuItem[]) => groupServicesByModality(list).map(group => group.label);
const names = (list: ServiceMenuItem[]) => groupServicesByModality(list)[0].services.map(item => item.name);

test("Recover legacy consultation services from mixed-case names when modality is blank", () => {
  expect(labels([service("New CONSULTATION", " ")])).toEqual(["Consultation"]);
});

test("Honor an explicit laser category even when the name mentions consultation", () => {
  expect(labels([service("Laser consultation", "laser")])).toEqual(["Laser"]);
});

test("Show consultation first and keep electrolysis ahead of laser regardless of input order", () => {
  expect(labels([service("A", "laser"), service("B", "electrolysis"), service("C", "consultation")]))
    .toEqual(["Consultation", "Electrolysis", "Laser"]);
});

test("Sort custom service groups after standard ones and keep uncategorized services last", () => {
  expect(labels([service("A", null), service("B", "wax"), service("C", "laser"), service("D", "brows")]))
    .toEqual(["Laser", "Brows", "Wax", "Other"]);
});

test("Give the studio's explicit service order priority over shorter durations", () => {
  expect(names([service("Short", "laser", 15, 2), service("Long", "laser", 60, 1)])).toEqual(["Long", "Short"]);
});

test("Break equal service positions by duration and then alphabetically without reordering the source", () => {
  const input = [service("B", "laser"), service("A", "laser"), service("C", "laser", 10)];
  expect(names(input)).toEqual(["C", "A", "B"]);
  expect(input.map(s => s.name)).toEqual(["B", "A", "C"]);
});

test("Distinguish a free consultation from a service with no published price", () => {
  const item = service("Intro", "consultation");
  expect(formatServiceLabel(item)).toBe("Intro · 30 min");
  expect(formatServiceLabel({ ...item, price_cents: 0 })).toBe("Intro · 30 min · $0");
});

test("Label electrolysis choices by duration and price without repeating the service name", () => {
  expect(formatServiceLabel({ ...service("Electrolysis", "electrolysis"), price_cents: 4500 })).toBe("30 min · $45");
});

test("Keep the treatment area in laser labels without appending a generic duration", () => {
  expect(formatServiceLabel(service("Forearms", "laser"))).toBe("Forearms");
});

test("Preserve both name and duration for custom service types", () => {
  expect(formatServiceLabel(service("Shape", "brows", 20))).toBe("Shape · 20 min");
});
