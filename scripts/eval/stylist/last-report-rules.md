# Stylist eval

- Eval set: `stylist-v2` (102 cases)
- Model: not run (no GEMINI_API_KEY)
- Judge: off
- Head to head: off
- Spend (list prices): Gemini $0.0000 in 0 calls · Anthropic $0.0000 in 0 calls · cap $1.00 each
- Human ratings: none
- Season date: 2026-04-15
- Git commit: `c119a3a` · StylistAgent.ts sha256 `e6fc2ec3c640`
- Run at: 2026-12-22T04:46:26Z

## Scorecard

| Metric | Rules only (baseline) | Notes |
|---|---|---|
| **Look pass rate** | 91.4% | All code checks pass (headline) |
| Batch pass rate | 78.4% | All 3 looks in the batch pass |
| 3 looks returned | 96.1% |  |
| Fell back to rules | 0.0% | AI call failed or gave no valid look |
| Avg mood match (0–100) | 79.4 | Same score as the card on Today |
| Anchored on a textbook piece | 87.4% |  |
| Outer layer with no top under it | 0.0% | Lower is better |
| Two coats at once | 0.0% | Lower is better |
| Looks held back by the closet | 18.2% | Not counted as failures |
| Avg weather match (0–100) | 80.1 |  |
| Looks with a piece wrong for the weather | 0.0% | Lower is better |
| Looks missing a needed layer / boots | 0.0% | Lower is better |
| Looks the code fixed for weather | — | Model missed a weather rule (AI only) |
| Looks the code gave a top | — | Model put a layer over no top (AI only) |
| Distinct looks per batch (of 3) | 2.96 |  |
| Piece overlap between looks | 27.3% | Lower = more variety |
| "Wear more" piece used | 100.0% | Cases with a priority piece |
| Skipped pieces kept to ≤1 | 100.0% | Cases with skipped pieces |
| Copy follows the rules | — | ≤20 words, ≤2 sentences, no dash, names a color |
| Avg latency (ms) | 1 |  |

Cases: 102 · looks per source: rules 302

## By mood

Look pass rate (avg mood match).

| mood | Rules only (baseline) |
|---|---|
| Professional | 89.8% (78) |
| Casual | 100.0% (94) |
| Special day | 83.8% (66) |

## By weather

Look pass rate (avg mood match).

| weather | Rules only (baseline) |
|---|---|
| Cold and clear, 2 °C | 94.7% (80) |
| Cool rain, 11 °C | 94.9% (76) |
| Mild and sunny, 19 °C | 91.7% (86) |
| Hot and sunny, 30 °C | 86.1% (79) |
| Snow, -3 °C | 94.3% (73) |
| Windy and cool, 12 °C | 94.3% (79) |
| Warm rain, 26 °C | 85.7% (76) |
| No weather reading | 88.9% (83) |

## By closet

Look pass rate (avg mood match).

| closet | Rules only (baseline) |
|---|---|
| Office minimalist: neutral, work-leaning, 15 pieces | 100.0% (88) |
| Weekend casual: denim, knits and athleisure, 17 pieces | 87.0% (72) |
| Dress-heavy and colorful: skirts, dresses, a few tailored pieces, 18 pieces | 100.0% (90) |
| Brand-new user: 5 starter picks, no outer layer, no boots | 77.8% (68) |

## Failing looks

Up to 20 per source, so regressions are easy to inspect.

### Rules only (baseline) (26 failing)

| Case | Look | Pieces | Why |
|---|---|---|---|
| weekend/professional/hot | 2 | Black Crew Neck T-Shirt, Blue Denim Shorts | no textbook piece for the mood |
| weekend/professional/warm-rain | 2 | Yellow Waterproof Rain Jacket, Black Crew Neck T-Shirt, Blue Denim Shorts | no textbook piece for the mood |
| weekend/occasion/mild | 2 | Grey Cardigan, Cream Knit Sweater, Black Slim Jeans, Brown Ankle Boots | no textbook piece for the mood |
| weekend/occasion/mild | 3 | Cream Knit Sweater, Blue Slim Jeans, Brown Ankle Boots | no textbook piece for the mood |
| weekend/occasion/hot | 2 | Grey Cardigan, Black Crew Neck T-Shirt, Black Slim Jeans | no textbook piece for the mood |
| weekend/occasion/hot | 3 | Black Crew Neck T-Shirt, Blue Slim Jeans | no textbook piece for the mood |
| weekend/occasion/warm-rain | 2 | Yellow Waterproof Rain Jacket, Black Crew Neck T-Shirt, Black Slim Jeans | no textbook piece for the mood |
| weekend/occasion/warm-rain | 3 | Yellow Waterproof Rain Jacket, Black Crew Neck T-Shirt, Blue Slim Jeans | no textbook piece for the mood |
| weekend/occasion/unknown | 2 | Grey Cardigan, Cream Knit Sweater, Black Slim Jeans, Brown Ankle Boots | no textbook piece for the mood |
| weekend/occasion/unknown | 3 | Cream Knit Sweater, Blue Slim Jeans, Brown Ankle Boots | no textbook piece for the mood |
| starter/professional/cold | 2 | White Crew Neck T-Shirt, Blue Slim Jeans | no textbook piece for the mood |
| starter/professional/cool-rain | 2 | White Crew Neck T-Shirt, Blue Slim Jeans | no textbook piece for the mood |
| starter/professional/mild | 2 | White Crew Neck T-Shirt, Blue Slim Jeans | no textbook piece for the mood |
| starter/professional/hot | 2 | White Crew Neck T-Shirt, Blue Slim Jeans | no textbook piece for the mood |
| starter/professional/snow | 2 | White Crew Neck T-Shirt, Blue Slim Jeans | no textbook piece for the mood |
| starter/professional/windy | 2 | White Crew Neck T-Shirt, Blue Slim Jeans | no textbook piece for the mood |
| starter/professional/warm-rain | 2 | White Crew Neck T-Shirt, Blue Slim Jeans | no textbook piece for the mood |
| starter/professional/unknown | 2 | White Crew Neck T-Shirt, Blue Slim Jeans | no textbook piece for the mood |
| starter/occasion/cold | 2 | White Crew Neck T-Shirt, Beige Chinos | no textbook piece for the mood |
| starter/occasion/cool-rain | 2 | White Crew Neck T-Shirt, Beige Chinos | no textbook piece for the mood |

## How to read this

- **Code checks** use the same mood and weather rules as the app (`moodFit.ts`, `weatherFit.ts`, `docs/STYLE_RULES.md`). They catch rule breaks, not taste.
- **Rules only** is what users see when the AI is down. If the AI does not beat it on taste (judge and human thumbs) while matching it on the code checks, the model call is not earning its latency and cost.
- **Taste** comes from the LLM judge (`EVAL_JUDGE=1`) and from people rating looks blind on `scripts/eval/stylist/out/review.html`. Trust the judge only once its kappa against people is 0.6 or higher.
