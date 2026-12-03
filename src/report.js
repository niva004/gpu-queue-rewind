/** The what-if answer as text for a terminal or a pull request comment, and as plain data for scripts. */
import { contextOf } from "./replay.js";
import { whatIf, compare, RECORDED_RULES } from "./whatif.js";
import { span } from "./view.js";

const num = (v) => (Number.isInteger(v) ? String(v) : v.toFixed(2));

export function report(recording, { rules = RECORDED_RULES, rate = 2.5 } = {}) {
  if (!Number.isFinite(rate) || rate < 0) throw new Error("report: rate must be a number >= 0");
  const ctx = contextOf(recording);
  const answer = whatIf(recording, ctx, rules);
  return {
    name: recording.name ?? "recording", window: recording.window, tickSeconds: ctx.tickSeconds, gpus: ctx.gpus,
    queues: recording.queues.length, tickets: recording.workloads.length, rules, rate,
    fidelity: { score: answer.fidelity.score, trusted: answer.trusted, tickets: answer.fidelity.tickets },
    unsupported: answer.unsupported, mismatch: answer.mismatch, notes: recording.notes ?? [],
    totals: compare(answer.recorded, answer.whatIf, ctx, rate),
    waited: {
      recorded: answer.recorded.workloads.filter((w) => w.waited > 0).map((w) => `${w.id} ${span(w.waited, ctx)}`),
      whatIf: answer.whatIf.workloads.filter((w) => w.waited > 0).map((w) => `${w.id} ${span(w.waited, ctx)}`),
    },
  };
}

export function reportText(r) {
  const rows = [
    ["", "recorded", "what-if"],
    ["Ticket-hours waited", num(r.totals.recorded.waitHours), num(r.totals.whatIf.waitHours)],
    ["Evictions", String(r.totals.recorded.evictions), String(r.totals.whatIf.evictions)],
    ["GPU-hours thrown away", num(r.totals.recorded.lostGpuHours), num(r.totals.whatIf.lostGpuHours)],
    [`That work cost, EUR at ${r.rate}/GPU-h`, num(r.totals.recorded.lostCost), num(r.totals.whatIf.lostCost)],
    ["GPU-hours idle while a ticket waited", num(r.totals.recorded.idleGpuHoursWhilePending), num(r.totals.whatIf.idleGpuHoursWhilePending)],
    ["Tickets not finished", String(r.totals.recorded.unfinished), String(r.totals.whatIf.unfinished)],
  ];
  const width = [0, 1, 2].map((i) => Math.max(...rows.map((row) => row[i].length)));
  const table = rows.map((row) => `${row[0].padEnd(width[0])}  ${row[1].padStart(width[1])}  ${row[2].padStart(width[2])}`);
  const lines = [
    `${r.name}: ${r.tickets} tickets, ${r.gpus} GPUs of quota, ${r.queues} queue(s)`,
    `Window ${r.window.start} to ${r.window.end}, one step = ${r.tickSeconds} s`,
    `Rules for the what-if column: reclaim ${r.rules.reclaim}, borrowing ${r.rules.borrow}`,
    "",
    `Fidelity: the model reproduces ${Math.round(r.fidelity.score * 100)}% of the recording under the recorded rules.${r.fidelity.trusted ? "" : " Treat the what-if column as rough."}`,
    ...r.mismatch.map((m) => `Model against recording, recorded rules: ${m}.`),
    ...r.unsupported.map((u) => `Not modelled: ${u}.`),
    ...r.notes.map((n) => `Note: ${n}`),
    "",
    ...table,
    "",
    `Waited, recorded: ${r.waited.recorded.join(", ") || "nobody"}`,
    `Waited, what-if:  ${r.waited.whatIf.join(", ") || "nobody"}`,
  ];
  return lines.join("\n");
}
