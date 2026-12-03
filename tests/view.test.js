import { test } from "node:test";
import assert from "node:assert/strict";
import { simulate } from "../src/sim.js";
import { CLUSTER, TEAMS, SCENARIOS } from "../src/scenario.js";
import { bands, waits, gantt, sentence, usageBars, verdict, card, clock, esc, ticketProblem, MAX_EXTRA, span, gpuHours, money, color } from "../src/view.js";

const run = (id, policy) => {
  const s = SCENARIOS.find((x) => x.id === id);
  return simulate({ gpus: CLUSTER.gpus, teams: TEAMS, workloads: s.workloads, policy: policy ?? s.policy, horizon: CLUSTER.horizon });
};
const count = (text, part) => text.split(part).length - 1;

test("clock starts on Monday 08:00 and rolls over midnight", () => {
  assert.equal(clock(0), "Mon 08:00");
  assert.equal(clock(9), "Mon 17:00");
  assert.equal(clock(16), "Tue 00:00");
  assert.equal(clock(35), "Tue 19:00");
});

test("esc neutralises markup", () => {
  assert.equal(esc(`<img src=x onerror="a('b')">&`), "&lt;img src=x onerror=&quot;a(&#39;b&#39;)&quot;&gt;&amp;");
});

test("bands joins neighbouring slots and keeps gaps apart", () => {
  assert.deepEqual(bands([9, 8, 10, 14, 15]), [{ from: 8, to: 10 }, { from: 14, to: 15 }]);
  assert.deepEqual(bands([]), []);
});

test("waits lists one continuous segment per waiting spell", () => {
  const rows = new Map(waits(run("reclaim")));
  assert.deepEqual(rows.get("V-2").map((s) => [s.from, s.to]), [[1, 3], [9, 15]]);
  assert.equal(rows.has("R-1"), false);
  const off = new Map(waits(run("reclaim", { reclaim: false, borrowingLimit: 4 })));
  assert.deepEqual(off.get("R-1").map((s) => [s.from, s.to]), [[9, 15]]);
});

test("gantt draws every GPU row, marks lost work only when there is some, and is well formed", () => {
  const on = gantt(run("reclaim"), 9);
  assert.equal(count(on, ">GPU "), CLUSTER.gpus);
  assert.match(on, /V-2 lost 48 GPU-h/);
  assert.ok(on.startsWith("<svg") && on.endsWith("</svg>"));
  assert.equal(count(on, "<rect"), count(on, "/>") - count(on, "<line") - count(on, "<circle"));
  const off = gantt(run("reclaim", { reclaim: false, borrowingLimit: 4 }), 9);
  assert.doesNotMatch(off, /lost \d+ GPU-h/);
  assert.equal(count(off, 'fill="url(#lost)"'), 0);
});

test("gantt shows 'Nobody waits' when the queue stays empty", () => {
  assert.match(gantt(run("idle", { reclaim: true, borrowingLimit: 4 }), 0), /Nobody waits\./);
});

test("gantt playhead stays inside the drawing for the first and the last hour", () => {
  for (const t of [0, CLUSTER.horizon - 1]) {
    const x = Number(/<circle cx="([\d.]+)"/.exec(gantt(run("reclaim"), t))[1]);
    assert.ok(x > 58 && x <= 1000, `playhead at ${x}`);
  }
});

test("sentences say what happened in plain words", () => {
  const events = run("reclaim").snapshots[9].events;
  const text = events.map((e) => sentence(e)).join(" ").replace(/<[^>]+>/g, "");
  assert.match(text, /R-1Robotics asks for 4 GPUs for 6 h\./);
  assert.match(text, /V-2is evicted so R-1 gets its quota: 48 GPU-hours of work lost\./);
  assert.match(text, /R-1starts on 4 GPUs \(own quota, reclaimed\)\./);
  assert.match(sentence({ type: "finished", workload: "V-1", team: "vision", gpus: 1 }), /frees 1 GPU\./);
});

test("usage bars show used over nominal for every team", () => {
  const html = usageBars(run("reclaim").snapshots[4], 4);
  assert.equal(count(html, 'class="bar"'), TEAMS.length);
  assert.match(html, /Vision<\/span>.*8 \/ 4/s);
  assert.match(html, /Robotics<\/span>.*0 \/ 4/s);
});

