'use strict';
// Teste (não grava nada): o modelo atual (médias dos últimos 16 jogos) contra
//  (1) um modelo Dixon-Coles ajustado à época da liga (ataque/defesa de cada equipa + vantagem de casa, com esquecimento no tempo) e
//  (2) o mesmo com ataque/defesa separados em casa e fora (encolhidos para o valor geral da equipa).
// Mede a log-verosimilhança dos resultados reais, só em jogos das ligas (sem Champions), em que as duas equipas já têm 10+ jogos.
// Correr: FOOTBALLDATA_TOKEN=... node scripts/modelos.js        (FAKE=1 usa dados inventados para testar o código)
const fs = require('fs'), path = require('path');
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
  try { E.setParams(JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'modelo.json'), 'utf8')).params || {}); } catch (e) { /* parâmetros por defeito */ }
  pool.sort((a, b) => E.kickoffTs(a) - E.kickoffTs(b));
  const byTeam = new Map();
  for (const f of pool) for (const p of f.participants) { if (!byTeam.has(p.id)) byTeam.set(p.id, []); byTeam.get(p.id).push(f); }
  const rows = pool.map((f) => { const s = E.sides(f), g = E.goalsFrom(f); return s.home && s.away && g ? { f, h: s.home.id, a: s.away.id, hg: g.home, ag: g.away, t: E.kickoffTs(f), lg: (f.league && f.league.name) || '' } : null; }).filter(Boolean);
  const leagueRows = rows.filter((r) => !/champions/i.test(r.lg));
  const pm = (l, k) => { let p = Math.exp(-l); for (let i = 1; i <= k; i++) p *= l / i; return p; };
  const DAY = 86400000;

  // ajuste Dixon-Coles de uma liga com os jogos anteriores a t
  function fit(games, t, xi, k, k2, venue) {
    const teams = new Map(); const get = (id) => { if (!teams.has(id)) teams.set(id, { att: 1, def: 1, ah: 1, aa: 1, dh: 1, da: 1 }); return teams.get(id); };
    const G = games.map((g) => ({ ...g, w: Math.exp(-xi * (t - g.t) / DAY) }));
    for (const g of G) { get(g.h); get(g.a); }
    let sw = 0, sah = 0, saa = 0;
    for (const g of G) { sw += g.w; sah += g.w * g.hg; saa += g.w * g.ag; }
    const mu = saa / sw, gam = Math.max(sah / saa, 1); // nível da liga e vantagem de casa: fixos
    for (let it = 0; it < 40; it++) {
      const S = new Map(), X = new Map(), SD = new Map(), XD = new Map();
      const add = (m, id, v) => m.set(id, (m.get(id) || 0) + v);
      let sg = 0, eg = 0, sh = 0, eh = 0;
      for (const g of G) {
        const H = teams.get(g.h), A = teams.get(g.a);
        add(S, g.h, g.w * g.hg); add(X, g.h, g.w * mu * gam * A.def);
        add(S, g.a, g.w * g.ag); add(X, g.a, g.w * mu * H.def);
        add(SD, g.h, g.w * g.ag); add(XD, g.h, g.w * mu * A.att);
        add(SD, g.a, g.w * g.hg); add(XD, g.a, g.w * mu * gam * H.att);
        sh += g.w * g.hg; eh += g.w * mu * gam * H.att * A.def; sg += g.w * (g.hg + g.ag);
        eg += g.w * (mu * gam * H.att * A.def + mu * A.att * H.def);
      }
      for (const [id, T] of teams) { T.att = ((S.get(id) || 0) + k) / ((X.get(id) || 0) + k); T.def = ((SD.get(id) || 0) + k) / ((XD.get(id) || 0) + k); }
    }
    if (venue) { // multiplicadores por local, encolhidos para 1 (valor geral da equipa)
      const acc = new Map(); const add = (id, key, v) => { const o = acc.get(id) || {}; o[key] = (o[key] || 0) + v; acc.set(id, o); };
      for (const g of G) {
        const H = teams.get(g.h), A = teams.get(g.a);
        const eH = mu * gam * H.att * A.def, eA = mu * A.att * H.def;
        add(g.h, 'ahS', g.w * g.hg); add(g.h, 'ahE', g.w * eH); add(g.h, 'dhS', g.w * g.ag); add(g.h, 'dhE', g.w * eA);
        add(g.a, 'aaS', g.w * g.ag); add(g.a, 'aaE', g.w * eA); add(g.a, 'daS', g.w * g.hg); add(g.a, 'daE', g.w * eH);
      }
      for (const [id, T] of teams) { const o = acc.get(id) || {}; T.ah = ((o.ahS || 0) + k2) / ((o.ahE || 0) + k2); T.dh = ((o.dhS || 0) + k2) / ((o.dhE || 0) + k2); T.aa = ((o.aaS || 0) + k2) / ((o.aaE || 0) + k2); T.da = ((o.daS || 0) + k2) / ((o.daE || 0) + k2); }
    }
    return { teams, mu, gam };
  }

  const cfgs = [];
  for (const xi of [0, 0.005, 0.01, 0.02]) for (const k of [1, 3]) cfgs.push({ name: `DC xi=${xi} k=${k}`, xi, k, venue: false });
  for (const xi of [0.005, 0.01]) for (const k2 of [4, 8, 16]) cfgs.push({ name: `DC+casa/fora xi=${xi} k=1 k2=${k2}`, xi, k: 1, k2, venue: true });
  const res = cfgs.map(() => ({ per: new Map() })), base = new Map(), blend = cfgs.map(() => new Map());
  const MINPRIOR = 10;
  // um ajuste por liga e por dia (todos os jogos desse dia usam o mesmo ajuste, só com jogos de dias anteriores)
  const byLeagueDay = new Map();
  for (const r of leagueRows) { const key = r.lg + '|' + new Date(r.t).toISOString().slice(0, 10); if (!byLeagueDay.has(key)) byLeagueDay.set(key, []); byLeagueDay.get(key).push(r); }
  const leagueGames = new Map(); for (const r of leagueRows) { if (!leagueGames.has(r.lg)) leagueGames.set(r.lg, []); leagueGames.get(r.lg).push(r); }
  let used = 0;
  for (const [key, todays] of byLeagueDay) {
    const lg = key.split('|')[0], t0 = Math.min(...todays.map((r) => r.t));
    const prior = leagueGames.get(lg).filter((g) => g.t < t0 - 1);
    if (prior.length < 40) continue;
    const fits = cfgs.map((c) => fit(prior, t0, c.xi, c.k, c.k2, c.venue));
    for (const r of todays) {
      const hp = byTeam.get(r.h).filter((x) => E.kickoffTs(x) < r.t), ap = byTeam.get(r.a).filter((x) => E.kickoffTs(x) < r.t);
      if (hp.length < MINPRIOR || ap.length < MINPRIOR) continue;
      const xg = E.expectedGoals(E.formOf(r.h, hp, E.FORM_N), E.formOf(r.a, ap, E.FORM_N), r.lg, null);
      if (!xg) continue;
      const ll = (lh, la) => Math.log(Math.max(pm(lh, r.hg) * pm(la, r.ag), 1e-9));
      const b = ll(xg.lh, xg.la); base.set(r.f.id, b); used++;
      cfgs.forEach((c, i) => {
        const F = fits[i], H = F.teams.get(r.h), A = F.teams.get(r.a); if (!H || !A) return;
        let lh = F.mu * F.gam * H.att * A.def, la = F.mu * A.att * H.def;
        if (c.venue) { lh = F.mu * F.gam * H.att * H.ah * A.def * A.da; la = F.mu * A.att * A.aa * H.def * H.dh; }
        res[i].per.set(r.f.id, ll(lh, la));
        blend[i].set(r.f.id, ll(Math.sqrt(lh * xg.lh), Math.sqrt(la * xg.la))); // média geométrica com o modelo atual
      });
    }
  }
  const stat = (m) => { const d = [...m].filter(([id]) => base.has(id)).map(([id, v]) => v - base.get(id)); const n = d.length, mean = d.reduce((a, b) => a + b, 0) / n; return { n, mean, se: Math.sqrt(d.reduce((a, b) => a + (b - mean) ** 2, 0) / (n - 1) / n) }; };
  const f4 = (x) => (x >= 0 ? '+' : '') + x.toFixed(4);
  console.log('jogos de liga avaliados:', used, '| log-verosimilhança média do modelo atual:', ([...base.values()].reduce((a, b) => a + b, 0) / used).toFixed(4));
  console.log('ganho por jogo contra o modelo atual (± erro-padrão)\n' + 'modelo'.padEnd(36) + 'sozinho'.padStart(20) + 'média com o atual'.padStart(24));
  cfgs.forEach((c, i) => { const a = stat(res[i].per), b = stat(blend[i]); console.log(c.name.padEnd(36) + (f4(a.mean) + ' ± ' + a.se.toFixed(4)).padStart(20) + (f4(b.mean) + ' ± ' + b.se.toFixed(4)).padStart(24)); });
})().catch((e) => { console.error(e); process.exit(1); });
