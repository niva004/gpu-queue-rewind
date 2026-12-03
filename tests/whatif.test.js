import { test } from "node:test";
import assert from "node:assert/strict";
import { simulate } from "../src/sim.js";
import { contextOf, replay } from "../src/replay.js";
import { whatIf, toScenario, fidelity, compare, TRUST_THRESHOLD } from "../src/whatif.js";
import { report, reportText } from "../src/report.js";
import { learnPage, recordingPage } from "../src/modes.js";
import { banner } from "../src/view.js";
import { SCENARIOS } from "../src/scenario.js";
import { tiny, trial } from "./helpers.js";

test("under the recorded rules the model reproduces the lab day that Kueue ran", () => {
  const rec = trial();
  const ctx = contextOf(rec);
  const a = whatIf(rec, ctx);
  assert.equal(a.fidelity.score, 1);
  assert.equal(a.trusted, true);
  assert.deepEqual(a.unsupported, []);
  assert.deepEqual(a.baseline.totals, a.recorded.totals);
  const v2 = a.fidelity.tickets.find((k) => k.id === "v-2");
  assert.deepEqual(v2, { id: "v-2", agree: 1, start: { recorded: 5, model: 5 }, finish: { recorded: 29, model: 29 }, evictions: { recorded: 1, model: 1 } });
  assert.equal(a.whatIf, a.baseline);
});

test("what if owners had waited: no eviction, the owner waits instead", () => {
  const rec = trial();
  const ctx = contextOf(rec);
  const a = whatIf(rec, ctx, { reclaim: "off", borrow: "recorded" });
  assert.equal(a.whatIf.totals.evictions, 0);
  assert.equal(a.whatIf.totals.lostGpuHours, 0);
  assert.ok(a.whatIf.workloads.find((w) => w.id === "r-1").waited > 0);
  assert.equal(a.fidelity.score, 1, "fidelity is always measured under the recorded rules");
  const c = compare(a.recorded, a.whatIf, ctx, 2.5);
  assert.equal(c.recorded.lostCost.toFixed(3), "0.111");
  assert.equal(c.whatIf.lostCost, 0);
});

test("what if nobody could borrow: the eight-GPU job never starts", () => {
  const rec = trial();
  const a = whatIf(rec, contextOf(rec), { reclaim: "recorded", borrow: "none" });
  assert.deepEqual(a.whatIf.totals.unfinished, ["v-2"]);
  const free = whatIf(rec, contextOf(rec), { reclaim: "recorded", borrow: "unlimited" });
  assert.deepEqual(free.whatIf.totals.unfinished, []);
});

test("rules that are not on the list are refused", () => {
  const rec = tiny();
  const ctx = contextOf(rec);
  const recorded = replay(rec, ctx);
  assert.throws(() => toScenario(rec, ctx, recorded, { reclaim: "maybe", borrow: "recorded" }), /reclaim must be one of/);
  assert.throws(() => toScenario(rec, ctx, recorded, { reclaim: "on", borrow: "lots" }), /borrow must be one of/);
});

test("a job that never finished in the window never finishes in the model either", () => {
  const rec = tiny();
  rec.workloads[1].transitions = rec.workloads[1].transitions.slice(0, 2);
  const ctx = contextOf(rec);
  const a = whatIf(rec, ctx);
  assert.equal(toScenario(rec, ctx, a.recorded).workloads.find((w) => w.id === "a-1").hours, 11);
  assert.ok(a.baseline.totals.unfinished.includes("a-1"));
});

test("fidelity drops when the cluster did something the model would not do", () => {
  const rec = tiny();
  rec.queues[1].reclaim = "never";
  rec.queues[0].reclaim = "never";
  const a = whatIf(rec, contextOf(rec));
  assert.ok(a.fidelity.score < TRUST_THRESHOLD, `score ${a.fidelity.score}`);
  assert.equal(a.trusted, false);
  assert.equal(a.fidelity.tickets.find((k) => k.id === "b-1").evictions.model, 0);
  const empty = fidelity({ workloads: [], runs: [], snapshots: [] }, { workloads: [], runs: [], snapshots: [] }, 4);
  assert.equal(empty.score, 1);
});

