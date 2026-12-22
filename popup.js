// =====================================================================
// Price Hopper – compare any product, inside the popup
// =====================================================================

const PRESETS = [
  { id: "amazon-in",  name: "Amazon.in",        domain: "amazon.in",          search: "https://www.amazon.in/s?k={q}", in: true },
  { id: "flipkart",   name: "Flipkart",         domain: "flipkart.com",       search: "https://www.flipkart.com/search?q={q}", in: true },
  { id: "croma",      name: "Croma",            domain: "croma.com",          search: "https://www.croma.com/searchB?q={q}%3Arelevance&text={q}", in: true },
  { id: "reliance",   name: "Reliance Digital", domain: "reliancedigital.in", search: "https://www.reliancedigital.in/search?q={q}", in: true },
  { id: "vijay",      name: "Vijay Sales",      domain: "vijaysales.com",     search: "https://www.vijaysales.com/search/{q}", in: true },
  { id: "snapdeal",   name: "Snapdeal",         domain: "snapdeal.com",       search: "https://www.snapdeal.com/search?keyword={q}", in: true },
  { id: "tatacliq",   name: "Tata CLiQ",        domain: "tatacliq.com",       search: "https://www.tatacliq.com/search/?searchCategory=all&text={q}", in: true },
  { id: "jiomart",    name: "JioMart",          domain: "jiomart.com",        search: "https://www.jiomart.com/search/{q}", in: true },
  { id: "myntra",     name: "Myntra",           domain: "myntra.com",         search: "https://www.myntra.com/{slug}", in: true },
  { id: "ajio",       name: "Ajio",             domain: "ajio.com",           search: "https://www.ajio.com/search/?text={q}", in: true },
  { id: "nykaa",      name: "Nykaa",            domain: "nykaa.com",          search: "https://www.nykaa.com/search/result/?q={q}", in: true },
  { id: "amazon-com", name: "Amazon.com",       domain: "amazon.com",         search: "https://www.amazon.com/s?k={q}" },
  { id: "ebay",       name: "eBay",             domain: "ebay.com",           search: "https://www.ebay.com/sch/i.html?_nkw={q}" },
  { id: "gshop",      name: "Google Shopping",  domain: "google.com",         search: "https://www.google.com/search?tbm=shop&q={q}", searchOnly: true }
];
const DEFAULT_ENABLED = ["amazon-in", "flipkart", "croma", "reliance", "snapdeal"];
const app = document.getElementById("app");

// ---------------------------------------------------------------------
// Reads product info from a document. Self-contained on purpose: it runs
// inside the live tab (via executeScript) AND on pages we fetch.
// Order: JSON-LD > Amazon selectors > meta tags > <h1>
// ---------------------------------------------------------------------
function extractFromDoc(doc = document) {
  const txt = (s) => doc.querySelector(s)?.textContent?.trim() || "";
  const meta = (n) => doc.querySelector(`meta[property="${n}"], meta[name="${n}"], meta[itemprop="${n}"]`)?.content?.trim() || "";
  const out = { selection: "", name: "", price: "", currency: "", img: "", host: doc.defaultView ? doc.defaultView.location.hostname : "" };
  try { out.selection = (doc.defaultView?.getSelection?.()?.toString() || "").trim().slice(0, 200); } catch (e) {}

  for (const s of doc.querySelectorAll('script[type="application/ld+json"]')) {
    try {
      const data = JSON.parse(s.textContent);
      const nodes = [];
      (Array.isArray(data) ? data : [data]).forEach((d) => { nodes.push(d); if (d && d["@graph"]) nodes.push(...d["@graph"]); });
      const p = nodes.find((d) => d && (d["@type"] === "Product" || (Array.isArray(d["@type"]) && d["@type"].includes("Product"))));
      if (p && p.name) {
        out.name = String(p.name);
        out.img = Array.isArray(p.image) ? (p.image[0]?.url || p.image[0]) : (p.image?.url || p.image || "");
        const o = Array.isArray(p.offers) ? p.offers[0] : p.offers;
        if (o) { out.price = String(o.price ?? o.lowPrice ?? o.priceSpecification?.price ?? ""); out.currency = o.priceCurrency || ""; }
        break;
      }
    } catch (e) {}
  }

  if (txt("#productTitle")) {                      // Amazon
    if (!out.name) out.name = txt("#productTitle");
    if (!out.price) {
      for (const s of ["#corePrice_feature_div .a-price .a-offscreen", "#apex_desktop .a-price .a-offscreen", ".a-price .a-offscreen", "#priceblock_ourprice", "#priceblock_dealprice"]) {
        const t = txt(s); if (t) { out.price = t; break; }
      }
    }
    if (!out.img) out.img = doc.querySelector("#landingImage, #imgBlkFront")?.src || "";
  }

  if (!out.name) out.name = meta("og:title") || txt("h1") || "";
  if (!out.price) out.price = meta("product:price:amount") || meta("og:price:amount") || meta("price") || "";
  if (!out.currency) out.currency = meta("product:price:currency") || meta("og:price:currency") || "";
  if (!out.img) out.img = meta("og:image");
  return out;
}

