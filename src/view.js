/**
 * Pure view helpers: data in, HTML or SVG text out. No DOM access, so they run under node --test.
 * `ctx` describes the cluster being drawn (GPUs, ticks, teams, clock). It defaults to the lessons; a
 * recording brings its own. Every text that comes from a recording goes through `esc`, and colours come
 * from the context, never from a name.
 */
import { LEARN } from "./scenario.js";

export const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
export const teamName = (id, ctx = LEARN) => ctx.teams.find((t) => t.id === id)?.name ?? id;
export const color = (team, ctx = LEARN) => ctx.teams.find((t) => t.id === team)?.color ?? "#5b6472";
export const clock = (t, ctx = LEARN) => ctx.clock(t);
export const MAX_EXTRA = 12;
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** A stretch of ticks as time a person reads: "6 h", "2 min 30 s". */
export function span(ticks, ctx = LEARN) {
  const s = Math.round(ticks * ctx.tickSeconds);
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  if (h > 0) return m > 0 ? `${h} h ${m} min` : `${h} h`;
  if (m > 0) return sec > 0 ? `${m} min ${sec} s` : `${m} min`;
  return `${sec} s`;
}

/** GPU-ticks as GPU-hours: whole when it is whole, two decimals when the recording is short. */
export function gpuHours(gpuTicks, ctx = LEARN) {
  const v = (gpuTicks * ctx.tickSeconds) / 3600;
  if (Number.isInteger(v)) return String(v);
  return v < 10 ? v.toFixed(2) : v.toFixed(1);
}

export const money = (v) => (Number.isInteger(v) || v >= 100 ? v.toFixed(0) : v.toFixed(2));

/** Why a ticket from the form cannot be added; empty text when it can. */
export function ticketProblem({ team, gpus, hours, arrival }, extraCount, ctx = LEARN) {
  if (!ctx.teams.some((t) => t.id === team)) return "Pick a team from the list.";
  if (!Number.isInteger(gpus) || gpus < 1 || gpus > ctx.gpus) return `GPUs: a whole number from 1 to ${ctx.gpus}.`;
  if (!Number.isInteger(hours) || hours < 1 || hours > ctx.horizon) return `Hours: a whole number from 1 to ${ctx.horizon}.`;
  if (!Number.isInteger(arrival) || arrival < 0 || arrival >= ctx.horizon) return `Arrival: a whole number from 0 to ${ctx.horizon - 1}.`;
  if (extraCount >= MAX_EXTRA) return `At most ${MAX_EXTRA} extra tickets. Reset the scenario to start over.`;
  return "";
}

/* ---------------- time line ---------------- */

export const G = { w: 1000, label: 58, row: 24, top: 26, waitRow: 20, maxGrid: 480 };
export const hourW = (ctx = LEARN) => (G.w - G.label - 6) / ctx.horizon;
const rowH = (gpus) => Math.max(5, Math.min(G.row, G.maxGrid / gpus));
const majorStep = (horizon) => [1, 2, 3, 4, 5, 6, 10, 12, 15, 20, 30, 60].find((n) => horizon / n <= 6) ?? Math.ceil(horizon / 6);

/** Split a run's slots into contiguous bands so one job reads as one block. */
export function bands(slots) {
  const sorted = [...slots].sort((a, b) => a - b);
  const out = [];
  for (const s of sorted) {
    const last = out[out.length - 1];
    if (last && last.to === s - 1) last.to = s; else out.push({ from: s, to: s });
  }
  return out;
}

export function waits(result) {
  const rows = new Map();
  for (const snap of result.snapshots) {
    for (const p of snap.pending) {
      const list = rows.get(p.id) ?? [];
      const last = list[list.length - 1];
      if (last && last.to === snap.t) last.to = snap.t + 1; else list.push({ from: snap.t, to: snap.t + 1, team: p.team });
      rows.set(p.id, list);
    }
  }
  return [...rows.entries()];
}