test("LowerPriority reclaim evicts only jobs below the claimant", () => {
  const base = { gpus: 4, horizon: 6, teams: [{ id: "a", nominal: 2, borrowingLimit: 2, reclaim: "lower" }, { id: "b", nominal: 2, borrowingLimit: 2, reclaim: "lower" }] };
  const jobs = (priority) => [{ id: "b-1", team: "b", gpus: 4, hours: 4, arrival: 0, priority }, { id: "a-1", team: "a", gpus: 2, hours: 2, arrival: 1, priority: 5 }];
  assert.equal(simulate({ ...base, workloads: jobs(1) }).totals.evictions, 1);
  assert.equal(simulate({ ...base, workloads: jobs(5) }).totals.evictions, 0);
  const unlimited = simulate({ gpus: 8, horizon: 4, teams: [{ id: "a", nominal: 1, borrowingLimit: null }, { id: "b", nominal: 7 }], workloads: [{ id: "x", team: "a", gpus: 8, hours: 1, arrival: 0 }] });
  assert.equal(unlimited.workloads[0].waited, 0);
});

test("a job whose last tick is the last tick of the window counts as done", () => {
  const r = simulate({ gpus: 2, horizon: 3, teams: [{ id: "a", nominal: 2 }], workloads: [{ id: "x", team: "a", gpus: 2, hours: 3, arrival: 0 }] });
  assert.deepEqual([r.workloads[0].status, r.workloads[0].finishedAt, r.totals.unfinished.length], ["done", 3, 0]);
});

test("unsupported features and partial histories take the trust away even at full agreement", () => {
  const rec = trial();
  rec.unsupported = ["lendingLimit"];
  rec.workloads[0].partial = true;
  const a = whatIf(rec, contextOf(rec));
  assert.equal(a.fidelity.score, 1);
  assert.equal(a.trusted, false);
  assert.deepEqual(a.unsupported, ["lendingLimit", "workloads with an incomplete history"]);
});

test("the report puts recorded and what-if side by side in real units", () => {
  const r = report(trial(), { rules: { reclaim: "off", borrow: "recorded" }, rate: 10 });
  assert.equal(r.totals.recorded.evictions, 1);
  assert.equal(r.totals.whatIf.evictions, 0);
  assert.equal(r.totals.recorded.lostCost.toFixed(2), "0.44");
  const text = reportText(r);
  assert.match(text, /trial: 5 tickets, 16 GPUs of quota, 4 queue\(s\)/);
  assert.match(text, /reproduces 100% of the recording/);
  assert.match(text, /Evictions\s+1\s+0/);
  assert.match(text, /Waited, what-if: .*r-1/);
  assert.doesNotMatch(text, /rough/);
  const rough = reportText(report({ ...trial(), unsupported: ["lendingLimit"], notes: ["n1"] }));
  assert.match(rough, /Treat the what-if column as rough/);
  assert.match(rough, /Not modelled: lendingLimit\./);
  assert.match(rough, /Note: n1/);
  assert.match(reportText(report(tiny())), /Waited, recorded: b-1 3 h/);
  assert.throws(() => report(tiny(), { rate: -1 }), /rate must be/);
});

test("lesson page: two model cards, the rules of the scenario, the add-ticket form", () => {
  const p = learnPage({ scenario: 0, ...SCENARIOS[0].policy, extra: [{ id: "X-1", team: "robotics", gpus: 4, hours: 2, arrival: 3 }] });
  assert.deepEqual(p.cards.map((c) => c.key), ["on", "off"]);
  assert.equal(p.active, "on");
  assert.equal(p.canAdd, true);
  assert.equal(p.banner, null);
  assert.equal(p.rules.borrow.value, "4");
  assert.equal(p.cards[0].result.workloads.length, 6);
  assert.equal(learnPage({ scenario: 2, ...SCENARIOS[2].policy, extra: [] }).active, "off");
});

test("recording page: what happened next to the model, with the trust statement", () => {
  const rec = trial();
  const p = recordingPage(rec, { view: "recorded", rules: { reclaim: "recorded", borrow: "recorded" } });
  assert.deepEqual(p.cards.map((c) => [c.key, c.title]), [["recorded", "What happened"], ["whatif", "The model, recorded rules"]]);
  assert.equal(p.canAdd, false);
  assert.equal(p.banner.level, "ok");
  assert.match(p.banner.headline, /reproduces 100%/);
  assert.match(p.lede, /trial: 5 tickets on 16 GPUs of quota in 4 queue\(s\), 2 min 25 s from 12:50:09 UTC on 2026-11-30\. One step of the time line is 5 s\./);
  const q = recordingPage(rec, { view: "whatif", rules: { reclaim: "off", borrow: "none" } });
  assert.equal(q.cards[1].title, "What if: owners wait for borrowers, no borrowing");
  assert.equal(q.active, "whatif");
  assert.equal(recordingPage(rec, { view: "whatif", rules: { reclaim: "off", borrow: "none" } }).cards[1].result, q.cards[1].result, "same rules, same computed answer");
  const html = banner(p.banner, p.ctx);
  assert.match(html, /class="fidelity ok"/);
  assert.equal(html.split("<tr>").length - 1, 6);
  assert.equal(banner(null, p.ctx), "");
});

