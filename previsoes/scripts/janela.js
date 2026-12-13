'use strict';
// Teste (não grava nada): quantos jogos passados e que ritmo de esquecimento prevêem melhor os golos?
// Usa a época inteira das 10 ligas do football-data.org. Correr: FOOTBALLDATA_TOKEN=... node scripts/janela.js
const E = require('../lib/engine');
const FD = require('../lib/providers/footballdata');

(async () => {
  const pool = (await FD.loadPool()).filter((f) => E.isFinished(f));
  pool.sort((a, b) => E.kickoffTs(a) - E.kickoffTs(b));
  const byTeam = new Map();
  for (const f of pool) for (const p of f.participants) { if (!byTeam.has(p.id)) byTeam.set(p.id, []); byTeam.get(p.id).push(f); }
  const pm = (l, k) => { let p = Math.exp(-l); for (let i = 1; i <= k; i++) p *= l / i; return p; };
  const games = pool.filter((f) => { const s = E.sides(f); return s.home && s.away && E.goalsFrom(f); });
  console.log('jogos terminados na época:', games.length);
  const MINPRIOR = 10; // só avalia jogos em que as duas equipas já têm pelo menos 10 jogos (igual para todas as variantes)
  const run = (w, decay) => {
    E.setParams({ formDecay: decay });
    let n = 0, ll = 0, err = 0, se = 0, ll2 = 0;
    const per = [];
    for (const f of games) {
      const { home, away } = E.sides(f), t = E.kickoffTs(f);
      const hp = byTeam.get(home.id).filter((x) => E.kickoffTs(x) < t), ap = byTeam.get(away.id).filter((x) => E.kickoffTs(x) < t);
      if (hp.length < MINPRIOR || ap.length < MINPRIOR) continue;
      const fh = E.formOf(home.id, hp, w), fa = E.formOf(away.id, ap, w);
      const xg = E.expectedGoals(fh, fa, f.league && f.league.name, null);
      if (!xg) continue;
      const g = E.goalsFrom(f);
      const l = Math.log(Math.max(pm(xg.lh, g.home) * pm(xg.la, g.away), 1e-9));
      n++; ll += l; per.push(l);
      err += (xg.lh + xg.la - g.home - g.away) ** 2;
    }
    return { n, ll: ll / n, rmse: Math.sqrt(err / n), per };
  };
  const base = run(6, 0.85);
  console.log('referência (6 jogos, decaimento 0,85): jogos avaliados', base.n, 'log-verosimilhança média', base.ll.toFixed(4));
  console.log('jogos | decaimento | log-verosim. | ganho vs referência (± erro-padrão) | erro dos golos totais');
  for (const w of (process.env.JANELAS || "3,4,5,6,8,10,12").split(",").map(Number)) for (const d of (process.env.DECAIMENTOS || "0.7,0.85,0.95,1").split(",").map(Number)) {
    const r = run(w, d), diff = r.per.map((x, i) => x - base.per[i]);
    const m = diff.reduce((a, b) => a + b, 0) / diff.length, se = Math.sqrt(diff.reduce((a, b) => a + (b - m) ** 2, 0) / (diff.length - 1) / diff.length);
    console.log(String(w).padStart(5), String(d).padStart(10), r.ll.toFixed(4).padStart(14), ((m >= 0 ? '+' : '') + m.toFixed(4) + ' ± ' + se.toFixed(4)).padStart(32), r.rmse.toFixed(3).padStart(10));
  }
})().catch((e) => { console.error(e); process.exit(1); });
