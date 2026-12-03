/** Page wiring: state in, HTML out. All numbers come from `modes.js`; nothing is computed here but layout. */
import { SCENARIOS, DEFAULT_RATE } from "./scenario.js";
import { learnPage, recordingPage } from "./modes.js";
import { parseRecording, LIMITS } from "./recording.js";
import { RECORDED_RULES } from "./whatif.js";
import { G, hourW, esc, color, clock, span, gantt, sentence, usageBars, card, banner, tag, ticketProblem } from "./view.js";

const $ = (id) => document.getElementById(id);
const PLAY_MS = 420;
const SAMPLE = { hash: "lab", url: "recordings/lab-reclaim.json", title: "Lab recording" };

const scenarioFromHash = () => Math.max(0, SCENARIOS.findIndex((s) => s.id === location.hash.slice(1)));
const learn = (n) => ({ source: "learn", scenario: n, ...SCENARIOS[n].policy, extra: Object.freeze([]), t: 0, playing: false, recording: null });
const replaying = (recording, title) => ({ source: "recording", recording, title, view: "recorded", rules: RECORDED_RULES, t: 0, playing: false });
let state = Object.freeze({ rate: DEFAULT_RATE, notice: "", ...learn(scenarioFromHash()) });
let timer = null;

const page = (s) => (s.source === "recording" ? recordingPage(s.recording, s) : learnPage(s));

function setState(patch) {
  state = Object.freeze({ ...state, ...patch });
  render();
}

/* ---------------- render ---------------- */

const picks = (name, rule) => `<legend>${esc(rule.legend)}</legend>` + rule.options.map(([value, label]) =>
  `<label class="pick"><input type="radio" name="${name}" value="${esc(value)}"${value === rule.value ? " checked" : ""}><span>${esc(label)}</span></label>`).join("");

function render() {
  const p = page(state);
  const { ctx } = p;
  const t = Math.min(state.t, ctx.horizon - 1);
  const shown = p.cards.find((c) => c.key === p.active) ?? p.cards[0];
  const snap = shown.result.snapshots[t];
  $("question").textContent = p.question;
  $("lede").textContent = p.lede;
  $("notice").textContent = state.notice;
  $("scenarios").innerHTML = SCENARIOS.map((x, i) =>
    `<button type="button" data-n="${i}" aria-pressed="${state.source === "learn" && i === state.scenario}">${String(i + 1).padStart(2, "0")} ${esc(x.title)}</button>`).join("")
    + `<button type="button" data-sample aria-pressed="${state.source === "recording" && state.title === SAMPLE.title}">${esc(SAMPLE.title)}</button>`
    + (state.source === "recording" && state.title !== SAMPLE.title ? `<button type="button" aria-pressed="true">${esc(state.title)}</button>` : "");
  $("rule-reclaim").innerHTML = picks("reclaim", p.rules.reclaim);
  $("rule-borrow").innerHTML = picks("borrow", p.rules.borrow);
  $("banner").innerHTML = banner(p.banner, ctx);
  $("banner").hidden = !p.banner;
  $("gantt").innerHTML = gantt(shown.result, t, ctx);
  $("showing").textContent = `Showing: ${shown.title}`;
  $("scrub").max = String(ctx.horizon - 1);
  $("scrub").value = String(t);
  $("back").textContent = `−${span(1, ctx)}`;
  $("fwd").textContent = `+${span(1, ctx)}`;
  $("clock").textContent = ctx.mode === "learn" ? `${clock(t, ctx)} · hour ${t}` : `${clock(t, ctx)} UTC`;
  $("play").textContent = state.playing ? "Pause" : "Play";
  $("legend").innerHTML = ctx.teams.map((team) => `<li><i style="background:${color(team.id, ctx)}"></i>${esc(team.name)}</li>`).join("")
    + `<li><i style="background:repeating-linear-gradient(45deg,#566473 0 2px,#aab4be 2px 5px)"></i>Borrowed quota</li>`
    + `<li><i style="background:repeating-linear-gradient(-45deg,#d92d20 0 3px,#fbe9e7 3px 7px)"></i>Work thrown away</li>`;
  $("now-title").textContent = `${clock(t, ctx)}, ${snap.idle} GPU${snap.idle === 1 ? "" : "s"} idle`;
  $("step-title").textContent = ctx.mode === "learn" ? "This hour" : `These ${span(1, ctx)}`;
  $("usage").innerHTML = usageBars(snap, p.barLimit, ctx);
  $("events").innerHTML = snap.events.length
    ? snap.events.map((e) => `<li class="${esc(e.type)}">${sentence(e, ctx)}</li>`).join("")
    : `<li class="empty">Nothing changes.</li>`;
  $("pending").innerHTML = snap.pending.length
    ? snap.pending.map((w) => `<li>${tag(w.id, w.team, ctx)}${w.gpus} GPUs, waiting ${span(w.waited, ctx)}${w.why ? ` (${esc(w.why)})` : ""}</li>`).join("")
    : `<li class="empty">Nobody.</li>`;
  $("cards").innerHTML = p.cards.map((c) => card(c.title, c.result, c.key === p.active, c.key, state.rate, ctx)).join("");
  $("add").hidden = !p.canAdd;
  $("footer").textContent = p.footer;
  if (p.canAdd && $("t-team").options.length === 0) $("t-team").innerHTML = ctx.teams.map((team) => `<option value="${esc(team.id)}">${esc(team.name)}</option>`).join("");
}

