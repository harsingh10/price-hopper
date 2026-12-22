// Reads product cards (title, link, price) out of a search-results page.
// Self-contained: runs inside a live tab (executeScript) or on fetched HTML.
function scrapeSearchResults(doc = document, base = location.href) {
  const PRICE = /(₹|Rs\.?|INR|\$|USD|£|€)\s?([\d,]+(?:\.\d{1,2})?)/i;
  const CUR = { "₹": "INR", rs: "INR", "rs.": "INR", inr: "INR", "$": "USD", usd: "USD", "£": "GBP", "€": "EUR" };
  const host = new URL(base).hostname;
  const root = host.split(".").slice(-2).join(".");
  const skip = /(\/sspa\/|\/gp\/(bestsellers|help)|javascript:|\/cart|\/login|\/account|\/help|\/customer|\/category|\/offers)/i;
  const found = new Map();
  for (const a of doc.querySelectorAll("a[href]")) {
    let u; try { u = new URL(a.getAttribute("href"), base); } catch (e) { continue; }
    if (!/^https?:$/.test(u.protocol) || !u.hostname.endsWith(root)) continue;
    if (skip.test(u.pathname + u.search) || u.pathname.length < 4) continue;
    const key = u.origin + u.pathname;
    let card = a, m = null;
    for (let i = 0; i < 6 && card; i++) {
      const t = card.textContent || "";
      if (t.length < 1200 && (m = t.match(PRICE))) break;
      card = card.parentElement; m = null;
    }
    if (!m) continue;
    const img = a.querySelector("img") || card.querySelector("img");
    let title = (a.getAttribute("title") || a.textContent || "").replace(/\s+/g, " ").trim();
    if (title.length < 12 && img?.alt) title = img.alt.trim();
    if (title.length < 12) { const h = card.querySelector("h1,h2,h3,h4,[class*=title i],[class*=name i]"); if (h) title = h.textContent.replace(/\s+/g, " ").trim(); }
    if (title.length < 8) continue;
    const prev = found.get(key);
    if (prev && prev.title.length >= title.length) continue;
    found.set(key, { title: title.slice(0, 200), url: u.href, price: parseFloat(m[2].replace(/,/g, "")), currency: CUR[m[1].toLowerCase()] || "", img: img?.src || "" });
    if (found.size >= 20) break;
  }
  return [...found.values()];
}