// ---------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;" }[c]));
const el = (html) => { const d = document.createElement("div"); d.innerHTML = html.trim(); return d.firstChild; };
const fmt = (n) => "₹" + Math.round(n).toLocaleString("en-IN");
const parsePrice = (s) => { const m = String(s || "").replace(/,/g, "").match(/(\d+(?:\.\d+)?)/); return m ? parseFloat(m[1]) : null; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const isHere = (site, host) => !!host && (host === site.domain || host.endsWith("." + site.domain));

// Words that are model numbers (WH-1000XM5, MGM8842MIN) or specs (550W, 128GB, 1000) are
// left out of the search text. Shops match better on brand + product name.
function isCodeWord(w) {
  const x = w.toLowerCase().replace(/[^a-z0-9]/g, "");
  return x.length >= 4 && /[a-z]/.test(x) && /\d/.test(x) && !/^\d+(\.\d+)?(w|gb|tb|ml|l|ltr|kg|mah|g|inch)$/.test(x);
}
function shortenTitle(title) {
  let t = title.replace(/[\[\]]/g, " ").split(/\||\s[–—:-]\s/)[0];          // before "|" or " - Black"
  t = t.replace(/\([^)]*\)/g, " ").split(",")[0];
  const words = t.replace(/\s+/g, " ").trim().split(" ").filter(Boolean);
  while (words.length > 3 && COLORS.has(words[words.length - 1].toLowerCase().replace(/[^a-z]/g, ""))) words.pop();
  return words.slice(0, 9).join(" ");
}
const prettyName = (t) => t.replace(/[\[\]]/g, "").replace(/\s*\|\s*/g, " · ").replace(/\s+/g, " ").trim();
const cleanFull = (title) => title.replace(/\s+/g, " ").trim().split(" ").slice(0, 14).join(" ");

const siteSearchUrl = (site, q) =>
  site.search
    ? site.search.replaceAll("{q}", encodeURIComponent(q)).replaceAll("{slug}", encodeURIComponent(q.toLowerCase().trim().replace(/[^a-z0-9]+/g, "-")))
    : `https://www.google.com/search?q=${encodeURIComponent(`site:${site.domain} ${q}`)}`;


const priceLabel = (r, site) => {
  const cur = r.currency || (site.in || /\.in$/.test(site.domain) ? "INR" : "");
  return cur === "INR" || !cur ? fmt(r.price) : `${cur} ${Math.round(r.price).toLocaleString()}`;
};
const isInr = (r, site) => (r.currency || (site.in || /\.in$/.test(site.domain) ? "INR" : "")) === "INR";

// ---------------------------------------------------------------------
// Finding + reading the product on another site (all inside the popup)
// ---------------------------------------------------------------------

const compareUrl = (site, q) => site.search ? siteSearchUrl(site, q) : `https://${site.domain}/search?q=${encodeURIComponent(q)}`;

// Fetched pages are only read, never run. Removing scripts and inline event handlers
// before parsing also stops Chrome logging "violates Content Security Policy" errors
// (the error that pointed at the DOMParser line).
function sanitizeHtml(html) {
  html = html
    .replace(/<script\b[\s\S]*?<\/script\s*>/gi, "")
    .replace(/<style\b[\s\S]*?<\/style\s*>/gi, "")
    .replace(/<(iframe|object|embed|noscript)\b[\s\S]*?<\/\1\s*>/gi, "");
  const handler = /(<[a-z][^>]*?)\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi;
  let prev;
  do { prev = html; html = html.replace(handler, "$1"); } while (html !== prev);   // one tag can have several handlers
  return html;
}

// Try 1: fetch the search page directly (fast, no tab)
async function scrapeViaFetch(url) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 9000);
  try {
    const res = await fetch(url, { credentials: "omit", signal: ctl.signal });
    if (!res.ok) throw new Error("HTTP " + res.status);
    const doc = new DOMParser().parseFromString(sanitizeHtml(await res.text()), "text/html");
    return scrapeSearchResults(doc, url);
  } finally { clearTimeout(timer); }
}

// Try 2: load the page in a HIDDEN frame inside this popup (no tab opens) so
// JavaScript-built pages render. frame-scraper.js runs inside that frame, reads
// the product cards and sends them back here.
async function ensureFrameRules() {
  // Lets our own hidden frames load sites that normally refuse to be framed.
  await chrome.declarativeNetRequest.updateSessionRules({
    removeRuleIds: [9001],
    addRules: [{
      id: 9001, priority: 1,
      action: { type: "modifyHeaders", responseHeaders: [
        { header: "x-frame-options", operation: "remove" },
        { header: "content-security-policy", operation: "remove" },
        { header: "content-security-policy-report-only", operation: "remove" }
      ] },
      condition: { resourceTypes: ["sub_frame"], initiatorDomains: [chrome.runtime.id] }
    }]
  });
}
async function scrapeViaFrame(url, ms = 20000) {
  await ensureFrameRules();
  const token = "t" + Math.random().toString(36).slice(2, 10);
  return new Promise((resolve) => {
    const f = document.createElement("iframe");
    f.name = token;
    f.setAttribute("sandbox", "allow-scripts allow-same-origin allow-forms");   // no top navigation: blocks frame-busting
    f.style.cssText = "position:fixed;left:-10000px;top:0;width:1280px;height:900px;border:0;opacity:0;pointer-events:none";
    const finish = (c) => { clearTimeout(timer); chrome.runtime.onMessage.removeListener(onMsg); f.remove(); resolve(c || []); };
    const onMsg = (m) => { if (m && m.type === "ph-result" && m.token === token) finish(m.cands); };
    const timer = setTimeout(() => finish([]), ms);
    chrome.runtime.onMessage.addListener(onMsg);
    f.src = url + (url.includes("#") ? "" : "#ph=" + token);
    document.body.append(f);
  });
}

