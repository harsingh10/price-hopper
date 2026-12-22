// =====================================================================
// Price Hopper – model benchmark page (benchmark.html)
// Runs bench/tasks.json through the same verifier the popup uses
// (llm-core.js + VerifyGemini.js), streamed, and shows success, valid-JSON
// rate, latency and cost per model as a table. The last run is saved.
// Same scoring as bench/run.js.
// =====================================================================
"use strict";

// Prices: USD per 1M tokens, Gemini API paid tier, https://ai.google.dev/gemini-api/docs/pricing (Dec 2026)
const MODELS = [
  { id: "gemini", label: "Gemini 3.5 Flash-Lite", model: "gemini-3.5-flash-lite", priceIn: 0.30, priceOut: 2.50, timeoutMs: 30000 },
  { id: "gemma",  label: "Gemma 4 26B A4B",       model: "gemma-4-26b-a4b-it",    priceIn: 0,    priceOut: 0,    timeoutMs: 120000 }
];
const RPM = 14;                  // the free tier allows 15 requests a minute per model
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let TASKS = [];
let state = { at: null, results: {} };   // results[id] = { rows: [...] }
let running = false, stopAsked = false;

// ---- scoring (same as bench/run.js) -------------------------------------------
function rowOf(task, out) {
  const r = out.result, e = task.expected;
  const replied = out.attempts.some((a) => !a.transport_error);
  const last = out.attempts.at(-1);
  return {
    id: task.id, category: task.category,
    correct: !!r && r.same_product === e.same_product && r.recommendation === e.recommendation,
    accessory: task.category === "accessory" ? (!!r && r.recommendation === "reject") : null,
    false_reject: e.recommendation === "accept" && !!r && r.recommendation === "reject",
    exact_task: e.recommendation === "accept",
    replied, ok: out.ok, valid_first_try: out.valid_first_try, attempts: out.attempts.length,
    latency_ms: out.latency_ms, ttft_ms: out.ttft_ms, usage: out.usage,
    got: r ? `${r.recommendation}/${r.match_type}` : null, reason: r?.reason || "",
    error: out.ok ? "" : (last?.transport_error || (last?.errors || []).slice(0, 2).join("; "))
  };
}

function quantile(xs, q) {
  if (!xs.length) return NaN;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.ceil(q * s.length) - 1)];
}

function stats(m, rows) {
  const n = rows.length, replied = rows.filter((x) => x.replied), nr = replied.length;
  const acc = rows.filter((x) => x.accessory !== null), exact = rows.filter((x) => x.exact_task);
  const tin = rows.reduce((a, x) => a + (x.usage?.input_tokens || 0), 0), tout = rows.reduce((a, x) => a + (x.usage?.output_tokens || 0), 0);
  const cost = (tin * m.priceIn + tout * m.priceOut) / 1e6;
  return {
    n, nr,
    passed: rows.filter((x) => x.correct).length,
    passedReplied: replied.filter((x) => x.correct).length,
    accOk: acc.filter((x) => x.accessory).length, accN: acc.length,
    falseRej: exact.filter((x) => x.false_reject).length, exactN: exact.length,
    apiErr: n - nr,
    first: replied.filter((x) => x.valid_first_try).length,
    final: replied.filter((x) => x.ok).length,
    ttft: quantile(replied.map((x) => x.ttft_ms).filter((v) => v != null), 0.5),
    p50: quantile(replied.map((x) => x.latency_ms), 0.5),
    p95: quantile(replied.map((x) => x.latency_ms), 0.95),
    tinAvg: n ? tin / n : 0, toutAvg: n ? tout / n : 0,
    cost, per1k: n ? (cost / n) * 1000 : NaN
  };
}

const pct = (a, b) => (b ? `${Math.round((100 * a) / b)}%` : "–");
const sec = (ms) => (Number.isFinite(ms) ? `${(ms / 1000).toFixed(ms < 10000 ? 2 : 1)} s` : "–");
const usd = (x, d) => (Number.isFinite(x) ? `$${x.toFixed(d)}` : "–");

// Columns: label, value text, number used to pick the winner, whether higher wins
const COLS = [
  ["Success", (s) => `${pct(s.passed, s.n)} <small>(${s.passed}/${s.n})</small>`, (s) => s.passed / (s.n || 1), true],
  ["Accuracy when replied", (s) => `${pct(s.passedReplied, s.nr)} <small>(${s.passedReplied}/${s.nr})</small>`, (s) => s.passedReplied / (s.nr || 1), true],
  ["Accessories rejected", (s) => pct(s.accOk, s.accN), (s) => s.accOk / (s.accN || 1), true],
  ["Valid JSON, 1st try", (s) => `${pct(s.first, s.nr)} <small>(${s.first}/${s.nr})</small>`, (s) => s.first / (s.nr || 1), true],
  ["Valid JSON, after retry", (s) => `${pct(s.final, s.nr)} <small>(${s.final}/${s.nr})</small>`, (s) => s.final / (s.nr || 1), true],
  ["API errors", (s) => `${s.apiErr}/${s.n}`, (s) => s.apiErr, false],
  ["First token p50", (s) => sec(s.ttft), (s) => s.ttft, false],
  ["Latency p50", (s) => sec(s.p50), (s) => s.p50, false],
  ["Latency p95", (s) => sec(s.p95), (s) => s.p95, false],
  ["Avg tokens in / out", (s) => `${Math.round(s.tinAvg)} / ${Math.round(s.toutAvg)}`, null, false],
  ["Cost per run", (s) => usd(s.cost, 4), (s) => s.cost, false],
  ["Cost per 1k checks", (s) => usd(s.per1k, 2), (s) => s.per1k, false]
];

