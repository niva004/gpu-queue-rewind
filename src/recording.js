/**
 * The recording: one versioned JSON document that holds a day of a GPU queue. A capture from a cluster and a
 * hand-written lesson use the same shape. It carries queues, quotas and timed transitions per workload, and
 * nothing else: no pod specs, no images, no environment, no logs.
 */

export const SCHEMA = "gpu-queue-rewind/recording/v1";
export const TRANSITIONS = Object.freeze(["created", "admitted", "evicted", "finished"]);
export const RECLAIM = Object.freeze(["never", "lower", "any"]);
export const LIMITS = Object.freeze({ queues: 64, workloads: 2000, gpus: 4096, bytes: 5 * 1024 * 1024 });

// A time must say its zone (Z or an offset); without one it would be read in the local zone of the reader.
const isTime = (s) => typeof s === "string" && /(Z|[+-]\d\d:?\d\d)$/.test(s) && Number.isFinite(Date.parse(s));
const isCountUpTo = (n, max) => Number.isInteger(n) && n >= 0 && n <= max;
const isText = (s, max = 253) => typeof s === "string" && s.length > 0 && s.length <= max;

function fail(message) {
  throw new Error(`recording: ${message}`);
}

function checkQueue(q, i) {
  if (!q || !isText(q.id)) fail(`queues[${i}].id must be a short text`);
  if (!isCountUpTo(q.nominal, LIMITS.gpus)) fail(`queue ${q.id}: nominal must be a whole number from 0 to ${LIMITS.gpus}`);
  if (q.borrowingLimit !== null && !isCountUpTo(q.borrowingLimit, LIMITS.gpus)) fail(`queue ${q.id}: borrowingLimit must be a whole number from 0 to ${LIMITS.gpus}, or null`);
  if (!RECLAIM.includes(q.reclaim)) fail(`queue ${q.id}: reclaim must be one of ${RECLAIM.join(", ")}`);
}

function checkWorkload(w, i, queueIds, window) {
  if (!w || !isText(w.id, 512)) fail(`workloads[${i}].id must be a text`);
  if (!queueIds.has(w.queue)) fail(`workload ${w.id}: unknown queue ${w.queue}`);
  if (!Number.isInteger(w.gpus) || w.gpus < 1 || w.gpus > LIMITS.gpus) fail(`workload ${w.id}: gpus must be a whole number from 1 to ${LIMITS.gpus}`);
  if (!Number.isInteger(w.priority ?? 0)) fail(`workload ${w.id}: priority must be a whole number`);
  if (!Array.isArray(w.transitions) || w.transitions.length === 0) fail(`workload ${w.id}: transitions must be a non-empty list`);
  let state = "none";
  let last = -Infinity;
  for (const tr of w.transitions) {
    if (!tr || !TRANSITIONS.includes(tr.type)) fail(`workload ${w.id}: unknown transition ${tr?.type}`);
    if (!isTime(tr.at)) fail(`workload ${w.id}: transition ${tr.type} has no valid time`);
    const at = Date.parse(tr.at);
    if (at < last) fail(`workload ${w.id}: transitions are not in time order`);
    if (at > window.end) fail(`workload ${w.id}: transition ${tr.type} is after the end of the window`);
    last = at;
    const ok = (tr.type === "created" && state === "none")
      || (tr.type === "admitted" && state === "pending")
      || (tr.type === "evicted" && state === "running")
      || (tr.type === "finished" && (state === "running" || state === "pending"));
    if (!ok) fail(`workload ${w.id}: ${tr.type} cannot follow state ${state}`);
    state = { created: "pending", admitted: "running", evicted: "pending", finished: "done" }[tr.type];
  }
}

/** Throws a readable error when `rec` is not a v1 recording. Returns the same object when it is. */
export function validateRecording(rec) {
  if (!rec || typeof rec !== "object" || Array.isArray(rec)) fail("the file is not a JSON object");
  if (rec.schema !== SCHEMA) fail(`schema must be ${SCHEMA}, got ${String(rec.schema).slice(0, 80)}`);
  if (!isText(rec.resource)) fail("resource must name the counted resource, for example nvidia.com/gpu");
  if (!rec.window || !isTime(rec.window.start) || !isTime(rec.window.end)) fail("window.start and window.end must be times");
  const window = { start: Date.parse(rec.window.start), end: Date.parse(rec.window.end) };
  if (window.end <= window.start) fail("window.end must be after window.start");
  if (rec.tickSeconds !== undefined && (!Number.isInteger(rec.tickSeconds) || rec.tickSeconds < 1)) fail("tickSeconds must be a whole number >= 1");
  if (!Array.isArray(rec.queues) || rec.queues.length === 0) fail("queues must be a non-empty list");
  if (rec.queues.length > LIMITS.queues) fail(`at most ${LIMITS.queues} queues`);
  rec.queues.forEach(checkQueue);
  const quota = rec.queues.reduce((n, q) => n + q.nominal, 0);
  if (quota < 1 || quota > LIMITS.gpus) fail(`the queues together must hold from 1 to ${LIMITS.gpus} of the resource, got ${quota}`);
  const queueIds = new Set(rec.queues.map((q) => q.id));
  if (queueIds.size !== rec.queues.length) fail("queue ids must be unique");
  if (!Array.isArray(rec.workloads)) fail("workloads must be a list");
  if (rec.workloads.length > LIMITS.workloads) fail(`at most ${LIMITS.workloads} workloads`);
  rec.workloads.forEach((w, i) => checkWorkload(w, i, queueIds, window));
  if (new Set(rec.workloads.map((w) => w.id)).size !== rec.workloads.length) fail("workload ids must be unique");
  for (const key of ["unsupported", "notes"]) {
    if (rec[key] !== undefined && !(Array.isArray(rec[key]) && rec[key].every((s) => typeof s === "string"))) fail(`${key} must be a list of texts`);
  }
  return rec;
}

/** Parse the text of a file into a validated recording. */
export function parseRecording(text) {
  if (typeof text !== "string") fail("no text to read");
  if (text.length > LIMITS.bytes) fail(`the file is larger than ${LIMITS.bytes / 1024 / 1024} MB`);
  let data;
  try {
    data = JSON.parse(text);
  } catch (error) {
    fail(`the file is not valid JSON (${error.message})`);
  }
  return validateRecording(data);
}

/**
 * Replace queue, namespace and workload names with stable codes so a recording can be shared.
 * `code(kind, name)` must return the same text for the same input.
 */
export function anonymize(rec, code) {
  const queue = (id) => code("q", id);
  const workload = (id) => code("w", id);
  return {
    ...rec,
    name: "anonymized recording",
    cohort: rec.cohort ? code("c", rec.cohort) : rec.cohort,
    queues: rec.queues.map((q) => ({ ...q, id: queue(q.id), name: queue(q.id) })),
    workloads: rec.workloads.map((w) => ({
      ...w, id: workload(w.id), name: workload(w.id), queue: queue(w.queue),
      transitions: w.transitions.map((tr) => (tr.by ? { ...tr, by: workload(tr.by) } : tr)),
    })),
    notes: [...(rec.notes ?? []), "Names were replaced with codes at capture."],
  };
}
