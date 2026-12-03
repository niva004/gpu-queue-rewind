/**
 * Replay: a recording in, the same timeline shape as `simulate` out, so one view draws both.
 * Time is cut into ticks. A transition belongs to the nearest tick; a run is at least one tick long.
 */
import { LIMITS } from "./recording.js";

export const PALETTE = Object.freeze(["#2a62c9", "#0b7f75", "#7347b8", "#b0336b", "#a85d00", "#3f6b1e", "#5b6472", "#0f6aa3"]);
export const NICE_TICKS = Object.freeze([1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200, 14400, 21600, 43200, 86400]);
export const MAX_TICKS = 96;

/** Smallest round tick that keeps the window inside `maxTicks` columns. */
export function chooseTick(windowSeconds, maxTicks = MAX_TICKS) {
  return NICE_TICKS.find((s) => windowSeconds / s <= maxTicks) ?? Math.ceil(windowSeconds / maxTicks);
}

const two = (n) => String(n).padStart(2, "0");

/** Everything the view needs to know about the cluster behind a recording. */
export function contextOf(recording, options = {}) {
  const start = Date.parse(recording.window.start);
  const seconds = (Date.parse(recording.window.end) - start) / 1000;
  const wanted = options.tickSeconds ?? recording.tickSeconds;
  const tickSeconds = wanted && seconds / wanted <= MAX_TICKS * 3 ? wanted : chooseTick(seconds);
  const horizon = Math.max(1, Math.ceil(seconds / tickSeconds));
  const names = recording.workloads.map((w) => w.name ?? w.id);
  const unique = new Set(names).size === names.length;
  const withSeconds = tickSeconds < 60;
  return Object.freeze({
    mode: "recording",
    gpus: recording.queues.reduce((n, q) => n + q.nominal, 0),
    horizon, tickSeconds, start,
    teams: recording.queues.map((q, i) => ({ id: q.id, name: q.name ?? q.id, nominal: q.nominal, borrowingLimit: q.borrowingLimit, reclaim: q.reclaim, color: PALETTE[i % PALETTE.length] })),
    label: Object.fromEntries(recording.workloads.map((w) => [w.id, unique ? (w.name ?? w.id) : w.id])),
    clock: (t) => {
      const d = new Date(start + t * tickSeconds * 1000);
      return `${two(d.getUTCHours())}:${two(d.getUTCMinutes())}${withSeconds ? `:${two(d.getUTCSeconds())}` : ""}`;
    },
  });
}

/** Pending stretches and runs of one workload, in ticks. */
function segments(w, ctx) {
  const tick = (at) => Math.min(ctx.horizon, Math.max(0, Math.round((Date.parse(at) - ctx.start) / (ctx.tickSeconds * 1000))));
  const pending = [];
  const runs = [];
  let cursor = 0;
  let from = null;
  let state = "none";
  let finishedAt = null;
  let arrival = 0;
  let flaps = 0;
  const before = Date.parse(w.transitions[0].at) < ctx.start - ctx.tickSeconds * 500;
  for (const tr of w.transitions) {
    const t = Math.max(cursor, tick(tr.at));
    if (tr.type === "created") { from = t; arrival = t; state = "pending"; }
    else if (tr.type === "admitted") { if (t > from) pending.push({ from, to: t }); from = t; state = "running"; }
    else if (state === "running") {
      // A finished run is drawn at least one tick wide. An eviction inside one tick takes no time, so a job
      // that flaps does not drift later than it really ran; the eviction is still counted.
      const to = Math.min(ctx.horizon, tr.type === "evicted" ? t : Math.max(t, from + 1));
      if (to > from) runs.push({ from, to, evicted: tr.type === "evicted", reason: tr.reason, by: tr.by });
      else if (tr.type === "evicted") flaps += 1;
      state = tr.type === "evicted" ? "pending" : "done";
      if (state === "done") finishedAt = to;
      from = to;
    } else { if (t > from) pending.push({ from, to: t }); state = "done"; finishedAt = t; from = t; }
    cursor = from;
  }
  if (state === "running" && from < ctx.horizon) runs.push({ from, to: ctx.horizon, evicted: false, open: true });
  if (state === "pending" && from < ctx.horizon) pending.push({ from, to: ctx.horizon });
  return { pending, runs, state, finishedAt, arrival, flaps, before };
}

/** Slots that sit above a team's nominal quota, counted in admission order. */
function borrowed(active, nominal) {
  const out = [];
  const perTeam = Object.create(null);
  for (const r of [...active].sort((a, b) => a.from - b.from || a.workload.localeCompare(b.workload))) {
    for (const s of r.slots) {
      perTeam[r.team] = (perTeam[r.team] ?? 0) + 1;
      if (perTeam[r.team] > nominal[r.team]) out.push(s);
    }
  }
  return out;
}

