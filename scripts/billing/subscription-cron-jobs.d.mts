export function subscriptionCronJobs(appOrigin: string): Array<{
  job: {
    title: string;
    enabled: false;
    url: string;
    requestMethod: 0;
    saveResponses: false;
    extendedData: { headers: { Authorization: string } };
    schedule: {
      timezone: "UTC";
      hours: number[];
      mdays: number[];
      minutes: number[];
      months: number[];
      wdays: number[];
    };
  };
}>;