export function gantt(result, t, ctx = LEARN) {
  const gpus = result.gpus ?? ctx.gpus;
  const row = rowH(gpus), w = hourW(ctx);
  const x = (tick) => G.label + tick * w;
  const waiting = waits(result);
  const gridH = gpus * row;
  const waitTop = G.top + gridH + 30;
  const h = waitTop + Math.max(1, waiting.length) * G.waitRow + 10;
  const major = majorStep(ctx.horizon);
  const everyLabel = row >= 14 ? 1 : Math.ceil(14 / row);
  const parts = [`<svg viewBox="0 0 ${G.w} ${h}" xmlns="http://www.w3.org/2000/svg">
    <defs>
      <pattern id="borrowed" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="2.2" height="6" fill="#fff" opacity="0.5"/></pattern>
      <pattern id="lost" width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(-45)"><rect width="8" height="8" fill="#fbe9e7"/><rect width="3" height="8" fill="#d92d20"/></pattern>
    </defs>`];
  for (let hr = 0; hr <= ctx.horizon; hr += 1) {
    const isMajor = hr % major === 0;
    if (!isMajor && ctx.horizon > 48) continue;
    parts.push(`<line x1="${x(hr)}" x2="${x(hr)}" y1="${G.top}" y2="${G.top + gridH}" stroke="#cdd5dd" stroke-width="${isMajor ? 1 : 0.4}"/>`);
    if (isMajor && hr < ctx.horizon) parts.push(`<text x="${x(hr) + 3}" y="16" font-size="12" fill="#566473">${esc(clock(hr, ctx))}</text>`);
  }
  for (let s = 0; s < gpus; s++) {
    const y = G.top + s * row;
    parts.push(`<rect x="${G.label}" y="${y + 1}" width="${ctx.horizon * w}" height="${Math.max(1, row - 2)}" fill="#e3e8ed" rx="2"/>`);
    if (s % everyLabel === 0) parts.push(`<text x="${G.label - 8}" y="${y + Math.min(16, row)}" font-size="12" text-anchor="end" fill="#566473">GPU ${s + 1}</text>`);
  }
  for (const r of result.runs) {
    for (const b of bands(r.slots)) {
      const y = G.top + b.from * row + 1, bh = Math.max(1, (b.to - b.from + 1) * row - 2), bw = Math.max(1, (r.to - r.from) * w - 1.5);
      parts.push(`<rect x="${x(r.from)}" y="${y}" width="${bw}" height="${bh}" rx="3" fill="${r.evicted ? "url(#lost)" : color(r.team, ctx)}"/>`);
      if (r.evicted) parts.push(`<rect x="${x(r.from)}" y="${y}" width="${bw}" height="${bh}" rx="3" fill="none" stroke="#d92d20" stroke-width="1.5"/>`);
      const n = b.to - b.from + 1;
      if (bw > 62 && bh >= 16) {
        const text = r.evicted ? `${r.workload} lost ${gpuHours((r.to - r.from) * r.slots.length, ctx)} GPU-h` : `${r.workload} · ${n} GPU`;
        const tw = text.length * 7.4 + 12;
        if (r.evicted && bw > tw) parts.push(`<rect x="${x(r.from) + 4}" y="${y + bh / 2 - 11}" width="${tw}" height="22" rx="4" fill="#fff"/>`);
        parts.push(`<text x="${x(r.from) + 10}" y="${y + bh / 2 + 5}" font-size="13.5" font-weight="700" fill="${r.evicted ? "#a11a10" : "#fff"}">${esc(bw > tw ? text : String(r.workload).slice(0, Math.max(1, Math.floor((bw - 14) / 7.4))))}</text>`);
      }
    }
  }
  for (const snap of result.snapshots) {
    for (const s of snap.borrowed) {
      parts.push(`<rect x="${x(snap.t)}" y="${G.top + s * row + 1}" width="${w}" height="${Math.max(1, row - 2)}" fill="url(#borrowed)" pointer-events="none"/>`);
    }
  }
  parts.push(`<text x="${G.label}" y="${waitTop - 9}" font-size="12.5" font-weight="700" fill="#566473">Waiting in the queue</text>`);
  if (waiting.length === 0) parts.push(`<text x="${G.label}" y="${waitTop + 13}" font-size="12.5" fill="#566473">Nobody waits.</text>`);
  waiting.forEach(([id, list], i) => {
    const y = waitTop + i * G.waitRow;
    parts.push(`<text x="${G.label - 8}" y="${y + 13}" font-size="12" text-anchor="end" fill="#566473">${esc(String(id).slice(0, 7))}</text>`);
    for (const seg of list) {
      parts.push(`<rect x="${x(seg.from)}" y="${y + 3}" width="${Math.max(1, (seg.to - seg.from) * w - 1.5)}" height="${G.waitRow - 7}" rx="3" fill="none" stroke="${color(seg.team, ctx)}" stroke-width="2" stroke-dasharray="5 3"/>`);
    }
  });
  // Everything after the playhead is the future: faded, so dragging left really is a rewind.
  const px = x(t + 1);
  parts.push(`<rect x="${px}" y="0" width="${Math.max(0, G.w - px)}" height="${h}" fill="#fafbfc" opacity="0.84" pointer-events="none"/>`);
  parts.push(`<line x1="${px}" x2="${px}" y1="4" y2="${h - 4}" stroke="#17212b" stroke-width="2.5"/>`);
  parts.push(`<circle cx="${px}" cy="6" r="6" fill="#17212b"/>`);
  parts.push("</svg>");
  return parts.join("");
}

/* ---------------- side panel ---------------- */

export const tag = (id, team, ctx = LEARN) => `<span class="tag" style="background:${color(team, ctx)}">${esc(id)}</span>`;

