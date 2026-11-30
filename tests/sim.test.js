import { test } from "node:test";
import assert from "node:assert/strict";
import { simulate, lostCost } from "../src/sim.js";
import { CLUSTER, TEAMS, WORKLOADS } from "../src/scenario.js";

const run = (policy, workloads = WORKLOADS) =>
  simulate({ gpus: CLUSTER.gpus, teams: TEAMS, workloads, policy, horizon: CLUSTER.horizon });
const wl = (r, id) => r.workloads.find((w) => w.id === id);

test("a request above nominal + borrowing limit waits until the team's usage drops", () => {
  const r = run({ reclaim: true, borrowingLimit: 4 });
  // V-1 holds 1 GPU until hour 3; 1 + 8 > 4 + 4, so V-2 (arrived at hour 1) waits 2 hours.
  assert.equal(r.snapshots[1].pending[0].id, "V-2");
  assert.equal(r.snapshots[3].slots.filter((s) => s === "V-2").length, 8);
  assert.equal(r.snapshots[3].borrowed.length, 4);
});

test("reclaim on: the owner starts at once, the borrower loses its work", () => {
  const r = run({ reclaim: true, borrowingLimit: 4 });
  assert.equal(wl(r, "R-1").waited, 0);
  assert.equal(wl(r, "R-1").finishedAt, 15);
  assert.equal(wl(r, "V-2").evictions, 1);
  assert.equal(wl(r, "V-2").lostGpuHours, 48); // 8 GPUs x 6 hours
  assert.equal(wl(r, "V-2").finishedAt, 27);
  assert.equal(r.totals.lostGpuHours, 48);
  assert.equal(lostCost(r.totals, 2.5), 120);
});

test("reclaim off: nothing is lost, the owner waits for its own quota", () => {
  const r = run({ reclaim: false, borrowingLimit: 4 });
  assert.equal(wl(r, "R-1").waited, 6);
  assert.equal(wl(r, "R-1").finishedAt, 21);
  assert.equal(wl(r, "V-2").finishedAt, 15);
  assert.equal(r.totals.lostGpuHours, 0);
  assert.equal(r.totals.evictions, 0);
});

test("borrowing limit 0: a request larger than the team quota is never admitted", () => {
  const r = run({ reclaim: true, borrowingLimit: 0 });
  assert.equal(wl(r, "V-2").status, "pending");
  assert.deepEqual(r.totals.unfinished, ["V-2"]);
  assert.ok(r.totals.idleGpuHoursWhilePending > 0);
});

test("no slot is ever given to two workloads and usage never exceeds the cluster", () => {
  for (const policy of [{ reclaim: true, borrowingLimit: 4 }, { reclaim: false, borrowingLimit: 8 }]) {
    const r = run(policy);
    for (const s of r.snapshots) {
      const usedTotal = Object.values(s.used).reduce((a, b) => a + b, 0);
      assert.equal(usedTotal + s.idle, CLUSTER.gpus);
      for (const t of TEAMS) assert.ok((s.used[t.id] ?? 0) <= t.nominal + policy.borrowingLimit);
    }
    for (const a of r.runs) for (const b of r.runs) {
      if (a === b || !a.slots.some((x) => b.slots.includes(x))) continue;
      assert.ok(a.to <= b.from || b.to <= a.from, `${a.workload} and ${b.workload} overlap`);
    }
  }
});

test("a team that is not above its quota is never evicted", () => {
  const r = run({ reclaim: true, borrowingLimit: 4 });
  assert.equal(wl(r, "S-1").evictions, 0);
  assert.equal(wl(r, "P-1").evictions, 0);
});

test("higher priority goes first among pending requests", () => {
  const extra = [
    { id: "A-1", team: "robotics", gpus: 4, hours: 2, arrival: 0, priority: 0 },
    { id: "A-2", team: "robotics", gpus: 4, hours: 2, arrival: 0, priority: 10 },
  ];
  const r = simulate({ gpus: 4, teams: [{ id: "robotics", name: "R", nominal: 4 }], workloads: extra, policy: { reclaim: true, borrowingLimit: 0 }, horizon: 8 });
  assert.equal(wl(r, "A-2").finishedAt, 2);
  assert.equal(wl(r, "A-1").finishedAt, 4);
});

test("the same input gives the same timeline and the input is not changed", () => {
  const before = JSON.stringify(WORKLOADS);
  assert.deepEqual(run({ reclaim: true, borrowingLimit: 4 }), run({ reclaim: true, borrowingLimit: 4 }));
  assert.equal(JSON.stringify(WORKLOADS), before);
});

test("bad input is refused with a clear message", () => {
  assert.throws(() => run({ reclaim: true, borrowingLimit: 4 }, [{ id: "X", team: "nobody", gpus: 1, hours: 1, arrival: 0 }]), /unknown team/);
  assert.throws(() => run({ reclaim: true, borrowingLimit: 4 }, [{ id: "X", team: "vision", gpus: 0, hours: 1, arrival: 0 }]), /gpus must be/);
  assert.throws(() => run({ reclaim: true, borrowingLimit: 4 }, [...WORKLOADS, WORKLOADS[0]]), /duplicate/);
});

import { SCENARIOS } from "../src/scenario.js";

test("every scenario runs under both reclaim settings and has a unique id", () => {
  assert.equal(new Set(SCENARIOS.map((s) => s.id)).size, SCENARIOS.length);
  for (const s of SCENARIOS) for (const reclaim of [true, false]) {
    const r = simulate({ gpus: CLUSTER.gpus, teams: TEAMS, workloads: s.workloads, policy: { ...s.policy, reclaim }, horizon: CLUSTER.horizon });
    assert.equal(r.snapshots.length, CLUSTER.horizon);
  }
});

test("scenario idle: limit 0 leaves 8 GPUs idle and the ticket out; limit 4 starts it on arrival", () => {
  const s = SCENARIOS.find((x) => x.id === "idle");
  const at = (limit) => simulate({ gpus: CLUSTER.gpus, teams: TEAMS, workloads: s.workloads, policy: { reclaim: true, borrowingLimit: limit }, horizon: CLUSTER.horizon });
  assert.deepEqual(at(0).totals.unfinished, ["V-2"]);
  assert.equal(at(0).snapshots[5].idle, 8);
  assert.equal(at(4).workloads.find((w) => w.id === "V-2").waited, 0);
});

test("scenario ceiling: the ticket waits 9 hours for the team's own job to end", () => {
  const s = SCENARIOS.find((x) => x.id === "ceiling");
  const r = simulate({ gpus: CLUSTER.gpus, teams: TEAMS, workloads: s.workloads, policy: s.policy, horizon: CLUSTER.horizon });
  const v2 = r.workloads.find((w) => w.id === "V-2");
  assert.equal(v2.waited, 9);
  assert.equal(r.totals.idleGpuHoursWhilePending, 9 * 7);
});
