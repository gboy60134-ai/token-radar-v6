[![Build the best token launch radar](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01)
[![Rank](https://make.fun/badge/token-radar-01/gboy60134-ai/token-radar-v6/rank.svg)](https://make.fun/bounty/token-radar-01)
[![Reward](https://make.fun/badge/token-radar-01/gboy60134-ai/token-radar-v6/reward.svg)](https://make.fun/bounty/token-radar-01)

# Token Radar v6 — "Northlight Rebuilt"

A launch radar for [make.fun's Build the best token launch radar bounty](https://make.fun/bounty/token-radar-01). It reads the sealed DefiLlama snapshot, works out which pre-token protocols are worth farming, and hands in a dashboard that ranks them by **expected value** — what a token launch would be worth, times the chance it happens within a year.

## The model

Fitted at run time from the snapshot's own launched protocols (128 with a market cap), never from a hardcoded list of names:

- **Value.** `log10(market cap) = 6.1807 + 0.5137 · log10(TVL / $1M) + category shift`. A token is worth a falling fraction of TVL as TVL grows. Category shifts are shrunk toward zero (k = 20) so thin categories cannot swing the board.
- **Momentum.** A small positive prior, not a fitted slope: a protocol up 20% in a week is worth 10% more than the line says, one down 20% is worth 10% less. (The fitted 7-day slope on this snapshot is steeply negative because the snapshot was taken in a down week — it would punish the very protocols that are growing.)
- **Odds.** A censored hazard from exposure: 95 launches over 1,321.5 tracked years gives 0.0719 launches a year. Each category gets a shrunk multiplier (clamped 0.4–2.5); the one-year launch chance is `1 − exp(−hazard × multiplier)`. The share launched by age band matches this flat hazard, so a protocol's age does not raise or lower its odds — age is shown because it sets how much exposure the hazard rests on.
- **Rank.** Expected value = implied value × odds. Farm is the top 12, Watch the next 108, Skip the rest.

## The board

200 rows, all pre-token, ranked by expected value. It covers all 40 of the snapshot's watchlist protocols, plus the best of the rest below the $50M floor. Protocols that could not plausibly issue a token are left out — centralised exchanges, bridges, liquid staking and restaking, wrapped or staked products, versioned copies and exchange-named products — the snapshot's own watchlist exclusions, minus its TVL floor. A protocol is said to record no token, never that it has none.

Top 5 by expected value: Ethena USDe $23.25M · Morpho Blue $9.30M · Sky Lending $6.29M · SparkLend $5.70M · Spark Savings $4.78M.

## The dashboard

`dashboard/` is a static page (no network): a sortable, filterable board, a detail view for every protocol with its model breakdown and farm plan, and a section explaining the model. Each farm plan is written for its category and names the protocol and its main chain, with what each step costs and how long it takes.

## Run it

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input <path to snapshot.json>
```

`main.ts` (Node 22, standard library only) reads the snapshot, writes `board.json`, writes the dashboard data, copies `dashboard/` and `screenshots/` to the output, and writes `dossier.json` with `buildDossier` from `vendor/makefun-board.ts`. Run it twice from different directories: the bytes are identical.

## Layout

- `main.ts` — the program (fits the model, ranks the board, writes the output)
- `dashboard/` — `index.html`, `app.css`, `app.js` (the page; `data.js` is generated beside them)
- `screenshots/` — the board, a protocol detail view and a filtered view
- `vendor/makefun-board.ts` — the kit's dossier library, byte for byte
- `BUILD_NOTES.md` — the analysis behind v6: why the prior version regressed, the candidates tested, and what was picked
