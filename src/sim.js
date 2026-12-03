/**
 * Simplified model of a Kueue cohort: every team owns a nominal GPU quota, may borrow idle quota from the
 * others up to a borrowing limit, and (when reclaim is on) takes its own quota back by evicting borrowers.
 * Pure functions, one tick = one step of time (an hour in the lessons, whatever the recording uses in a
 * replay). No DOM, no clock, no randomness: same input, same timeline.
 */

export const DEFAULT_POLICY = Object.freeze({ reclaim: true, borrowingLimit: 4 });

const byQueueOrder = (a, b) => b.priority - a.priority || a.queuedAt - b.queuedAt || a.id.localeCompare(b.id);

function validate({ gpus, teams, workloads, horizon }) {
  if (!Number.isInteger(gpus) || gpus < 1) throw new Error("gpus must be a positive integer");
  if (!Number.isInteger(horizon) || horizon < 1) throw new Error("horizon must be a positive integer");
  const known = new Set(teams.map((t) => t.id));
  const seen = new Set();
  for (const w of workloads) {
    if (seen.has(w.id)) throw new Error(`duplicate workload id: ${w.id}`);
    seen.add(w.id);
    if (!known.has(w.team)) throw new Error(`workload ${w.id}: unknown team ${w.team}`);
    for (const f of ["gpus", "hours"]) {
      if (!Number.isInteger(w[f]) || w[f] < 1) throw new Error(`workload ${w.id}: ${f} must be a positive integer`);
    }
    if (!Number.isInteger(w.arrival) || w.arrival < 0) throw new Error(`workload ${w.id}: arrival must be >= 0`);
  }
}

/** GPUs in use per team. */
function usage(items) {
  const used = Object.create(null);
  for (const w of items) if (w.status === "running") used[w.team] = (used[w.team] ?? 0) + w.gpus;
  return used;
}

/**
 * Borrowers that would have to go so that `need` GPUs become free. A team is a candidate only while it
 * sits above its nominal quota; lowest priority and latest admission go first. Empty list = not possible.
 */
function pickVictims(items, nominal, claimant, need, mode = "any") {
  const used = usage(items);
  const candidates = items
    .filter((w) => w.status === "running" && w.team !== claimant.team)
    .filter((w) => mode === "any" || w.priority < claimant.priority)
    .sort((a, b) => a.priority - b.priority || b.admittedAt - a.admittedAt || a.id.localeCompare(b.id));
  const victims = [];
  let freed = 0;
  for (const w of candidates) {
    if (freed >= need) break;
    if ((used[w.team] ?? 0) <= nominal[w.team]) continue;
    victims.push(w);
    used[w.team] -= w.gpus;
    freed += w.gpus;
  }
  return freed >= need ? victims : [];
}

/** Which slots are borrowed right now: per team, whatever was admitted after the nominal quota filled up. */
function borrowedSlots(items, nominal) {
  const out = new Set();
  const perTeam = Object.create(null);
  const running = items.filter((w) => w.status === "running").sort((a, b) => a.admittedAt - b.admittedAt || a.id.localeCompare(b.id));
  for (const w of running) {
    for (const s of w.slots) {
      perTeam[w.team] = (perTeam[w.team] ?? 0) + 1;
      if (perTeam[w.team] > nominal[w.team]) out.add(s);
    }
  }
  return out;
}

/**
 * Run the queue hour by hour.
 * @returns {{snapshots: object[], runs: object[], workloads: object[], totals: object}}
 */
