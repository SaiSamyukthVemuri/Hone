const clinical = "^lib/(charting|clinical-notes|clinical-records)/";
const money = "^lib/(billing|payments|stripe)/";

module.exports = {
  forbidden: [
    {
      name: "domain-to-route",
      comment: "Pass route data into domain functions instead of importing Next pages or actions.",
      severity: "warn",
      from: { path: "^lib/(appointments|billing|booking|calendar|charting|clinical-notes|clinical-records|payments|sessions|stripe)/" },
      to: { dependencyTypesNot: ["type-only"], path: "^app/" },
    },
    {
      name: "clinical-to-payments",
      comment: "Keep charge and settlement calls outside charting and treatment records.",
      severity: "warn",
      from: { path: clinical },
      to: { dependencyTypesNot: ["type-only"], path: money },
    },
    {
      name: "payments-to-clinical",
      comment: "Pass the checkout fields needed by billing without importing clinical record modules.",
      severity: "warn",
      from: { path: money },
      to: { dependencyTypesNot: ["type-only"], path: clinical },
    },
    {
      name: "booking-to-clinical",
      comment: "Keep booking rules independent of clinical record editors.",
      severity: "warn",
      from: { path: "^lib/booking/" },
      to: { dependencyTypesNot: ["type-only"], path: clinical },
    },
  ],
  options: {
    tsConfig: { fileName: "tsconfig.json" },
    tsPreCompilationDeps: true,
    doNotFollow: { path: "node_modules" },
  },
};
