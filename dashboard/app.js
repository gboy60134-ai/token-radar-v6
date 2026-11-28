// Token Radar dashboard: sort, filter, search and detail view over window.RADAR.
(function () {
  const R = window.RADAR;
  const meta = R.meta;
  const rows = R.rows.map((r) => ({
    slug: r[0], name: r[1], category: r[2], tvl: r[3], change: r[4], age: r[5],
    value: r[6], odds: r[7], ev: r[8], verdict: r[9], chains: r[10] ? r[10].split(',') : [], wl: r[11] === 1,
  }));
  const $ = (id) => document.getElementById(id);
  const money = (n) => n >= 1e9 ? '$' + (n / 1e9).toFixed(2) + 'B' : n >= 1e6 ? '$' + (n / 1e6).toFixed(2) + 'M' : n >= 1e3 ? '$' + (n / 1e3).toFixed(1) + 'K' : '$' + Math.round(n);
  const pct = (v, d) => (v == null ? '—' : (v > 0 ? '+' : '') + v.toFixed(d == null ? 1 : d) + '%');
  const age = (v) => v == null ? '—' : v < 1 ? Math.round(v * 12) + ' mo' : v.toFixed(1) + ' yr';
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  // Category filter options, by board size.
  const cats = {};
  rows.forEach((r) => { cats[r.category || '(none)'] = (cats[r.category || '(none)'] || 0) + 1; });
  Object.keys(cats).sort().forEach((c) => {
    const o = document.createElement('option');
    o.value = c; o.textContent = c + ' (' + cats[c] + ')';
    $('category').appendChild(o);
  });
  $('meta').textContent = rows.length + ' protocols · Farm ' + meta.farm + ' · Watch ' + meta.watch + ' · Skip ' + meta.skip +
    ' · model log10(mcap) = ' + meta.intercept + ' + ' + meta.slope + '·log10(TVL/$1M) + shift · hazard ' + (meta.hazard * 100).toFixed(2) + '%/yr · fitted on ' + meta.fitted_on + ' launched';
  $('formula').textContent = meta.intercept + ' + ' + meta.slope + ' × log10(TVL / $1M)';
  $('asof').textContent = meta.as_of;

  const params = new URLSearchParams(location.search);
  if (params.get('verdict')) $('verdict').value = params.get('verdict');
  if (params.get('category')) $('category').value = params.get('category');
  // A detail link is its own view: hide the long board so the detail panel
  // sits at the top of the page (no scrolling needed for the screenshot).
  if (params.get('detail')) document.body.classList.add('detail-only');

  let selected = null;
  function stepsFor(r) {
    const t = R.templates[r.category] || R.templates['default'];
    const chain = r.chains[0] || 'Ethereum';
    return t.map((s) => s.replaceAll('{N}', r.name).replaceAll('{C}', chain));
  }
  function visible() {
    const q = $('q').value.trim().toLowerCase();
    const v = $('verdict').value, c = $('category').value, s = $('sort').value;
    let list = rows.filter((r) =>
      (!v || r.verdict === v) && (!c || (r.category || '(none)') === c) &&
      (!q || r.name.toLowerCase().includes(q) || r.slug.includes(q)));
    const key = { ev: (r) => -r.ev, value: (r) => -r.value, tvl: (r) => -r.tvl, growth: (r) => -(r.change || 0), age: (r) => -(r.age || 0), name: (r) => r.name }[s];
    list.sort((a, b) => { const ka = key(a), kb = key(b); return ka < kb ? -1 : ka > kb ? 1 : a.slug < b.slug ? -1 : 1; });
    return list;
  }
  function render() {
    const list = visible();
    const tb = $('rows');
    tb.innerHTML = list.map((r, i) => '<tr data-slug="' + esc(r.slug) + '"' + (selected === r.slug ? ' class="sel"' : '') + '>' +
      '<td>' + (i + 1) + '</td>' +
      '<td><b>' + esc(r.name) + '</b>' + (r.wl ? '<span class="wl">★ watchlist</span>' : '') + '<br><span style="color:var(--muted);font-size:12px">' + esc(r.slug) + '</span></td>' +
      '<td>' + esc(r.category || '—') + '</td>' +
      '<td class="num">' + money(r.tvl) + '</td>' +
      '<td class="num ' + (r.change > 0 ? 'up' : r.change < 0 ? 'down' : '') + '">' + pct(r.change) + '</td>' +
      '<td class="num">' + money(r.value) + '</td>' +
      '<td class="num">' + (r.odds * 100).toFixed(1) + '%</td>' +
      '<td class="num"><b>' + money(r.ev) + '</b></td>' +
      '<td><span class="badge ' + r.verdict + '">' + r.verdict + '</span></td>' +
      '<td>' + age(r.age) + '</td></tr>').join('');
    $('count').textContent = list.length + ' of ' + rows.length + ' protocols shown';
    tb.querySelectorAll('tr').forEach((tr) => tr.addEventListener('click', () => showDetail(tr.dataset.slug)));
  }
  function showDetail(slug) {
    const r = rows.find((x) => x.slug === slug);
    if (!r) return;
    selected = slug;
    const steps = stepsFor(r);
    $('detail').innerHTML =
      '<h2>' + esc(r.name) + ' <span style="color:var(--muted);font-size:15px">' + esc(r.slug) + '</span></h2>' +
      '<p class="sub2">' + esc(r.category || 'No category') + ' · ' + esc(r.chains.join(', ') || '—') + ' · ' + (r.wl ? 'on the snapshot watchlist · ' : '') + 'records no token</p>' +
      '<div class="kv">' +
      '<div><b>' + money(r.ev) + '</b><span>Expected value (rank ' + (rows.indexOf(r) + 1) + ' of ' + rows.length + ')</span></div>' +
      '<div><b>' + money(r.value) + '</b><span>Implied value if it launches</span></div>' +
      '<div><b>' + (r.odds * 100).toFixed(1) + '%</b><span>Launch odds, next 12 months</span></div>' +
      '<div><b>' + money(r.tvl) + '</b><span>TVL · 7d ' + pct(r.change) + '</span></div>' +
      '<div><b>' + age(r.age) + '</b><span>Running with no token</span></div>' +
      '<div><b>' + r.verdict + '</b><span>Verdict</span></div></div>' +
      '<h3>Why it ranks here</h3><p>Implied value follows the fitted line log<sub>10</sub>(mcap) = ' + meta.intercept + ' + ' + meta.slope + ' × log<sub>10</sub>(TVL/$1M), plus a ' +
      (r.category ? 'category shift for ' + esc(r.category) : 'category shift') + ' and a momentum prior from its ' + pct(r.change) + ' week. ' +
      'Odds use the ' + (meta.hazard * 100).toFixed(2) + '%/yr pooled hazard with a shrunk category multiplier. Expected value is the product.</p>' +
      '<h3>Farm plan — ' + esc(r.name) + ' on ' + esc(r.chains[0] || 'Ethereum') + '</h3><ol>' +
      steps.map((s) => '<li>' + esc(s) + '</li>').join('') + '</ol>';
    render();
  }
  ['q', 'verdict', 'category', 'sort'].forEach((id) => $(id).addEventListener('input', render));
  render();
  const d = params.get('detail');
  if (d) showDetail(d);
})();
