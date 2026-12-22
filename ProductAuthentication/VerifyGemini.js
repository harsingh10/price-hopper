// =====================================================================
// Gemini provider for product-match verification.
// Uses the Generative Language REST API with JSON output mode, streamed (SSE). The schema is
// given in the prompt and checked by our own validator (see llm-core.js), so
// valid-JSON rate is measured the same way for every model (Gemini and Gemma).
// =====================================================================
(function (root) {
  "use strict";
  const core = typeof module !== "undefined" && module.exports ? require("./llm-core.js") : root.PH_LLM;

  const GEMINI_DEFAULTS = {
    model: "gemini-3.5-flash-lite",
    endpoint: "https://generativelanguage.googleapis.com/v1beta",
    temperature: 0,
    timeoutMs: 30000,
    rateLimitRetries: 2, // on HTTP 429, wait the delay Google asks for, then try again
    overloadRetries: 3,  // on HTTP 500/502/503/504 ("high demand"), back off 2s, 5s, 10s and try again
    thinkingBudget: undefined, // optional; leave unset for the model default
    thinkingLevel: undefined   // optional, e.g. "minimal". Gemma models default to "minimal" (see below)
  };

  function toGeminiBody(messages, opts) {
    const system = messages.filter((m) => m.role === "system").map((m) => m.content).join("\n\n");
    const contents = messages
      .filter((m) => m.role !== "system")
      .map((m) => ({ role: m.role === "assistant" ? "model" : "user", parts: [{ text: m.content }] }));
    const generationConfig = { temperature: opts.temperature, responseMimeType: "application/json" };
    // Gemma 4 thinks at length by default (~700 hidden tokens, ~19 s a check) and only
    // accepts thinkingLevel "minimal" to turn that down (~4 s). Pass thinkingLevel: null to keep its default.
    const level = opts.thinkingLevel !== undefined ? opts.thinkingLevel : /^gemma-/.test(opts.model) ? "minimal" : undefined;
    if (opts.thinkingBudget !== undefined) generationConfig.thinkingConfig = { thinkingBudget: opts.thinkingBudget };
    else if (level) generationConfig.thinkingConfig = { thinkingLevel: level };
    return { systemInstruction: { parts: [{ text: system }] }, contents, generationConfig };
  }

  function makeGeminiCaller(options = {}) {
    const opts = { ...GEMINI_DEFAULTS, ...options };
    if (!opts.apiKey) throw new Error("Gemini API key missing");
    const doFetch = opts.fetch || fetch;

    return async function callGemini(messages, onDelta) {
      const BACKOFF = [2000, 5000, 10000];
      let rate = 0, overload = 0;
      for (;;) {
        let streamed = false;   // once text has been shown, trying again would repeat it
        try { return await callOnce(messages, (p) => { streamed = true; onDelta && onDelta(p); }); }
        catch (e) {
          if (streamed) throw e;
          let wait;
          if (e.status === 429 && rate < opts.rateLimitRetries) wait = Math.min(60000, (e.retryAfterS || 10) * 1000 + 500), rate++;
          else if ([500, 502, 503, 504].includes(e.status) && overload < opts.overloadRetries) wait = BACKOFF[Math.min(overload, BACKOFF.length - 1)], overload++;
          else throw e;
          try { opts.log && opts.log("warn", "api_retry", { status: e.status, wait_ms: wait, retry: rate + overload, error: e.message.slice(0, 120) }); } catch (_) {}
          await new Promise((r) => setTimeout(r, wait));
        }
      }
    };

    // Streams the reply (server-sent events): each event carries the next piece of text,
    // the last one carries the token counts. HTTP errors arrive before any text, so the
    // back-off above never repeats text that was already shown.
    async function callOnce(messages, onDelta) {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs);
      try {
        const res = await doFetch(`${opts.endpoint}/models/${encodeURIComponent(opts.model)}:streamGenerateContent?alt=sse`, {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-goog-api-key": opts.apiKey },
          body: JSON.stringify(toGeminiBody(messages, opts)),
          signal: ctrl.signal
        });
        if (!res.ok) {
          const data = await res.json().catch(() => ({}));
          const err = new Error(`Gemini HTTP ${res.status}: ${String(data.error?.message || res.statusText).split("\n")[0]}`);
          err.status = res.status;
          const retry = (data.error?.details || []).find((d) => d.retryDelay)?.retryDelay || (String(data.error?.message).match(/retry in ([\d.]+)s/) || [])[1];
          if (retry) err.retryAfterS = parseFloat(retry);
          throw err;
        }
        let text = "", u = {}, finish;
        await core.readLines(res, (line) => {
          if (!line.startsWith("data:")) return;
          const data = JSON.parse(line.slice(5));
          if (data.error) {     // e.g. "high demand" can arrive inside the stream after HTTP 200
            const err = new Error(`Gemini stream error ${data.error.code || ""}: ${String(data.error.message || "").split("\n")[0]}`);
            err.status = data.error.code;
            throw err;
          }
          const cand = data.candidates?.[0];
          const piece = (cand?.content?.parts || []).filter((p) => !p.thought).map((p) => p.text || "").join("");
          if (piece) { text += piece; onDelta && onDelta(piece); }
          if (data.usageMetadata) u = data.usageMetadata;
          if (cand?.finishReason) finish = cand.finishReason;
        });
        return {
          text,
          // Thinking tokens are billed as output tokens.
          usage: { input_tokens: u.promptTokenCount || 0, output_tokens: (u.candidatesTokenCount || 0) + (u.thoughtsTokenCount || 0) },
          finish_reason: finish
        };
      } finally { clearTimeout(timer); }
    }
  }

  // pair = { reference: {title, price, shop}, candidate: {title, price, shop} }
  async function verifyWithGemini(pair, options = {}) {
    return core.runVerification(makeGeminiCaller(options), pair, options);
  }

  const api = { GEMINI_DEFAULTS, makeGeminiCaller, verifyWithGemini };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.PH_LLM = Object.assign(root.PH_LLM || {}, api);
})(typeof globalThis !== "undefined" ? globalThis : this);