// ---- Matching: keywords first, accessories filtered out ---------------------
// A result must share at least 4 keywords with what you're looking for (brand, name words,
// size like 1000W), or 3 plus part of the model number (e.g. "MINIDC" from AR-MINIDC-3). Model numbers help the ranking but are never required. Spare parts and
// accessories are rejected, or marked "Check variant" when we can't be sure.
const UNIT_WORDS = new Set(["watt", "watts", "jar", "jars", "litre", "litres", "liter", "liters", "ltr", "inch", "inches", "gb", "tb"]);
const UNIT_RES = [
  ["watts",  /(\d{2,4})\s?(?:w|watts?)\b/g],
  ["jars",   /(\d+)\s?jars?\b/g],
  ["GB",     /(\d+)\s?gb\b/g],
  ["TB",     /(\d+)\s?tb\b/g],
  ["ml",     /(\d+)\s?ml\b/g],
  ["litres", /(\d+(?:\.\d+)?)\s?(?:l|ltr|litres?|liters?)\b/g],
  ["inch",   /(\d+(?:\.\d+)?)\s?(?:inch|inches)\b/g],
  ["mAh",    /(\d+)\s?mah\b/g],
  ["kg",     /(\d+(?:\.\d+)?)\s?kg\b/g]
];
function specsOf(text) {
  const t = text.toLowerCase(), out = new Map();
  for (const [unit, re] of UNIT_RES) {
    const vals = new Set([...t.matchAll(re)].map((m) => parseFloat(m[1])));
    if (vals.size) out.set(unit, vals);
  }
  return out;
}
function modelCodes(text) {
  return [...new Set((text.toLowerCase().match(/[a-z0-9\-]+/g) || [])
    .map((x) => x.replace(/-/g, ""))
    .filter((x) => x.length >= 4 && /[a-z]/.test(x) && /\d/.test(x) && !/^\d+(\.\d+)?(w|gb|tb|ml|l|ltr|kg|mah|g|inch)$/.test(x)))];
}

const COLORS = new Set(["black", "white", "red", "blue", "green", "grey", "gray", "silver", "golden", "gold", "pink", "brown", "orange", "yellow", "purple", "beige", "maroon", "navy", "copper", "bronze", "titanium", "cream", "violet"]);
const FILLER = new Set(["with", "free", "offer", "genuine", "original", "premium", "latest", "india", "combo", "pack", "set", "kit", "of", "and", "the", "for", "new", "best", "buy", "online", "from", "at", "in", "on", "to", "by", "home"]);
const ACC_HEAD = new Set(["jar", "lid", "blade", "cover", "case", "charger", "cable", "stand", "strap", "filter", "gasket", "coupler", "adapter", "adaptor", "brush", "bag", "holder", "tray", "guard", "protector", "skin", "sticker", "handle", "knob", "remote", "battery"]);

const stem = (w) => w.endsWith("ies") ? w.slice(0, -3) + "y" : (w.length > 3 && w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w);
// "1000 Watt" -> "1000w", "128 GB" -> "128gb", "1.5 litre" -> "1.5l", so sizes compare equal
function normalizeSpecs(t) {
  return t.replace(/(\d+(?:\.\d+)?)\s*(?:watts?|w)\b/g, "$1w").replace(/(\d+)\s*(gb|tb|ml|mah|kg)\b/g, "$1$2")
          .replace(/(\d+(?:\.\d+)?)\s*(?:litres?|liters?|ltr|l)\b/g, "$1l").replace(/(\d+(?:\.\d+)?)\s*(?:inch(?:es)?)\b/g, "$1inch")
          .replace(/(\d+)\s*jars?\b/g, "$1jars");
}
const wordsOf = (text) => normalizeSpecs(text.toLowerCase()).match(/[a-z0-9]+(?:[-.][a-z0-9]+)*/g) || [];

// The keywords we look for: brand, name words and sizes. Not colours, model numbers or filler.
function keywordsOf(text) {
  const out = new Set();
  for (const t of wordsOf(text)) {
    if (isCodeWord(t) || COLORS.has(t) || FILLER.has(t) || /^\d+jars?$/.test(t) || t.length < 2) continue;
    out.add(t);
  }
  return [...out];
}
function tokenSet(text) {
  const s = new Set();
  for (const t of wordsOf(text)) { s.add(stem(t)); for (const p of t.split(/[-.]/)) if (p) s.add(stem(p)); }
  return s;
}