function renderTable() {
  const ms = MODELS.filter((m) => state.results[m.id]?.rows.length);
  const table = $("#table");
  if (!ms.length) { table.innerHTML = ""; $("#copy").disabled = true; return; }
  const st = Object.fromEntries(ms.map((m) => [m.id, stats(m, state.results[m.id].rows)]));
  let html = `<tr><th>Measure</th>${ms.map((m) => `<th>${esc(m.label)}<br><small>${esc(m.model)}</small></th>`).join("")}</tr>`;
  for (const [label, fmt, num, higher] of COLS) {
    let best = null;
    if (num && ms.length > 1) {
      const vals = ms.map((m) => num(st[m.id])).filter(Number.isFinite);
      if (vals.length === ms.length && new Set(vals).size > 1) best = higher ? Math.max(...vals) : Math.min(...vals);
    }
    html += `<tr><td>${label}</td>${ms.map((m) => `<td class="${best !== null && num(st[m.id]) === best ? "win" : ""}">${fmt(st[m.id])}</td>`).join("")}</tr>`;
  }
  table.innerHTML = html;
  $("#copy").disabled = running;
}

function renderGrid() {
  const ms = MODELS.filter((m) => state.results[m.id]);
  let html = `<tr><th>Task</th><th>Expected</th>${ms.map((m) => `<th>${esc(m.label)}</th>`).join("")}<th class="title">Listing checked</th></tr>`;
  for (const t of TASKS) {
    html += `<tr><td>${esc(t.id)}</td><td>${esc(t.expected.recommendation)}</td>`;
    for (const m of ms) {
      const r = state.results[m.id].rows.find((x) => x.id === t.id);
      if (!r) { html += `<td><span class="cell wait">·</span></td>`; continue; }
      const cls = !r.replied ? "err" : r.correct ? "pass" : "fail";
      const tip = !r.replied ? `No reply: ${r.error}` : `Got ${r.got}${r.attempts > 1 ? " (after retry)" : ""} · ${sec(r.latency_ms)}\n${r.reason}`;
      html += `<td title="${esc(tip)}"><span class="cell ${cls}">${!r.replied ? "!" : r.correct ? "✓" : "✗"}</span></td>`;
    }
    html += `<td class="title">${esc(t.candidate.title)}</td></tr>`;
  }
  $("#grid").innerHTML = html + `<tr><td colspan="${3 + ms.length}" class="title">✓ right · ✗ wrong · ! no reply from the API · hover a cell for the model's answer</td></tr>`;
}

function renderWhen() {
  $("#when").textContent = state.at
    ? `${running ? "Running" : "Last run"}: ${new Date(state.at).toLocaleString()} · ${TASKS.length} pairs · replies streamed · green = better of the two`
    : 'No run yet. Click "Run benchmark" (about 3–5 minutes; both models run side by side).';
}
const renderAll = () => { renderTable(); renderGrid(); renderWhen(); };

// ---- live lanes ---------------------------------------------------------------
function lane(m) {
  const el = document.createElement("div");
  el.className = "lane";
  el.innerHTML = `<h3><span>${esc(m.label)}</span><span class="count">0/${TASKS.length}</span></h3>
    <div class="bar"><i style="width:0%"></i></div>
    <div class="task">Waiting…</div><pre class="stream"></pre><div class="last"></div>`;
  $("#live").append(el);
  return {
    task(i, t, attempt) { el.querySelector(".task").textContent = `${t.id}${attempt > 1 ? " (retry after a validation error)" : ""}: ${t.candidate.title}`; },
    stream(text) { const p = el.querySelector(".stream"); p.textContent = text; p.scrollTop = p.scrollHeight; },
    done(i, row) {
      el.querySelector(".count").textContent = `${i}/${TASKS.length}`;
      el.querySelector(".bar > i").style.width = `${(100 * i) / TASKS.length}%`;
      el.querySelector(".last").innerHTML = !row.replied ? `<span class="cell err">!</span> ${esc(row.id)}: no reply (${esc(row.error.slice(0, 80))})`
        : `<span class="cell ${row.correct ? "pass" : "fail"}">${row.correct ? "✓" : "✗"}</span> ${esc(row.id)}: ${esc(row.got)} · ${sec(row.latency_ms)}`;
    },
    finish(msg) { el.querySelector(".task").textContent = msg; }
  };
}

