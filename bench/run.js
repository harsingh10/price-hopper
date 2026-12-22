#!/usr/bin/env node
// =====================================================================
// Baseline benchmark: run the task set through each verifier and print
// success, valid-JSON rate, latency and cost as a short table.
//
//   node bench/run.js                                       # rules + gemini + gemma (keys from .env)
//   node bench/run.js --providers rules,gemini,gemma
//   node bench/run.js --providers gemini,gemma --repeat 3
//   node bench/run.js --verbose        # also print every request/response/parse/validate step
//
// Logs: the console shows one line per check plus warnings and errors. The full
// log (every step, raw replies included) goes to bench/results/<time>.log.
//
// Env (all optional except the key for Gemini):
//   GEMINI_API_KEY, GEMINI_MODEL (gemini-3.5-flash-lite), GEMINI_THINKING_BUDGET, GEMINI_ENDPOINT
//   GEMINI_PRICE_IN / GEMINI_PRICE_OUT   USD per 1M tokens. Default 0.30 / 2.50 = gemini-3.5-flash-lite,
//                                        paid tier, from https://ai.google.dev/gemini-api/docs/pricing (Dec 2026)
//   GEMINI_RPM (14)    requests per minute to stay under; free tier is 15. Waiting is not counted as latency.
//   GEMMA_MODEL (gemma-4-26b-a4b-it), GEMMA_THINKING ("minimal"; "default" = model's own long thinking),
//   GEMMA_RPM (14), GEMMA_PRICE_IN / GEMMA_PRICE_OUT (default 0 / 0: Gemma 4 is free of charge on the
//   Gemini API, which has no paid tier for it)    Gemma runs through the same Gemini API key.
// =====================================================================
"use strict";
const fs = require("fs");
const path = require("path");
const vm = require("vm");

// Load GEMINI_API_KEY etc. from the project's .env, if there is one (Node 21.7+).
// Values already set in the shell win.
try { process.loadEnvFile(path.join(__dirname, "..", ".env")); } catch (e) { if (e.code !== "ENOENT") throw e; }
const { verifyWithGemini, GEMINI_DEFAULTS } = require("../ProductAuthentication/VerifyGemini.js");

// ---- args -------------------------------------------------------------
const args = Object.fromEntries(
  process.argv.slice(2).join(" ").split(/--/).filter(Boolean).map((s) => { const [k, ...v] = s.trim().split(/\s+/); return [k, v.join(" ") || true]; })
);
const PROVIDERS = String(args.providers || "rules,gemini,gemma").split(",").map((s) => s.trim());
const REPEAT = Math.max(1, parseInt(args.repeat || "1", 10));
const TASKS = JSON.parse(fs.readFileSync(path.join(__dirname, args.tasks || "tasks.json"), "utf8"));

// ---- current rule-based matcher (popup.js assess), as the baseline ---------
function loadRules() {
  const src = fs.readFileSync(path.join(__dirname, "..", "popup.js"), "utf8");
  const pending = new Promise(() => {});
  const ctx = vm.createContext({
    console, URL, setTimeout, clearTimeout,
    document: { getElementById: () => ({}), createElement: () => ({}) },
    chrome: { storage: { local: { get: () => pending, set: () => pending } }, tabs: { query: () => pending } }
  });
  vm.runInContext(src, ctx);
  const { assess, shortenTitle } = vm.runInContext("({ assess, shortenTitle })", ctx);
  return async (pair) => {
    const t0 = performance.now();
    const ref = { full: pair.reference.title, short: shortenTitle(pair.reference.title) };
    const a = assess(ref, pair.candidate.title, { refPrice: pair.reference.price }, pair.candidate.price);
    const rec = a.level === "exact" ? "accept" : a.level === "similar" ? "show_with_warning" : "reject";
    return {
      ok: true, valid_first_try: true, latency_ms: performance.now() - t0, usage: { input_tokens: 0, output_tokens: 0 }, attempts: [],
      result: { same_product: a.level === "exact", match_type: a.why === "accessory" ? "accessory" : null, recommendation: rec, reason: a.why || a.reasons.join("; ") }
    };
  };
}

