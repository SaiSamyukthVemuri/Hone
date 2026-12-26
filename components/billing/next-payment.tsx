"use client";
import { useEffect, useState } from "react";
import { renewalDay } from "@/lib/subscriptions/renewal-day";

export function NextPayment({ className }: { className?: string }) {
  const [day, setDay] = useState<string | null>(null);
  useEffect(() => setDay(renewalDay(new Date())), []);
  return day && <span className={className}>If you pay today, your next payment is on {day}.</span>;
}