/**
 * @returns {{snapshots: object[], runs: object[], workloads: object[], totals: object, gpus: number}}
 * `gpus` can be larger than the quota when rounding to ticks makes two runs touch.
 */
export function replay(recording, ctx) {
  const nominal = Object.fromEntries(ctx.teams.map((t) => [t.id, t.nominal]));
  const lives = recording.workloads.map((w) => ({ w, id: ctx.label[w.id], ...segments(w, ctx) }));
  const usageAt = (t) => lives.reduce((n, l) => n + (l.runs.some((r) => r.from <= t && t < r.to) ? l.w.gpus : 0), 0);
  let gpus = ctx.gpus;
  for (let t = 0; t < ctx.horizon; t++) gpus = Math.min(LIMITS.gpus * 2, Math.max(gpus, usageAt(t)));

  const slots = new Array(gpus).fill(null);
  const runs = [];
  const snapshots = [];
  let idleWhilePending = 0;
  for (let t = 0; t < ctx.horizon; t++) {
    const events = [];
    for (const l of lives) {
      for (const r of l.runs.filter((x) => x.to === t)) {
        for (let s = 0; s < gpus; s++) if (slots[s] === l.id) slots[s] = null;
        if (r.evicted) events.push({ type: "evicted", workload: l.id, team: l.w.queue, gpus: l.w.gpus, lostGpuHours: l.w.gpus * (r.to - r.from), by: ctx.label[r.by], reason: r.reason });
        else if (!r.open) events.push({ type: "finished", workload: l.id, team: l.w.queue, gpus: l.w.gpus });
      }
    }
    for (const l of lives) if (l.arrival === t && !l.before) events.push({ type: "arrived", workload: l.id, team: l.w.queue, gpus: l.w.gpus });
    const active = () => runs.filter((r) => r.from <= t && t < r.to);
    for (const l of lives) {
      for (const r of l.runs.filter((x) => x.from === t)) {
        const mine = [];
        for (let s = 0; s < gpus && mine.length < l.w.gpus; s++) if (slots[s] === null) { slots[s] = l.id; mine.push(s); }
        const before = active().filter((x) => x.team === l.w.queue).reduce((n, x) => n + x.slots.length, 0);
        runs.push({ workload: l.id, team: l.w.queue, slots: mine, from: r.from, to: r.to, evicted: r.evicted });
        events.push({ type: "admitted", workload: l.id, team: l.w.queue, gpus: l.w.gpus, how: before + l.w.gpus > nominal[l.w.queue] ? "borrowing" : "own quota" });
      }
    }
    const pending = lives.filter((l) => l.pending.some((p) => p.from <= t && t < p.to)).map((l) => ({
      id: l.id, team: l.w.queue, gpus: l.w.gpus, why: "",
      waited: l.pending.reduce((n, p) => n + Math.max(0, Math.min(t, p.to) - p.from), 0),
    }));
    const used = Object.create(null);
    for (const r of active()) used[r.team] = (used[r.team] ?? 0) + r.slots.length;
    // Idle is counted against the quota, not against rows added because usage went above it.
    const idle = Math.max(0, ctx.gpus - slots.filter((s) => s !== null).length);
    if (pending.length > 0) idleWhilePending += idle;
    snapshots.push({ t, slots: [...slots], borrowed: borrowed(active(), nominal), idle, events, pending, used });
  }

  const summary = lives.map((l) => ({
    id: l.id, team: l.w.queue, gpus: l.w.gpus, arrival: l.arrival,
    status: l.state === "done" ? "done" : l.state,
    waited: l.pending.reduce((n, p) => n + (p.to - p.from), 0),
    finishedAt: l.finishedAt,
    evictions: l.runs.filter((r) => r.evicted).length + l.flaps,
    lostGpuHours: l.runs.filter((r) => r.evicted).reduce((n, r) => n + l.w.gpus * (r.to - r.from), 0),
    cancelled: l.state === "done" && l.runs.length === 0,
    hours: l.state === "done" && l.runs.length > 0 ? l.runs[l.runs.length - 1].to - l.runs[l.runs.length - 1].from : null,
  }));
  return {
    snapshots, runs, workloads: summary, gpus,
    totals: {
      waitHours: summary.reduce((n, w) => n + w.waited, 0),
      lostGpuHours: summary.reduce((n, w) => n + w.lostGpuHours, 0),
      evictions: summary.reduce((n, w) => n + w.evictions, 0),
      idleGpuHoursWhilePending: idleWhilePending,
      unfinished: summary.filter((w) => w.status !== "done").map((w) => w.id),
    },
  };
}