// Prices: USD per 1M tokens, Gemini API paid tier, https://ai.google.dev/gemini-api/docs/pricing (read Dec 2026).
// The defaults only apply to the default models; another model needs its own price via env (else "set price").
const priceOf = (env, model, dflt, isDefaultModel) => process.env[env] ? parseFloat(process.env[env]) : isDefaultModel ? dflt : null;
const geminiModel = process.env.GEMINI_MODEL || GEMINI_DEFAULTS.model;
const gemini = {
  model: geminiModel,
  priceIn: priceOf("GEMINI_PRICE_IN", geminiModel, 0.30, geminiModel === "gemini-3.5-flash-lite"),
  priceOut: priceOf("GEMINI_PRICE_OUT", geminiModel, 2.50, geminiModel === "gemini-3.5-flash-lite")
};
const gemmaModel = process.env.GEMMA_MODEL || "gemma-4-26b-a4b-it";
const gemma = {
  model: gemmaModel,
  thinking: process.env.GEMMA_THINKING || "minimal",
  priceIn: priceOf("GEMMA_PRICE_IN", gemmaModel, 0, /^gemma-4-/.test(gemmaModel)),
  priceOut: priceOf("GEMMA_PRICE_OUT", gemmaModel, 0, /^gemma-4-/.test(gemmaModel))
};

function makeRunner(name) {
  if (name === "rules") return { label: "Rules (current popup.js)", run: loadRules(), cost: () => 0 };
  if (name === "gemini") {
    if (!process.env.GEMINI_API_KEY) throw new Error("GEMINI_API_KEY is not set");
    const opts = {
      apiKey: process.env.GEMINI_API_KEY, model: gemini.model,
      ...(process.env.GEMINI_ENDPOINT && { endpoint: process.env.GEMINI_ENDPOINT }),
      ...(process.env.GEMINI_THINKING_BUDGET !== undefined && { thinkingBudget: parseInt(process.env.GEMINI_THINKING_BUDGET, 10) })
    };
    return {
      label: `Gemini ${gemini.model}`,
      rpm: parseFloat(process.env.GEMINI_RPM || "14"),
      run: (pair, log) => verifyWithGemini(pair, { ...opts, log }),
      cost: (u) => (gemini.priceIn === null || gemini.priceOut === null ? NaN : (u.input_tokens * gemini.priceIn + u.output_tokens * gemini.priceOut) / 1e6)
    };
  }
  if (name === "gemma") {
    if (!process.env.GEMINI_API_KEY) throw new Error("GEMINI_API_KEY is not set (Gemma uses the Gemini API key)");
    const opts = {
      apiKey: process.env.GEMINI_API_KEY, model: gemma.model, timeoutMs: 120000,
      thinkingLevel: gemma.thinking === "default" ? null : gemma.thinking,
      ...(process.env.GEMINI_ENDPOINT && { endpoint: process.env.GEMINI_ENDPOINT })
    };
    return {
      label: `Gemma ${gemma.model} (thinking: ${gemma.thinking})`,
      rpm: parseFloat(process.env.GEMMA_RPM || "14"),
      run: (pair, log) => verifyWithGemini(pair, { ...opts, log }),
      cost: (u) => (gemma.priceIn === null || gemma.priceOut === null ? NaN : (u.input_tokens * gemma.priceIn + u.output_tokens * gemma.priceOut) / 1e6)
    };
  }
  throw new Error(`Unknown provider "${name}"`);
}

// ---- scoring ------------------------------------------------------------
function score(task, out) {
  const r = out.result, e = task.expected;
  const correct = !!r && r.same_product === e.same_product && r.recommendation === e.recommendation;
  return {
    correct,
    match_type_ok: !!r && r.match_type === e.match_type,
    accessory_caught: task.category === "accessory" ? !!r && r.recommendation === "reject" : null,
    false_reject: e.recommendation === "accept" && !!r && r.recommendation === "reject"
  };
}

const pct = (n, d) => (d ? `${((100 * n) / d).toFixed(0)}%` : "–");
function quantile(xs, q) {
  if (!xs.length) return NaN;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.ceil(q * s.length) - 1)];
}
const ms = (x) => (Number.isFinite(x) ? (x < 10 ? x.toFixed(1) : Math.round(x).toLocaleString("en-US")) : "–");

// ---- logging -----------------------------------------------------------------
const STAMP = new Date().toISOString().replace(/[:.]/g, "-");
const RESULTS_DIR = path.join(__dirname, "results");
fs.mkdirSync(RESULTS_DIR, { recursive: true });
const LOG_FILE = path.join(RESULTS_DIR, `${STAMP}.log`);
const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 };
const CONSOLE_LEVEL = args.verbose ? "debug" : "info";
const SECRETS = [process.env.GEMINI_API_KEY].filter((v) => v && v.length > 8);
const redact = (t) => SECRETS.reduce((acc, k) => acc.split(k).join("<redacted-key>"), t);
const COLOR = { debug: "\x1b[90m", info: "", warn: "\x1b[33m", error: "\x1b[31m" };
const useColor = process.stderr.isTTY;

