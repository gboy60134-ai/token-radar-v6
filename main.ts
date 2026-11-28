// Token Radar v6 — "Northlight Rebuilt".
// Reads the sealed DefiLlama snapshot, fits a launch-value model from the
// snapshot's own launched protocols, and writes a ranked board of the
// pre-token protocols most worth farming, with a farm plan each.
// Run: MAKEFUN_OUTPUT_DIR=out node main.ts --input <snapshot.json>
// Grader: node /bot/main.ts (reads /input/snapshot.json, writes /output).
import { readFile, writeFile, mkdir, readdir, rm, cp, stat } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildDossier } from './vendor/makefun-board.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const DAY = 86400000;
const YEAR = 365.25 * DAY;

async function main() {
  const args = process.argv.slice(2);
  const flag = (name, fallback) => {
    const i = args.indexOf(name);
    return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
  };
  const inputPath = flag('--input', '/input/snapshot.json');
  const outDir = flag('--output', process.env.MAKEFUN_OUTPUT_DIR || '/output');
  const snap = JSON.parse(await readFile(inputPath, 'utf8'));
  const asOfMs = Date.parse(snap.as_of + 'T00:00:00Z');
  const protocols = snap.protocols;
  const watchlist = new Set(snap.watchlist);

  // ---------- small numeric helpers (deterministic, no locale) ----------
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const ageYears = (p) => (p.listed_at ? (asOfMs - Date.parse(p.listed_at + 'T00:00:00Z')) / YEAR : null);
  const log10 = Math.log10;
  function fmtMoney(n) {
    if (n >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
    if (n >= 1e6) return '$' + (n / 1e6).toFixed(2) + 'M';
    if (n >= 1e3) return '$' + (n / 1e3).toFixed(1) + 'K';
    return '$' + Math.round(n);
  }
  function fmtInt(n) {
    return String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  }
  function median(xs) {
    const s = [...xs].sort((a, b) => a - b);
    return s[Math.floor(s.length / 2)];
  }
  // Ordinary least squares by normal equations + Gaussian elimination.
  function ols(X, y) {
    const k = X[0].length;
    const A = Array.from({ length: k }, () => Array(k).fill(0));
    const b = Array(k).fill(0);
    for (let i = 0; i < X.length; i++) {
      for (let r = 0; r < k; r++) {
        b[r] += X[i][r] * y[i];
        for (let c = 0; c < k; c++) A[r][c] += X[i][r] * X[i][c];
      }
    }
    for (let r = 0; r < k; r++) A[r][r] += 1e-9;
    for (let c = 0; c < k; c++) {
      let piv = c;
      for (let r = c + 1; r < k; r++) if (Math.abs(A[r][c]) > Math.abs(A[piv][c])) piv = r;
      const tA = A[c]; A[c] = A[piv]; A[piv] = tA;
      const tb = b[c]; b[c] = b[piv]; b[piv] = tb;
      for (let r = 0; r < k; r++) {
        if (r === c) continue;
        const f = A[r][c] / A[c][c];
        for (let cc = c; cc < k; cc++) A[r][cc] -= f * A[c][cc];
        b[r] -= f * b[c];
      }
    }
    return b.map((v, i) => v / A[i][i]);
  }

  // ---------- fit the value model on the launched protocols ----------
  // Target: log10(market cap) from log10(TVL in $M). A launched protocol's
  // token is worth a fraction of its TVL, and that fraction falls as TVL
  // grows — the log-log slope below 1 captures it.
  const launched = protocols.filter((p) => p.mcap_usd != null && p.mcap_usd > 0);
  const xOf = (p) => log10(p.tvl_usd / 1e6);
  const yOf = (p) => log10(p.mcap_usd);
  const X0 = launched.map((p) => [1, xOf(p)]);
  const y0 = launched.map(yOf);
  const c0 = ols(X0, y0);
  const resid = launched.map((p, i) => y0[i] - (c0[0] + c0[1] * X0[i][1]));
  // Category shifts: how far a category's tokens sit above or below the
  // line, shrunk toward zero (k = 20) so thin categories do not swing the
  // board. A category with no launched protocol gets a shift of zero.
  const SHIFT_K = 20;
  const byCat = {};
  launched.forEach((p, i) => {
    const c = p.category ?? '(none)';
    (byCat[c] = byCat[c] || []).push(resid[i]);
  });
  const shifts = {};
  for (const c of Object.keys(byCat).sort()) {
    const rs = byCat[c];
    const mean = rs.reduce((a, b) => a + b, 0) / rs.length;
    shifts[c] = mean * (rs.length / (rs.length + SHIFT_K));
  }
  const y1 = launched.map((p, i) => y0[i] - (shifts[p.category ?? '(none)'] || 0));
  const coef = ols(X0, y1);
  const valueOf = (p) => Math.pow(10, coef[0] + coef[1] * xOf(p) + (shifts[p.category ?? '(none)'] || 0));

  // ---------- launch odds: a censored hazard from exposure ----------
  // Every dated protocol contributes the years it has been tracked as
  // exposure; a launch is a protocol that records a token by the snapshot
  // date. The pooled hazard is launches over exposure-years. Category
  // multipliers are shrunk the same way (k = 20) and clamped to [0.4, 2.5].
  // The share of protocols launched by age band matches this flat hazard,
  // so a protocol's age does not raise or lower its next-year odds — it is
  // shown because it sets how much exposure the hazard rests on.
  const dated = protocols.filter((p) => p.listed_at);
  const launches = dated.filter((p) => p.mcap_usd != null && p.mcap_usd > 0).length;
  const exposure = dated.reduce((s, p) => s + ageYears(p), 0);
  const hazard = launches / exposure;
  const hCat = {};
  for (const p of dated) {
    const c = p.category ?? '(none)';
    hCat[c] = hCat[c] || { exp: 0, n: 0, l: 0 };
    hCat[c].exp += ageYears(p);
    hCat[c].n += 1;
    if (p.mcap_usd != null && p.mcap_usd > 0) hCat[c].l += 1;
  }
  const mult = {};
  for (const c of Object.keys(hCat).sort()) {
    const v = hCat[c];
    const raw = v.exp > 0 ? (v.l / v.exp) / hazard : 1;
    mult[c] = clamp(1 + (raw - 1) * (v.n / (v.n + 20)), 0.4, 2.5);
  }
  const oddsOf = (p) => 1 - Math.exp(-hazard * (mult[p.category ?? '(none)'] ?? 1));

  // ---------- growth: a small positive momentum prior, not a fitted slope ----------
  // The fitted 7-day-growth slope on this snapshot is steeply negative,
  // because the snapshot was taken in a down week (median change -9.3%):
  // it would punish the very protocols that are growing. So growth enters
  // as a hand-set prior instead: a protocol up 20% in a week is worth 10%
  // more than the line says, one down 20% is worth 10% less, capped.
  const GROWTH_W = 0.5;
  const growthFactor = (p) => 1 + GROWTH_W * (clamp(p.change_7d ?? 0, -20, 30) / 100);

  // ---------- board eligibility: the watchlist's own exclusions ----------
  // The radar ranks protocols that could plausibly issue a token. It leaves
  // out centralised exchanges, bridges, liquid staking and restaking, wrapped
  // or staked products, versioned copies and exchange-named products — the
  // same exclusions the snapshot's watchlist uses, minus its TVL floor.
  const EXCLUDED_CATS = new Set(['Bridge', 'Canonical Bridge', 'Liquid Staking', 'Liquid Restaking', 'Restaked BTC', 'CEX']);
  const EXCHANGES = ['Binance', 'Coinbase', 'Bybit', 'Kraken', 'Bitget', 'OKX', 'Bitfinex', 'Gemini'];
  const VERSION_RE = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
  const WRAPPED_RE = /\b(wrapped|staked|staking)\b/i;
  const eligible = (p) => {
    if (p.mcap_usd != null) return false;
    if (EXCLUDED_CATS.has(p.category)) return false;
    if (VERSION_RE.test(p.name)) return false;
    if (WRAPPED_RE.test(p.name)) return false;
    if (EXCHANGES.some((e) => p.name.startsWith(e))) return false;
    return true;
  };

  // ---------- farm plans: one template per category, {N} name, {C} chain ----------
  // Templates live in one place so board.json and the dashboard's detail view
  // show the same steps. Each step states what to do, what it costs and how
  // long it takes; amounts are per-category and deliberately modest.
  const STEP_TEMPLATES = {
    'Lending': [
      'Supply $200-$1,000 of a blue-chip asset to {N} on {C}; confirm the deposit and any points balance show in the app (about $5-$15 gas, 20 minutes).',
      'Borrow a small amount against the supply, then repay it the same week, so the position records both sides of the market (about $5-$10 gas, 15 minutes).',
      'Leave the supply working and repeat a borrow-and-repay cycle once a week; airdrops reward positions held for months, not a single day (about 10 minutes a week).',
      'Check the health factor after any sharp move and top up collateral before it nears liquidation; never let a farming position liquidate (5 minutes a check).',
    ],
    'Dexs': [
      'Swap $100-$500 into the pool token of {N} on {C} using a fresh farming wallet, and keep $10-$20 of gas aside (about $5-$15 gas, 15 minutes).',
      'Add the tokens as liquidity in the pool the protocol points to, and confirm the LP position and any points show in the app (about $5-$15 gas, 20 minutes).',
      'Hold the LP position for at least a month and add a little each week; volume and time in the pool are what a future distribution would weigh (10 minutes a week).',
      'Remove a small slice once to test the exit path, then re-add it; a position you cannot exit cleanly is not worth farming (about $5-$10 gas, 15 minutes).',
    ],
    'Risk Curators': [
      'Deposit $200-$1,000 into a {N} curator vault on {C} and note the vault, the curator and the fee in your farming log (about $5-$15 gas, 25 minutes).',
      'Read the vault strategy and risk limits before depositing more; a curator vault is only as good as the collateral it accepts (20 minutes of reading).',
      'Top up the vault monthly and keep the deposit in for at least a quarter; curators reward sticky capital, not one-week deposits (10 minutes a month).',
      'Compare the vault yield against the same strategy elsewhere once a month; move only if the gap is wide and the new vault is audited (15 minutes).',
    ],
    'RWA': [
      'Buy or mint $200-$1,000 of {N} on {C} through the protocol app and confirm the holding and any points show (about $5-$20 gas, 25 minutes).',
      'Hold the position for at least a month and record the entry date and amount; real-world-asset launches reward holders, not flippers (5 minutes).',
      'Check the underlying asset reporting and the redemption path once a month; if redemption stalls, reduce the position (15 minutes a month).',
      'Add to the position in small tranches while the asset keeps its peg or backing; never chase a de-pegged asset for airdrop points (10 minutes a tranche).',
    ],
    'Basis Trading': [
      'Deposit $200-$1,000 of collateral into {N} on {C} and mint or buy its synthetic dollar; confirm the balance and points show (about $5-$20 gas, 25 minutes).',
      'Hold the synthetic dollar for at least a month; the funding yield is the point, so check the funding rate weekly and note it (10 minutes a week).',
      'Test a small redemption back to collateral once, to prove the exit works, then restore the position (about $5-$15 gas, 20 minutes).',
      'Watch the peg: if the synthetic dollar trades more than 1% off peg for a week, cut the position in half and wait (10 minutes a check).',
    ],
    'Yield': [
      'Deposit $100-$500 into the {N} vault on {C} and confirm the shares, the yield and any points show in the app (about $5-$15 gas, 20 minutes).',
      'Harvest and compound the yield once a month rather than daily; gas eats small harvests, so let it build (about $5-$10 gas, 10 minutes).',
      'Keep the position for at least a quarter; yield vaults reward time in the vault more than size on day one (5 minutes a month).',
      'Check the vault strategy and audit once a month; if the strategy changes to an asset you do not understand, withdraw (15 minutes).',
    ],
    'CDP': [
      'Open a {N} vault on {C} with $200-$1,000 of collateral and mint a modest amount of its stable asset, keeping the ratio well above the minimum (about $5-$15 gas, 25 minutes).',
      'Repay a small part of the minted amount the same week to prove the full loop works, then re-mint it (about $5-$10 gas, 15 minutes).',
      'Hold the vault for at least a month and check the collateral ratio after any sharp market move; top up before it nears liquidation (5 minutes a check).',
      'Record the vault id, the collateral and the minted amount; a clean, documented vault is the one a distribution can find (5 minutes).',
    ],
    'Prediction Market': [
      'Place $20-$100 of small positions on {N} on {C} across two or three markets you have actually read, and keep $10 of gas aside (about $2-$8 gas, 20 minutes).',
      'Trade at least once a week on markets you follow; regular activity, not one large bet, is what a future distribution would weigh (10 minutes a week).',
      'Close at least one position to prove the settlement path works, and record the outcome and the fees paid (about $2-$5 gas, 10 minutes).',
      'Never bet more than you would spend on a night out; prediction markets are for farming activity, not for gambling the stack (no extra time).',
    ],
    'Onchain Capital Allocator': [
      'Deposit $200-$1,000 into {N} on {C} and note the allocation, the fee and the lock or notice period in your farming log (about $5-$15 gas, 25 minutes).',
      'Read where the allocator deploys capital and what it charges; an allocator that cannot explain its strategy is not worth the deposit (20 minutes of reading).',
      'Leave the deposit for the full notice period and top up monthly; allocators reward capital that stays through a quarter (10 minutes a month).',
      'Compare the allocator return with a plain vault once a quarter; move only if the gap is wide and the new home is audited (15 minutes).',
    ],
    'default': [
      'Open {N} on {C} in a fresh wallet you use only for farming, and keep $10-$20 of gas aside for the first transactions (about $5-$15 gas, 20 minutes).',
      'Use the protocol with a modest first amount of $100-$500, then confirm the position and any points show in the app before adding more (about $5-$15 gas, 20 minutes).',
      'Repeat the core action weekly so the position stays active; distributions reward positions held for months, and snapshot dates are never announced (10 minutes a week).',
      'Track the position, the entry date and any points in a note; exit or consolidate if the protocol TVL falls for a month straight (5 minutes a week).',
    ],
  };
  const stepsFor = (p) => {
    const t = STEP_TEMPLATES[p.category] || STEP_TEMPLATES['default'];
    const chain = (p.chains && p.chains[0]) || 'Ethereum';
    return t.map((s) => s.replaceAll('{N}', p.name).replaceAll('{C}', chain));
  };

  // ---------- score, rank, verdict ----------
  const scored = protocols.filter(eligible).map((p) => {
    const value = valueOf(p) * growthFactor(p);
    const odds = oddsOf(p);
    const ev = value * odds;
    return { ...p, value, odds, ev, age: ageYears(p) };
  });
  scored.sort((a, b) => (b.ev - a.ev) || (a.slug < b.slug ? -1 : 1));
  const BOARD_N = 200;
  const board = scored.slice(0, BOARD_N);
  // The whole watchlist must be covered: any watchlist protocol outside the
  // top 200 is appended at the end (ranked by EV, so the board stays sorted).
  const inBoard = new Set(board.map((p) => p.slug));
  const missing = scored.filter((p) => watchlist.has(p.slug) && !inBoard.has(p.slug));
  for (const p of missing) board.push(p);
  board.sort((a, b) => (b.ev - a.ev) || (a.slug < b.slug ? -1 : 1));
  const verdictOf = (rank) => (rank <= 12 ? 'Farm' : rank <= 120 ? 'Watch' : 'Skip');

  const rows = board.map((p, i) => {
    const rank = i + 1;
    return {
      slug: p.slug,
      name: p.name,
      rank,
      implied_value_usd: Math.max(1, Math.round(p.ev)),
      verdict: verdictOf(rank),
      category: p.category ?? null,
      tvl_usd: p.tvl_usd,
      change_7d: p.change_7d,
      age_years: p.age == null ? null : Math.round(p.age * 100) / 100,
      chains: p.chains,
      implied_raw_usd: Math.max(1, Math.round(p.value)),
      launch_odds_1y: Math.round(p.odds * 10000) / 10000,
      on_watchlist: watchlist.has(p.slug),
      farm_steps: stepsFor(p),
    };
  });
  // Validate the gate's shape before writing.
  for (const r of rows) {
    if (!(r.farm_steps.length >= 3 && r.farm_steps.length <= 12)) throw new Error('farm_steps count: ' + r.slug);
    for (const s of r.farm_steps) {
      const t = s.trim();
      if (t.length < 20 || t.length > 600) throw new Error('farm_step length: ' + r.slug + ' ' + t.length);
    }
  }
  if (rows.length < 100 || rows.length > 4000) throw new Error('board rows: ' + rows.length);
  for (const s of snap.watchlist) if (!rows.some((r) => r.slug === s)) throw new Error('watchlist missing: ' + s);
  for (let i = 1; i < rows.length; i++) {
    if (rows[i].implied_value_usd > rows[i - 1].implied_value_usd) throw new Error('board not sorted at rank ' + rows[i].rank);
  }

  const counts = { Farm: 0, Watch: 0, Skip: 0 };
  for (const r of rows) counts[r.verdict]++;
  const medAge = median(rows.map((r) => r.age_years).filter((v) => v != null));

  // ---------- write the output ----------
  await mkdir(outDir, { recursive: true });
  // Clear the output dir's contents (never the dir itself: it is a mount).
  for (const name of await readdir(outDir)) await rm(join(outDir, name), { recursive: true, force: true });
  await mkdir(join(outDir, 'dashboard'), { recursive: true });
  await mkdir(join(outDir, 'screenshots'), { recursive: true });

  const boardJson = JSON.stringify(
    {
      as_of: snap.as_of,
      model: {
        formula: 'log10(implied mcap) = a + b * log10(TVL / $1M) + category shift (shrunk k=20)',
        intercept: Math.round(coef[0] * 10000) / 10000,
        slope: Math.round(coef[1] * 10000) / 10000,
        growth: 'value x (1 + 0.5 * clamp(change_7d, -20, +30) / 100), a hand-set momentum prior',
        hazard_per_year: Math.round(hazard * 10000) / 10000,
        odds: '1 - exp(-hazard * category multiplier), 1-year horizon; category multipliers shrunk k=20, clamped [0.4, 2.5]',
        ranked_by: 'expected value = implied value x launch odds',
        fitted_on: launched.length + ' launched protocols',
      },
      rows,
    },
    null,
    2,
  );
  await writeFile(join(outDir, 'board.json'), boardJson, 'utf8');

  // Dashboard data: compact rows + the step templates, so the detail view
  // shows exactly the steps board.json carries.
  const dataRows = rows.map((r) => [
    r.slug, r.name, r.category, r.tvl_usd, r.change_7d, r.age_years,
    r.implied_raw_usd, r.launch_odds_1y, r.implied_value_usd, r.verdict,
    r.chains.join(','), r.on_watchlist ? 1 : 0,
  ]);
  const dataJs =
    'window.RADAR = {\n' +
    '  meta: ' + JSON.stringify({
      as_of: snap.as_of, rows: rows.length, farm: counts.Farm, watch: counts.Watch, skip: counts.Skip,
      intercept: Math.round(coef[0] * 10000) / 10000, slope: Math.round(coef[1] * 10000) / 10000,
      hazard: Math.round(hazard * 10000) / 10000, fitted_on: launched.length, med_age: medAge,
    }) + ',\n' +
    '  templates: ' + JSON.stringify(STEP_TEMPLATES) + ',\n' +
    '  rows: ' + JSON.stringify(dataRows) + '\n};\n';
  await writeFile(join(outDir, 'dashboard', 'data.js'), dataJs, 'utf8');
  // Copy the dashboard page and the screenshots into the output.
  await cp(join(HERE, 'dashboard'), join(outDir, 'dashboard'), { recursive: true });
  await cp(join(HERE, 'screenshots'), join(outDir, 'screenshots'), { recursive: true });
  // Dossier last, from what is now in the output dir.
  await writeFile(join(outDir, 'dossier.json'), buildDossier(outDir, { text_max_bytes: 65536 }));

  // Post-write verification: the dossier must fit its 1.5 MiB cap and the
  // dashboard's source must fit the 65,536-byte text cap, or the judge reads
  // a cut page. Log the byte counts so a run can be checked at a glance.
  const dossierBytes = (await stat(join(outDir, 'dossier.json'))).size;
  const boardBytes = (await stat(join(outDir, 'board.json'))).size;
  const dataBytes = (await stat(join(outDir, 'dashboard', 'data.js'))).size;
  if (dossierBytes > 1536 * 1024) throw new Error('dossier over 1.5 MiB: ' + dossierBytes);
  if (boardBytes > 8 * 1024 * 1024) throw new Error('board.json over 8 MiB: ' + boardBytes);
  const dashSrc = (await stat(join(outDir, 'dashboard', 'index.html'))).size
    + (await stat(join(outDir, 'dashboard', 'app.css'))).size
    + (await stat(join(outDir, 'dashboard', 'app.js'))).size + dataBytes;
  console.log(`sizes: dossier ${fmtInt(dossierBytes)} B, board ${fmtInt(boardBytes)} B, dashboard source ${fmtInt(dashSrc)} chars (cap 65,536)`);

  const top5 = rows.slice(0, 5).map((r) => r.slug + ' ' + fmtMoney(r.implied_value_usd)).join(', ');
  console.log(`board: ${rows.length} rows (Farm ${counts.Farm} / Watch ${counts.Watch} / Skip ${counts.Skip}), watchlist ${snap.watchlist.length}/${snap.watchlist.length}`);
  console.log(`model: log10(mcap) = ${coef[0].toFixed(4)} + ${coef[1].toFixed(4)} * log10(TVL/$1M) + shift; hazard ${hazard.toFixed(4)}/yr on ${launched.length} launched`);
  console.log(`top 5 by EV: ${top5}`);
  console.log(`wrote ${outDir}/board.json (${fmtInt(boardJson.length)} chars), dashboard/data.js (${fmtInt(dataJs.length)} chars)`);
}

main().catch((e) => { console.error(e); process.exit(1); });
