/** Pure view helpers: data in, HTML or SVG text out. No DOM access, so they run under node --test. */
import { lostCost } from "./sim.js";
import { CLUSTER, TEAMS } from "./scenario.js";

export const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
export const teamName = (id) => TEAMS.find((t) => t.id === id)?.name ?? id;
export const color = (team) => `var(--${team})`;
export const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
export const clock = (t) => {
  const h = CLUSTER.startHour + t;
  return `${DAYS[Math.floor(h / 24) % 7]} ${String(h % 24).padStart(2, "0")}:00`;
};
export const MAX_EXTRA = 12;

/** Why a ticket from the form cannot be added; empty text when it can. */
export function ticketProblem({ team, gpus, hours, arrival }, extraCount) {
  if (!TEAMS.some((t) => t.id === team)) return "Pick a team from the list.";
  if (!Number.isInteger(gpus) || gpus < 1 || gpus > CLUSTER.gpus) return `GPUs: a whole number from 1 to ${CLUSTER.gpus}.`;
  if (!Number.isInteger(hours) || hours < 1 || hours > CLUSTER.horizon) return `Hours: a whole number from 1 to ${CLUSTER.horizon}.`;
  if (!Number.isInteger(arrival) || arrival < 0 || arrival >= CLUSTER.horizon) return `Arrival: a whole number from 0 to ${CLUSTER.horizon - 1}.`;
  if (extraCount >= MAX_EXTRA) return `At most ${MAX_EXTRA} extra tickets. Reset the scenario to start over.`;
  return "";
}

/* ---------------- time line ---------------- */

export const G = { w: 1000, label: 58, row: 24, top: 26, waitRow: 20 };
export const hourW = (G.w - G.label - 6) / CLUSTER.horizon;
const x = (t) => G.label + t * hourW;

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

