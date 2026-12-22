# Price Hopper: AI match check results

**Task:** decide whether a listing found on another shop is the same product as the one you are looking at, or an accessory, spare part, variant or different product. The model must reply with JSON that follows the schema in [`ProductAuthentication/llm-core.js`](ProductAuthentication/llm-core.js). Every reply is validated. If validation fails, the model gets one retry that includes the validator's error messages.

**Task set:** 30 labelled pairs in [`bench/tasks.json`](bench/tasks.json): 11 accessory, 8 exact, 5 variant or pack, 4 different product, 2 refurbished or open box.

**Models:** Gemini 3.5 Flash-Lite (`gemini-3.5-flash-lite`) and Gemma 4 (`gemma-4-26b-a4b-it`, thinking set to minimal), both through the Gemini API with replies streamed. The extension's own rule-based matcher is the baseline.

## Results (18 Dec 2026, streamed)

| Model | Success | Valid JSON (1st try / after retry) | Accuracy when the API replied | First token p50 | Latency p50 / p95 | Avg tokens in / out | Cost per 30-pair run | Cost per 1k checks |
|---|---|---|---|---|---|---|---|---|
| Rules (baseline) | 57% (17/30) | n/a | 57% | n/a | 0.1 ms / 1.3 ms | – | $0 | $0 |
| Gemini 3.5 Flash-Lite | 90% (27/30) | 100% / 100% (28/28) | **96%** (27/28) | 1.2 s | 1.9 s / 6.5 s | 917 / 184 | $0.022 | $0.74 |
| Gemma 4 26B A4B | 70% (21/30) | 100% / 100% (22/22) | **95%** (21/22) | 4.0 s | 6.4 s / 39.4 s | 719 / 95 | $0 | $0 |

On this day Google's API was overloaded: 2 of 30 Gemini checks and 8 of 30 Gemma checks got a "model is experiencing high demand" error even after three back-off retries. Those count as misses under **Success**. **Accuracy when the API replied** leaves them out and shows how well each model decides when it does answer.

### Earlier run (13 Dec 2026, before streaming, quieter API)

| Model | Success | Valid JSON (1st try / after retry) | API errors | Latency p50 / p95 | Avg tokens in / out | Cost per 1k checks |
|---|---|---|---|---|---|---|
| Gemini 3.5 Flash-Lite | 97% | 100% / 100% | 0/30 | 0.97 s / 1.3 s | 982 / 205 | $0.81 |
| Gemma 4 26B A4B | 87% | 100% / 100% (28/28) | 2/30 | 4.1 s / 22.3 s | 916 / 124 | $0 |

In another run that day, 1 Gemini reply (3%) failed validation on the first try and the retry fixed it (97% → 100% valid JSON). Gemma had 73% valid JSON in that run, and the retry did not raise it.

## What the columns mean

- **Success:** `same_product` and `recommendation` both match the label. A check with no reply counts as a miss.
- **Valid JSON:** the reply parses and passes the schema. Counted over checks that got a reply.
- **First token:** time until the first streamed piece of the reply arrived.
- **Latency:** time until the full reply was parsed and validated, including the JSON retry and API back-off. Waits to stay under the free tier's per-minute limit are not counted.
- **Cost:** measured tokens × price. Gemini 3.5 Flash-Lite paid tier: $0.30 per 1M input tokens and $2.50 per 1M output tokens, thinking included ([Gemini API pricing](https://ai.google.dev/gemini-api/docs/pricing), read Dec 2026). Gemma 4 is free of charge on the Gemini API and has no paid tier. The runs themselves used the free tier, so the Gemini cost is what the paid tier would charge.

## Takeaways

- **Gemini 3.5 Flash-Lite is the better choice for the extension.** It is the most accurate, and the fastest after the rules: about 1 s to the first token and under 2 s per check. It costs well under $1 per 1,000 checks.
- **Gemma 4 is free and almost as accurate when it answers**, but it is 3–4× slower and failed far more often under load.
- **Both models caught accessories the rules miss.** The rules let 4 of 11 accessories through as "check variant" and wrongly rejected 1 exact match. Neither model rejected an exact match.
- **Structured output was reliable:** 100% of replies were valid after at most one retry.

## Reproduce

```sh
# GEMINI_API_KEY in .env (not committed)
node bench/run.js --providers rules,gemini,gemma
```

Each run writes `bench/results/<time>.md`, `.json` (raw replies) and `.log`. That folder is not committed, so the tables above are copied from:
- `bench/results/2026-12-18T03-10-05-253Z.md`: the 18 Dec streamed run above.
- `bench/results/2026-12-18T03-21-53-132Z.md`: a second run the same day under heavier API load. Gemini 25/25 correct when it replied, 5/30 API errors. Gemma 17/19, 11/30 API errors.
- `bench/results/2026-12-13T11-53-54-608Z.md`: the 13 Dec run.