function fmtVal(v) {
  if (typeof v === "number") return Number.isInteger(v) ? String(v) : v.toFixed(v < 10 ? 2 : 0);
  if (typeof v === "string") return /[\s="]/.test(v) ? JSON.stringify(v) : v;
  return JSON.stringify(v);
}
// One line per event: time LEVEL [provider] task event key=value ...
function log(level, scope, event, data = {}, { raw } = {}) {
  const time = new Date().toISOString().slice(11, 23);
  const kv = Object.entries(data).filter(([k, v]) => v !== undefined && k !== "raw").map(([k, v]) => `${k}=${fmtVal(v)}`).join(" ");
  const line = redact(`${time} ${level.toUpperCase().padEnd(5)} ${scope.padEnd(28)} ${event.padEnd(16)} ${kv}`.trimEnd());
  fs.appendFileSync(LOG_FILE, line + "\n");
  const rawText = raw ?? data.raw;
  if (rawText !== undefined && (level === "warn" || level === "error" || level === "debug")) {
    fs.appendFileSync(LOG_FILE, redact(String(rawText)).split("\n").map((l) => "    | " + l).join("\n") + "\n");
  }
  if (LEVELS[level] >= LEVELS[CONSOLE_LEVEL]) {
    process.stderr.write((useColor ? COLOR[level] : "") + line + (useColor && COLOR[level] ? "\x1b[0m" : "") + "\n");
  }
}
const isRulesName = (n) => n === "rules";
const short = (r) => (r ? `${r.recommendation}${r.match_type ? "/" + r.match_type : ""}` : "none");

// ---- main -----------------------------------------------------------------
(async () => {
  const T0 = Date.now();
  log("info", "run", "start", { tasks: TASKS.length, repeat: REPEAT, providers: PROVIDERS.join(","), log_file: path.relative(process.cwd(), LOG_FILE) });
  log("info", "run", "config", {
    gemini_model: gemini.model, gemini_key: process.env.GEMINI_API_KEY ? "set" : "missing", gemma_model: gemma.model, gemma_thinking: gemma.thinking,
    gemini_price: gemini.priceIn === null ? "not set" : `${gemini.priceIn}/${gemini.priceOut} per 1M`
  });

  const runs = [];
  for (const name of PROVIDERS) {
    let runner;
    try { runner = makeRunner(name); } catch (e) { log("error", name, "skipped", { reason: e.message }); continue; }
    const scope = runner.label;
    const providerStart = Date.now();
    log("info", scope, "provider_start", { pacing_rpm: runner.rpm || "none" });

    const rows = [];
    let nextAt = 0; // pacing for rate-limited APIs; time spent waiting here is not part of latency
    for (let rep = 0; rep < REPEAT; rep++) {
      for (const [k, task] of TASKS.entries()) {
        const tscope = `${name}:${task.id}${REPEAT > 1 ? "#" + (rep + 1) : ""}`;
        if (runner.rpm) {
          const wait = Math.max(0, nextAt - Date.now());
          if (wait) log("debug", tscope, "rate_limit_wait", { ms: wait, rpm: runner.rpm });
          await new Promise((r) => setTimeout(r, wait));
        }
        const started = Date.now();
        const out = await runner.run(task, (lvl, ev, d) => log(lvl, tscope, ev, d));
        if (runner.rpm) nextAt = started + Math.max(1, out.attempts.length) * (60000 / runner.rpm);
        const s = score(task, out);
        rows.push({ id: task.id, category: task.category, rep, expected: task.expected, ...s, out, cost: runner.cost(out.usage) });

        const last = out.attempts.at(-1);
        log(s.correct ? "info" : out.ok ? "warn" : "error", tscope, s.correct ? "PASS" : out.ok ? "FAIL" : "INVALID", {
          n: `${k + 1}/${TASKS.length}`,
          expected: `${task.expected.recommendation}/${task.expected.match_type}`,
          got: out.ok ? short(out.result) : undefined,
          confidence: out.result?.confidence,
          json: name === "rules" ? undefined : out.valid_first_try ? "valid" : out.ok ? "valid-after-retry" : "invalid",
          attempts: name === "rules" ? undefined : out.attempts.length,
          ms: Math.round(out.latency_ms),
          ttft_ms: out.ttft_ms != null ? Math.round(out.ttft_ms) : undefined,
          tokens: name === "rules" ? undefined : `${out.usage.input_tokens}/${out.usage.output_tokens}`,
          error: out.ok ? undefined : last?.transport_error || (last?.errors || []).slice(0, 2).join("; "),
          reason: !s.correct && out.result?.reason ? out.result.reason : undefined
        });
      }
    }
    runs.push({ name, label: runner.label, rows });
    log("info", scope, "provider_done", { checks: rows.length, passed: rows.filter((x) => x.correct).length, seconds: Math.round((Date.now() - providerStart) / 1000) });
  }
  if (!runs.length) { log("error", "run", "nothing_ran", {}); process.exit(1); }

  // ---- build the table, logging how each number is computed ------------------
  log("info", "table", "build_start", { providers: runs.map((r) => r.name).join(",") });
  const lines = [];
  lines.push(`Task set: ${TASKS.length} pairs × ${REPEAT} run(s). Success = same_product and recommendation both match the label (a check with no reply counts as a miss). Valid JSON = parses and passes the schema, out of checks that got a reply.`, "");
  lines.push("| Model | Success | Accessories rejected | Wrong rejects of exact matches | API errors (no reply) | Valid JSON, 1st try | Valid JSON, after 1 retry | First token p50 (ms) | Latency p50 / p95 (ms) | Avg tokens in / out | Cost per run | Cost per 1k checks |");
  lines.push("|---|---|---|---|---|---|---|---|---|---|---|---|");
  for (const r of runs) {
    const n = r.rows.length;
    const ts = `table:${r.name}`;
    const passed = r.rows.filter((x) => x.correct).length;
    const acc = r.rows.filter((x) => x.accessory_caught !== null);
    const accOk = acc.filter((x) => x.accessory_caught).length;
    const exact = r.rows.filter((x) => x.expected.recommendation === "accept");
    const falseRej = exact.filter((x) => x.false_reject).length;
    // Valid-JSON rates are over checks where the model actually replied; API errors are counted separately.
    const replied = r.rows.filter((x) => x.out.attempts.some((a) => !a.transport_error));
    const nr = replied.length;
    const first = replied.filter((x) => x.out.valid_first_try).length;
    const final = replied.filter((x) => x.out.ok).length;
    const retried = r.rows.filter((x) => x.out.attempts.length > 1).length;
    const lenient = r.rows.filter((x) => x.out.attempts.some((a) => a.parsed_json && !a.strict_json)).length;
    const transport = r.rows.filter((x) => x.out.attempts.some((a) => a.transport_error)).length;
    const ttft = replied.map((x) => x.out.ttft_ms).filter((v) => v != null);
    const lat = replied.length && !isRulesName(r.name) ? replied.map((x) => x.out.latency_ms) : r.rows.map((x) => x.out.latency_ms);
    const tinSum = r.rows.reduce((a, x) => a + x.out.usage.input_tokens, 0);
    const toutSum = r.rows.reduce((a, x) => a + x.out.usage.output_tokens, 0);
    const cost = r.rows.reduce((a, x) => a + x.cost, 0);
    const isRules = r.name === "rules";

    log("info", ts, "success", { value: `${passed}/${n}`, pct: pct(passed, n), rule: "same_product AND recommendation match label" });
    log("info", ts, "accessories", { value: `${accOk}/${acc.length}`, pct: pct(accOk, acc.length), rule: "accessory tasks answered reject" });
    log("info", ts, "false_rejects", { value: `${falseRej}/${exact.length}`, rule: "exact-match tasks answered reject" });
    if (!isRules) {
      log("info", ts, "api_errors", { value: `${transport}/${n}`, rule: "checks where the API returned an error and no reply, after its own retries" });
      log("info", ts, "valid_json", { first_try: `${first}/${nr}`, after_retry: `${final}/${nr}`, retried, lenient_parses: lenient, rule: "over checks that got a reply" });
      log("info", ts, "tokens", { input_total: tinSum, output_total: toutSum, input_avg: Math.round(tinSum / n), output_avg: Math.round(toutSum / n) });
      log("info", ts, "cost", Number.isFinite(cost)
        ? { total_usd: cost.toFixed(5), per_1k_checks_usd: ((cost / n) * 1000).toFixed(3), formula: r.name === "gemini" ? `in*${gemini.priceIn}/1M + out*${gemini.priceOut}/1M` : r.name === "gemma" ? `in*${gemma.priceIn}/1M + out*${gemma.priceOut}/1M` : "0 (no per-token price)" }
        : { total_usd: "unknown", note: `${r.name.toUpperCase()}_PRICE_IN / ${r.name.toUpperCase()}_PRICE_OUT not set` });
    }
    if (!isRules) log("info", ts, "ttft_ms", { n: ttft.length, p50: quantile(ttft, 0.5), p95: quantile(ttft, 0.95), note: "first streamed piece of the first attempt" });
    log("info", ts, "latency_ms", { n: lat.length, min: Math.round(Math.min(...lat) * 10) / 10, p50: quantile(lat, 0.5), p95: quantile(lat, 0.95), max: Math.max(...lat), note: "checks that got a reply; incl. JSON retry and API back-off, excl. pacing waits" });

    lines.push(`| ${r.label} | ${pct(passed, n)} | ${pct(accOk, acc.length)} | ${falseRej}/${exact.length} | ${isRules ? "n/a" : `${transport}/${n}`} | ${isRules ? "n/a" : `${pct(first, nr)} (${first}/${nr})`} | ${isRules ? "n/a" : `${pct(final, nr)} (${final}/${nr})`} | ${isRules ? "n/a" : ms(quantile(ttft, 0.5))} | ${ms(quantile(lat, 0.5))} / ${ms(quantile(lat, 0.95))} | ${isRules ? "–" : `${Math.round(tinSum / n)} / ${Math.round(toutSum / n)}`} | ${Number.isFinite(cost) ? "$" + cost.toFixed(4) : "set price"} | ${Number.isFinite(cost) ? "$" + ((cost / n) * 1000).toFixed(2) : "set price"} |`);
  }
  const has = (n) => runs.some((r) => r.name === n);
  lines.push("");
  for (const [n, cfg, NAME] of [["gemini", gemini, "Gemini"], ["gemma", gemma, "Gemma"]]) {
    if (!has(n)) continue;
    lines.push(cfg.priceIn === null
      ? `${NAME} cost: set ${n.toUpperCase()}_PRICE_IN / ${n.toUpperCase()}_PRICE_OUT (USD per 1M tokens) to fill it in; token counts are measured (thinking tokens counted as output).`
      : cfg.priceIn === 0 && cfg.priceOut === 0
        ? `${NAME} cost: $0, the Gemini API offers ${cfg.model} free of charge and has no paid tier for it (https://ai.google.dev/gemini-api/docs/pricing, Dec 2026).`
        : `${NAME} cost uses $${cfg.priceIn} in / $${cfg.priceOut} out per 1M tokens, Gemini API paid tier (https://ai.google.dev/gemini-api/docs/pricing, Dec 2026; thinking tokens counted as output). The run itself used the free tier; this is what the paid tier would charge.`);
  }
  if (has("gemini") || has("gemma")) lines.push("Replies are streamed. First token = time until the first piece of the reply arrived. Latency = until the full reply was parsed and validated, including the JSON retry and API back-off; pacing waits to stay under the free tier's per-minute limit are not counted.");

  // Misses, for the write-up
  lines.push("", "Misses (expected → got):");
  for (const r of runs) {
    const miss = r.rows.filter((x) => !x.correct && x.rep === 0);
    lines.push(`- ${r.label}: ${miss.length ? "" : "none"}`);
    for (const m of miss) {
      const got = m.out.result ? short(m.out.result) : `INVALID (${(m.out.attempts.at(-1)?.errors || [m.out.attempts.at(-1)?.transport_error]).slice(0, 2).join("; ")})`;
      lines.push(`  - ${m.id}: ${m.expected.recommendation}/${m.expected.match_type} → ${got}`);
    }
  }

  const md = redact(lines.join("\n"));
  fs.writeFileSync(path.join(RESULTS_DIR, `${STAMP}.md`), md + "\n");
  fs.writeFileSync(path.join(RESULTS_DIR, `${STAMP}.json`), redact(JSON.stringify(runs, null, 2)));
  log("info", "table", "written", { md: `bench/results/${STAMP}.md`, json: `bench/results/${STAMP}.json`, log: `bench/results/${STAMP}.log` });
  log("info", "run", "done", { seconds: Math.round((Date.now() - T0) / 1000) });
  console.log("\n" + md);
})().catch((e) => { log("error", "run", "crashed", { error: e.stack || e.message }); process.exit(1); });