export function simulate({ gpus, teams, workloads, policy = DEFAULT_POLICY, horizon = 36 }) {
  validate({ gpus, teams, workloads, horizon });
  const nominal = Object.fromEntries(teams.map((t) => [t.id, t.nominal]));
  // A team may carry its own rules (a recording does); the policy is the default for teams that do not.
  const limitOf = Object.fromEntries(teams.map((t) => [t.id, t.borrowingLimit === null ? Infinity : t.borrowingLimit ?? policy.borrowingLimit]));
  const reclaimOf = Object.fromEntries(teams.map((t) => [t.id, t.reclaim ?? (policy.reclaim ? "any" : "never")]));
  const items = workloads.map((w) => ({
    ...w, priority: w.priority ?? 0, status: "future", progress: 0, slots: [], queuedAt: w.arrival,
    admittedAt: null, finishedAt: null, waited: 0, evictions: 0, lostGpuHours: 0,
  }));
  const slots = new Array(gpus).fill(null);
  const runs = [];
  const snapshots = [];
  let idleWhilePending = 0;

  // Kept in step with the slots so a tick does not recount every job for every waiting ticket.
  let freeNow = gpus;
  const inUse = Object.create(null);
  const free = () => freeNow;
  const release = (w) => { for (const s of w.slots) slots[s] = null; freeNow += w.slots.length; inUse[w.team] -= w.slots.length; w.slots = []; };
  const closeRun = (w, t, evicted) => {
    const run = runs.findLast((r) => r.workload === w.id && r.to === null);
    if (run) { run.to = t; run.evicted = evicted; }
  };
  const admit = (w, t, events, how) => {
    for (let s = 0; s < gpus && w.slots.length < w.gpus; s++) if (slots[s] === null) { slots[s] = w.id; w.slots.push(s); }
    freeNow -= w.slots.length; inUse[w.team] = (inUse[w.team] ?? 0) + w.slots.length;
    w.status = "running"; w.admittedAt = t;
    runs.push({ workload: w.id, team: w.team, slots: [...w.slots], from: t, to: null, evicted: false });
    events.push({ type: "admitted", workload: w.id, team: w.team, gpus: w.gpus, how });
  };
  const evict = (w, t, events, by) => {
    const lost = w.gpus * w.progress;
    closeRun(w, t, true); release(w);
    w.status = "pending"; w.queuedAt = t; w.lostGpuHours += lost; w.progress = 0; w.evictions += 1; w.admittedAt = null;
    events.push({ type: "evicted", workload: w.id, team: w.team, gpus: w.gpus, lostGpuHours: lost, by });
  };

  for (let t = 0; t < horizon; t++) {
    const events = [];
    for (const w of items) {
      if (w.status === "running" && w.progress >= w.hours) {
        closeRun(w, t, false); release(w); w.status = "done"; w.finishedAt = t;
        events.push({ type: "finished", workload: w.id, team: w.team, gpus: w.gpus });
      }
    }
    for (const w of items) {
      if (w.status === "future" && w.arrival === t) {
        w.status = "pending";
        events.push({ type: "arrived", workload: w.id, team: w.team, gpus: w.gpus, hours: w.hours });
      }
    }
    // Pass 1: requests that fit inside the team's own quota. These may take GPUs back from borrowers.
    for (const w of items.filter((x) => x.status === "pending").sort(byQueueOrder)) {
      const used = inUse[w.team] ?? 0;
      if (used + w.gpus > nominal[w.team]) continue;
      if (free() >= w.gpus) { admit(w, t, events, "own quota"); continue; }
      if (reclaimOf[w.team] === "never") continue;
      const victims = pickVictims(items, nominal, w, w.gpus - free(), reclaimOf[w.team]);
      if (victims.length === 0) continue;
      for (const v of victims) evict(v, t, events, w.id);
      admit(w, t, events, "own quota, reclaimed");
    }
    // Pass 2: requests that need idle quota of other teams.
    for (const w of items.filter((x) => x.status === "pending").sort(byQueueOrder)) {
      const used = inUse[w.team] ?? 0;
      const ceiling = nominal[w.team] + limitOf[w.team];
      if (used + w.gpus > ceiling) { w.blockedBy = `asks ${w.gpus}, uses ${used}, ceiling ${ceiling}`; continue; }
      if (free() < w.gpus) { w.blockedBy = `needs ${w.gpus}, ${free()} idle`; continue; }
      admit(w, t, events, used + w.gpus > nominal[w.team] ? "borrowing" : "own quota");
    }
    const pending = items.filter((w) => w.status === "pending").sort(byQueueOrder);
    const idle = free();
    snapshots.push({
      t, slots: [...slots], borrowed: [...borrowedSlots(items, nominal)], idle, events,
      pending: pending.map((w) => ({ id: w.id, team: w.team, gpus: w.gpus, hours: w.hours, waited: w.waited, why: w.blockedBy ?? "" })),
      used: usage(items),
    });
    if (pending.length > 0) idleWhilePending += idle;
    for (const w of items) {
      if (w.status === "pending") w.waited += 1;
      if (w.status === "running") w.progress += 1;
    }
  }
  // A job whose last tick of work is the last tick of the window is done, not cut off.
  for (const w of items) {
    if (w.status === "running" && w.progress >= w.hours) { closeRun(w, horizon, false); w.status = "done"; w.finishedAt = horizon; }
  }
  for (const r of runs) if (r.to === null) r.to = horizon;

  const summary = items.map((w) => ({
    id: w.id, team: w.team, gpus: w.gpus, hours: w.hours, arrival: w.arrival, status: w.status,
    waited: w.waited, finishedAt: w.finishedAt, evictions: w.evictions, lostGpuHours: w.lostGpuHours,
  }));
  return {
    snapshots, runs, workloads: summary,
    totals: {
      waitHours: summary.reduce((n, w) => n + w.waited, 0),
      lostGpuHours: summary.reduce((n, w) => n + w.lostGpuHours, 0),
      evictions: summary.reduce((n, w) => n + w.evictions, 0),
      idleGpuHoursWhilePending: idleWhilePending,
      unfinished: summary.filter((w) => w.status !== "done").map((w) => w.id),
    },
  };
}

/** Money burnt on work that was thrown away. */
export function lostCost(totals, ratePerGpuHour) {
  return totals.lostGpuHours * ratePerGpuHour;
}
