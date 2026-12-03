/**
 * What the page shows for a given state, as plain data. Two modes share one shape: lessons (hand-written
 * scenarios, the model on both cards) and recordings (what happened on one card, the model on the other).
 */
import { simulate } from "./sim.js";
import { SCENARIOS, LEARN } from "./scenario.js";
import { contextOf } from "./replay.js";
import { whatIf, TRUST_THRESHOLD } from "./whatif.js";
import { span } from "./view.js";

const LEARN_FOOTER = "This is a simplified model of Kueue cohort borrowing and reclaim, not Kueue itself: one tick is one hour, an evicted job restarts from zero, and requests inside a team's own quota are served first. Halvard Motors, its teams and its tickets are fictional. The rate is an example; use your own.";
const RECORDING_FOOTER = "The left card is what the recording says happened. The right card is a simplified model run on the same tickets, not Kueue itself: time is cut into steps, an evicted job restarts from zero, and requests inside a queue's own quota are served first. Times are UTC. The rate is an example; use your own. The file you open stays in this browser tab and is not sent anywhere.";

export function learnPage(state) {
  const sc = SCENARIOS[state.scenario];
  const run = (reclaim) => simulate({
    gpus: LEARN.gpus, teams: LEARN.teams, workloads: [...sc.workloads, ...state.extra], horizon: LEARN.horizon,
    policy: { reclaim, borrowingLimit: state.borrowingLimit },
  });
  return {
    ctx: LEARN, question: sc.question, lede: sc.lede, footer: LEARN_FOOTER, banner: null, canAdd: true, barLimit: state.borrowingLimit,
    cards: [{ key: "on", title: "Take it back now", result: run(true) }, { key: "off", title: "Wait for the borrower", result: run(false) }],
    active: state.reclaim ? "on" : "off",
    rules: {
      reclaim: { legend: "When the owner asks for its quota", value: state.reclaim ? "on" : "off", options: [["on", "Take it back now"], ["off", "Wait for the borrower"]] },
      borrow: { legend: "A team may borrow up to", value: String(state.borrowingLimit), options: [["0", "0 GPUs"], ["4", "4 GPUs"], ["8", "8 GPUs"]] },
    },
  };
}

const RULE_WORDS = {
  reclaim: { recorded: "reclaim as recorded", on: "owners take quota back at once", off: "owners wait for borrowers" },
  borrow: { recorded: "borrowing as recorded", none: "no borrowing", unlimited: "borrowing without a limit" },
};

function trust(answer, ctx) {
  const pct = Math.round(answer.fidelity.score * 100);
  const off = answer.fidelity.tickets.filter((k) => k.agree < 1).length;
  const ok = answer.trusted;
  return {
    level: ok ? "ok" : "warn",
    headline: `The model reproduces ${pct}% of this recording under the recorded rules.`,
    text: ok
      ? "The what-if card is an estimate from that model."
      : answer.fidelity.score < TRUST_THRESHOLD
        ? `${off} ticket(s) behave differently in the model than on the cluster. Treat the what-if card as rough.`
        : answer.mismatch.length > 0
          ? "Its totals differ from the recording. Treat the what-if card as rough."
          : "The recording uses features the model does not cover. Treat the what-if card as rough.",
    details: [...answer.mismatch.map((m) => `Model against recording, recorded rules: ${m}.`), ...answer.unsupported.map((u) => `Not modelled: ${u}.`), ...(answer.notes ?? [])],
    tickets: answer.fidelity.tickets,
  };
}

const cache = new WeakMap();
function answerFor(recording, rules) {
  const key = `${rules.reclaim}/${rules.borrow}`;
  const perRecording = cache.get(recording) ?? new Map();
  cache.set(recording, perRecording);
  if (!perRecording.has(key)) {
    const ctx = perRecording.get("ctx") ?? contextOf(recording);
    perRecording.set("ctx", ctx);
    perRecording.set(key, { ctx, ...whatIf(recording, ctx, rules), notes: recording.notes ?? [] });
  }
  return perRecording.get(key);
}

export function recordingPage(recording, state) {
  const answer = answerFor(recording, state.rules);
  const { ctx } = answer;
  const changed = state.rules.reclaim !== "recorded" || state.rules.borrow !== "recorded";
  const whatIfTitle = changed ? `What if: ${RULE_WORDS.reclaim[state.rules.reclaim]}, ${RULE_WORDS.borrow[state.rules.borrow]}` : "The model, recorded rules";
  return {
    ctx: { ...ctx, gpus: Math.max(ctx.gpus, answer.recorded.gpus) },
    question: "What happened on this cluster, and what would another rule have cost?",
    lede: `${recording.name ?? "Recording"}: ${recording.workloads.length} tickets on ${ctx.gpus} GPUs of quota in ${recording.queues.length} queue(s), ${span(ctx.horizon, ctx)} from ${ctx.clock(0)} UTC on ${recording.window.start.slice(0, 10)}. One step of the time line is ${span(1, ctx)}.`,
    footer: RECORDING_FOOTER, banner: trust(answer, ctx), canAdd: false, barLimit: undefined,
    cards: [{ key: "recorded", title: "What happened", result: answer.recorded }, { key: "whatif", title: whatIfTitle, result: answer.whatIf }],
    active: state.view,
    rules: {
      reclaim: { legend: "When an owner asks for its quota", value: state.rules.reclaim, options: [["recorded", "As recorded"], ["on", "Take it back now"], ["off", "Wait for the borrower"]] },
      borrow: { legend: "A queue may borrow", value: state.rules.borrow, options: [["recorded", "As recorded"], ["none", "Nothing"], ["unlimited", "Without a limit"]] },
    },
  };
}
