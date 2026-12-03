/**
 * Turn Kueue objects, as `kubectl get -o json` prints them, into a recording. Pure: no cluster access here.
 * History comes from Workload events when the cluster still has them (full: every admission and eviction)
 * and from Workload conditions otherwise (only the latest transition of each kind survives there).
 */
import { SCHEMA } from "./recording.js";

const EVICTION_EVENT = /^EvictedDueTo(.+)$/;
const UID_IN_MESSAGE = /UID: ([0-9a-f-]{36})/;
const RECLAIM_OF = { Never: "never", LowerPriority: "lower", Any: "any" };

const items = (list) => (Array.isArray(list?.items) ? list.items : []);
const eventTime = (e) => e.eventTime ?? e.lastTimestamp ?? e.firstTimestamp ?? e.metadata?.creationTimestamp;
const condition = (w, type) => (w.status?.conditions ?? []).find((c) => c.type === type);
const iso = (ms) => new Date(ms).toISOString();

/** Whole number of the counted resource in a Kubernetes quantity, or null when it is not a whole number. */
export function count(quantity) {
  if (quantity === undefined || quantity === null) return 0;
  const n = Number(quantity);
  return Number.isInteger(n) && n >= 0 ? n : null;
}

/** GPUs a workload asks for: the admitted usage when Kueue wrote it, else pods times the container request. */
export function requested(workload, resource) {
  const usage = workload.status?.admission?.podSetAssignments;
  if (Array.isArray(usage) && usage.length > 0) {
    const parts = usage.map((p) => count(p.resourceUsage?.[resource]));
    return parts.includes(null) ? null : parts.reduce((a, b) => a + b, 0);
  }
  let total = 0;
  for (const set of workload.spec?.podSets ?? []) {
    let perPod = 0;
    for (const c of set.template?.spec?.containers ?? []) {
      const n = count(c.resources?.limits?.[resource] ?? c.resources?.requests?.[resource]);
      if (n === null) return null;
      perPod += n;
    }
    total += perPod * (set.count ?? 1);
  }
  return total;
}

/** One ClusterQueue as the model sees it, plus the names of the features the model does not cover. */
export function queueOf(cq, resource) {
  const spec = cq.spec ?? {};
  const cells = (spec.resourceGroups ?? []).flatMap((g) => (g.flavors ?? []).flatMap((f) => (f.resources ?? []).filter((r) => r.name === resource)));
  const nominal = cells.map((r) => count(r.nominalQuota));
  const limits = cells.map((r) => (r.borrowingLimit === undefined || r.borrowingLimit === null ? null : count(r.borrowingLimit)));
  const flags = [];
  if (cells.length > 1) flags.push("more than one flavor for the resource (quotas are added up)");
  if (cells.some((r) => r.lendingLimit !== undefined && r.lendingLimit !== null)) flags.push("lendingLimit");
  const pre = spec.preemption ?? {};
  if (pre.withinClusterQueue && pre.withinClusterQueue !== "Never") flags.push(`preemption inside the queue (${pre.withinClusterQueue})`);
  if (pre.borrowWithinCohort?.policy && pre.borrowWithinCohort.policy !== "Never") flags.push("preemption while borrowing (borrowWithinCohort)");
  if (spec.queueingStrategy === "StrictFIFO") flags.push("StrictFIFO queueing");
  if (spec.fairSharing) flags.push("fair sharing weight");
  if ((spec.admissionChecks ?? []).length > 0 || spec.admissionChecksStrategy) flags.push("admission checks");
  if (spec.stopPolicy && spec.stopPolicy !== "None") flags.push(`stopPolicy ${spec.stopPolicy}`);
  return {
    id: cq.metadata.name, name: cq.metadata.name, cohort: spec.cohortName ?? spec.cohort ?? null,
    nominal: nominal.includes(null) ? 0 : nominal.reduce((a, b) => a + b, 0),
    borrowingLimit: limits.includes(null) ? null : limits.reduce((a, b) => a + b, 0),
    reclaim: RECLAIM_OF[pre.reclaimWithinCohort] ?? "never",
    flags,
  };
}

