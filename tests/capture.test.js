import { test } from "node:test";
import assert from "node:assert/strict";
import { fromKube, count, requested, queueOf } from "../src/capture.js";
import { validateRecording } from "../src/recording.js";
import { kube, trial, CAPTURED_AT } from "./helpers.js";

const steps = (rec, name) => rec.workloads.find((w) => w.name === name).transitions.map((t) => t.type).join(" ");

test("the lab day is captured with its queues, quotas and rules", () => {
  const rec = trial();
  assert.equal(rec.cohort, "halvard");
  assert.deepEqual(rec.queues.map((q) => [q.id, q.nominal, q.borrowingLimit, q.reclaim]),
    [["robotics", 4, 4, "any"], ["simulation", 4, 4, "any"], ["speech", 4, 4, "any"], ["vision", 4, 4, "any"]]);
  assert.deepEqual(rec.workloads.map((w) => [w.name, w.queue, w.gpus]),
    [["p-1", "speech", 4], ["s-1", "simulation", 4], ["v-1", "vision", 1], ["v-2", "vision", 8], ["r-1", "robotics", 4]]);
  assert.deepEqual(rec.unsupported, []);
  assert.equal(rec.source.history, "events");
  assert.equal(rec.window.end, "2026-11-30T12:52:33.000Z");
});

test("events give the whole life of the preempted job, with the name of the job that took the quota", () => {
  const rec = trial();
  assert.equal(steps(rec, "v-2"), "created admitted evicted admitted finished");
  const evicted = rec.workloads.find((w) => w.name === "v-2").transitions[2];
  assert.equal(evicted.reason, "Preempted");
  assert.equal(evicted.by, "gpu-desk/r-1");
  assert.equal(steps(rec, "r-1"), "created admitted finished");
});

test("without events the first start is rebuilt from the past execution time and the recording says so", () => {
  const { events, ...rest } = kube();
  const rec = fromKube(rest, { capturedAt: CAPTURED_AT });
  validateRecording(rec);
  const v2 = rec.workloads.find((w) => w.name === "v-2");
  assert.equal(steps(rec, "v-2"), "created admitted evicted admitted finished");
  assert.equal(v2.transitions[1].estimated, true);
  assert.equal(v2.transitions[1].at, "2026-11-30T12:50:34.000Z");
  assert.equal(v2.transitions[2].by, "gpu-desk/r-1");
  assert.match(rec.notes.join(" "), /Events could not be read/);
  assert.match(rec.notes.join(" "), /estimated from its past execution time/);
  assert.equal(rec.source.history, "conditions or mixed");
});

test("a job evicted more than once without events is marked partial", () => {
  const k = kube();
  delete k.events;
  const v2 = k.workloads.items.find((w) => w.metadata.name.startsWith("job-v-2"));
  v2.status.schedulingStats.evictions[0].count = 3;
  const rec = fromKube(k, { capturedAt: CAPTURED_AT });
  assert.equal(rec.workloads.find((w) => w.name === "v-2").partial, true);
  assert.match(rec.notes.join(" "), /evicted more than once/);
});

test("a job that is evicted right now ends as pending", () => {
  const k = kube();
  delete k.events;
  const v2 = k.workloads.items.find((w) => w.metadata.name.startsWith("job-v-2"));
  v2.status.conditions = [
    { type: "Admitted", status: "False", lastTransitionTime: "2026-11-30T12:50:55Z" },
    { type: "Evicted", status: "True", reason: "Preempted", lastTransitionTime: "2026-11-30T12:50:55Z", message: "" },
  ];
  delete v2.status.admission;
  const rec = fromKube(k, { capturedAt: "2026-11-30T12:51:00Z" });
  assert.equal(steps(rec, "v-2"), "created admitted evicted");
  assert.equal(rec.window.end, "2026-11-30T12:51:00.000Z");
});

test("jobs without GPUs or without a queue are left out and counted", () => {
  const k = kube();
  const cpuOnly = structuredClone(k.workloads.items[0]);
  cpuOnly.metadata = { ...cpuOnly.metadata, name: "job-cpu", uid: "u-cpu", ownerReferences: undefined };
  cpuOnly.status = { conditions: [] };
  cpuOnly.spec.podSets[0].template.spec.containers[0].resources = { requests: { cpu: "1" } };
  const half = structuredClone(cpuOnly);
  half.metadata = { ...half.metadata, name: "job-half", uid: "u-half" };
  half.spec.podSets[0].template.spec.containers[0].resources = { limits: { "nvidia.com/gpu": "500m" } };
  k.workloads.items.push(cpuOnly, half);
  const rec = fromKube(k, { capturedAt: CAPTURED_AT });
  assert.equal(rec.workloads.length, 5);
  assert.match(rec.notes.join(" "), /2 workload\(s\) without a whole number/);
});

