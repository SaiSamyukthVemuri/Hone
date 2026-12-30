import type { AppointmentStatus } from "@/lib/types/database";

export type ScenarioVisit = {
  day: number;
  status: AppointmentStatus;
  minutes: number;
  price: number | null;
};


type Volume = { minutes: number; cents: number | null };
type Day = { completed: Volume; booked: Volume; lost: number };
export type ScenarioRange = { low: number; typical: number; high: number };
export type ServiceScenario = {
  days: 30 | 90;
  booked: Volume;
  minutes: ScenarioRange | null;
  value: ScenarioRange | null;
};

function empty(): Volume {
  return { minutes: 0, cents: 0 };
}

function add(total: Volume, minutes: number, cents: number | null) {
  total.minutes += minutes;
  total.cents = total.cents === null || cents === null ? null : total.cents + cents;
}

function range(values: number[]): ScenarioRange {
  values.sort((a, b) => a - b);
  const at = (p: number) => values[Math.round(p * (values.length - 1))];
  return { low: at(0.1), typical: at(0.5), high: at(0.9) };
}

const WEEKS = 12;
const TRIALS = 500;

export function serviceScenarios(visits: readonly ScenarioVisit[]): ServiceScenario[] {
  const history = WEEKS * 7;
  const calendar: Day[] = Array<number>(history + 91).fill(0).map(() => ({
    completed: empty(), booked: empty(), lost: 0,
  }));
  const activeWeeks = new Set<number>();
  let completed = 0;
  let priced = true;
  for (const v of visits) {
    if (v.day < -history || v.day > 90 || v.day === 0) continue;
    const day = calendar[history + v.day];
    if (v.day > 0) {
      if (v.status === "confirmed") add(day.booked, v.minutes, v.price);
    } else if (v.status === "completed") {
      activeWeeks.add(Math.floor((history + v.day) / 7));
      completed++;
      if (v.price === null) priced = false;
      add(day.completed, v.minutes, v.price);
    } else if (v.status === "cancelled" || v.status === "no_show") {
      day.lost += v.minutes;
    }
  }
  const enough = activeWeeks.size >= 8 && completed >= 24;
  const observed = calendar.slice(0, history);
  const keptMinutes = observed.reduce((sum, d) => sum + d.completed.minutes, 0);
  const totalMinutes = keptMinutes + observed.reduce((sum, d) => sum + d.lost, 0);
  const pooledRate = totalMinutes ? keptMinutes / totalMinutes : 0;
  const weeks = Array<number>(WEEKS).fill(0).map((_, index) => {
    const days = calendar.slice(index * 7, index * 7 + 7);
    const done = days.reduce((sum, d) => sum + d.completed.minutes, 0);
    const lost = days.reduce((sum, d) => sum + d.lost, 0);
    return { days, kept: done + lost ? done / (done + lost) : pooledRate };
  });
  return ([30, 90] as const).map(days => {
    const booked = empty();
    for (let i = 1; i <= days; i++) {
      const v = calendar[history + i].booked;
      add(booked, v.minutes, v.cents);
    }
    if (!enough) return { days, booked, minutes: null, value: null };
    let seed = 20261228;
    const minutes: number[] = [], cents: number[] = [];
    for (let trial = 0; trial < TRIALS; trial++) {
      let duration = 0, amount = 0;
      for (let offset = 0; offset <= days; offset += 7) {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        const week = weeks[Math.floor(seed / 4294967296 * WEEKS)];
        for (let d = 0; d < 7; d++) {
          const i = offset + d;
          if (i < 1 || i > days) continue;
          const planned = calendar[history + i].booked;
          const sample = week.days[d].completed;
          const kept = planned.minutes * week.kept;
          const extra = Math.max(0, sample.minutes - kept);
          duration += kept + extra;
          amount += (planned.cents ?? 0) * week.kept +
            (sample.minutes ? extra / sample.minutes * (sample.cents ?? 0) : 0);
        }
      }
      minutes.push(Math.round(duration));
      cents.push(Math.round(amount));
    }
    return { days, booked, minutes: range(minutes), value: priced && booked.cents !== null ? range(cents) : null };
  });
}