/** Admissions and evictions of one workload from its events, in time order. */
function fromEvents(events, uidToId) {
  const out = [];
  for (const e of events) {
    const at = eventTime(e);
    if (!at) continue;
    if (e.reason === "Admitted") out.push({ at, type: "admitted" });
    const evicted = EVICTION_EVENT.exec(e.reason ?? "");
    if (evicted) {
      const by = uidToId.get(UID_IN_MESSAGE.exec(e.message ?? "")?.[1]);
      out.push({ at, type: "evicted", reason: evicted[1], ...(by ? { by } : {}) });
    }
  }
  return out.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

/** The same from conditions only. An earlier admission is rebuilt from the past execution time when possible. */
function fromConditions(w, uidToId) {
  const out = [];
  const admitted = condition(w, "Admitted");
  const evicted = condition(w, "Evicted");
  const requeued = condition(w, "Requeued");
  const evictions = (w.status?.schedulingStats?.evictions ?? []).reduce((n, e) => n + (e.count ?? 0), 0);
  const isAdmitted = admitted?.status === "True";
  const lastEviction = evicted?.status === "True" ? evicted : (evictions > 0 && requeued ? requeued : null);
  if (lastEviction) {
    const at = lastEviction.lastTransitionTime;
    const past = w.status?.accumulatedPastExecutionTimeSeconds;
    if (evictions <= 1 && Number.isFinite(past)) out.push({ at: iso(Date.parse(at) - past * 1000), type: "admitted", estimated: true });
    else out.push({ at, type: "admitted", estimated: true });
    const by = uidToId.get(UID_IN_MESSAGE.exec(lastEviction.message ?? "")?.[1]);
    out.push({ at, type: "evicted", reason: lastEviction.reason === "QuotaReserved" ? "Preempted" : lastEviction.reason, ...(by ? { by } : {}) });
  }
  if (isAdmitted) out.push({ at: admitted.lastTransitionTime, type: "admitted" });
  return { transitions: out, partial: evictions > 1 };
}

/** Keep only transitions that form a valid life of a workload; report whether anything was dropped. */
function tidy(transitions, end) {
  const out = [];
  let state = "none";
  let dropped = false;
  for (const tr of transitions) {
    const ok = (tr.type === "created" && state === "none") || (tr.type === "admitted" && state === "pending")
      || (tr.type === "evicted" && state === "running") || (tr.type === "finished" && (state === "running" || state === "pending"));
    if (!ok || Date.parse(tr.at) > end) { dropped = true; continue; }
    out.push(tr);
    state = { created: "pending", admitted: "running", evicted: "pending", finished: "done" }[tr.type];
  }
  return { transitions: out, dropped };
}

function workloadOf(w, ctx) {
  const { resource, eventsByUid, uidToId, queueOfLocal, end } = ctx;
  const id = `${w.metadata.namespace}/${w.metadata.ownerReferences?.[0]?.name ?? w.metadata.name}`;
  const events = eventsByUid.get(w.metadata.uid) ?? [];
  const seen = fromEvents(events, uidToId);
  const fallback = fromConditions(w, uidToId);
  const expected = fallback.transitions.filter((t) => t.type === "admitted").length;
  const useEvents = seen.filter((t) => t.type === "admitted").length >= Math.max(1, expected);
  const middle = useEvents ? seen : fallback.transitions;
  const finished = condition(w, "Finished");
  const raw = [
    { at: w.metadata.creationTimestamp, type: "created" },
    ...middle,
    ...(finished?.status === "True" ? [{ at: finished.lastTransitionTime, type: "finished", reason: finished.reason }] : []),
  ].sort((a, b) => Date.parse(a.at) - Date.parse(b.at) || 0);
  const { transitions, dropped } = tidy(raw, end);
  return {
    id, name: id.split("/")[1], queue: w.status?.admission?.clusterQueue ?? queueOfLocal.get(`${w.metadata.namespace}/${w.spec?.queueName}`) ?? null,
    priority: Number.isInteger(w.spec?.priority) ? w.spec.priority : 0,
    gpus: requested(w, resource),
    transitions,
    history: useEvents ? "events" : "conditions",
    ...((!useEvents && fallback.partial) || dropped ? { partial: true } : {}),
  };
}

/** Cohort with the most GPU workloads; a queue without a cohort counts as its own. */
function busiestCohort(queues, workloads) {
  const score = new Map();
  for (const w of workloads) {
    const q = queues.find((x) => x.id === w.queue);
    if (!q) continue;
    const key = q.cohort ?? `\u0000${q.id}`;
    score.set(key, (score.get(key) ?? 0) + 1);
  }
  const best = [...score.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0];
  return best ? best[0] : (queues[0]?.cohort ?? `\u0000${queues[0]?.id}`);
}

/**
 * Build a recording.
 * @param {{clusterQueues: object, localQueues: object, workloads: object, events?: object, cohorts?: object}} kube `kubectl get -o json` lists
 * @param {{capturedAt: string, resource?: string, cohort?: string, tickSeconds?: number, since?: string, name?: string}} options
 */
export function fromKube(kube, options) {
  const resource = options.resource ?? "nvidia.com/gpu";
  const end = Date.parse(options.capturedAt);
  if (!Number.isFinite(end)) throw new Error("capture: capturedAt must be a time");
  const since = options.since ? Date.parse(options.since) : -Infinity;
  if (Number.isNaN(since)) throw new Error("capture: since must be a time");
  const notes = [];
  const allQueues = items(kube.clusterQueues).map((cq) => queueOf(cq, resource));
  if (allQueues.length === 0) throw new Error("capture: no ClusterQueue found. Is Kueue installed and can this user list clusterqueues?");
  const queueOfLocal = new Map(items(kube.localQueues).map((lq) => [`${lq.metadata.namespace}/${lq.metadata.name}`, lq.spec?.clusterQueue]));
  const raw = items(kube.workloads);
  const uidToId = new Map(raw.map((w) => [w.metadata.uid, `${w.metadata.namespace}/${w.metadata.ownerReferences?.[0]?.name ?? w.metadata.name}`]));
  const eventsByUid = new Map();
  for (const e of items(kube.events)) {
    const ref = e.involvedObject ?? e.regarding;
    if (ref?.kind !== "Workload" || !ref.uid) continue;
    eventsByUid.set(ref.uid, [...(eventsByUid.get(ref.uid) ?? []), e]);
  }
  if (!kube.events) notes.push("Events could not be read: history comes from Workload conditions, which keep only the latest admission and eviction.");

  const built = raw.map((w) => workloadOf(w, { resource, eventsByUid, uidToId, queueOfLocal, end }));
  const withGpu = built.filter((w) => Number.isInteger(w.gpus) && w.gpus > 0 && w.queue);
  const skipped = built.length - withGpu.length;
  if (skipped > 0) notes.push(`${skipped} workload(s) without a whole number of ${resource} or without a queue were left out.`);

  const wanted = options.cohort ?? null;
  const key = wanted ?? busiestCohort(allQueues, withGpu);
  const queues = allQueues.filter((q) => (q.cohort ?? `\u0000${q.id}`) === key);
  if (queues.length === 0) throw new Error(`capture: no ClusterQueue in cohort ${wanted}`);
  const others = new Set(allQueues.filter((q) => !queues.includes(q)).map((q) => q.cohort ?? `queue ${q.id}`));
  // No names here: notes survive --hash-names.
  if (others.size > 0) notes.push(`Only one cohort is recorded; ${others.size} other cohort(s) or stand-alone queue(s) were left out. Pick another with --cohort.`);
  const ids = new Set(queues.map((q) => q.id));

  const lastOf = (w) => Date.parse(w.transitions[w.transitions.length - 1].at);
  const done = (w) => w.transitions[w.transitions.length - 1].type === "finished";
  const kept = withGpu
    .filter((w) => ids.has(w.queue) && w.transitions.length > 0)
    .filter((w) => !(done(w) && lastOf(w) < since))
    .sort((a, b) => Date.parse(a.transitions[0].at) - Date.parse(b.transitions[0].at) || a.id.localeCompare(b.id));
  if (kept.some((w) => w.partial)) notes.push("Some workloads were evicted more than once before the capture and the cluster no longer holds every step. They are marked partial.");
  if (kept.some((w) => w.history === "conditions" && w.transitions.some((t) => t.estimated))) notes.push("Where events had expired, the first start of an evicted workload was estimated from its past execution time.");

  const unsupported = new Set(queues.flatMap((q) => q.flags));
  if (items(kube.cohorts).some((c) => c.spec?.parentName ?? c.spec?.parent)) unsupported.add("hierarchical cohorts");
  if (items(kube.cohorts).some((c) => (c.spec?.resourceGroups ?? []).length > 0)) unsupported.add("quota defined on the cohort");
  const reasons = new Set(kept.flatMap((w) => w.transitions.filter((t) => t.type === "evicted" && t.reason !== "Preempted").map((t) => t.reason)));
  for (const r of reasons) unsupported.add(`eviction for another reason than preemption (${r})`);
  if (raw.some((w) => (w.spec?.podSets ?? []).some((p) => p.minCount !== undefined))) unsupported.add("partial admission");
  if (kept.some((w) => w.priority !== 0)) notes.push("Workload priorities are recorded and used for queue order and for LowerPriority reclaim.");

  const firsts = kept.map((w) => Date.parse(w.transitions[0].at));
  const start = Math.max(Math.min(...firsts, end - 1000), Number.isFinite(since) ? since : -Infinity);
  const lasts = kept.map(lastOf);
  const allDone = kept.length > 0 && kept.every(done);
  const windowEnd = allDone ? Math.max(...lasts) : end;
  return {
    schema: SCHEMA,
    name: options.name ?? "captured recording",
    source: { kind: "capture", capturedAt: iso(end), history: kept.every((w) => w.history === "events") ? "events" : "conditions or mixed" },
    resource,
    window: { start: iso(Math.min(start, windowEnd - 1000)), end: iso(windowEnd) },
    ...(options.tickSeconds ? { tickSeconds: options.tickSeconds } : {}),
    cohort: queues[0].cohort,
    queues: queues.map(({ flags, cohort, ...q }) => q),
    workloads: kept.map(({ history, ...w }) => w),
    unsupported: [...unsupported].sort(),
    notes,
  };
}
