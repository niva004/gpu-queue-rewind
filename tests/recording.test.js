import { test } from "node:test";
import assert from "node:assert/strict";
import { validateRecording, parseRecording, anonymize, SCHEMA, LIMITS } from "../src/recording.js";
import { tiny, trial } from "./helpers.js";

const broken = (change) => { const r = structuredClone(tiny()); change(r); return r; };

test("a hand-written recording and a captured one are both valid", () => {
  assert.equal(validateRecording(tiny()).schema, SCHEMA);
  assert.equal(validateRecording(trial()).workloads.length, 5);
});

test("each broken field is refused with a message that names it", () => {
  const cases = [
    [(r) => { r.schema = "other/v9"; }, /schema must be/],
    [(r) => { delete r.resource; }, /resource/],
    [(r) => { r.window.end = r.window.start; }, /window\.end must be after/],
    [(r) => { r.window.start = "yesterday"; }, /window\.start/],
    [(r) => { r.tickSeconds = 0; }, /tickSeconds/],
    [(r) => { r.queues = []; }, /queues must be a non-empty list/],
    [(r) => { r.queues[0].nominal = -1; }, /queue a: nominal/],
    [(r) => { r.queues[0].nominal = 1e6; }, /queue a: nominal must be a whole number from 0 to 4096/],
    [(r) => { r.queues[0].nominal = 0; r.queues[1].nominal = 0; }, /together must hold from 1 to 4096/],
    [(r) => { r.queues[0].nominal = 4096; }, /together must hold/],
    [(r) => { r.workloads[0].gpus = 5e7; }, /gpus must be a whole number from 1 to 4096/],
    [(r) => { r.window.start = "2026-01-01T00:00:00"; }, /window\.start/],
    [(r) => { r.queues[0].borrowingLimit = "4"; }, /queue a: borrowingLimit/],
    [(r) => { r.queues[0].reclaim = "sometimes"; }, /queue a: reclaim/],
    [(r) => { r.queues[1].id = "a"; }, /queue ids must be unique/],
    [(r) => { r.workloads[0].queue = "c"; }, /unknown queue c/],
    [(r) => { r.workloads[0].gpus = 0; }, /gpus must be/],
    [(r) => { r.workloads[0].priority = 1.5; }, /priority/],
    [(r) => { r.workloads[0].transitions = []; }, /non-empty list/],
    [(r) => { r.workloads[0].transitions[1].type = "paused"; }, /unknown transition paused/],
    [(r) => { r.workloads[0].transitions[1].at = "soon"; }, /no valid time/],
    [(r) => { r.workloads[0].transitions[2].at = "2025-12-31T00:00:00Z"; }, /not in time order/],
    [(r) => { r.workloads[0].transitions[4].at = "2026-01-02T00:00:00Z"; }, /after the end of the window/],
    [(r) => { r.workloads[0].transitions.splice(1, 1); }, /evicted cannot follow state pending/],
    [(r) => { r.workloads[1].id = r.workloads[0].id; }, /workload ids must be unique/],
    [(r) => { r.notes = [1]; }, /notes must be a list of texts/],
    [(r) => { r.workloads = "none"; }, /workloads must be a list/],
  ];
  for (const [change, message] of cases) assert.throws(() => validateRecording(broken(change)), message);
  assert.throws(() => validateRecording([]), /not a JSON object/);
  assert.throws(() => validateRecording(null), /not a JSON object/);
});

test("too many queues or workloads are refused before any work is done", () => {
  const q = broken((r) => { r.queues = Array.from({ length: LIMITS.queues + 1 }, (_, i) => ({ id: `q${i}`, nominal: 1, borrowingLimit: null, reclaim: "never" })); });
  assert.throws(() => validateRecording(q), /at most 64 queues/);
  const w = broken((r) => { r.workloads = Array.from({ length: LIMITS.workloads + 1 }, () => r.workloads[0]); });
  assert.throws(() => validateRecording(w), /at most 2000 workloads/);
});

test("parseRecording refuses text that is not JSON, not a recording, or too large", () => {
  assert.equal(parseRecording(JSON.stringify(tiny())).name, "tiny");
  assert.throws(() => parseRecording("{nope"), /not valid JSON/);
  assert.throws(() => parseRecording("{}"), /schema must be/);
  assert.throws(() => parseRecording(" ".repeat(LIMITS.bytes + 1)), /larger than 5 MB/);
  assert.throws(() => parseRecording(undefined), /no text/);
});

test("anonymize replaces every name and keeps the recording valid and consistent", () => {
  const out = anonymize(tiny({ cohort: "main" }), (kind, name) => `${kind}:${[...name].reverse().join("")}`);
  validateRecording(out);
  const text = JSON.stringify(out);
  for (const secret of ["ns/b-1", "ns/a-1", "b-1", "main"]) assert.ok(!text.includes(`"${secret}"`), secret);
  assert.equal(out.workloads[0].transitions[2].by, out.workloads[1].id);
  assert.equal(out.workloads[0].queue, out.queues[1].id);
  assert.match(out.notes.at(-1), /replaced with codes/);
  assert.equal(anonymize(tiny(), (k, n) => k + n).cohort, undefined);
});