/* ---------------- events ---------------- */

const horizon = () => page(state).ctx.horizon;
function stop() { if (timer) clearInterval(timer); timer = null; }
function play() {
  stop();
  const end = horizon() - 1;
  setState({ playing: true, t: state.t >= end ? 0 : state.t });
  timer = setInterval(() => {
    if (state.t >= end) { stop(); setState({ playing: false }); return; }
    setState({ t: state.t + 1 });
  }, PLAY_MS);
}
const step = (d) => { stop(); setState({ playing: false, t: Math.min(horizon() - 1, Math.max(0, state.t + d)) }); };

function tickAt(clientX) {
  const svg = $("gantt").querySelector("svg");
  if (!svg) return state.t;
  const { ctx } = page(state);
  const box = svg.getBoundingClientRect();
  const vx = ((clientX - box.left) / box.width) * G.w;
  return Math.min(ctx.horizon - 1, Math.max(0, Math.floor((vx - G.label) / hourW(ctx))));
}

function pick(name, value) {
  stop();
  if (state.source === "learn") {
    setState(name === "reclaim" ? { playing: false, reclaim: value === "on" } : { playing: false, borrowingLimit: Number(value) });
    return;
  }
  setState({ playing: false, rules: Object.freeze({ ...state.rules, [name]: value }), view: "whatif" });
}

function chooseCard(key) {
  if (state.source === "learn") setState({ reclaim: key === "on" });
  else setState({ view: key });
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

function openRecording(text, title) {
  stop();
  try {
    const next = replaying(parseRecording(text), title);
    page(next); // anything the model cannot handle fails here, before the page changes
    setState({ notice: "", ...next });
  } catch (error) {
    setState({ notice: `Could not open ${title}: ${error.message}` });
  }
}

async function openSample() {
  try {
    const response = await fetch(SAMPLE.url);
    if (!response.ok) throw new Error(`the server answered ${response.status}`);
    openRecording(await response.text(), SAMPLE.title);
    history.replaceState(null, "", `#${SAMPLE.hash}`);
  } catch (error) {
    setState({ notice: `Could not load the lab recording: ${error.message}` });
  }
}

async function openFile(file) {
  if (!file) return;
  if (file.size > LIMITS.bytes) { setState({ notice: `Could not open ${file.name}: the file is larger than ${LIMITS.bytes / 1024 / 1024} MB.` }); return; }
  openRecording(await file.text(), file.name);
  history.replaceState(null, "", "#");
}

function route() {
  stop();
  if (location.hash.slice(1) === SAMPLE.hash) openSample();
  else setState({ notice: "", ...learn(scenarioFromHash()) });
}

function init() {
  $("play").addEventListener("click", () => (state.playing ? (stop(), setState({ playing: false })) : play()));
  $("back").addEventListener("click", () => step(-1));
  $("fwd").addEventListener("click", () => step(1));
  $("scrub").addEventListener("input", (e) => { stop(); setState({ playing: false, t: Number(e.target.value) }); });
  $("rules").addEventListener("change", (e) => {
    if (e.target.name === "reclaim" || e.target.name === "borrow") pick(e.target.name, e.target.value);
  });
  $("rate").addEventListener("input", (e) => {
    const v = Number(e.target.value);
    if (Number.isFinite(v) && v >= 0 && v <= 1000) setState({ rate: v });
  });
  $("cards").addEventListener("click", (e) => {
    const c = e.target.closest(".card");
    if (c) chooseCard(c.dataset.key);
  });
  const g = $("gantt");
  let dragging = false;
  g.addEventListener("pointerdown", (e) => { dragging = true; g.setPointerCapture(e.pointerId); stop(); setState({ playing: false, t: tickAt(e.clientX) }); });
  g.addEventListener("pointermove", (e) => { if (dragging) { const t = tickAt(e.clientX); if (t !== state.t) setState({ t }); } });
  g.addEventListener("pointerup", () => { dragging = false; });
  g.addEventListener("pointercancel", () => { dragging = false; });
  $("scenarios").addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    if (b.dataset.sample !== undefined) { openSample(); return; }
    if (b.dataset.n === undefined) return;
    const n = Number(b.dataset.n);
    stop(); history.replaceState(null, "", `#${SCENARIOS[n].id}`); setState({ notice: "", ...learn(n) });
  });
  $("file").addEventListener("change", (e) => { openFile(e.target.files[0]); e.target.value = ""; });
  window.addEventListener("hashchange", route);
  $("ticket").addEventListener("submit", addTicket);
  $("reset").addEventListener("click", () => { stop(); $("form-error").textContent = ""; setState(learn(state.scenario)); });
  render();
  if (location.hash.slice(1) === SAMPLE.hash) openSample();
}

init();
