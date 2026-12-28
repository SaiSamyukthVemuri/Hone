import { parentPort, workerData } from "node:worker_threads";
import { feedbackImpact, relatedUnitTests } from "./import-graph.mjs";
import { scanTestDependencies } from "./test-dependencies.mjs";

const { files, limit } = workerData;
const root = process.cwd();
const onlyTests = files.every(file => file.startsWith("tests/"));
const readers = onlyTests ? {} : scanTestDependencies(root, () => true).docReaders;
const plan = feedbackImpact(root, files, readers);
if (plan.tests.length > limit) {
  plan.tests = [...new Set([...relatedUnitTests(root, files), ...plan.tests])];
}
parentPort.postMessage(plan);
