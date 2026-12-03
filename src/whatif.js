/**
 * What-if: run the model on the tickets of a recording, with the recorded rules or with changed ones.
 * Fidelity says how much of the recorded day the model reproduces under the recorded rules. It is computed
 * before any rule is changed and shown next to every estimate.
 */
import { simulate } from "./sim.js";
import { replay } from "./replay.js";

export const RECLAIM_CHOICES = Object.freeze(["recorded", "on", "off"]);
export const BORROW_CHOICES = Object.freeze(["recorded", "none", "unlimited"]);
export const RECORDED_RULES = Object.freeze({ reclaim: "recorded", borrow: "recorded" });
export const TRUST_THRESHOLD = 0.9;

/** Model input from a recording. A ticket that never finished in the window is given the whole window. */
export function toScenario(recording, ctx, recorded, rules = RECORDED_RULES) {
  if (!RECLAIM_CHOICES.includes(rules.reclaim)) throw new Error(`what-if: reclaim must be one of ${RECLAIM_CHOICES.join(", ")}`);
  if (!BORROW_CHOICES.includes(rules.borrow)) throw new Error(`what-if: borrow must be one of ${BORROW_CHOICES.join(", ")}`);
  const teams = ctx.teams.map((t) => ({
    id: t.id, nominal: t.nominal,
    borrowingLimit: rules.borrow === "recorded" ? t.borrowingLimit : rules.borrow === "none" ? 0 : null,
    reclaim: rules.reclaim === "recorded" ? t.reclaim : rules.reclaim === "on" ? "any" : "never",
  }));
  const priority = Object.fromEntries(recording.workloads.map((w) => [ctx.label[w.id], w.priority ?? 0]));
  // Left out of the model: tickets withdrawn before they ever ran, and tickets created as the window closes.
  const workloads = recorded.workloads.filter((w) => !w.cancelled && w.arrival < ctx.horizon).map((w) => ({
    id: w.id, team: w.team, gpus: w.gpus, arrival: w.arrival, priority: priority[w.id],
    hours: w.hours ?? ctx.horizon + 1,
  }));
  return { gpus: ctx.gpus, teams, workloads, horizon: ctx.horizon, policy: { reclaim: false, borrowingLimit: 0 } };
}

/** Per workload, what it does in every tick: R running, P pending, nothing otherwise. */
function states(result, horizon) {
  const out = new Map(result.workloads.map((w) => [w.id, new Array(horizon).fill("")]));
  for (const r of result.runs) if (out.has(r.workload)) for (let t = r.from; t < r.to && t < horizon; t++) out.get(r.workload)[t] = "R";
  for (const snap of result.snapshots) for (const p of snap.pending) if (out.has(p.id) && !out.get(p.id)[snap.t]) out.get(p.id)[snap.t] = "P";
  return out;
}

/**
 * Share of ticket-ticks on which model and recording agree (running against running, waiting against
 * waiting), plus a line per ticket.
 */
export function fidelity(recorded, modelled, horizon) {
  const known = new Set(modelled.workloads.map((w) => w.id));
  recorded = { ...recorded, workloads: recorded.workloads.filter((w) => known.has(w.id)) };
  const a = states(recorded, horizon), b = states(modelled, horizon);
  const model = new Map(modelled.workloads.map((w) => [w.id, w]));
  const firstRun = (result, id) => result.runs.find((r) => r.workload === id)?.from ?? null;
  let same = 0, all = 0;
  const tickets = recorded.workloads.map((w) => {
    const x = a.get(w.id), y = b.get(w.id) ?? [];
    let mine = 0, total = 0;
    for (let t = 0; t < horizon; t++) {
      if (!x[t] && !y[t]) continue;
      total += 1;
      if (x[t] === y[t]) mine += 1;
    }
    same += mine; all += total;
    const m = model.get(w.id);
    return {
      id: w.id, agree: total === 0 ? 1 : mine / total,
      start: { recorded: firstRun(recorded, w.id), model: firstRun(modelled, w.id) },
      finish: { recorded: w.finishedAt, model: m?.finishedAt ?? null },
      evictions: { recorded: w.evictions, model: m?.evictions ?? 0 },
    };
  });
  return { score: all === 0 ? 1 : same / all, same, all, tickets };
}

/** Totals of two timelines side by side, in real units. */
export function compare(recorded, modelled, ctx, rate) {
  const hours = (ticks) => (ticks * ctx.tickSeconds) / 3600;
  const row = (r) => ({
    waitHours: hours(r.totals.waitHours),
    lostGpuHours: hours(r.totals.lostGpuHours),
    lostCost: hours(r.totals.lostGpuHours) * rate,
    idleGpuHoursWhilePending: hours(r.totals.idleGpuHoursWhilePending),
    evictions: r.totals.evictions,
    unfinished: r.totals.unfinished.length,
  });
  return { recorded: row(recorded), whatIf: row(modelled) };
}

/**
 * The whole answer for one recording and one set of rules.
 * @returns {{recorded: object, baseline: object, whatIf: object, fidelity: object, trusted: boolean, unsupported: string[]}}
 */
export function whatIf(recording, ctx, rules = RECORDED_RULES) {
  const recorded = replay(recording, ctx);
  const baseline = simulate(toScenario(recording, ctx, recorded, RECORDED_RULES));
  const changed = rules.reclaim !== "recorded" || rules.borrow !== "recorded";
  const result = changed ? simulate(toScenario(recording, ctx, recorded, rules)) : baseline;
  const score = fidelity(recorded, baseline, ctx.horizon);
  const unsupported = [...(recording.unsupported ?? [])];
  if (recorded.gpus > ctx.gpus) unsupported.push("more GPUs in use than the quota of the cohort (rounding to ticks, or quota changed during the day)");
  if (recording.workloads.some((w) => w.partial)) unsupported.push("workloads with an incomplete history");
  // Agreement tick by tick can stay high while one total is far off, so the totals are compared as well.
  const mismatch = [];
  const modelled = new Set(baseline.workloads.map((w) => w.id));
  const seen = recorded.workloads.filter((w) => modelled.has(w.id));
  const sum = (list, key) => list.reduce((n, w) => n + w[key], 0);
  if (sum(seen, "evictions") !== baseline.totals.evictions) mismatch.push(`evictions: ${sum(seen, "evictions")} recorded, ${baseline.totals.evictions} in the model`);
  if (sum(seen, "lostGpuHours") !== baseline.totals.lostGpuHours) mismatch.push("GPU-hours thrown away differ between recording and model");
  const open = seen.filter((w) => w.status !== "done").length;
  if (open !== baseline.totals.unfinished.length) mismatch.push(`unfinished tickets: ${open} recorded, ${baseline.totals.unfinished.length} in the model`);
  const trusted = score.score >= TRUST_THRESHOLD && unsupported.length === 0 && mismatch.length === 0;
  return { recorded, baseline, whatIf: result, fidelity: score, trusted, unsupported, mismatch };
}