// What the title is "about": its last real noun, e.g. "...Mixer Grinder" -> grinder, "...Jar Set" -> jar
function headWord(title) {
  const part = title.toLowerCase().split(/\bwith\b|\bfor\b|\(|,|\||\s[–—:-]\s/)[0];
  const w = (part.match(/[a-z]+/g) || []).filter((x) => !FILLER.has(x) && !COLORS.has(x) && !UNIT_WORDS.has(x));
  return w.length ? stem(w[w.length - 1]) : "";
}
// Clear signs of a spare part or accessory in the wording
function isHardAccessory(title, brand) {
  const t = title.toLowerCase();
  if (/\b(spares?|replacement(?!\s+(warranty|guarantee|policy|offer))|compatible with|fits|suitable for|made for|for use with)\b/.test(t)) return true;
  if (brand && new RegExp("\\bfor\\s+(?:all\\s+|the\\s+)?" + brand + "\\b").test(t)) return true;
  return /\b(jars?|lids?|blades?|couplers?|gaskets?|covers?)\s+only\b|\bonly\s+(jars?|lids?|blades?)\b|\bwithout\s+(motor|machine|base|unit)\b/.test(t);
}

// ref = { short, full }: `short` supplies the keywords, `full` supplies specs and model number.
function assess(ref, title, ctx = {}, price = null) {
  const kw = keywordsOf(ref.short);
  const ts = tokenSet(title);
  const matched = kw.filter((k) => ts.has(stem(k)));
  const need = Math.min(4, kw.length);
  const brand = kw.find((k) => /^[a-z]{3,}$/.test(k)) || "";
  const base = { matched: matched.length, total: kw.length, reasons: [], score: -9 };
  if (brand && !ts.has(stem(brand))) return { ...base, level: "reject", why: "brand" };
  // Part of the model number in the title, e.g. "MINIDC" from AR-MINIDC-3: lets 3 keywords do
  const kwSet = new Set(kw.map(stem));
  const partial = ((ref.full.toLowerCase().match(/[a-z0-9]+(?:-[a-z0-9]+)+/g) || []).filter((c) => modelCodes(c).length)
    .flatMap((c) => c.split("-")).find((p) => p.length >= 4 && /[a-z]/.test(p) && !kwSet.has(stem(p)) && ts.has(p))) || "";
  if (matched.length < need && !(partial && matched.length >= 3)) return { ...base, level: "reject", why: "weak" };
  const refIsPart = ACC_HEAD.has(headWord(ref.short));
  if (!refIsPart && isHardAccessory(title, brand)) return { ...base, level: "reject", why: "accessory" };

  const reasons = [];
  let score = matched.length * 2 + matched.length / Math.max(kw.length, 1), flag = false;

  const N = title.toLowerCase().replace(/[\s\-_]/g, "");
  const mine = modelCodes(ref.full), theirs = modelCodes(title);
  const hit = mine.some((c) => N.includes(c));
  if (hit) score += 3;                                                       // bonus only
  else if (partial && matched.length < need) { score += 2; flag = true; reasons.push(`model ${partial.toUpperCase()} only, full ${mine[0].toUpperCase()} not shown`); }
  else if (mine.length && theirs.length && !theirs.some((t) => mine.some((c) => c.includes(t) || t.includes(c)))) {
    score -= 3; flag = true; reasons.push(`model ${theirs[0].toUpperCase()} vs ${mine[0].toUpperCase()}`);
  }
  const a = specsOf(ref.full), b = specsOf(title);
  for (const [unit, vals] of a) {
    const their = b.get(unit); if (!their) continue;
    if ([...vals].some((v) => their.has(v))) score += 1;
    else { score -= 2; flag = true; reasons.push(`${unit}: ${[...vals].join("/")} vs ${[...their].join("/")}`); }
  }
  const head = headWord(title);
  if (!refIsPart && ACC_HEAD.has(head)) { score -= 4; flag = true; reasons.push(`may be an accessory (${head}), not the machine`); }
  if (ctx.refPrice && price && price < ctx.refPrice * 0.3) { score -= 4; flag = true; reasons.push("price is far below this page, may be an accessory"); }

  return { ...base, score, reasons, level: flag ? "similar" : "exact" };
}

// Search text: the shortened title as is (with size and model), then brand + name only
function buildQueries(ref) {
  const out = [ref.short];
  const plain = keywordsOf(ref.short).filter((k) => !/\d/.test(k)).slice(0, 5).join(" ");
  if (plain && plain.toLowerCase() !== ref.short.toLowerCase()) out.push(plain);
  return [...new Set(out.filter(Boolean))];
}

function pickBest(cands, ref, ctx) {
  const seen = new Set(), scored = [], rej = { brand: 0, weak: 0, accessory: 0 };
  for (const c of cands) {
    if (seen.has(c.url)) continue; seen.add(c.url);
    const a = assess(ref, c.title, ctx, c.price);
    if (a.level === "reject") { rej[a.why]++; continue; }
    scored.push({ ...c, ...a });
  }
  scored.sort((x, y) => ((y.level === "exact") - (x.level === "exact")) || (y.score - x.score));
  return { best: scored[0] || null, scored, rej };
}

async function scrapeSite(url) {
  const why = [];
  let cands = [];
  try { cands = await scrapeViaFetch(url); if (!cands.length) why.push("no products in page"); } catch (e) { why.push("fetch " + e.message); }
  if (!cands.length) {
    try { cands = await scrapeViaFrame(url); if (!cands.length) why.push("no products found after the page loaded"); } catch (e) { why.push("frame " + e.message); }
  }
  return { cands, why };
}

async function findOnSite(site, ref, ctx = {}) {
  let all = [], why = [], res = { best: null, rej: { brand: 0, weak: 0, accessory: 0 } };
  for (const q of buildQueries(ref)) {
    const r = await scrapeSite(compareUrl(site, q));
    all = all.concat(r.cands); why = why.concat(r.why);
    res = pickBest(all, ref, ctx);
    if (res.best && res.best.level === "exact") break;          // good enough, stop early
  }
  if (!all.length) throw new Error(why.join(", "));
  if (res.best && ctx.llm) res = await llmCheck(site, ref, ctx, res);
  if (!res.best) {
    const e = new Error("nomatch");
    e.reason = res.rej.accessory ? "accessory" : res.rej.weak ? "weak" : "brand";
    e.brand = keywordsOf(ref.short)[0] || "";
    throw e;
  }
  return res.best;
}

// ---------------------------------------------------------------------
// Optional AI check (ProductAuthentication/*): asks Gemini 3.5 Flash-Lite or Gemma 4 (free),
// both through the Gemini API with the same key,
// model whether the rule-based pick is really the same product.
// reject -> try the next candidate (max 3 calls per site); warning -> "Check variant".
// If the model can't be reached, the rule-based result stands.
// ---------------------------------------------------------------------
const LLM_DEFAULT = { provider: "off", apiKey: "", model: "" };
const LLM_MODELS = { gemini: "gemini-3.5-flash-lite", gemma: "gemma-4-26b-a4b-it" };   // defaults when the Model box is blank
async function loadLlm() {
  const { llm } = await chrome.storage.local.get("llm");
  const cfg = { ...LLM_DEFAULT, ...(llm || {}) };
  if (!LLM_MODELS[cfg.provider]) cfg.provider = "off";      // e.g. "ollama" saved by an older version
  return cfg;
}
// Logs every step of each AI check to the popup's DevTools console
// (right-click the popup -> Inspect -> Console, filter "[AI check]").
function llmLogger(site, pair) {
  const tag = `[AI check] ${site} | ${String(pair.candidate.title).slice(0, 50)}`;
  return (level, event, data) => {
    const fn = level === "error" ? console.error : level === "warn" ? console.warn : level === "info" ? console.info : console.debug;
    const { raw, ...rest } = data || {};
    fn(tag, event, rest, ...(raw !== undefined && level !== "debug" ? ["raw reply:", raw] : []));
  };
}
function llmVerifier(cfg) {
  if (!globalThis.PH_LLM || cfg.provider === "off") return null;
  const withLog = (pair, opts) => ({ ...opts, log: llmLogger(pair.candidate.shop, pair) });
  // extra = { onToken }: called with the reply so far while it streams in
  if (!LLM_MODELS[cfg.provider] || !cfg.apiKey) return null;
  // Gemma answers more slowly (and with "thinking" set to minimal by VerifyGemini.js), so it gets a longer timeout
  const opts = { apiKey: cfg.apiKey, model: cfg.model || LLM_MODELS[cfg.provider], ...(cfg.provider === "gemma" && { timeoutMs: 120000 }) };
  return (pair, extra = {}) => PH_LLM.verifyWithGemini(pair, { ...withLog(pair, opts), ...extra });
  return null;
}

async function llmCheck(site, ref, ctx, res) {
  const rejected = [];
  for (const c of res.scored.slice(0, 3)) {
    const out = await ctx.llm({
      reference: { title: ref.full, price: ctx.refPrice ?? null, shop: ctx.refShop || "" },
      candidate: { title: c.title, price: c.price ?? null, shop: site.domain }
    }, { onToken: (piece, info) => ctx.onAi && ctx.onAi(c.title, info) });
    if (!out.ok) {                                           // unreachable or invalid twice: keep the rules' pick
      const err = out.attempts.at(-1);
      return { ...res, best: { ...res.best, ai: { error: err?.transport_error || "invalid reply" } } };
    }
    const v = out.result;
    console.info(`[AI check] ${site.domain} | verdict`, { candidate: c.title, recommendation: v.recommendation, match_type: v.match_type, confidence: v.confidence, reason: v.reason, ms: Math.round(out.latency_ms), attempts: out.attempts.length });
    if (v.recommendation === "reject") { rejected.push(v); continue; }
    const warn = v.recommendation === "show_with_warning";
    return { ...res, best: { ...c, level: warn ? "similar" : "exact", reasons: warn ? [v.reason] : c.reasons, ai: { verdict: v.recommendation, reason: v.reason, ms: Math.round(out.latency_ms) } } };
  }
  const rej = { ...res.rej };
  if (rejected.some((v) => v.is_accessory || v.match_type === "accessory")) rej.accessory++; else rej.weak++;
  return { ...res, best: null, rej };
}

async function pool(items, n, fn) {
  const queue = [...items];
  await Promise.all(Array.from({ length: n }, async () => { while (queue.length) await fn(queue.shift()); }));
}

// ---------------------------------------------------------------------
// Saved settings
// ---------------------------------------------------------------------
async function loadState() {
  const { state } = await chrome.storage.local.get("state");
  return { enabled: state?.enabled || DEFAULT_ENABLED, custom: state?.custom || [] };
}
const saveState = (st) => chrome.storage.local.set({ state: st });

function parseCustomSite(name, input) {
  input = input.trim();
  if (!name.trim() || !input) return { error: "Enter a name and a website." };
  let url;
  try { url = new URL(/^https?:\/\//i.test(input) ? input : "https://" + input); }
  catch { return { error: "That doesn't look like a valid website." }; }
  const domain = url.hostname.replace(/^www\./, "");
  if (!domain.includes(".")) return { error: "That doesn't look like a valid website." };
  return { site: { id: "c-" + Date.now(), name: name.trim(), domain, search: input.includes("{q}") ? input : null, custom: true } };
}

// ---------------------------------------------------------------------
// UI
// ---------------------------------------------------------------------
// ---- Site logos ---------------------------------------------------------
// Fetched once from a favicon service (Google, then DuckDuckGo, then the site itself),
// saved on this computer, and shown from the saved copy after that.
const BRAND = {
  "amazon.in": ["#ff9900", "#111"], "amazon.com": ["#ff9900", "#111"], "flipkart.com": ["#2874f0", "#fff"],
  "croma.com": ["#12daa8", "#06322a"], "reliancedigital.in": ["#e42529", "#fff"], "vijaysales.com": ["#e31e24", "#fff"],
  "snapdeal.com": ["#e40046", "#fff"], "tatacliq.com": ["#da1c5c", "#fff"], "jiomart.com": ["#0078ad", "#fff"],
  "myntra.com": ["#ff3f6c", "#fff"], "ajio.com": ["#2c4152", "#fff"], "nykaa.com": ["#fc2779", "#fff"],
  "ebay.com": ["#0064d2", "#fff"], "google.com": ["#4285f4", "#fff"]
};
let logoCache = {};
const logoJobs = {};
async function loadLogoCache() { try { const { logos } = await chrome.storage.local.get("logos"); logoCache = logos || {}; } catch (e) {} }
const toDataUrl = (blob) => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(blob); });
async function fetchLogo(domain) {
  const d = encodeURIComponent(domain);
  for (const u of [`https://www.google.com/s2/favicons?domain=${d}&sz=128`, `https://icons.duckduckgo.com/ip3/${d}.ico`, `https://${domain}/favicon.ico`]) {
    try {
      const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 6000);
      const res = await fetch(u, { credentials: "omit", signal: ctl.signal }); clearTimeout(t);
      if (!res.ok) continue;
      const blob = await res.blob();
      if (blob.type.startsWith("image") && blob.size > 100) return await toDataUrl(blob);
    } catch (e) {}
  }
  return null;
}
function logoFor(domain) {
  if (logoCache[domain]) return Promise.resolve(logoCache[domain]);
  if (!logoJobs[domain]) logoJobs[domain] = fetchLogo(domain).then(async (url) => {
    if (url) { logoCache[domain] = url; try { await chrome.storage.local.set({ logos: logoCache }); } catch (e) {} }
    return url;
  });
  return logoJobs[domain];
}
function makeLogo(site, size = 22) {
  const box = document.createElement("span");
  box.style.width = box.style.height = size + "px";
  const showImg = (url) => {
    const img = new Image(); img.alt = ""; img.src = url;
    img.style.width = img.style.height = Math.round(size * 0.78) + "px";
    box.className = "logo"; box.style.background = "#fff"; box.style.color = ""; box.textContent = ""; box.append(img);
  };
  if (logoCache[site.domain]) { showImg(logoCache[site.domain]); return box; }
  // until the real logo arrives: a coloured badge in the shop's brand colour
  let [bg, fg] = BRAND[site.domain] || [null, "#fff"];
  if (!bg) { let h = 0; for (const c of site.name) h = (h * 31 + c.charCodeAt(0)) % 360; bg = `hsl(${h} 55% 42%)`; }
  box.className = "logo fallback"; box.style.background = bg; box.style.color = fg;
  box.style.fontSize = Math.round(size * 0.52) + "px"; box.textContent = site.name[0].toUpperCase();
  logoFor(site.domain).then((url) => { if (url) showImg(url); });
  return box;
}
const SEARCH_ICON = `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/></svg>`;

