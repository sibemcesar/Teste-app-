'use strict';
// Teste (não grava nada): pedir "mais de 0,5 golos" a uma equipa só quando ela marcou em 6, 7 ou 8 dos últimos 8 jogos melhora o acerto?
// Compara, para cada nº de jogos com golo nos últimos 8, a chance do modelo com o que realmente aconteceu.
// Correr: FOOTBALLDATA_TOKEN=... node scripts/golo_forma.js        (FAKE=1 usa dados inventados para testar o código)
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
  const rows = [];
  for (const f of pool) {
    const { home, away } = E.sides(f), g = E.goalsFrom(f); if (!home || !away || !g) continue;
    if (/champions/i.test((f.league && f.league.name) || '')) continue;
    const t = E.kickoffTs(f);
    const hp = byTeam.get(home.id).filter((x) => E.kickoffTs(x) < t), ap = byTeam.get(away.id).filter((x) => E.kickoffTs(x) < t);
    if (hp.length < 10 || ap.length < 10) continue;
    const fh = E.formOf(home.id, hp, E.FORM_N), fa = E.formOf(away.id, ap, E.FORM_N);
    const p = E.buildPrediction(fh, fa, null, f.league && f.league.name, null, null, null, null, null);
    if (!p) continue;
    const opt = (id) => { for (const gr of p.groups) for (const o of gr.options) if (o.id === id) return o.prob; return null; };
    const a8 = fa.slice(0, 8), h8 = fh.slice(0, 8);
    rows.push({
      pa: opt('ta:o0.5'), ph: opt('th:o0.5'), hitA: g.away >= 1, hitH: g.home >= 1, best: p.best.id,
      sA: a8.filter((r) => r.gf >= 1).length, nA: a8.length,           // visitante: jogos com golo nos últimos 8
      sAv: fa.filter((r) => !r.home).slice(0, 8).filter((r) => r.gf >= 1).length, nAv: fa.filter((r) => !r.home).slice(0, 8).length, // só jogos fora
      cH: h8.filter((r) => r.ga >= 1).length,                          // casa: jogos em que sofreu golo nos últimos 8
      sH: h8.filter((r) => r.gf >= 1).length,
    });
  }
  const pct = (x) => Math.round(x * 100) + '%';
  const line = (name, rs, pk, hk) => { if (!rs.length) return; const n = rs.length, pr = rs.reduce((s, r) => s + r[pk], 0) / n, re = rs.filter((r) => r[hk]).length / n; console.log(name.padEnd(30), 'n', String(n).padStart(4), 'modelo', pct(pr).padStart(4), 'real', pct(re).padStart(4)); };
  console.log('jogos avaliados:', rows.length);
  console.log('\n== Visitante marca (mais de 0,5), TODOS os jogos, por nº de jogos com golo nos últimos 8 do visitante');
  for (let k = 0; k <= 8; k++) line('visitante marcou em ' + k + '/8', rows.filter((r) => r.sA === k && r.nA === 8), 'pa', 'hitA');
  console.log('\n== idem, só os últimos 8 jogos FORA do visitante');
  for (const [a, b] of [[0, 4], [5, 5], [6, 6], [7, 7], [8, 8]]) line('fora: marcou em ' + a + (a === b ? '' : '-' + b) + '/8', rows.filter((r) => r.sAv >= a && r.sAv <= b && r.nAv === 8), 'pa', 'hitA');
  console.log('\n== Quando a dica principal foi "golos do visitante mais de 0,5"');
  const T = rows.filter((r) => r.best === 'ta:o0.5');
  line('todas as dicas', T, 'pa', 'hitA');
  for (const m of [5, 6, 7, 8]) { line('só se marcou em ' + m + '+/8', T.filter((r) => r.sA >= m), 'pa', 'hitA'); }
  line('(as que ficariam de fora <6)', T.filter((r) => r.sA < 6), 'pa', 'hitA');
  console.log('\n== Casa marca (mais de 0,5), todos os jogos, por jogos com golo da casa nos últimos 8');
  for (const [a, b] of [[0, 5], [6, 6], [7, 7], [8, 8]]) line('casa marcou em ' + a + (a === b ? '' : '-' + b) + '/8', rows.filter((r) => r.sH >= a && r.sH <= b), 'ph', 'hitH');
  console.log('\n== Visitante marca, por jogos em que a CASA sofreu golo nos últimos 8');
  for (const [a, b] of [[0, 5], [6, 6], [7, 7], [8, 8]]) line('casa sofreu golo em ' + a + (a === b ? '' : '-' + b) + '/8', rows.filter((r) => r.cH >= a && r.cH <= b), 'pa', 'hitA');
})().catch((e) => { console.error(e); process.exit(1); });