export function sentence(e, ctx = LEARN) {
  const who = tag(e.workload, e.team, ctx);
  const n = plural(e.gpus, "GPU");
  if (e.type === "arrived") return `${who}${esc(teamName(e.team, ctx))} asks for ${n}${e.hours ? ` for ${span(e.hours, ctx)}` : ""}.`;
  if (e.type === "admitted") return `${who}starts on ${n} (${esc(e.how)}).`;
  if (e.type === "finished") return `${who}finishes and frees ${n}.`;
  const why = e.by ? `so ${esc(e.by)} gets its quota` : `(${esc(e.reason ?? "no reason recorded")})`;
  return `${who}is evicted ${why}: ${gpuHours(e.lostGpuHours, ctx)} GPU-hours of work lost.`;
}

/** One bar per team. `limit` is the borrowing limit of the page; without it every team shows its own. */
export function usageBars(snap, limit, ctx = LEARN) {
  const ceiling = (team) => {
    const own = limit ?? team.borrowingLimit;
    return own === null || own === undefined ? ctx.gpus : Math.min(ctx.gpus, team.nominal + own);
  };
  const cells = Math.min(24, Math.max(8, ...ctx.teams.map((team) => Math.max(ceiling(team), snap.used[team.id] ?? 0))));
  return ctx.teams.map((team) => {
    const used = snap.used[team.id] ?? 0;
    const top = ceiling(team);
    const track = Array.from({ length: cells }, (_, i) => {
      const style = i < used ? ` style="background:${color(team.id, ctx)}${i >= team.nominal ? ";opacity:.6" : ""}"` : "";
      return `<b class="${i < team.nominal ? "own" : i < top ? "q" : "out"}"${style}></b>`;
    }).join("");
    return `<div class="bar"><span>${esc(team.name)}</span><span class="track" style="grid-template-columns:repeat(${cells},1fr)">${track}</span><span>${used} / ${team.nominal}</span></div>`;
  }).join("");
}

/* ---------------- outcome cards ---------------- */

export function verdict(result) {
  const evicted = result.workloads.filter((w) => w.evictions > 0);
  if (result.totals.unfinished.length > 0 && evicted.length === 0) return `${result.totals.unfinished.join(", ")} never finishes in this window.`;
  if (evicted.length > 0) return `${evicted.map((w) => w.id).join(", ")} is thrown off its GPUs and starts again from zero.`;
  return result.totals.waitHours > 0 ? "No work is thrown away. Somebody waits instead." : "Nobody waits and nothing is lost.";
}

export function card(title, result, active, key, rate, ctx = LEARN) {
  const last = Math.max(0, ...result.workloads.map((w) => w.finishedAt ?? 0));
  const open = result.totals.unfinished.length;
  const lost = result.totals.lostGpuHours;
  const cost = (lost * ctx.tickSeconds / 3600) * rate;
  const who = result.workloads.filter((w) => w.waited > 0).map((w) => `${w.id} ${span(w.waited, ctx)}`).join(", ") || "nobody";
  return `<button type="button" class="card" data-key="${esc(key)}" aria-pressed="${active}">
    <h3>${esc(title)}</h3><p class="verdict">${esc(verdict(result))}</p>
    <dl>
      <div><dt>Tickets waited</dt><dd>${span(result.totals.waitHours, ctx)}</dd><small>${esc(who)}</small></div>
      <div><dt>GPU-hours thrown away</dt><dd class="${lost > 0 ? "bad" : ""}">${gpuHours(lost, ctx)}</dd></div>
      <div><dt>That work cost</dt><dd class="${lost > 0 ? "bad" : ""}">€${money(cost)}</dd></div>
      <div><dt>GPU-hours idle while a ticket waited</dt><dd>${gpuHours(result.totals.idleGpuHoursWhilePending, ctx)}</dd></div>
      <div><dt>${open > 0 ? "Tickets not finished" : "Last ticket done"}</dt><dd>${open > 0 ? open : esc(clock(last, ctx))}</dd></div>
    </dl></button>`;
}

/* ---------------- recording: how far to trust the model ---------------- */

export function banner(b, ctx) {
  if (!b) return "";
  const rows = b.tickets.map((k) => {
    const at = (v) => (v === null || v === undefined ? "–" : esc(clock(v, ctx)));
    return `<tr><th scope="row">${esc(k.id)}</th><td>${at(k.start.recorded)}</td><td>${at(k.start.model)}</td><td>${at(k.finish.recorded)}</td><td>${at(k.finish.model)}</td><td>${k.evictions.recorded}</td><td>${k.evictions.model}</td><td>${Math.round(k.agree * 100)}%</td></tr>`;
  }).join("");
  const list = b.details.map((d) => `<li>${esc(d)}</li>`).join("");
  return `<p class="fidelity ${esc(b.level)}"><strong>${esc(b.headline)}</strong> ${esc(b.text)}</p>
    ${list ? `<ul class="limits">${list}</ul>` : ""}
    <details><summary>Ticket by ticket: recording against model</summary>
      <div class="scroll"><table><thead><tr><th>Ticket</th><th>Start, recorded</th><th>Start, model</th><th>Done, recorded</th><th>Done, model</th><th>Evictions, recorded</th><th>Evictions, model</th><th>Agreement</th></tr></thead><tbody>${rows}</tbody></table></div>
    </details>`;
}
