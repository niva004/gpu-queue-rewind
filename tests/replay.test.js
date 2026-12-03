import { test } from "node:test";
import assert from "node:assert/strict";
import { chooseTick, contextOf, replay, PALETTE, MAX_TICKS } from "../src/replay.js";
import { gantt, usageBars, sentence, card } from "../src/view.js";
import { tiny, trial } from "./helpers.js";

test("chooseTick picks the smallest round step that fits the window", () => {
  assert.equal(chooseTick(90), 1);
  assert.equal(chooseTick(144), 2);
  assert.equal(chooseTick(24 * 3600), 900);
  assert.equal(chooseTick(7 * 24 * 3600), 7200);
  assert.equal(chooseTick(400 * 24 * 3600), 360000);
});

test("the context carries quota, ticks, colours and a UTC clock", () => {
  const ctx = contextOf(trial());
  assert.deepEqual([ctx.gpus, ctx.tickSeconds, ctx.horizon], [16, 5, 29]);
  assert.equal(ctx.clock(0), "12:50:09");
  assert.equal(ctx.teams[3].color, PALETTE[3]);
  assert.equal(ctx.label["gpu-desk/v-2"], "v-2");
  const hours = contextOf(tiny());
  assert.deepEqual([hours.tickSeconds, hours.horizon, hours.clock(2)], [3600, 10, "02:00"]);
});

test("a tick hint that would make the time line too long is replaced", () => {
  const ctx = contextOf(tiny({ tickSeconds: 1 }));
  assert.ok(ctx.horizon <= MAX_TICKS);
  assert.equal(ctx.tickSeconds, 600);
  assert.equal(contextOf(tiny(), { tickSeconds: 1800 }).horizon, 20);
});

test("workloads with the same short name keep their full id as label", () => {
  const rec = tiny();
  rec.workloads[1].name = "b-1";
  assert.equal(contextOf(rec).label["ns/a-1"], "ns/a-1");
});

test("the tiny day is replayed tick by tick", () => {
  const rec = tiny();
  const ctx = contextOf(rec);
  const r = replay(rec, ctx);
  assert.deepEqual(r.runs.map((x) => [x.workload, x.from, x.to, x.evicted, x.slots.length]),
    [["b-1", 0, 2, true, 4], ["a-1", 2, 5, false, 2], ["b-1", 5, 9, false, 4]]);
  assert.deepEqual(r.totals, { waitHours: 3, lostGpuHours: 8, evictions: 1, idleGpuHoursWhilePending: 6, unfinished: [] });
  assert.deepEqual(r.snapshots[0].borrowed, [2, 3]);
  assert.deepEqual(r.snapshots[3].pending.map((p) => [p.id, p.waited]), [["b-1", 1]]);
  assert.deepEqual(r.snapshots[2].events.map((e) => e.type), ["evicted", "arrived", "admitted"]);
  assert.equal(r.snapshots[2].events[0].by, "a-1");
  assert.deepEqual({ ...r.snapshots[2].used }, { a: 2 });
  const b1 = r.workloads.find((w) => w.id === "b-1");
  assert.deepEqual([b1.status, b1.finishedAt, b1.hours, b1.waited], ["done", 9, 4, 3]);
});

test("the lab day replays the preemption that Kueue did", () => {
  const rec = trial();
  const ctx = contextOf(rec);
  const r = replay(rec, ctx);
  assert.equal(r.gpus, 16);
  assert.deepEqual(r.runs.filter((x) => x.workload === "v-2").map((x) => [x.from, x.to, x.evicted]), [[5, 9, true], [16, 29, false]]);
  assert.equal(r.totals.lostGpuHours, 32);
  assert.equal(r.totals.evictions, 1);
  for (const snap of r.snapshots) {
    assert.ok(snap.idle >= 0 && snap.idle <= 16);
    assert.equal(snap.slots.filter((s) => s !== null).length + snap.idle, 16);
  }
});

test("jobs still running or still waiting at capture reach the end of the window", () => {
  const rec = tiny();
  rec.workloads[0].transitions = rec.workloads[0].transitions.slice(0, 3);
  rec.workloads[1].transitions = rec.workloads[1].transitions.slice(0, 2);
  const r = replay(rec, contextOf(rec));
  assert.deepEqual(r.totals.unfinished, ["b-1", "a-1"]);
  assert.deepEqual(r.runs.at(-1), { workload: "a-1", team: "a", slots: [0, 1], from: 2, to: 10, evicted: false });
  assert.equal(r.workloads[0].waited, 8);
  assert.equal(r.workloads[0].hours, null);
  assert.equal(r.snapshots[9].events.length, 0);
});

test("a job that ends before it was ever admitted only waits", () => {
  const rec = tiny();
  rec.workloads[1].transitions = [{ at: "2026-01-01T02:00:00Z", type: "created" }, { at: "2026-01-01T04:00:00Z", type: "finished", reason: "Failed" }];
  rec.workloads[0].transitions = [rec.workloads[0].transitions[0], rec.workloads[0].transitions[1], { at: "2026-01-01T09:00:00Z", type: "finished" }];
  const r = replay(rec, contextOf(rec));
  const a1 = r.workloads.find((w) => w.id === "a-1");
  assert.deepEqual([a1.waited, a1.status, a1.finishedAt, a1.hours], [2, "done", 4, null]);
});

