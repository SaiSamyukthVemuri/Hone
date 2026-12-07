export const PAYMENT_WEBHOOK_MAINTENANCE_ENV = "HONE_PAYMENT_WEBHOOK_MAINTENANCE";

export function paymentWebhookMaintenanceOn(): boolean {
  return process.env[PAYMENT_WEBHOOK_MAINTENANCE_ENV] === "1";
}

export class PaymentWebhookMaintenanceDeferral extends Error {
  constructor(readonly eventType: string) {
    super(`payment_webhook_maintenance_deferred:${eventType}`);
    this.name = "PaymentWebhookMaintenanceDeferral";
  }
}