export function gantt(result, t) {
  const waiting = waits(result);
  const gridH = CLUSTER.gpus * G.row;
  const waitTop = G.top + gridH + 30;
  const h = waitTop + Math.max(1, waiting.length) * G.waitRow + 10;
  const parts = [`<svg viewBox="0 0 ${G.w} ${h}" xmlns="http://www.w3.org/2000/svg">
    <defs>
      <pattern id="borrowed" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="2.2" height="6" fill="#fff" opacity="0.5"/></pattern>
      <pattern id="lost" width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(-45)"><rect width="8" height="8" fill="#fbe9e7"/><rect width="3" height="8" fill="#d92d20"/></pattern>
    </defs>`];
  for (let hr = 0; hr <= CLUSTER.horizon; hr += 1) {
    const major = hr % 6 === 0;
    parts.push(`<line x1="${x(hr)}" x2="${x(hr)}" y1="${G.top}" y2="${G.top + gridH}" stroke="#cdd5dd" stroke-width="${major ? 1 : 0.4}"/>`);
    if (major && hr < CLUSTER.horizon) parts.push(`<text x="${x(hr) + 3}" y="16" font-size="12" fill="#566473">${esc(clock(hr))}</text>`);
  }
  for (let s = 0; s < CLUSTER.gpus; s++) {
    const y = G.top + s * G.row;
    parts.push(`<rect x="${G.label}" y="${y + 1}" width="${CLUSTER.horizon * hourW}" height="${G.row - 2}" fill="#e3e8ed" rx="2"/>`);
    parts.push(`<text x="${G.label - 8}" y="${y + 16}" font-size="12" text-anchor="end" fill="#566473">GPU ${s + 1}</text>`);
  }
  for (const r of result.runs) {
    for (const b of bands(r.slots)) {
      const y = G.top + b.from * G.row + 1, bh = (b.to - b.from + 1) * G.row - 2, bw = (r.to - r.from) * hourW - 1.5;
      parts.push(`<rect x="${x(r.from)}" y="${y}" width="${bw}" height="${bh}" rx="3" fill="${r.evicted ? "url(#lost)" : color(r.team)}"/>`);
      if (r.evicted) parts.push(`<rect x="${x(r.from)}" y="${y}" width="${bw}" height="${bh}" rx="3" fill="none" stroke="#d92d20" stroke-width="1.5"/>`);
      const n = b.to - b.from + 1;
      if (bw > 62) {
        const text = r.evicted ? `${r.workload} lost ${(r.to - r.from) * r.slots.length} GPU-h` : `${r.workload} · ${n} GPU`;
        const tw = text.length * 7.4 + 12;
        if (r.evicted && bw > tw) parts.push(`<rect x="${x(r.from) + 4}" y="${y + bh / 2 - 11}" width="${tw}" height="22" rx="4" fill="#fff"/>`);
        parts.push(`<text x="${x(r.from) + 10}" y="${y + bh / 2 + 5}" font-size="13.5" font-weight="700" fill="${r.evicted ? "#a11a10" : "#fff"}">${esc(bw > tw ? text : r.workload)}</text>`);
      }
    }
  }
  for (const snap of result.snapshots) {
    for (const s of snap.borrowed) {
      parts.push(`<rect x="${x(snap.t)}" y="${G.top + s * G.row + 1}" width="${hourW}" height="${G.row - 2}" fill="url(#borrowed)" pointer-events="none"/>`);
    }
  }
  parts.push(`<text x="${G.label}" y="${waitTop - 9}" font-size="12.5" font-weight="700" fill="#566473">Waiting in the queue</text>`);
  if (waiting.length === 0) parts.push(`<text x="${G.label}" y="${waitTop + 13}" font-size="12.5" fill="#566473">Nobody waits.</text>`);
  waiting.forEach(([id, list], i) => {
    const y = waitTop + i * G.waitRow;
    parts.push(`<text x="${G.label - 8}" y="${y + 13}" font-size="12" text-anchor="end" fill="#566473">${esc(id)}</text>`);
    for (const seg of list) {
      parts.push(`<rect x="${x(seg.from)}" y="${y + 3}" width="${(seg.to - seg.from) * hourW - 1.5}" height="${G.waitRow - 7}" rx="3" fill="none" stroke="${color(seg.team)}" stroke-width="2" stroke-dasharray="5 3"/>`);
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

export function sentence(e) {
  const tag = `<span class="tag" style="background:${color(e.team)}">${esc(e.workload)}</span>`;
  if (e.type === "arrived") return `${tag}${esc(teamName(e.team))} asks for ${e.gpus} GPU${e.gpus > 1 ? "s" : ""} for ${e.hours} h.`;
  if (e.type === "admitted") return `${tag}starts on ${e.gpus} GPU${e.gpus > 1 ? "s" : ""} (${esc(e.how)}).`;
  if (e.type === "finished") return `${tag}finishes and frees ${e.gpus} GPU${e.gpus > 1 ? "s" : ""}.`;
  return `${tag}is evicted so ${esc(e.by)} gets its quota: ${e.lostGpuHours} GPU-hours of work lost.`;
}

export function usageBars(snap, limit) {
  return TEAMS.map((team) => {
    const used = snap.used[team.id] ?? 0;
    const cells = Array.from({ length: 8 }, (_, i) => {
      const style = i < used ? ` style="background:${color(team.id)}${i >= team.nominal ? ";opacity:.6" : ""}"` : "";
      return `<b class="${i >= team.nominal && i < team.nominal + limit ? "q" : ""}"${style}></b>`;
    }).join("");
    return `<div class="bar"><span>${esc(team.name)}</span><span class="track">${cells}</span><span>${used} / ${team.nominal}</span></div>`;
  }).join("");
}

/* ---------------- outcome cards ---------------- */

export function verdict(result) {
  const evicted = result.workloads.filter((w) => w.evictions > 0);
  if (result.totals.unfinished.length > 0 && evicted.length === 0) return `${result.totals.unfinished.join(", ")} never finishes in this window.`;
  if (evicted.length > 0) return `${evicted.map((w) => w.id).join(", ")} is thrown off its GPUs and starts again from zero.`;
  return result.totals.waitHours > 0 ? "No work is thrown away. Somebody waits instead." : "Nobody waits and nothing is lost.";
}

export function card(title, result, active, reclaim, rate) {
  const last = Math.max(0, ...result.workloads.map((w) => w.finishedAt ?? 0));
  const open = result.totals.unfinished.length;
  const lost = result.totals.lostGpuHours;
  const who = result.workloads.filter((w) => w.waited > 0).map((w) => `${w.id} ${w.waited} h`).join(", ") || "nobody";
  return `<button type="button" class="card" data-reclaim="${reclaim ? "on" : "off"}" aria-pressed="${active}">
    <h3>${esc(title)}</h3><p class="verdict">${esc(verdict(result))}</p>
    <dl>
      <div><dt>Hours tickets waited</dt><dd>${result.totals.waitHours}</dd><small>${esc(who)}</small></div>
      <div><dt>GPU-hours thrown away</dt><dd class="${lost > 0 ? "bad" : ""}">${lost}</dd></div>
      <div><dt>That work cost</dt><dd class="${lost > 0 ? "bad" : ""}">€${lostCost(result.totals, rate).toFixed(0)}</dd></div>
      <div><dt>GPU-hours idle while a ticket waited</dt><dd>${result.totals.idleGpuHoursWhilePending}</dd></div>
      <div><dt>${open > 0 ? "Tickets not finished" : "Last ticket done"}</dt><dd>${open > 0 ? open : esc(clock(last))}</dd></div>
    </dl></button>`;
}

