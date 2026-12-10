'use strict';
// Reconhece o mesmo jogo vindo de fontes diferentes (os ids e os nomes das equipas mudam de fonte para fonte):
// começa na mesma hora (±5 min) e as duas equipas têm nomes parecidos.
const STOP = new Set(['fc', 'cf', 'afc', 'sc', 'ac', 'as', 'ssc', 'fk', 'sv', 'vfb', 'vfl', 'rb', 'us', 'ud', 'cd', 'club', 'de', 'the', 'real', 'sport', 'sporting', 'atletico', 'athletic']);
const words = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9 ]+/g, ' ').split(/\s+/).filter(Boolean);
function like(a, b) {
  const wa = words(a), wb = words(b);
  if (!wa.length || !wb.length) return false;
  if (wa.join(' ') === wb.join(' ')) return true;
  const ka = wa.filter((w) => !STOP.has(w) && w.length >= 3), kb = wb.filter((w) => !STOP.has(w) && w.length >= 3);
  if (ka.some((w) => w.length >= 4 && kb.includes(w))) return true; // "Man City" ~ "Manchester City"
  const pa = (ka[0] || wa[0]).slice(0, 4), pb = (kb[0] || wb[0]).slice(0, 4);
  return pa.length >= 4 && pa === pb; // "Wolves" ~ "Wolverhampton"? (wolv/wolv)
}
function sameGame(a, b) {
  if (!a || !b) return false;
  const d = Math.abs(Date.parse(a.startingAt) - Date.parse(b.startingAt));
  return d <= 5 * 60000 && like(a.home && a.home.name, b.home && b.home.name) && like(a.away && a.away.name, b.away && b.away.name);
}
module.exports = { sameGame, like };