async function runModel(m, apiKey) {
  const ui = lane(m);
  const rows = state.results[m.id].rows;
  let nextAt = 0;
  for (const [i, task] of TASKS.entries()) {
    if (stopAsked) { ui.finish(`Stopped after ${i} of ${TASKS.length}.`); return; }
    const wait = Math.max(0, nextAt - Date.now());
    if (wait) { ui.task(i, { id: "pacing", candidate: { title: `waiting ${Math.ceil(wait / 1000)} s for the free tier's per-minute limit` } }, 1); await sleep(wait); }
    if (stopAsked) { ui.finish(`Stopped after ${i} of ${TASKS.length}.`); return; }
    ui.task(i, task, 1); ui.stream("");
    const started = Date.now();
    const out = await PH_LLM.verifyWithGemini(task, {
      apiKey, model: m.model, timeoutMs: m.timeoutMs,
      onToken: (piece, info) => { if (info.attempt > 1 && info.text === piece) ui.task(i, task, info.attempt); ui.stream(info.text); }
    });
    nextAt = started + Math.max(1, out.attempts.length) * (60000 / RPM);
    const row = rowOf(task, out);
    rows.push(row);
    ui.done(i + 1, row);
    renderAll();
  }
  ui.finish(`Done: ${TASKS.length} of ${TASKS.length}.`);
}

async function run() {
  const { llm } = await chrome.storage.local.get("llm");
  const apiKey = llm?.apiKey;
  if (!apiKey) { $("#status").textContent = 'No Gemini API key yet. In the popup, open "AI match check", choose Gemini and paste your key.'; return; }
  const chosen = MODELS.filter((m) => $(`#m-${m.id}`).checked);
  if (!chosen.length) { $("#status").textContent = "Tick at least one model."; return; }

  running = true; stopAsked = false;
  $("#run").disabled = true; $("#stop").hidden = false; $("#stop").disabled = false; $("#copy").disabled = true;
  $("#status").textContent = "Running. Keep this tab open. Product titles and prices from the task set are sent to Google.";
  $("#live").innerHTML = "";
  state = { at: Date.now(), results: Object.fromEntries(chosen.map((m) => [m.id, { rows: [] }])) };
  renderAll();

  await Promise.all(chosen.map((m) => runModel(m, apiKey)));   // separate per-model limits, so side by side

  running = false;
  $("#run").disabled = false; $("#stop").hidden = true;
  $("#status").textContent = stopAsked ? "Stopped. The table shows the checks that finished." : "Done. Saved, so the table is here next time you open this page.";
  await chrome.storage.local.set({ benchLast: state });
  renderAll();
}

function markdown() {
  const ms = MODELS.filter((m) => state.results[m.id]?.rows.length);
  const st = ms.map((m) => stats(m, state.results[m.id].rows));
  const strip = (h) => h.replace(/<[^>]+>/g, "");
  const lines = [
    `Run ${new Date(state.at).toISOString().slice(0, 16).replace("T", " ")} · ${TASKS.length} pairs · streamed · Price Hopper benchmark page`, "",
    `| Model | ${COLS.map((c) => c[0]).join(" | ")} |`,
    `|---|${COLS.map(() => "---").join("|")}|`,
    ...ms.map((m, i) => `| ${m.label} (\`${m.model}\`) | ${COLS.map((c) => strip(c[1](st[i]))).join(" | ")} |`),
    "", "Cost: Gemini API paid-tier prices per 1M tokens (Dec 2026): Flash-Lite $0.30 in / $2.50 out; Gemma 4 free. Latency excludes free-tier pacing waits."
  ];
  return lines.join("\n");
}

// ---- start ----------------------------------------------------------------------
(async function init() {
  $("#models").innerHTML = MODELS.map((m) => `<label><input type="checkbox" id="m-${m.id}" checked> ${esc(m.label)} <small>${esc(m.model)}</small></label>`).join("");
  TASKS = await (await fetch(chrome.runtime.getURL("bench/tasks.json"))).json();
  const { benchLast } = await chrome.storage.local.get("benchLast");
  if (benchLast?.results) state = benchLast;
  renderAll();
  $("#run").addEventListener("click", run);
  $("#stop").addEventListener("click", () => { stopAsked = true; $("#stop").disabled = true; $("#status").textContent = "Stopping after the checks in progress…"; });
  $("#copy").addEventListener("click", async () => {
    await navigator.clipboard.writeText(markdown());
    $("#copy").textContent = "Copied"; setTimeout(() => ($("#copy").textContent = "Copy table as Markdown"), 1500);
  });
})();
