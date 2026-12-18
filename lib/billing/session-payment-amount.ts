export type SessionPaymentAmountSource = "custom_pricing" | "service_price";

export type ResolvedSessionPaymentAmount = {
  kind: "resolved";
  amountCents: number;
  source: SessionPaymentAmountSource;
  serviceName: string;
  durationMinutes: number | null;
  customPricingNote: string | null;
};

export type UnresolvedSessionPaymentAmount =
  | { kind: "missing_service" }
  | { kind: "missing_price"; serviceName: string }
  | { kind: "ambiguous_custom_pricing"; serviceName: string; candidateCents: number[] }
  | { kind: "invalid_custom_pricing"; serviceName: string };

export type FreeSessionPayment = {
  kind: "free";
  serviceName: string;
  durationMinutes: number | null;
};

export type SessionPaymentAmountResult =
  | ResolvedSessionPaymentAmount
  | FreeSessionPayment
  | UnresolvedSessionPaymentAmount;

export type AuthoritativeServiceInput = {
  name: string;
  price_cents: number | null;
} | null;

export type AuthoritativeCustomPricingInput = {
  service_name: string;
  price_cents: number;
  notes: string | null;
  effective_from: string;
};

export function resolveAuthoritativeSessionPaymentAmount(input: {
  service: AuthoritativeServiceInput;
  appointmentDurationMinutes: number | null;
  customPricing: ReadonlyArray<AuthoritativeCustomPricingInput>;
  today: string;
}): SessionPaymentAmountResult {
  const { service, appointmentDurationMinutes, customPricing, today } = input;
  if (!service) return { kind: "missing_service" };

  const serviceName = service.name;
  const serviceKey = serviceName.trim().toLowerCase();

  const current = customPricing.filter(
    (row) => row.service_name.trim().toLowerCase() === serviceKey && row.effective_from <= today,
  );

  if (current.length > 0) {
    let latest = current[0].effective_from;
    for (const row of current) {
      if (row.effective_from > latest) latest = row.effective_from;
    }
    const tied = current.filter((row) => row.effective_from === latest);

    if (tied.some((r) => !Number.isInteger(r.price_cents) || r.price_cents < 0)) {
      return { kind: "invalid_custom_pricing", serviceName };
    }

    const distinct = Array.from(new Set(tied.map((r) => r.price_cents)));

    if (distinct.length > 1) {
      return {
        kind: "ambiguous_custom_pricing",
        serviceName,
        candidateCents: [...distinct].sort((a, b) => a - b),
      };
    }

    const row = tied[0];
    if (row.price_cents === 0) {
      return { kind: "free", serviceName, durationMinutes: appointmentDurationMinutes };
    }
    return {
      kind: "resolved",
      amountCents: row.price_cents,
      source: "custom_pricing",
      serviceName,
      durationMinutes: appointmentDurationMinutes,
      customPricingNote: row.notes?.trim() || null,
    };
  }

  if (service.price_cents != null && service.price_cents > 0) {
    return {
      kind: "resolved",
      amountCents: service.price_cents,
      source: "service_price",
      serviceName,
      durationMinutes: appointmentDurationMinutes,
      customPricingNote: null,
    };
  }

  if (service.price_cents === 0) {
    return {
      kind: "free",
      serviceName,
      durationMinutes: appointmentDurationMinutes,
    };
  }

  return { kind: "missing_price", serviceName };
}

export function unresolvedAmountMessage(
  result: UnresolvedSessionPaymentAmount,
): string {
  switch (result.kind) {
    case "missing_service":
      return "This appointment has no booked service, so there is no price to charge. Add the service to the appointment first.";
    case "missing_price":
      return `No price is configured for ${result.serviceName}. Check the fee, then set its price in your service menu or add a client-specific price, before preparing payment.`;
    case "invalid_custom_pricing":
      return `This client's recorded price for ${result.serviceName} is not a usable price. Correct it in this client's pricing before preparing payment.`;
    case "ambiguous_custom_pricing":
      return `${result.serviceName} has more than one current client-specific price for this client. Review this client's pricing so there is a single current price before preparing payment.`;
  }
}