test("verdict names the three endings", () => {
  assert.match(verdict(run("reclaim")), /V-2 is thrown off its GPUs/);
  assert.match(verdict(run("reclaim", { reclaim: false, borrowingLimit: 4 })), /Somebody waits instead/);
  assert.match(verdict(run("idle")), /V-2 never finishes/);
  assert.match(verdict(run("idle", { reclaim: true, borrowingLimit: 4 })), /Nobody waits and nothing is lost/);
});

test("card turns lost GPU-hours into money with the given rate", () => {
  const html = card("Take it back now", run("reclaim"), true, "on", 2.5);
  assert.match(html, /data-key="on"/);
  assert.match(html, /Tickets waited<\/dt><dd>8 h</);
  assert.match(html, /€120/);
  assert.match(html, /aria-pressed="true"/);
  assert.match(html, /V-2 8 h/);
  assert.match(card("x", run("reclaim"), false, "on", 0), /€0/);
  assert.match(card("x", run("idle"), false, "on", 2.5), /Tickets not finished<\/dt><dd>1</);
});

test("card escapes its title", () => {
  assert.doesNotMatch(card("<b>x</b>", run("reclaim"), false, "on", 1), /<b>x<\/b>/);
});

test("ticket form: good input passes, each bad field gets its own message", () => {
  const ok = { team: "vision", gpus: 4, hours: 6, arrival: 12 };
  assert.equal(ticketProblem(ok, 0), "");
  assert.match(ticketProblem({ ...ok, team: "nobody" }, 0), /Pick a team/);
  for (const gpus of [0, 17, 1.5, NaN]) assert.match(ticketProblem({ ...ok, gpus }, 0), /^GPUs/);
  for (const hours of [0, 37, NaN]) assert.match(ticketProblem({ ...ok, hours }, 0), /^Hours/);
  for (const arrival of [-1, 36, 2.5]) assert.match(ticketProblem({ ...ok, arrival }, 0), /^Arrival/);
  assert.match(ticketProblem(ok, MAX_EXTRA), /At most/);
});

test("a ticket that passes the form never breaks the model", () => {
  const extreme = [
    { id: "X-1", team: "robotics", gpus: 16, hours: 36, arrival: 0 },
    { id: "X-2", team: "vision", gpus: 1, hours: 1, arrival: 35 },
  ];
  for (const s of SCENARIOS) for (const limit of [0, 4, 8]) for (const reclaim of [true, false]) {
    const r = simulate({ gpus: CLUSTER.gpus, teams: TEAMS, workloads: [...s.workloads, ...extreme], policy: { reclaim, borrowingLimit: limit }, horizon: CLUSTER.horizon });
    assert.ok(gantt(r, 20).length > 0);
    for (const snap of r.snapshots) assert.ok(snap.idle >= 0 && snap.idle <= CLUSTER.gpus);
  }
});

test("time and GPU-hours are printed in real units for any tick length", () => {
  const ctx = (tickSeconds) => ({ tickSeconds });
  assert.equal(span(6), "6 h");
  assert.equal(span(5, ctx(30)), "2 min 30 s");
  assert.equal(span(4, ctx(30)), "2 min");
  assert.equal(span(1, ctx(5)), "5 s");
  assert.equal(span(3, ctx(1800)), "1 h 30 min");
  assert.equal(gpuHours(48), "48");
  assert.equal(gpuHours(64, ctx(30)), "0.53");
  assert.equal(gpuHours(1500, ctx(60)), "25");
  assert.equal(gpuHours(1501, ctx(60)), "25.0");
  assert.equal(money(120), "120");
  assert.equal(money(1.333), "1.33");
});

test("a team the context does not know gets a neutral colour, never its own name", () => {
  assert.equal(color("vision"), "#2a62c9");
  assert.equal(color("red;background:url(x)"), "#5b6472");
});

test("an eviction without a known claimant shows the recorded reason", () => {
  const text = sentence({ type: "evicted", workload: "a", team: "vision", gpus: 2, lostGpuHours: 4, reason: "PodsReadyTimeout" });
  assert.match(text, /is evicted \(PodsReadyTimeout\): 4 GPU-hours/);
  assert.match(sentence({ type: "arrived", workload: "a", team: "vision", gpus: 1 }), /asks for 1 GPU\./);
});