test("recording page warns when the model disagrees or a feature is not covered", () => {
  const off = tiny();
  off.queues[0].reclaim = "never";
  const p = recordingPage(off, { view: "recorded", rules: { reclaim: "recorded", borrow: "recorded" } });
  assert.equal(p.banner.level, "warn");
  assert.match(p.banner.text, /ticket\(s\) behave differently/);
  const flagged = recordingPage({ ...trial(), unsupported: ["<b>lendingLimit</b>"], notes: ["a note"] }, { view: "recorded", rules: { reclaim: "recorded", borrow: "recorded" } });
  assert.match(flagged.banner.text, /features the model does not cover/);
  const html = banner(flagged.banner, flagged.ctx);
  assert.match(html, /Not modelled: &lt;b&gt;lendingLimit&lt;\/b&gt;\./);
  assert.match(html, /a note/);
});

test("a high tick-by-tick score is not trusted when the model invents an eviction", () => {
  const z = (h, m = 0) => `2026-01-01T${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:00Z`;
  const job = (id, queue, gpus, created, admitted, finished) => ({ id, name: id, queue, priority: 0, gpus, transitions: [{ at: created, type: "created" }, { at: admitted, type: "admitted" }, { at: finished, type: "finished" }] });
  const rec = tiny({
    window: { start: z(0), end: z(16) }, tickSeconds: 600,
    queues: [{ id: "a", nominal: 4, borrowingLimit: 4, reclaim: "any" }, { id: "b", nominal: 4, borrowingLimit: 4, reclaim: "any" }, { id: "c", nominal: 2, borrowingLimit: 0, reclaim: "any" }],
    workloads: [job("B1", "b", 4, z(0), z(0), z(15)), job("B2", "b", 4, z(0), z(0), z(15)), job("A1", "a", 4, z(13, 20), z(15), z(15, 50)), job("F1", "c", 1, z(0), z(0), z(16)), job("F2", "c", 1, z(0), z(0), z(16))],
  });
  const a = whatIf(rec, contextOf(rec));
  assert.ok(a.fidelity.score >= TRUST_THRESHOLD, `score ${a.fidelity.score}`);
  assert.equal(a.trusted, false);
  assert.match(a.mismatch.join(" "), /evictions: 0 recorded, 1 in the model/);
  const p = recordingPage(rec, { view: "recorded", rules: { reclaim: "recorded", borrow: "recorded" } });
  assert.equal(p.banner.level, "warn");
  assert.match(p.banner.text, /totals differ/);
  assert.match(reportText(report(rec)), /Model against recording, recorded rules: evictions/);
});

test("tickets withdrawn before they ran and tickets created as the window closes stay out of the model", () => {
  const rec = tiny();
  rec.workloads.push({ id: "ns/c-1", name: "c-1", queue: "a", priority: 0, gpus: 2, transitions: [{ at: "2026-01-01T06:00:00Z", type: "created" }, { at: "2026-01-01T07:00:00Z", type: "finished", reason: "Failed" }] });
  rec.workloads.push({ id: "ns/late", name: "late", queue: "a", priority: 0, gpus: 1, transitions: [{ at: "2026-01-01T10:00:00Z", type: "created" }] });
  const a = whatIf(rec, contextOf(rec));
  assert.deepEqual(a.baseline.workloads.map((w) => w.id), ["b-1", "a-1"]);
  assert.equal(a.fidelity.score, 1);
  assert.equal(a.trusted, true);
});

test("two thousand waiting tickets are simulated quickly", () => {
  const rec = tiny({ window: { start: "2026-01-01T00:00:00Z", end: "2026-01-02T00:00:00Z" }, tickSeconds: 900 });
  rec.workloads = Array.from({ length: 2000 }, (_, i) => ({ id: `ns/w${i}`, name: `w${i}`, queue: "a", priority: 0, gpus: 4, transitions: [{ at: "2026-01-01T00:00:00Z", type: "created" }] }));
  const started = Date.now();
  whatIf(rec, contextOf(rec));
  assert.ok(Date.now() - started < 5000, `took ${Date.now() - started} ms`);
});
