'use strict';
// Teste (não grava nada): um Elo (com golos) ajuda o 1X2 do modelo Poisson atual?
// O Elo usa a época inteira de cada equipa (ligas e Champions juntas). Converte a diferença de Elo em 1X2 com um modelo logístico ordenado
// (vantagem de casa H, escala s e largura do empate c, ajustados SÓ com jogos anteriores, em blocos de tempo). Compara a log-verosimilhança do 1X2
// do Elo sozinho e misturado com o Poisson, contra o Poisson atual, nos mesmos jogos (ligas, as duas equipas com 10+ jogos antes).
// Correr: FOOTBALLDATA_TOKEN=... node scripts/elo.js        (FAKE=1 usa dados inventados para testar o código)
const E = require('../lib/engine');

function fakePool() { // 4 ligas inventadas com forças reais diferentes
  let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const pois = (l) => { let k = 0, p = Math.exp(-l), s = p, u = rnd(); while (u > s) { k++; p *= l / k; s += p; } return k; };
  const out = []; let id = 1;
  for (let L = 0; L < 3; L++) {
    const T = 16, att = [], def = [];
    for (let i = 0; i < T; i++) { att.push(Math.exp((rnd() - 0.5) * 0.6)); def.push(Math.exp((rnd() - 0.5) * 0.6)); }
    for (let r = 0; r < 24; r++) for (let i = 0; i < T; i += 2) {
      const a = (i + r) % T, b = (i + 1 + 2 * r) % T; if (a === b) continue;
      const hg = pois(1.35 * 1.25 * att[a] * def[b]), ag = pois(1.35 * att[b] * def[a]);
      out.push({ id: id++, starting_at: new Date(Date.UTC(2026, 7, 10) + r * 4 * 86400000).toISOString().replace('T', ' ').slice(0, 19), state: { short_name: 'FT' }, league: { name: 'Liga ' + L },
        participants: [{ id: L * 100 + a, name: 'T' + a, meta: { location: 'home' } }, { id: L * 100 + b, name: 'T' + b, meta: { location: 'away' } }],
        scores: [{ description: 'CURRENT', score: { goals: hg, participant: 'home' } }, { description: 'CURRENT', score: { goals: ag, participant: 'away' } }] });
    }
  }
  return out;
}


(async () => {
  const pool = (process.env.FAKE ? fakePool() : await require('../lib/providers/footballdata').loadPool()).filter((f) => E.isFinished(f));
  pool.sort((a, b) => E.kickoffTs(a) - E.kickoffTs(b));
  const byTeam = new Map();
  for (const f of pool) for (const p of f.participants) { if (!byTeam.has(p.id)) byTeam.set(p.id, []); byTeam.get(p.id).push(f); }
  const KS = [10, 20, 30, 40];
  const games = pool.map((f) => { const s = E.sides(f), g = E.goalsFrom(f); return s.home && s.away && g ? { f, h: s.home.id, a: s.away.id, hg: g.home, ag: g.away, t: E.kickoffTs(f), lg: (f.league && f.league.name) || '' } : null; }).filter(Boolean);
  // Elo corrido jogo a jogo; guarda a diferença de Elo ANTES de cada jogo, para cada K
  const diff = KS.map(() => new Map());
  KS.forEach((K, ki) => {
    const R = new Map(); const get = (id) => (R.has(id) ? R.get(id) : 1500);
    for (const g of games) {
      const rh = get(g.h), ra = get(g.a); diff[ki].set(g.f.id, rh - ra);
      const we = 1 / (1 + Math.pow(10, -(rh + 60 - ra) / 400)), w = g.hg > g.ag ? 1 : g.hg === g.ag ? 0.5 : 0;
      const d = Math.abs(g.hg - g.ag), G = d <= 1 ? 1 : d === 2 ? 1.5 : (11 + d) / 8;
      R.set(g.h, rh + K * G * (w - we)); R.set(g.a, ra - K * G * (w - we));
    }
  });
  const sig = (x) => 1 / (1 + Math.exp(-x));
  const elo1x2 = (d, H, s, c) => { const x = ((d + H) / 400) * Math.LN10 * s; const p1 = sig(x - c), p2 = sig(-x - c); return [p1, Math.max(1 - p1 - p2, 1e-6), p2]; };
  const rows = [];
  for (const g of games) {
    if (/champions/i.test(g.lg)) continue;
    const hp = byTeam.get(g.h).filter((x) => E.kickoffTs(x) < g.t), ap = byTeam.get(g.a).filter((x) => E.kickoffTs(x) < g.t);
    if (hp.length < 10 || ap.length < 10) continue;
    const p = E.buildPrediction(E.formOf(g.h, hp, E.FORM_N), E.formOf(g.a, ap, E.FORM_N), null, g.lg, null, null, null, null, null);
    const o = p && p.groups.find((x) => x.key === '1x2'); if (!o) continue;
    rows.push({ t: g.t, id: g.f.id, y: g.hg > g.ag ? 0 : g.hg === g.ag ? 1 : 2, base: o.options.map((x) => x.prob), d: KS.map((_, ki) => diff[ki].get(g.f.id)) });
  }
  const ll = (p, y) => Math.log(Math.max(p[y], 1e-9));
  const mix = (a, b, w) => { const q = a.map((x, i) => (1 - w) * x + w * b[i]); const s = q[0] + q[1] + q[2]; return q.map((x) => x / s); };
  function fit(tr) {
    let best = null;
    KS.forEach((K, ki) => { for (const H of [0, 40, 80, 120]) for (const s of [0.6, 0.8, 1, 1.2, 1.4]) for (let c = 0.1; c <= 0.91; c += 0.1) {
      let v = 0; for (const r of tr) v += ll(elo1x2(r.d[ki], H, s, c), r.y); v /= tr.length;
      if (!best || v > best.v) best = { v, ki, K, H, s, c };
    } });
    return best;
  }
  const NB = 5, sz = Math.floor(rows.length / NB), out = { elo: [], m30: [], m50: [] };
  console.log('jogos de liga avaliados:', rows.length, '| ll média do Poisson atual (1X2):', (rows.reduce((s, r) => s + ll(r.base, r.y), 0) / rows.length).toFixed(4));
  for (let k = 1; k < NB; k++) {
    const tr = rows.slice(0, k * sz), te = rows.slice(k * sz, k === NB - 1 ? rows.length : (k + 1) * sz), f = fit(tr);
    console.log('bloco', k, 'treino', tr.length, '-> K', f.K, 'H', f.H, 'escala', f.s, 'empate c', f.c.toFixed(1));
    for (const r of te) { const e = elo1x2(r.d[f.ki], f.H, f.s, f.c), b = ll(r.base, r.y); out.elo.push(ll(e, r.y) - b); out.m30.push(ll(mix(r.base, e, 0.3), r.y) - b); out.m50.push(ll(mix(r.base, e, 0.5), r.y) - b); }
  }
  const st = (a) => { const n = a.length, m = a.reduce((x, y) => x + y, 0) / n, se = Math.sqrt(a.reduce((x, y) => x + (y - m) ** 2, 0) / (n - 1) / n); return (m >= 0 ? '+' : '') + m.toFixed(4) + ' ± ' + se.toFixed(4); };
  console.log('\nganho por jogo no 1X2 contra o Poisson atual (± erro-padrão), em', out.elo.length, 'jogos de teste');
  console.log('Elo sozinho              ', st(out.elo));
  console.log('Poisson + 30% Elo        ', st(out.m30));
  console.log('Poisson + 50% Elo        ', st(out.m50));
})().catch((e) => { console.error(e); process.exit(1); });
