# Price Hopper (v1.7.2)

Compare any product across the shopping sites you choose.

- Works on ANY page: detects the product (JSON-LD / meta / Amazon selectors), uses text you've selected, or lets you type a product name.
- Tick the sites to compare against; add your own (name + domain, optionally a search URL with {q}).
- Each site's search page is read in a hidden frame inside the popup (no tabs open). The best match per site is shown with its price, marked "Likely match" or "Check variant"; accessories and spare parts are filtered out, and the cheapest likely match is highlighted.
- "Open all in tabs instead" opens every ticked site's search in background tabs.
- Your site choices are saved.

Install: chrome://extensions -> Developer mode -> Load unpacked -> select this folder.

## AI match check (ProductAuthentication/)

Checks whether a found listing is really the same product, not an accessory or spare part.
`llm-core.js` holds the schema, validator, prompt and the retry loop (one retry, sent with the validator's errors).
`VerifyGemini.js` calls the Gemini API. Turn it on at the bottom of the popup under "AI match check" and choose a model; both use the same free Gemini API key from Google AI Studio:
- **Gemini 3.5 Flash-Lite**: fast (about 1–2 s a check). Free on the free tier; $0.30 / $2.50 per 1M tokens on the paid tier.
- **Gemma 4** (`gemma-4-26b-a4b-it`): free of charge, no paid tier; slower (about 4–6 s a check).

Replies are streamed (`streamGenerateContent?alt=sse`): while a site is being checked, its card shows the JSON as it arrives. Validation runs on the complete reply.

Latest benchmark results: [RESULTS.md](RESULTS.md).

**Benchmark inside the extension:** popup footer → "Model benchmark" opens `benchmark.html`. It runs the 30 pairs from `bench/tasks.json` on Gemini 3.5 Flash-Lite and Gemma 4 side by side (with the Gemini key saved in the popup), streams each reply, and shows success, valid-JSON rate, latency and cost as a table plus a per-task grid. The last run is saved; "Copy table as Markdown" copies it.

## Benchmark (bench/)

`bench/tasks.json` holds 30 labelled pairs: 11 accessory, 8 exact, 5 variant or pack, 4 different product and 2 refurbished or open box.

```sh
# Run: current rule-based matcher, Gemini, and Gemma 4 (open model, same Gemini key)
GEMINI_API_KEY=... node bench/run.js
GEMINI_API_KEY=... node bench/run.js --providers gemini,gemma --repeat 3
```

The table prints to the terminal and is also saved to `bench/results/<time>.md`. Raw replies are saved alongside it in `.json`.
Success: `same_product` and `recommendation` both match the label. Valid JSON: the reply parses and passes the schema.
Cost: tokens × price per 1M tokens. Defaults come from Google's pricing page (Dec 2026): gemini-3.5-flash-lite $0.30 in / $2.50 out, Gemma 4 free. Override with `GEMINI_PRICE_IN` / `GEMINI_PRICE_OUT` / `GEMMA_PRICE_IN` / `GEMMA_PRICE_OUT`.
First token: time until the first streamed piece of the reply arrived.
