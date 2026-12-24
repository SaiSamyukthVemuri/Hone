import { pathToFileURL } from "node:url";

const ROUTES = [
  { name: "Subscription and welcome email", path: "/api/cron/subscription-emails", interval: 5 },
  { name: "Subscription change recovery", path: "/api/cron/subscription-changes", interval: 1 },
];

export function subscriptionCronJobs(appOrigin) {
  const origin = new URL(appOrigin);
  if (origin.protocol !== "https:" || origin.username || origin.password || origin.pathname !== "/" || origin.search || origin.hash) {
    throw new Error("Use the verified HTTPS application origin without a path.");
  }
  return ROUTES.map(({ name, path, interval }) => ({
    job: {
      title: `Hone ${name} · ${origin.hostname}`,
      enabled: false,
      url: new URL(path, origin).href,
      requestMethod: 0,
      saveResponses: false,
      extendedData: { headers: { Authorization: "Bearer <target CRON_SECRET>" } },
      schedule: {
        timezone: "UTC",
        hours: [-1],
        mdays: [-1],
        minutes: Array.from({ length: 60 / interval }, (_, i) => i * interval),
        months: [-1],
        wdays: [-1],
      },
    },
  }));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.stdout.write(`${JSON.stringify(subscriptionCronJobs(process.argv[2]), null, 2)}\n`);
}