test("a very short run still takes one tick, and usage above the quota widens the drawing instead of failing", () => {
  const rec = tiny();
  rec.workloads[1].transitions = [
    { at: "2026-01-01T02:00:00Z", type: "created" }, { at: "2026-01-01T02:00:00Z", type: "admitted" }, { at: "2026-01-01T02:01:00Z", type: "finished" },
  ];
  rec.workloads[0].transitions = [rec.workloads[0].transitions[0], rec.workloads[0].transitions[1], { at: "2026-01-01T09:00:00Z", type: "finished" }];
  const ctx = contextOf(rec);
  const r = replay(rec, ctx);
  assert.deepEqual(r.runs.find((x) => x.workload === "a-1").slots, [4, 5]);
  assert.equal(r.gpus, 6);
  assert.match(gantt(r, 2, ctx), />GPU 6</);
});

test("the view draws a recording with its own teams, clock and units", () => {
  const rec = trial();
  const ctx = contextOf(rec);
  const r = replay(rec, ctx);
  const svg = gantt(r, 9, ctx);
  assert.ok(svg.includes('fill="url(#lost)"'));
  assert.match(gantt(r, 9, { ...ctx, horizon: 12 }), /v-2 lost 0\.04 GPU-h/);
  assert.match(svg, /12:50:09/);
  assert.ok(svg.includes(PALETTE[3]));
  const bars = usageBars(r.snapshots[6], undefined, ctx);
  assert.match(bars, /vision<\/span>.*8 \/ 4/s);
  assert.equal(bars.split('class="q"').length - 1, 16);
  assert.match(usageBars(r.snapshots[6], undefined, { ...ctx, teams: ctx.teams.map((t) => ({ ...t, borrowingLimit: null })) }), /repeat\(16,1fr\)/);
  const text = r.snapshots[9].events.map((e) => sentence(e, ctx)).join(" ").replace(/<[^>]+>/g, "");
  assert.match(text, /v-2is evicted so r-1 gets its quota: 0\.04 GPU-hours of work lost\./);
  const html = card("What happened", r, true, "recorded", 2.5, ctx);
  assert.match(html, /€0\.11/);
  assert.match(html, /Tickets waited<\/dt><dd>55 s</);
});

test("many GPUs get thinner rows and fewer labels", () => {
  const rec = tiny();
  rec.queues[0].nominal = 126;
  const ctx = contextOf(rec);
  const svg = gantt(replay(rec, ctx), 0, ctx);
  assert.equal(svg.split(">GPU ").length - 1, Math.ceil(128 / 3));
  const long = tiny({ window: { start: "2026-01-01T00:00:00Z", end: "2026-01-04T00:00:00Z" } });
  const lctx = contextOf(long);
  assert.equal(lctx.horizon, 72);
  assert.ok(gantt(replay(long, lctx), 0, lctx).split("<line").length - 1 < 12);
});

test("a job that flaps inside one tick does not drift later than it ran, and its evictions are counted", () => {
  const rec = tiny();
  const at = "2026-01-01T00:00:00Z";
  const flap = Array.from({ length: 6 }, () => [{ at, type: "admitted" }, { at, type: "evicted", reason: "PodsReadyTimeout" }]).flat();
  rec.workloads = [{ id: "ns/f", name: "f", queue: "a", priority: 0, gpus: 2, transitions: [{ at, type: "created" }, ...flap, { at, type: "admitted" }, { at: "2026-01-01T01:00:00Z", type: "finished" }] }];
  const r = replay(rec, contextOf(rec));
  assert.deepEqual(r.runs.map((x) => [x.from, x.to]), [[0, 1]]);
  assert.deepEqual([r.workloads[0].finishedAt, r.workloads[0].evictions, r.workloads[0].lostGpuHours], [1, 6, 0]);
});

test("idle GPUs are counted against the quota even when usage went above it", () => {
  const rec = tiny();
  rec.workloads[0].gpus = 10;
  const ctx = contextOf(rec);
  const r = replay(rec, ctx);
  assert.equal(r.gpus, 10);
  assert.equal(r.snapshots[0].idle, 0);
  assert.ok(r.snapshots.every((s) => s.idle <= ctx.gpus));
});

test("a job that was already there when the window opened does not arrive again, and odd queue names do not break the counts", () => {
  const rec = tiny({ window: { start: "2026-01-01T01:00:00Z", end: "2026-01-01T10:00:00Z" } });
  rec.queues[0].id = "constructor";
  rec.workloads[1].queue = "constructor";
  const ctx = contextOf(rec);
  const r = replay(rec, ctx);
  assert.deepEqual(r.snapshots[0].events.map((e) => e.type), ["admitted"]);
  assert.equal(r.snapshots[2].used.constructor, 2);
  assert.match(usageBars(r.snapshots[2], undefined, ctx), /2 \/ 2/);
});
