// Teste: as construções sugeridas (Mais segura / Equilibrada / Mais arriscada) acertam tanto quanto o modelo diz?
// Usa só jogos terminados com previsão registada antes do jogo (preGame, v2).
const fs = require('fs'), path = require('path'), E = require('../lib/engine');
const dir = path.join(__dirname, '..', 'data');
const B = {}, bySize = {}, byFam = {};
let games = 0, skipped = 0;
const add = (o, k, ok, pr) => { const x = o[k] || (o[k] = { n: 0, hit: 0, pr: 0 }); x.n++; x.hit += ok ? 1 : 0; x.pr += pr; };
for (const f of fs.readdirSync(dir).filter((f) => /^\d{4}-\d\d-\d\d\.json$/.test(f)).sort()) {
  const d = JSON.parse(fs.readFileSync(path.join(dir, f)));
  for (const m of d.matches || []) {
    const p = m.prediction;
    if (!m.finished || !m.preGame || !p || p.v !== 2 || !p.xg) { skipped++; continue; }
    const hm = {}; for (const g of p.groups) for (const o of g.options || []) hm[o.id] = o.hit;
    const J = E.joint(p.xg[0], p.xg[1], p.sh || 0.45, p.bs || 0, p.dr || 0);
    const X = {}; if (p.cx) X.C = E.countJoint(p.cx[0], p.cx[1], 'C'); if (p.kx) X.K = E.countJoint(p.kx[0], p.kx[1], 'K');
    let sg; try { sg = E.comboSuggest(J, 3, X); } catch (e) { skipped++; continue; }
    games++;
    for (const c of sg) {
      const st = c.ids.map((id) => hm[id]);
      if (st.some((x) => x === undefined || x === null || x === 'void')) continue;
      const ok = st.every((x) => x === true);
      add(B, c.band, ok, c.prob); add(bySize, c.ids.length + ' seleções', ok, c.prob);
      for (const id of c.ids) add(byFam, id.split(':')[0], ok, c.prob);
    }
  }
}
const pc = (x) => (100 * x).toFixed(1) + '%';
const show = (t, o) => { console.log('\n' + t); for (const k of Object.keys(o).sort()) { const x = o[k], pr = x.pr / x.n, r = x.hit / x.n, se = Math.sqrt(r * (1 - r) / x.n); console.log(k.padEnd(14), 'n=' + String(x.n).padEnd(6), 'previsto', pc(pr).padEnd(7), 'real', pc(r).padEnd(7), '±' + pc(se).padEnd(6), 'dif', ((r - pr) * 100).toFixed(1) + ' pp', ' saldo(odd justa)', ((r / pr - 1) * x.n).toFixed(1)); } };
console.log('jogos usados', games, 'ignorados', skipped);
show('Por faixa', B); show('Por nº de seleções', bySize); show('Por mercado (qualquer seleção da combinação)', byFam);