async function main() {
  const st = await loadState();
  const llmCfg = await loadLlm();
  await loadLogoCache();
  let page = { selection: "", name: "", price: "", currency: "", img: "", host: "" };
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    const [{ result }] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: extractFromDoc });
    if (result) page = result;
  } catch (e) { /* restricted page: manual search still works */ }

  const refPrice = parsePrice(page.price);
  const refInr = page.currency === "INR" || /₹|Rs/.test(page.price) || /\.in$/.test(page.host);
  const hasProduct = !!page.name;
  const results = {};
  let running = false;

  const allSites = () => [...PRESETS, ...st.custom];
  const isOn = (s) => st.enabled.includes(s.id);
  const targets = () => allSites().filter((s) => isOn(s) && !isHere(s, page.host));

  app.innerHTML = "";

  // ---- 1. What we're comparing
  if (hasProduct && !page.selection) {
    const card = el(`
      <div class="product">
        ${page.img ? `<img class="p-img" src="${esc(page.img)}" alt="" />` : ""}
        <div class="p-info">
          <div class="p-name">${esc(prettyName(page.name))}</div>
          <div class="p-meta">
            ${refPrice ? `<span class="p-price">${refInr ? fmt(refPrice) : esc(page.price + (page.currency ? " " + page.currency : ""))}</span>` : ""}
            <span class="p-host"></span>
          </div>
        </div>
      </div>`);
    const hostSite = { name: page.host.replace(/^www\./, ""), domain: page.host.replace(/^www\./, "") };
    const hostBox = card.querySelector(".p-host");
    hostBox.append(makeLogo(hostSite, 16), document.createTextNode(" " + hostSite.name));
    app.append(card);
  } else if (page.selection) {
    app.append(el(`<div class="tip">Using the text you selected on the page.</div>`));
  } else {
    app.append(el(`<div class="tip">Type a product name below, or open a product page, or select some text, then compare.</div>`));
  }

  // ---- 2. Search box
  const field = el(`<div class="field">${SEARCH_ICON}<input id="query" type="text" placeholder="Search any product, e.g. Sony WH-1000XM5" autocomplete="off" /></div>`);
  const input = field.querySelector("input");
  input.value = page.selection || (hasProduct ? shortenTitle(page.name) : "");
  app.append(field);

  if (hasProduct && !page.selection) {
    const seg = el(`<div class="seg" role="group" aria-label="Search text"><button data-m="short" class="on">Short name</button><button data-m="full">Full title</button></div>`);
    seg.addEventListener("click", (e) => {
      const m = e.target.dataset.m; if (!m) return;
      seg.querySelectorAll("button").forEach((b) => b.classList.toggle("on", b.dataset.m === m));
      input.value = m === "short" ? shortenTitle(page.name) : cleanFull(page.name);
    });
    app.append(seg);
  }

  // ---- 3. Pick websites (logo chips)
  const head = el(`<div class="sec-head"><span>Compare on</span><span class="tools"><button class="link" id="all">All</button><span class="dot">·</span><button class="link" id="none">None</button></span></div>`);
  app.append(head);
  const chipsEl = el(`<div class="chips"></div>`);
  app.append(chipsEl);
  const addBox = el(`
    <div class="addbox" hidden>
      <input type="text" id="cname" placeholder="Name, e.g. Meesho" />
      <input type="text" id="curl" placeholder="Website, e.g. meesho.com" />
      <p class="hint">Optional: paste the site's search link and put {q} where the product goes, e.g. https://www.ajio.com/search/?text={q}</p>
      <p class="err" id="cerr"></p>
      <div class="row"><button class="primary small" id="cadd">Add website</button><button class="small" id="ccancel">Cancel</button></div>
    </div>`);
  app.append(addBox);

  function renderChips() {
    chipsEl.innerHTML = "";
    allSites().forEach((s) => {
      const here = isHere(s, page.host);
      const on = isOn(s) && !here;
      const chip = document.createElement("button");
      chip.className = "chip" + (on ? " on" : "") + (here ? " here" : "");
      chip.setAttribute("aria-pressed", String(on));
      chip.title = here ? "You're on this site" : s.searchOnly ? s.name + " (search link only)" : s.name;
      chip.append(makeLogo(s, 20));
      const name = document.createElement("span"); name.textContent = s.name; chip.append(name);
      if (s.custom) {
        const x = document.createElement("span");
        x.className = "chip-x"; x.setAttribute("role", "button"); x.setAttribute("aria-label", "Remove " + s.name); x.textContent = "×";
        x.addEventListener("click", async (e) => {
          e.stopPropagation();
          st.custom = st.custom.filter((c) => c.id !== s.id);
          st.enabled = st.enabled.filter((v) => v !== s.id);
          delete results[s.id];
          await saveState(st); renderChips(); renderResults(); updateButton();
        });
        chip.append(x);
      }
      chip.addEventListener("click", async () => {
        if (here) return;
        st.enabled = isOn(s) ? st.enabled.filter((v) => v !== s.id) : [...st.enabled, s.id];
        await saveState(st); renderChips(); updateButton();
      });
      chipsEl.append(chip);
    });
    const add = document.createElement("button");
    add.className = "chip add"; add.textContent = "+ Add site";
    add.addEventListener("click", () => { addBox.hidden = !addBox.hidden; if (!addBox.hidden) addBox.querySelector("#cname").focus(); });
    chipsEl.append(add);
  }
  head.querySelector("#all").addEventListener("click", async () => { st.enabled = allSites().map((s) => s.id); await saveState(st); renderChips(); updateButton(); });
  head.querySelector("#none").addEventListener("click", async () => { st.enabled = []; await saveState(st); renderChips(); updateButton(); });
  addBox.querySelector("#ccancel").addEventListener("click", () => { addBox.hidden = true; });
  addBox.querySelector("#cadd").addEventListener("click", async () => {
    const { site, error } = parseCustomSite(addBox.querySelector("#cname").value, addBox.querySelector("#curl").value);
    if (error) { addBox.querySelector("#cerr").textContent = error; return; }
    st.custom.push(site); st.enabled.push(site.id);
    await saveState(st);
    addBox.querySelector("#cname").value = ""; addBox.querySelector("#curl").value = ""; addBox.querySelector("#cerr").textContent = "";
    addBox.hidden = true; renderChips(); updateButton();
  });

  // ---- 4. Compare button
  const compareBtn = el(`<button class="cta">Compare prices</button>`);
  app.append(compareBtn);
  function updateButton(text) {
    const n = targets().filter((s) => !s.searchOnly).length;
    compareBtn.disabled = running || n === 0;
    compareBtn.textContent = text || (n === 0 ? "Pick at least one site" : `Compare prices on ${n} site${n === 1 ? "" : "s"}`);
  }

  // ---- 5. Results
  const resultsEl = el(`<section class="results" aria-live="polite"></section>`);
  app.append(resultsEl);

  function renderResults() {
    resultsEl.innerHTML = "";
    const sites = allSites().filter((s) => results[s.id]);
    if (!sites.length) return;
    const loading = sites.some((s) => results[s.id].status === "loading");
    const usable = (s) => { const r = results[s.id]; return r.status === "done" && r.price && isInr(r, s); };
    const exact = sites.filter((s) => usable(s) && results[s.id].level === "exact");
    const lowest = exact.length ? Math.min(...exact.map((s) => results[s.id].price)) : null;

    let ordered = sites;
    if (!loading) {
      const rank = (s) => { const r = results[s.id]; return usable(s) ? (r.level === "exact" ? r.price : 1e12 + r.price) : Infinity; };
      ordered = [...sites].sort((a, b) => rank(a) - rank(b));
    }

    // summary banner
    if (loading) {
      const done = sites.filter((s) => results[s.id].status !== "loading").length;
      resultsEl.append(el(`<div class="banner info"><span class="spin"></span> Checking sites… ${done} of ${sites.length} done</div>`));
    } else if (exact.length) {
      const bestSite = exact.find((s) => results[s.id].price === lowest);
      let extra = "";
      if (refPrice && refInr) extra = lowest < refPrice ? ` · saves ${fmt(refPrice - lowest)} vs this page` : lowest === refPrice ? " · same as this page" : " · this page is cheaper";
      resultsEl.append(el(`<div class="banner good"><span><strong>Best price ${fmt(lowest)}</strong> on ${esc(bestSite.name)}${extra}</span></div>`));
    } else if (sites.some(usable)) {
      resultsEl.append(el(`<div class="banner warn">No clear match found. These are the closest products each site has.</div>`));
    } else {
      resultsEl.append(el(`<div class="banner warn">Couldn't read prices from these sites. Use the Search buttons to check them yourself.</div>`));
    }

    const q = input.value.trim();
    ordered.forEach((s) => {
      const r = results[s.id];
      const isBest = !loading && lowest !== null && r.level === "exact" && usable(s) && r.price === lowest && exact.length > 1;
      let middle = "", side = "";
      if (r.status === "loading" && r.live) {
        middle = `<div class="ailive"><div class="ailabel">AI checking${r.live.attempt > 1 ? " (retry after a validation error)" : ""}: ${esc(r.live.title)}</div><pre class="aistream" data-live="${esc(s.id)}">${esc(r.live.text)}</pre></div>`;
        side = `<span class="spin"></span>`;
      } else if (r.status === "loading") {
        middle = `<div class="skel w90"></div><div class="skel w55"></div>`;
        side = `<span class="spin"></span>`;
      } else if (r.status === "done") {
        const diff = r.level === "exact" && refPrice && refInr && usable(s) ? refPrice - r.price : null;
        middle = `<div class="rtitle" title="${esc(r.title)}">${esc(r.title || "Product page")}</div>
          <div class="rmeta">
            ${r.level === "exact" ? `<span class="pill ok">Likely match</span>` : `<span class="pill var">Check variant</span>`}
            ${r.total ? `<span class="delta">${r.matched}/${r.total} keywords</span>` : ""}
            ${r.ai?.verdict ? `<span class="delta" title="${esc(r.ai.reason)}">AI checked</span>` : r.ai?.error ? `<span class="delta" title="${esc(r.ai.error)}">AI check failed</span>` : ""}
            ${diff > 0 ? `<span class="delta good">${fmt(diff)} cheaper</span>` : diff < 0 ? `<span class="delta">${fmt(-diff)} more</span>` : ""}
          </div>
          ${r.level !== "exact" && r.reasons?.length ? `<div class="why">${esc(r.reasons.slice(0, 3).join(" · "))}</div>` : ""}
          ${r.level === "exact" && r.ai?.reason ? `<div class="why ai">AI: ${esc(r.ai.reason)}${r.ai.ms ? ` · ${(r.ai.ms / 1000).toFixed(1)} s` : ""}</div>` : ""}`;
        side = `${r.price ? `<div class="rprice ${isBest ? "best" : ""}">${priceLabel(r, s)}</div>` : `<div class="rprice na">Price n/a</div>`}
          <a class="open" href="${esc(r.url)}" target="_blank" rel="noopener">Open</a>`;
      } else if (r.status === "link") {
        middle = `<div class="rnote">Search link only, no prices</div>`;
        side = `<a class="open ghost" href="${siteSearchUrl(s, q)}" target="_blank" rel="noopener">Open</a>`;
      } else {
        middle = `<div class="rnote warn">${esc(r.note)}</div>`;
        side = `<a class="open ghost" href="${siteSearchUrl(s, q)}" target="_blank" rel="noopener">Search</a>`;
      }
      const card = el(`
        <div class="rcard ${isBest ? "best" : ""}">
          <span class="slot"></span>
          <div class="rmain"><div class="rtop"><span class="rname">${esc(s.name)}</span>${isBest ? `<span class="pill best">Best price</span>` : ""}</div>${middle}</div>
          <div class="rside">${side}</div>
        </div>`);
      card.querySelector(".slot").replaceWith(makeLogo(s, 30));
      resultsEl.append(card);
    });
  }

  // Streams the AI reply into the site's card as it arrives (only that <pre> is updated per piece).
  function showAiStream(s, title, info) {
    const r = results[s.id];
    if (!r || r.status !== "loading") return;
    const fresh = !r.live || r.live.title !== title || r.live.attempt !== info.attempt;
    r.live = { title, attempt: info.attempt, text: info.text };
    const pre = !fresh && resultsEl.querySelector(`pre[data-live="${CSS.escape(s.id)}"]`);
    if (pre) { pre.textContent = info.text; pre.scrollTop = pre.scrollHeight; }
    else renderResults();
  }

  async function compareHere() {
    const q = input.value.trim();
    if (!q) { input.focus(); return; }
    const generated = hasProduct && !page.selection && [shortenTitle(page.name), cleanFull(page.name)].includes(q);
    const ref = { full: generated ? page.name : q, short: shortenTitle(generated ? page.name : q) };
    const ctx = { refPrice: refInr ? refPrice : null, refShop: page.host.replace(/^www\./, ""), llm: llmVerifier(llmCfg) };
    const all = targets();
    const sites = all.filter((s) => !s.searchOnly);
    if (!sites.length) return;
    Object.keys(results).forEach((k) => delete results[k]);
    all.filter((s) => s.searchOnly).forEach((s) => (results[s.id] = { status: "link" }));
    sites.forEach((s) => (results[s.id] = { status: "loading" }));
    running = true; updateButton("Comparing…");
    renderResults();

    await pool(sites, 3, async (s) => {
      try {
        const best = await findOnSite(s, ref, { ...ctx, onAi: (title, info) => showAiStream(s, title, info) });
        results[s.id] = { status: "done", ...best };
      } catch (e) {
        results[s.id] = { status: "fail", note: e.message === "nomatch"
          ? (e.reason === "accessory" ? "Only accessories or spare parts matched, not the product itself."
            : e.reason === "weak" ? "Results didn't share enough keywords with your product. It may not be sold here."
            : `No ${e.brand ? e.brand + " " : ""}products in this site's results. It may not sell this item.`)
          : `Couldn't read this site (${String(e.message).slice(0, 60)}).` };
      }
      renderResults();
    });

    running = false; updateButton("Compare again");
    renderResults();
  }
  compareBtn.addEventListener("click", compareHere);
  input.addEventListener("keydown", (e) => { if (e.key === "Enter") compareHere(); });

  // ---- 6. Footer
  const foot = el(`
    <div class="foot">
      <button class="link" id="tabs">Open all in tabs instead</button> · <button class="link" id="bench">Model benchmark</button>
      <p class="fine">Pages are read in a hidden frame inside this popup, so no tabs open. Keep it open while comparing; each site can take up to ~20 seconds. Results need at least 4 matching keywords (brand, name, size), or 3 plus part of the model number. Accessories and spare parts are filtered out. "Check variant" means something didn't line up.</p>
    </div>`);
  foot.querySelector("#bench").addEventListener("click", () => chrome.tabs.create({ url: chrome.runtime.getURL("benchmark.html") }));
  foot.querySelector("#tabs").addEventListener("click", () => {
    const q = input.value.trim(); if (!q) { input.focus(); return; }
    targets().forEach((s) => chrome.tabs.create({ url: siteSearchUrl(s, q), active: false }));
  });
  app.append(foot);

  // ---- 7. AI check settings
  const ai = el(`
    <details class="aibox">
      <summary>AI match check: <span id="aistate"></span></summary>
      <select id="aiprov"><option value="off">Off</option><option value="gemini">Gemini 3.5 Flash-Lite (fast)</option><option value="gemma">Gemma 4 (free)</option></select>
      <input type="password" id="aikey" placeholder="Gemini API key" autocomplete="off" />
      <input type="text" id="aimodel" placeholder="Model (blank = default)" autocomplete="off" />
      <p class="hint" id="aihint"></p>
    </details>`);
  const $ = (id) => ai.querySelector(id);
  const syncAi = () => {
    const on = llmCfg.provider !== "off";
    $("#aistate").textContent = on ? (llmCfg.provider === "gemma" ? "Gemma 4" : "Gemini") + (llmCfg.apiKey ? "" : " (add your key)") : "off";
    $("#aikey").hidden = !on;
    $("#aimodel").hidden = !on;
    $("#aimodel").placeholder = on ? `Model (blank = ${LLM_MODELS[llmCfg.provider]})` : "";
    $("#aihint").textContent = !on ? ""
      : "Both use the same Gemini API key (free from Google AI Studio). Gemma 4 has no paid tier, so it never costs anything; it is slower. "
        + "The key is saved on this computer only. Product titles and prices are sent to Google.";
  };
  $("#aiprov").value = llmCfg.provider; $("#aikey").value = llmCfg.apiKey; $("#aimodel").value = llmCfg.model;
  ai.addEventListener("change", async () => {
    if ($("#aiprov").value !== llmCfg.provider) $("#aimodel").value = "";   // a model name belongs to one provider
    Object.assign(llmCfg, { provider: $("#aiprov").value, apiKey: $("#aikey").value.trim(), model: $("#aimodel").value.trim() });
    await chrome.storage.local.set({ llm: llmCfg }); syncAi();
  });
  syncAi();
  app.append(ai);

  renderChips();
  updateButton();
}

main();