test("a pending job that was never admitted counts pods times containers", () => {
  const w = { spec: { podSets: [{ count: 3, template: { spec: { containers: [{ resources: { limits: { "nvidia.com/gpu": "2" } } }, { resources: { requests: { "nvidia.com/gpu": 1 } } }] } } }] } };
  assert.equal(requested(w, "nvidia.com/gpu"), 9);
  assert.equal(requested({ spec: {} }, "nvidia.com/gpu"), 0);
  assert.equal(requested({ status: { admission: { podSetAssignments: [{ resourceUsage: { "nvidia.com/gpu": "1500m" } }] } } }, "nvidia.com/gpu"), null);
  assert.equal(count("8"), 8);
  assert.equal(count(undefined), 0);
  assert.equal(count("0.5"), null);
});

test("only one cohort is recorded; the others are named in a note", () => {
  const k = kube();
  const other = structuredClone(k.clusterQueues.items[0]);
  other.metadata.name = "batch";
  other.spec.cohortName = "night";
  const alone = structuredClone(other);
  alone.metadata.name = "solo";
  delete alone.spec.cohortName;
  k.clusterQueues.items.push(other, alone);
  const rec = fromKube(k, { capturedAt: CAPTURED_AT });
  assert.equal(rec.queues.length, 4);
  assert.match(rec.notes.join(" "), /2 other cohort\(s\) or stand-alone queue\(s\) were left out/);
  assert.ok(!rec.notes.join(" ").includes("night") && !rec.notes.join(" ").includes("solo"), "no names in notes, they survive --hash-names");
  const night = fromKube(k, { capturedAt: CAPTURED_AT, cohort: "night" });
  assert.deepEqual(night.queues.map((q) => q.id), ["batch"]);
  assert.equal(night.workloads.length, 0);
  assert.throws(() => fromKube(k, { capturedAt: CAPTURED_AT, cohort: "nowhere" }), /no ClusterQueue in cohort nowhere/);
});

test("features the model does not cover are named", () => {
  const cq = {
    metadata: { name: "x" },
    spec: {
      cohort: "old-field", queueingStrategy: "StrictFIFO", fairSharing: { weight: 2 }, admissionChecks: ["prov"], stopPolicy: "Hold",
      preemption: { reclaimWithinCohort: "LowerPriority", withinClusterQueue: "LowerPriority", borrowWithinCohort: { policy: "LowerPriority" } },
      resourceGroups: [{ flavors: [
        { name: "a", resources: [{ name: "nvidia.com/gpu", nominalQuota: "4", borrowingLimit: "2", lendingLimit: "1" }] },
        { name: "b", resources: [{ name: "nvidia.com/gpu", nominalQuota: 2 }, { name: "cpu", nominalQuota: 100 }] },
      ] }],
    },
  };
  const q = queueOf(cq, "nvidia.com/gpu");
  assert.deepEqual([q.cohort, q.nominal, q.borrowingLimit, q.reclaim], ["old-field", 6, null, "lower"]);
  assert.equal(q.flags.length, 8);
  assert.equal(queueOf({ metadata: { name: "y" }, spec: {} }, "nvidia.com/gpu").reclaim, "never");

  const k = kube();
  k.cohorts = { items: [{ spec: { parentName: "root", resourceGroups: [{}] } }] };
  k.workloads.items[0].spec.podSets[0].minCount = 1;
  k.workloads.items[1].spec.priority = 100;
  const v2events = k.events.items.find((e) => e.reason === "EvictedDueToPreempted");
  v2events.reason = "EvictedDueToPodsReadyTimeout";
  const rec = fromKube(k, { capturedAt: CAPTURED_AT });
  assert.deepEqual(rec.unsupported, ["eviction for another reason than preemption (PodsReadyTimeout)", "hierarchical cohorts", "partial admission", "quota defined on the cohort"]);
  assert.match(rec.notes.join(" "), /priorities are recorded/);
});

test("since drops jobs that finished earlier and moves the start of the window", () => {
  const rec = trial({ since: "2026-11-30T12:51:00Z" });
  assert.deepEqual(rec.workloads.map((w) => w.name), ["p-1", "s-1", "v-2", "r-1"]);
  assert.equal(rec.window.start, "2026-11-30T12:51:00.000Z");
  validateRecording(rec);
});

test("bad input is refused with a clear message", () => {
  assert.throws(() => fromKube({}, { capturedAt: CAPTURED_AT }), /no ClusterQueue found/);
  assert.throws(() => fromKube(kube(), { capturedAt: "now" }), /capturedAt must be a time/);
  assert.throws(() => fromKube(kube(), { capturedAt: CAPTURED_AT, since: "last week" }), /since must be a time/);
});

test("a cluster with queues and no jobs still gives a valid recording", () => {
  const k = kube();
  k.workloads.items = [];
  const rec = validateRecording(fromKube(k, { capturedAt: CAPTURED_AT }));
  assert.equal(rec.workloads.length, 0);
});
