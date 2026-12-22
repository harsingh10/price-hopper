// =====================================================================
// Price Hopper – LLM product-match verification (shared core)
// Schema, validator, prompt and the parse -> validate -> retry loop.
// Runs in the extension popup (attaches to globalThis.PH_LLM) and in Node
// (module.exports), so the benchmark tests exactly the code the extension ships.
// =====================================================================
(function (root) {
  "use strict";

  // ---- The schema every reply is checked against ---------------------
  const SCHEMA = {
    type: "object",
    required: ["same_product", "match_type", "confidence", "is_accessory", "recommendation", "reason"],
    additionalProperties: false,
    properties: {
      same_product: { type: "boolean" },
      match_type: { enum: ["exact", "variant", "accessory", "different_product", "unclear"] },
      confidence: { type: "number", minimum: 0, maximum: 1 },
      brand_match: { enum: [true, false, "unknown"] },
      model_match: { enum: [true, false, "unknown"] },
      is_accessory: { type: "boolean" },
      differences: {
        type: "array",
        items: {
          type: "object",
          required: ["attribute", "expected", "found"],
          properties: {
            attribute: { type: "string" },
            expected: { type: "string" },
            found: { type: "string" }
          }
        }
      },
      price_check: {
        type: "object",
        properties: {
          ratio_to_reference: { type: "number" },
          looks_suspicious: { type: "boolean" },
          note: { type: "string" }
        }
      },
      condition: { enum: ["new", "refurbished", "used", "unknown"] },
      bundle_or_pack: { type: ["string", "null"] },
      red_flags: { type: "array", items: { type: "string" } },
      recommendation: { enum: ["accept", "show_with_warning", "reject"] },
      reason: { type: "string" }
    }
  };

  // ---- Minimal JSON Schema validator (just the keywords SCHEMA uses) ---
  function typeOf(v) {
    if (v === null) return "null";
    if (Array.isArray(v)) return "array";
    return typeof v; // "number" | "string" | "boolean" | "object"
  }

  function validate(value, schema = SCHEMA, path = "$") {
    const errors = [];
    if (schema.enum && !schema.enum.some((e) => e === value)) {
      errors.push(`${path}: must be one of ${JSON.stringify(schema.enum)}, got ${JSON.stringify(value)}`);
      return errors;
    }
    if (schema.type) {
      const allowed = Array.isArray(schema.type) ? schema.type : [schema.type];
      const t = typeOf(value);
      const ok = allowed.some((a) => a === t || (a === "integer" && t === "number" && Number.isInteger(value)));
      if (!ok) { errors.push(`${path}: must be ${allowed.join(" or ")}, got ${t}`); return errors; }
    }
    if (typeof value === "number") {
      if (!Number.isFinite(value)) errors.push(`${path}: must be a finite number`);
      if (schema.minimum !== undefined && value < schema.minimum) errors.push(`${path}: must be >= ${schema.minimum}`);
      if (schema.maximum !== undefined && value > schema.maximum) errors.push(`${path}: must be <= ${schema.maximum}`);
    }
    if (typeOf(value) === "object") {
      for (const k of schema.required || []) if (!(k in value)) errors.push(`${path}: missing required property "${k}"`);
      const props = schema.properties || {};
      for (const [k, v] of Object.entries(value)) {
        if (props[k]) errors.push(...validate(v, props[k], `${path}.${k}`));
        else if (schema.additionalProperties === false) errors.push(`${path}: unexpected property "${k}"`);
      }
    }
    if (Array.isArray(value) && schema.items) value.forEach((v, i) => errors.push(...validate(v, schema.items, `${path}[${i}]`)));
    return errors;
  }

  // ---- Prompt ----------------------------------------------------------
  const EXAMPLE_OUTPUT = {
    same_product: false, match_type: "accessory", confidence: 0.93, brand_match: true, model_match: "unknown",
    is_accessory: true,
    differences: [{ attribute: "product_type", expected: "mixer grinder (full machine)", found: "spare jar" }],
    price_check: { ratio_to_reference: 0.13, looks_suspicious: true, note: "Price is far below the reference, which fits a spare part." },
    condition: "new", bundle_or_pack: null, red_flags: ["title says 'Spare'"],
    recommendation: "reject", reason: "The listing is a replacement jar, not the mixer grinder."
  };

  const SYSTEM_PROMPT = `You check whether a CANDIDATE listing from one Indian shopping site is the same product as a REFERENCE listing from another, for a price-comparison tool. The main failure to avoid: calling an accessory, spare part or consumable the same product as the machine/device it belongs to.

Decide using these rules:
- "exact": same brand, same model and same key specs (capacity, storage, wattage, size). Different wording, word order or seller is fine. A colour not mentioned on one side is fine. -> same_product=true, recommendation="accept".
- "variant": same product line but a different storage/RAM/size/capacity/wattage/colour, or a multi-pack/bundle of the same item. -> same_product=false, recommendation="show_with_warning".
- "accessory": the candidate is a part, accessory, spare, cover, case, charger, cable, filter, refill, strap, jar, blade, remote, stand, etc. for the reference product (or the reference is the accessory and the candidate is the main product). -> same_product=false, is_accessory=true, recommendation="reject".
- "different_product": a different model, generation, brand or category. -> same_product=false, recommendation="reject".
- "unclear": not enough information to decide. -> same_product=false, recommendation="show_with_warning".
- If the candidate is the exact model but refurbished/renewed/used/open-box: match_type="exact", same_product=true, condition set accordingly, recommendation="show_with_warning".

Field notes:
- is_accessory is true only when the CANDIDATE is an accessory/part of the reference.
- brand_match / model_match: true, false, or "unknown" when the title gives no model code.
- price_check.ratio_to_reference = candidate price / reference price, rounded to 2 decimals. looks_suspicious = true if the ratio is below 0.4 or above 2.5. Price alone never decides the verdict; use it as supporting evidence.
- differences lists only real mismatches; use [] when there are none.
- bundle_or_pack: a short description like "pack of 2" or "with free case", else null.
- red_flags: short quotes or facts from the titles that drove the decision; [] if none.
- confidence: 0 to 1.
- reason: one short sentence.

Reply with ONLY one JSON object, no markdown fences and no extra text. Use exactly these keys (no others):
same_product, match_type, confidence, brand_match, model_match, is_accessory, differences, price_check, condition, bundle_or_pack, red_flags, recommendation, reason.

Allowed values:
match_type: "exact" | "variant" | "accessory" | "different_product" | "unclear"
condition: "new" | "refurbished" | "used" | "unknown"
recommendation: "accept" | "show_with_warning" | "reject"

Example input:
{"reference":{"title":"Bosch Pro 1000W Mixer Grinder MGM8842MIN - Black","price":6999,"shop":"amazon.in"},"candidate":{"title":"Spare Jar for Bosch Mixer Grinder 1000W Pro","price":899,"shop":"croma.com"}}
Example output:
${JSON.stringify(EXAMPLE_OUTPUT)}`;

  // pair = { reference: {title, price, shop}, candidate: {title, price, shop} }
  function buildUserMessage(pair) {
    return JSON.stringify({
      reference: { title: pair.reference.title, price: pair.reference.price ?? null, shop: pair.reference.shop || "" },
      candidate: { title: pair.candidate.title, price: pair.candidate.price ?? null, shop: pair.candidate.shop || "" }
    });
  }

  function retryMessage(errors) {
    return `Your reply did not pass validation:\n- ${errors.slice(0, 12).join("\n- ")}\nReturn the corrected JSON object only, with the same verdict unless an error forces a change.`;
  }

  // Strict parse. Returns { value } or { error }. `lenient` also accepts ```json fences.
  function parseReply(text) {
    const t = String(text ?? "").trim();
    try { return { value: JSON.parse(t), strict: true }; } catch (e) { /* fall through */ }
    const fenced = t.match(/```(?:json)?\s*([\s\S]*?)```/i);
    const body = fenced ? fenced[1] : t.slice(t.indexOf("{"), t.lastIndexOf("}") + 1);
    try { if (body) return { value: JSON.parse(body), strict: false }; } catch (e) { /* fall through */ }
    return { error: "Reply is not valid JSON (could not parse)." };
  }

  // ---- Streaming helper: calls onLine for each line of a streamed HTTP body ---
  // Works in the browser and in Node 18+ (both have fetch streams and TextDecoder).
  async function readLines(res, onLine) {
    const reader = res.body.getReader(), dec = new TextDecoder();
    let buf = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i).replace(/\r$/, "");
        buf = buf.slice(i + 1);
        if (line.trim()) onLine(line);
      }
    }
    buf += dec.decode();
    if (buf.trim()) onLine(buf.trim());
  }

  // ---- The verify loop shared by every provider -------------------------
  // callModel(messages, onDelta) -> Promise<{ text, usage: { input_tokens, output_tokens } }>
  //   Providers stream the reply and call onDelta(textPiece) as each piece arrives.
  // messages: [{ role: "system"|"user"|"assistant", content }]
  // Optional logger: log(level, event, data), level = "debug" | "info" | "warn" | "error".
  // Events: request, response, parse, validate, retry, transport_error, done.
  // Optional onToken(piece, { attempt, text }): the reply so far, for showing it while it arrives.
  // Validation always runs on the complete reply.
  async function runVerification(callModel, pair, { maxAttempts = 2, log = null, onToken = null } = {}) {
    const emit = (level, event, data) => { try { log && log(level, event, data); } catch (e) { /* never let logging break a check */ } };
    const messages = [
      { role: "system", content: SYSTEM_PROMPT },
      { role: "user", content: buildUserMessage(pair) }
    ];
    const attempts = [];
    const usage = { input_tokens: 0, output_tokens: 0 };
    const t0 = now();
    let result = null;

    for (let i = 0; i < maxAttempts; i++) {
      const n = i + 1;
      const a0 = now();
      emit("debug", "request", { attempt: n, messages: messages.length, input: i === 0 ? messages[1].content : "retry with validation errors" });
      let reply, ttft = null, live = "";
      const onDelta = (piece) => {
        if (!piece) return;
        if (ttft === null) ttft = now() - a0;
        live += piece;
        try { onToken && onToken(piece, { attempt: n, text: live }); } catch (e) { /* UI errors never break a check */ }
      };
      try { reply = await callModel(messages, onDelta); }
      catch (e) {
        const msg = String(e.message || e);
        attempts.push({ ok: false, transport_error: msg, ms: now() - a0, ttft_ms: ttft });
        emit("error", "transport_error", { attempt: n, ms: now() - a0, error: msg });
        break;
      }
      usage.input_tokens += reply.usage?.input_tokens || 0;
      usage.output_tokens += reply.usage?.output_tokens || 0;
      emit("debug", "response", { attempt: n, ms: now() - a0, ttft_ms: ttft, input_tokens: reply.usage?.input_tokens || 0, output_tokens: reply.usage?.output_tokens || 0, chars: String(reply.text ?? "").length, raw: reply.text });

      const parsed = parseReply(reply.text);
      if (parsed.error) emit("warn", "parse", { attempt: n, ok: false, error: parsed.error, raw: reply.text });
      else if (!parsed.strict) emit("warn", "parse", { attempt: n, ok: true, strict: false, note: "JSON was wrapped in extra text or ``` fences; extracted it" });
      else emit("debug", "parse", { attempt: n, ok: true, strict: true });

      const errors = parsed.error ? [parsed.error] : validate(parsed.value);
      if (!parsed.error) {
        if (errors.length) emit("warn", "validate", { attempt: n, ok: false, errors, raw: reply.text });
        else emit("debug", "validate", { attempt: n, ok: true });
      }
      attempts.push({ ok: !errors.length, parsed_json: !parsed.error, strict_json: !!parsed.strict, errors, ms: now() - a0, ttft_ms: ttft, raw: reply.text });
      if (!errors.length) { result = parsed.value; break; }
      if (n < maxAttempts) emit("warn", "retry", { attempt: n + 1, sending_errors: errors.length });
      messages.push({ role: "assistant", content: String(reply.text ?? "") }, { role: "user", content: retryMessage(errors) });
    }

    const out = { ok: !!result, result, valid_first_try: !!attempts[0]?.ok, attempts, latency_ms: now() - t0, ttft_ms: attempts[0]?.ttft_ms ?? null, usage };
    emit(out.ok ? "debug" : "error", "done", {
      ok: out.ok, attempts: attempts.length, ms: out.latency_ms, ...usage,
      ...(result && { verdict: result.recommendation, match_type: result.match_type, confidence: result.confidence })
    });
    return out;
  }


  const now = () => (typeof performance !== "undefined" ? performance.now() : Date.now());

  const api = { SCHEMA, SYSTEM_PROMPT, validate, buildUserMessage, parseReply, retryMessage, readLines, runVerification };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.PH_LLM = Object.assign(root.PH_LLM || {}, api);
})(typeof globalThis !== "undefined" ? globalThis : this);
