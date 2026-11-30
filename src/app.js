/** Page wiring: state in, HTML out. All numbers come from `simulate`; nothing is computed here but layout. */
import { simulate } from "./sim.js";
import { CLUSTER, TEAMS, SCENARIOS, DEFAULT_RATE } from "./scenario.js";
import { G, hourW, esc, color, clock, gantt, sentence, usageBars, card, ticketProblem } from "./view.js";

const $ = (id) => document.getElementById(id);
const PLAY_MS = 420;

const fromHash = () => Math.max(0, SCENARIOS.findIndex((s) => s.id === location.hash.slice(1)));
const fresh = (n) => ({ scenario: n, ...SCENARIOS[n].policy, extra: Object.freeze([]), t: 0, playing: false });
let state = Object.freeze({ rate: DEFAULT_RATE, ...fresh(fromHash()) });
let timer = null;

const workloads = (s) => [...SCENARIOS[s.scenario].workloads, ...s.extra];
const run = (s, reclaim) => simulate({
  gpus: CLUSTER.gpus, teams: TEAMS, workloads: workloads(s), horizon: CLUSTER.horizon,
  policy: { reclaim, borrowingLimit: s.borrowingLimit },
});

function setState(patch) {
  state = Object.freeze({ ...state, ...patch });
  render();
}

/* ---------------- render ---------------- */

function render() {
  const on = run(state, true), off = run(state, false);
  const result = state.reclaim ? on : off;
  const sc = SCENARIOS[state.scenario];
  $("question").textContent = sc.question;
  $("lede").textContent = sc.lede;
  $("scenarios").innerHTML = SCENARIOS.map((x, i) =>
    `<button type="button" data-n="${i}" aria-pressed="${i === state.scenario}">${String(i + 1).padStart(2, "0")} ${esc(x.title)}</button>`).join("");
  for (const r of document.querySelectorAll('input[name="borrow"]')) r.checked = Number(r.value) === state.borrowingLimit;
  const snap = result.snapshots[state.t];
  $("gantt").innerHTML = gantt(result, state.t);
  $("scrub").value = String(state.t);
  $("clock").textContent = `${clock(state.t)} · hour ${state.t}`;
  $("play").textContent = state.playing ? "Pause" : "Play";
  $("now-title").textContent = `${clock(state.t)}, ${snap.idle} GPU${snap.idle === 1 ? "" : "s"} idle`;
  $("usage").innerHTML = usageBars(snap, state.borrowingLimit);
  $("events").innerHTML = snap.events.length
    ? snap.events.map((e) => `<li class="${e.type}">${sentence(e)}</li>`).join("")
    : `<li class="empty">Nothing changes.</li>`;
  $("pending").innerHTML = snap.pending.length
    ? snap.pending.map((p) => `<li><span class="tag" style="background:${color(p.team)}">${esc(p.id)}</span>${p.gpus} GPUs, waiting ${p.waited} h${p.why ? ` (${esc(p.why)})` : ""}</li>`).join("")
    : `<li class="empty">Nobody.</li>`;
  $("cards").innerHTML = card("Take it back now", on, state.reclaim, true, state.rate) + card("Wait for the borrower", off, !state.reclaim, false, state.rate);
  for (const r of document.querySelectorAll('input[name="reclaim"]')) r.checked = (r.value === "on") === state.reclaim;
}

/* ---------------- events ---------------- */

function stop() { if (timer) clearInterval(timer); timer = null; }
function play() {
  stop();
  const from = state.t >= CLUSTER.horizon - 1 ? 0 : state.t;
  setState({ playing: true, t: from });
  timer = setInterval(() => {
    if (state.t >= CLUSTER.horizon - 1) { stop(); setState({ playing: false }); return; }
    setState({ t: state.t + 1 });
  }, PLAY_MS);
}
const step = (d) => { stop(); setState({ playing: false, t: Math.min(CLUSTER.horizon - 1, Math.max(0, state.t + d)) }); };

function hourAt(clientX) {
  const svg = $("gantt").querySelector("svg");
  if (!svg) return state.t;
  const box = svg.getBoundingClientRect();
  const vx = ((clientX - box.left) / box.width) * G.w;
  return Math.min(CLUSTER.horizon - 1, Math.max(0, Math.floor((vx - G.label) / hourW)));
}

function addTicket(event) {
  event.preventDefault();
  const num = (id) => Number($(id).value);
  const team = $("t-team").value, gpus = num("t-gpus"), hours = num("t-hours"), arrival = num("t-arrival");
  const problem = ticketProblem({ team, gpus, hours, arrival }, state.extra.length);
  $("form-error").textContent = problem;
  if (problem) return;
  const id = `X-${state.extra.length + 1}`;
  stop();
  setState({ playing: false, extra: Object.freeze([...state.extra, { id, team, gpus, hours, arrival }]), t: arrival });
}

function init() {
  $("t-team").innerHTML = TEAMS.map((t) => `<option value="${esc(t.id)}">${esc(t.name)}</option>`).join("");
  $("legend").innerHTML = TEAMS.map((t) => `<li><i style="background:${color(t.id)}"></i>${esc(t.name)}</li>`).join("")
    + `<li><i style="background:repeating-linear-gradient(45deg,#566473 0 2px,#aab4be 2px 5px)"></i>Borrowed quota</li>`
    + `<li><i style="background:repeating-linear-gradient(-45deg,#d92d20 0 3px,#fbe9e7 3px 7px)"></i>Work thrown away</li>`;
  $("play").addEventListener("click", () => (state.playing ? (stop(), setState({ playing: false })) : play()));
  $("back").addEventListener("click", () => step(-1));
  $("fwd").addEventListener("click", () => step(1));
  $("scrub").addEventListener("input", (e) => { stop(); setState({ playing: false, t: Number(e.target.value) }); });
  for (const r of document.querySelectorAll('input[name="reclaim"]')) r.addEventListener("change", () => setState({ reclaim: r.value === "on" }));
  for (const r of document.querySelectorAll('input[name="borrow"]')) r.addEventListener("change", () => setState({ borrowingLimit: Number(r.value) }));
  $("rate").addEventListener("input", (e) => {
    const v = Number(e.target.value);
    if (Number.isFinite(v) && v >= 0 && v <= 1000) setState({ rate: v });
  });
  $("cards").addEventListener("click", (e) => {
    const c = e.target.closest(".card");
    if (c) setState({ reclaim: c.dataset.reclaim === "on" });
  });
  const g = $("gantt");
  let dragging = false;
  g.addEventListener("pointerdown", (e) => { dragging = true; g.setPointerCapture(e.pointerId); stop(); setState({ playing: false, t: hourAt(e.clientX) }); });
  g.addEventListener("pointermove", (e) => { if (dragging) { const t = hourAt(e.clientX); if (t !== state.t) setState({ t }); } });
  g.addEventListener("pointerup", () => { dragging = false; });
  g.addEventListener("pointercancel", () => { dragging = false; });
  $("scenarios").addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    const n = Number(b.dataset.n);
    stop(); history.replaceState(null, "", `#${SCENARIOS[n].id}`); setState(fresh(n));
  });
  window.addEventListener("hashchange", () => { stop(); setState(fresh(fromHash())); });
  $("ticket").addEventListener("submit", addTicket);
  $("reset").addEventListener("click", () => { stop(); $("form-error").textContent = ""; setState(fresh(state.scenario)); });
  render();
}

init();
