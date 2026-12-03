import { readFileSync } from "node:fs";
import { fromKube } from "../src/capture.js";

const read = (name) => JSON.parse(readFileSync(new URL(`./fixtures/lab-trial/${name}.json`, import.meta.url), "utf8"));

/** Real objects from a kind cluster with Kueue v0.20.9: five jobs, one preemption (r-1 takes quota back from v-2). */
export const kube = () => ({ clusterQueues: read("clusterqueues"), localQueues: read("localqueues"), workloads: read("workloads"), events: read("events") });
export const CAPTURED_AT = "2026-11-30T12:55:00Z";
export const trial = (options = {}) => fromKube(kube(), { capturedAt: CAPTURED_AT, tickSeconds: 5, name: "trial", ...options });

/** A small hand-written recording: two queues of two GPUs, b borrows, a takes its quota back. */
export const tiny = (patch = {}) => ({
  schema: "gpu-queue-rewind/recording/v1", name: "tiny", resource: "nvidia.com/gpu",
  window: { start: "2026-01-01T00:00:00Z", end: "2026-01-01T10:00:00Z" }, tickSeconds: 3600,
  queues: [
    { id: "a", name: "a", nominal: 2, borrowingLimit: 2, reclaim: "any" },
    { id: "b", name: "b", nominal: 2, borrowingLimit: 2, reclaim: "any" },
  ],
  workloads: [
    { id: "ns/b-1", name: "b-1", queue: "b", priority: 0, gpus: 4, transitions: [
      { at: "2026-01-01T00:00:00Z", type: "created" }, { at: "2026-01-01T00:00:00Z", type: "admitted" },
      { at: "2026-01-01T02:00:00Z", type: "evicted", reason: "Preempted", by: "ns/a-1" },
      { at: "2026-01-01T05:00:00Z", type: "admitted" }, { at: "2026-01-01T09:00:00Z", type: "finished" },
    ] },
    { id: "ns/a-1", name: "a-1", queue: "a", priority: 0, gpus: 2, transitions: [
      { at: "2026-01-01T02:00:00Z", type: "created" }, { at: "2026-01-01T02:00:00Z", type: "admitted" },
      { at: "2026-01-01T05:00:00Z", type: "finished" },
    ] },
  ],
  unsupported: [], notes: [],
  ...patch,
});
