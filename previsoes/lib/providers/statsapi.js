'use strict';
// Fonte de dados: TheStatsAPI (variável STATSAPI_KEY). Autenticação: Authorization: Bearer <chave>.
// A lista de jogos não traz o nome da liga, o logótipo nem o resultado ao intervalo:
//  - o nome da liga vem de /football/competitions (1 pedido, em cache);
//  - o intervalo vem do detalhe do jogo, só pedido para jogos terminados que ainda não temos guardados;
//  - o histórico de cada equipa é a mesma lista filtrada por team_id (em cache durante a execução).
const BASE = 'https://api.thestatsapi.com/api';
// Filtro de competições. Cada item: [=][PAÍS:]nome. "=" = nome exato; sem "=" basta conter o texto. O país (ES, GB-ENG…)
// evita apanhar ligas homónimas de outros países. A comparação ignora espaços, acentos e maiúsculas.
// STATS_COMPETITIONS (separado por vírgulas) substitui esta lista; "*" = todas.
const DEFAULT_COMPS = [
  // Inglaterra, Espanha, Alemanha, Itália, França, Países Baixos, Portugal
  '=GB-ENG:Premier League', '=GB-ENG:Championship', '=GB-ENG:League One', '=GB-ENG:National League', '=GB-ENG:FA Cup', '=GB-ENG:EFL Cup',
  '=ES:LaLiga', '=ES:Copa del Rey', '=DE:Bundesliga', '=DE:2. Bundesliga', '=DE:DFB Pokal', '=IT:Serie A', '=IT:Serie B', '=IT:Coppa Italia',
  '=FR:Ligue 1', '=NL:Eredivisie', '=PT:Liga Portugal Betclic', '=PT:Taça de Portugal',
  // outras ligas muito seguidas
  '=BR:Brasileirão Série A', '=BE:Pro League', '=TR:Trendyol Süper Lig', '=GB-SCT:Scottish Premiership', '=SA:Saudi Pro League', "=SA:King's Cup", '=US:MLS', 'MX:Liga MX', '=AR:Liga Profesional de Fútbol',
  // clubes: continentais
  '=UEFA Champions League', '=UEFA Europa League', '=UEFA Conference League', '=UEFA Super Cup', '=CONMEBOL Libertadores', '=CONMEBOL Sudamericana',
  '=CAF Champions League', '=CAF Confederations Cup', '=AFC Champions League Elite', '=Club World Championship', '=FIFA Intercontinental Cup',
  // seleções
  '=FIFA World Cup', 'World Championship Qual.', '=Africa Cup of Nations', '=Africa Cup of Nations Qual.', '=EURO', '=EURO, Qualification', '=Copa América', '=UEFA Nations League', '=International Friendly Games',
];
const squash = (t) => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, '');
const DAY = 86400000;
let quota = null;
let reqCount = 0; // pedidos feitos nesta execução
const MAX_REQUESTS = Number(process.env.MAX_REQUESTS) || 1200; // teto duro por execução (protege a quota mensal)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function get(path, params) {
  const key = (process.env.STATSAPI_KEY || '').trim();
  if (!key) throw Object.assign(new Error('STATSAPI_KEY em falta'), { status: 500 });
  const qs = params ? '?' + new URLSearchParams(Object.entries(params).filter(([, v]) => v != null)).toString() : '';
  for (let attempt = 0; attempt < 3; attempt++) {
    if (reqCount >= MAX_REQUESTS) throw Object.assign(new Error('TheStatsAPI: teto de ' + MAX_REQUESTS + ' pedidos por execução atingido'), { status: 429 });
    reqCount++;
    const r = await fetch(BASE + path + qs, { headers: { Authorization: 'Bearer ' + key, Accept: 'application/json' } });
    if (r.status === 429) {
      const wait = Number(r.headers && r.headers.get && r.headers.get('retry-after')) || 30;
      let body = ''; try { body = await r.text(); } catch (e) { /* */ }
      if (/USAGE_LIMIT_EXCEEDED/.test(body)) throw Object.assign(new Error('TheStatsAPI: quota mensal esgotada'), { status: 429 });
      console.warn('TheStatsAPI: limite por minuto, a esperar ' + wait + 's');
      await sleep(Math.min(wait, 90) * 1000);
      continue;
    }
    try { // quota mensal (para o registo da execução)
      const h = r.headers && r.headers.get ? (n) => r.headers.get(n) : () => null;
      if (h('x-monthly-quota-remaining') != null) quota = { remaining: Number(h('x-monthly-quota-remaining')), limit: Number(h('x-monthly-quota-limit')) };
    } catch (e) { /* sem cabeçalhos */ }
    if (!r.ok) {
      let msg = ''; try { msg = (await r.text()).slice(0, 160).replace(/\s+/g, ' '); } catch (e) { /* */ }
      throw Object.assign(new Error('TheStatsAPI respondeu ' + r.status + (msg ? ' (' + msg + ')' : '')), { status: 502, http: r.status });
    }
    return r.json();
  }
  throw Object.assign(new Error('TheStatsAPI: limite de pedidos'), { status: 429 });
}

async function getAll(path, params, maxPages = 5) {
  const out = [];
  for (let page = 1; page <= maxPages; page++) {
    const j = await get(path, { ...params, page, per_page: 100 });
    out.push(...(j.data || []));
    const tp = j.meta && j.meta.total_pages;
    if (!tp || page >= tp) break;
  }
  return out;
}

// Converte um jogo da TheStatsAPI para o formato interno. `ht` = {home,away} ou null; `names` = mapa id → liga
function toFixture(m, names, ht) {
  const finished = m.status === 'finished';
  const sc = m.score || {};
  const reg = sc.regulation && sc.regulation.home != null ? sc.regulation : sc; // 90 minutos
  const scores = [];
  const push = (description, t) => {
    if (t && t.home != null && t.away != null) {
      scores.push({ description, score: { goals: t.home, participant: 'home' } });
      scores.push({ description, score: { goals: t.away, participant: 'away' } });
    }
  };
  if (finished) { push('CURRENT', reg); push('1ST_HALF', ht); }
  const team = (t, location) => ({ id: t.id, name: t.name, image_path: '', meta: { location } });
  return {
    id: m.id,
    season_id: m.season_id || null,
    starting_at: String(m.utc_date || '').replace('T', ' ').replace(/\.\d+Z$|Z$/, ''),
    state: { short_name: finished ? 'FT' : String(m.status || '').toUpperCase() },
    league: { name: (names && names.get(m.competition_id)) || m.competition_name || '', cc: ccs.get(m.competition_id) || '', id: m.competition_id || null },
    participants: [team(m.home_team, 'home'), team(m.away_team, 'away')],
    scores,
  };
}

let compsPromise = null;
const ccs = new Map(); // id da competição → código do país (ex.: DE, GB-ENG)
function competitions() {
  if (!compsPromise) {
    compsPromise = getAll('/football/competitions', null, 10)
      .then((rows) => { rows.forEach((c) => { const cc = c.subdivision_code || c.country_code; if (cc) ccs.set(c.id, String(cc).toUpperCase()); }); 
        console.log('TheStatsAPI: ' + rows.length + ' competições na API');
        return new Map(rows.map((c) => [c.id, c.name])); })
      .catch((e) => { console.warn('TheStatsAPI: sem nomes de ligas (' + e.message + ')'); return new Map(); });
  }
  return compsPromise;
}

function allowed(names, id) {
  const cfg = process.env.STATS_COMPETITIONS ? process.env.STATS_COMPETITIONS.split(',').map((x) => x.trim()).filter(Boolean) : DEFAULT_COMPS;
  if (cfg.includes('*') || !names.size) return true; // sem nomes não dá para filtrar
  const name = squash(names.get(id)), cc = (ccs.get(id) || '').toUpperCase();
  return cfg.some((raw) => {
    if (raw.toLowerCase() === String(id).toLowerCase()) return true;
    const exact = raw.startsWith('=');
    const m = /^([A-Za-z]{2}(?:-[A-Za-z]{3})?):(.+)$/.exec(exact ? raw.slice(1) : raw);
    const want = squash(m ? m[2] : exact ? raw.slice(1) : raw);
    if (m && !cc.startsWith(m[1].toUpperCase())) return false;
    return exact ? name === want : !!name && name.includes(want);
  });
}

// old: Map id → jogo já guardado (para não repetir pedidos de jogos terminados)
async function listFixtures(date, opts = {}) {
  const old = opts.old || new Map();
  const names = await competitions();
  const rows = await getAll('/football/matches', { date_from: date, date_to: date, sort: 'utc_date' });
  const max = Number(process.env.STATS_MAX_MATCHES) || 100;
  const keep = rows.filter((m) => m.home_team && m.away_team && allowed(names, m.competition_id)).slice(0, max);
  const out = [];
  for (const m of keep) {
    let ht = null;
    const o = old.get(m.id);
    if (m.status === 'finished') {
      if (o && o.finished && o.score) ht = o.ht || null; // já temos o intervalo guardado
      else {
        try {
          const d = await get('/football/matches/' + m.id);
          const s = ((d && d.data) || d || {}).score || {};
          if (s.half_time_home != null && s.half_time_away != null) ht = { home: s.half_time_home, away: s.half_time_away };
        } catch (e) { console.warn('TheStatsAPI: sem detalhe de ' + m.id + ': ' + e.message); }
      }
    }
    out.push(toFixture(m, names, ht));
  }
  return out;
}

const histCache = new Map();
async function history(teamId, date) {
  const k = teamId + '|' + date;
  if (!histCache.has(k)) {
    const from = new Date(Date.parse(date + 'T00:00:00Z') - 95 * DAY).toISOString().slice(0, 10);
    histCache.set(k, get('/football/matches', { team_id: teamId, status: 'finished', date_from: from, date_to: date, sort: '-utc_date', per_page: 20 })
      .then((j) => (j.data || []).filter((m) => m.home_team && m.away_team).map((m) => toFixture(m, null, null))));
    histCache.get(k).catch(() => histCache.delete(k));
  }
  return histCache.get(k);
}

// Todos os jogos terminados já carregados nesta execução (servem para calcular os ratings das equipas)
async function pool() {
  const r = await Promise.allSettled([...histCache.values()]);
  return r.filter((x) => x.status === 'fulfilled').flatMap((x) => x.value);
}

// xG por jogo de uma equipa na época (1 pedido por equipa). Guarda em cache 24 h, também entre execuções (data/xg-equipas.json).
const XG_TTL = 72 * 3600 * 1000; // o xG da época muda devagar: 3 dias chegam
const xgCache = new Map(); // "equipa|época" → { t, f, a, n } ou { t, none: true }
let xgDirty = false;
const loadXgCache = (obj) => { for (const [k, v] of Object.entries(obj || {})) xgCache.set(k, v); };
const dumpXgCache = () => (xgDirty ? Object.fromEntries(xgCache) : null);
async function teamXg(teamId, seasonId) {
  if (!teamId || !seasonId) return null;
  const k = teamId + '|' + seasonId, c = xgCache.get(k);
  if (c && Date.now() - c.t < XG_TTL) return c.none ? null : c;
  try {
    const j = await get('/football/teams/' + teamId + '/stats', { season_id: seasonId });
    const d = (j && j.data) || j || {};
    const n = Number(d.xg_matches), f = Number(d.expected_goals_for), a = Number(d.expected_goals_against);
    const v = n > 0 && isFinite(f) && isFinite(a) ? { t: Date.now(), f: Math.round((f / n) * 1000) / 1000, a: Math.round((a / n) * 1000) / 1000, n } : { t: Date.now(), none: true };
    xgCache.set(k, v); xgDirty = true;
    return v.none ? null : v;
  } catch (e) {
    if (e.status === 429) throw e; // quota/limite: deixa falhar o dia, não escondas
    xgCache.set(k, { t: Date.now() - XG_TTL + 3600 * 1000, none: true }); xgDirty = true; // sem xG: tenta de novo daqui a 1 hora
    return null;
  }
}

// Contexto do jogo: plantéis (valor de mercado), lesões/suspensões e onze inicial. Um pedido por equipa/jogo, em cache (data/contexto.json).
const ctx = { sq: new Map(), inj: new Map(), lu: new Map() };
let ctxDirty = false;
// MODO=resultados: execução leve (só marcadores e ✔/✖ de ontem e hoje): sem plantéis, lesões, onze, árbitro, classificações nem odds novas
const LIGHT = process.env.MODO === 'resultados';
const B = (name, def) => (LIGHT ? 0 : Number(process.env[name]) || def);
const bud = { sq: B('SQUAD_BUDGET', 80), inj: B('INJURY_BUDGET', 60), lu: process.env.LINEUPS === '0' ? 0 : B('LINEUP_BUDGET', 40) }; // onze confirmado: ligado (LINEUPS=0 desliga)
const SQ_TTL = 7 * 86400000, INJ_TTL = 24 * 3600000, LU_TTL = 20 * 60000;
const loadCtxCache = (obj) => { for (const k of ['sq', 'inj', 'lu']) for (const [id, v] of Object.entries((obj && obj[k]) || {})) ctx[k].set(id, v); };
const dumpCtxCache = () => {
  if (!ctxDirty) return null;
  const out = { sq: {}, inj: {}, lu: {} }, keep = Date.now() - 3 * 86400000;
  for (const [k, v] of ctx.sq) if (v.t > Date.now() - SQ_TTL) out.sq[k] = v;
  for (const k of ['inj', 'lu']) for (const [id, v] of ctx[k]) if (v.t > keep) out[k][id] = v;
  return out;
};
// valor de mercado: número, texto ("€12.5m", "800k") ou objeto { value }
function parseValue(v) {
  if (v && typeof v === 'object') v = v.value != null ? v.value : v.amount;
  if (typeof v === 'number') return v > 0 ? v : 0;
  const m = /([\d]+(?:[.,]\d+)?)\s*([kKmMbB])?/.exec(String(v == null ? '' : v));
  if (!m) return 0;
  const n = Number(m[1].replace(',', '.')), u = (m[2] || '').toLowerCase();
  return n * (u === 'k' ? 1e3 : u === 'm' ? 1e6 : u === 'b' ? 1e9 : 1);
}
async function squad(teamId) {
  const c = ctx.sq.get(String(teamId));
  if (c && Date.now() - c.t < SQ_TTL) return c.p.length ? c.p : null;
  if (bud.sq <= 0) return c && c.p.length ? c.p : null;
  bud.sq--;
  try {
    const j = await get('/football/teams/' + teamId + '/players');
    const p = ((j && j.data) || []).map((x) => [x.id, x.position || '', parseValue(x.market_value), x.name || x.short_name || '']).filter((x) => x[0] && x[2] > 0).sort((a, b) => b[2] - a[2]).slice(0, 25);
    ctx.sq.set(String(teamId), { t: Date.now(), p }); ctxDirty = true;
    return p.length ? p : null;
  } catch (e) {
    if (e.status === 429) throw e;
    ctx.sq.set(String(teamId), { t: Date.now() - SQ_TTL + 86400000, p: [] }); ctxDirty = true; // sem dados: tenta daqui a 1 dia
    return null;
  }
}
// ids dos jogadores indisponíveis agora (lesionados + suspensos). undefined = sem orçamento; null = sem dados
async function injured(teamId) {
  const c = ctx.inj.get(String(teamId));
  if (c && Date.now() - c.t < INJ_TTL) return c.ids;
  if (bud.inj <= 0) return c ? c.ids : undefined;
  bud.inj--;
  try {
    const j = await get('/football/teams/' + teamId + '/injuries-suspensions');
    const d = (j && j.data) || {};
    const ids = [...(d.injuries || []), ...(d.suspensions || [])].filter((r) => r && r.player_id && r.active !== false).map((r) => r.player_id);
    ctx.inj.set(String(teamId), { t: Date.now(), ids }); ctxDirty = true;
    return ids;
  } catch (e) {
    if (e.status === 429) throw e;
    ctx.inj.set(String(teamId), { t: Date.now(), ids: [] }); ctxDirty = true;
    return undefined;
  }
}
// onze inicial confirmado ({ home: [ids], away: [ids] }) ou null (ainda não confirmado / sem dados)
async function lineup(matchId) {
  const c = ctx.lu.get(String(matchId));
  if (c && (c.ok || Date.now() - c.t < LU_TTL)) return c.ok ? c.l : null;
  if (bud.lu <= 0) return null;
  bud.lu--;
  try {
    const j = await get('/football/matches/' + matchId + '/lineups');
    const d = (j && j.data) || j || {};
    const ids = (t) => ((t && t.starting_xi) || []).map((x) => x.id).filter(Boolean);
    const ok = (d.confirmed === true || d.type === 'team_sheet') && ids(d.home).length >= 10 && ids(d.away).length >= 10;
    ctx.lu.set(String(matchId), ok ? { t: Date.now(), ok: true, l: { home: ids(d.home), away: ids(d.away) } } : { t: Date.now(), ok: false }); ctxDirty = true;
    return ok ? { home: ids(d.home), away: ids(d.away) } : null;
  } catch (e) {
    if (e.status === 429) throw e;
    ctx.lu.set(String(matchId), { t: Date.now(), ok: false }); ctxDirty = true;
    return null;
  }
}

// Árbitro de cada jogo por acontecer (um pedido por jogo, em cache: data/arbitros.json). Serve para os cartões e para mostrar no app.
const REF_TTL_FOUND = 24 * 3600 * 1000, REF_TTL_NONE = 6 * 3600 * 1000; // o árbitro costuma ser nomeado perto do jogo
const refCache = new Map(); // match id → { t, r } ou { t, none }
let refDirty = false, refBudget = B('REFEREE_BUDGET', 40);
const loadRefereeCache = (obj) => { for (const [k, v] of Object.entries(obj || {})) refCache.set(k, v); };
const dumpRefereeCache = () => {
  if (!refDirty) return null;
  const keep = Date.now() - 3 * 86400000, out = {};
  for (const [k, v] of refCache) if (v.t > keep) out[k] = v;
  return out;
};
function parseReferee(j) {
  const r = j && j.data && j.data.referee;
  if (!r || !r.name) return null;
  const c = r.career || {}, g = Number(c.games) || 0, cards = (Number(c.yellow_cards) || 0) + (Number(c.red_cards) || 0);
  return { id: r.id, n: r.name, g, ...(g >= 10 ? { a: Math.round((cards / g) * 100) / 100 } : {}) };
}
async function referee(matchId) {
  const c = refCache.get(String(matchId));
  if (c && Date.now() - c.t < (c.none ? REF_TTL_NONE : REF_TTL_FOUND)) return c.none ? null : c.r;
  if (refBudget <= 0) return c && !c.none ? c.r : undefined;
  refBudget--;
  try {
    const r = parseReferee(await get('/football/matches/' + matchId + '/referee'));
    refCache.set(String(matchId), r ? { t: Date.now(), r } : { t: Date.now(), none: true }); refDirty = true;
    return r;
  } catch (e) {
    if (e.status === 429) throw e;
    refCache.set(String(matchId), { t: Date.now(), none: true }); refDirty = true;
    return null;
  }
}

// Classificação de cada liga (um pedido por liga, em cache de 12 h, também entre execuções: data/classificacoes.json)
const ST_TTL = 24 * 3600 * 1000;
const stCache = new Map(); // competition_id → { t, sid, name, rows }
let stDirty = false, stBudget = B('STANDINGS_BUDGET', 40);
const loadStandingsCache = (obj) => { for (const [k, v] of Object.entries(obj || {})) stCache.set(k, v); };
const dumpStandingsCache = () => {
  if (!stDirty) return null;
  const keep = Date.now() - 3 * 86400000, out = {};
  for (const [k, v] of stCache) if (v.t > keep && v.rows && v.rows.length) out[k] = v;
  return out;
};
const stRow = (r) => ({ p: r.position, id: r.team && r.team.id, n: (r.team && r.team.name) || '', mp: r.matches_played, w: r.wins, d: r.draws, l: r.losses, gf: r.goals_for, ga: r.goals_against, pts: r.points, ...(r.group_label ? { g: r.group_label } : {}) });
async function standings(cid, sid, name) {
  if (!cid || !sid) return;
  const c = stCache.get(cid);
  if (c && c.sid === sid && Date.now() - c.t < ST_TTL) return;
  if (stBudget <= 0) return;
  stBudget--;
  try {
    const j = await get('/football/competitions/' + cid + '/seasons/' + sid + '/standings');
    const rows = ((j && j.data) || []).filter((r) => r && r.team).map(stRow);
    stCache.set(cid, { t: Date.now(), sid, name: name || '', rows }); stDirty = true;
  } catch (e) {
    if (e.status === 429) throw e;
    stCache.set(cid, { t: Date.now() - ST_TTL + 3600 * 1000, sid, name: name || '', rows: [] }); stDirty = true; // tenta de novo daqui a 1 hora
  }
}

// Odds das casas de apostas (Pinnacle de preferência, senão Bet365) para jogos por acontecer. Um pedido por jogo, em cache (data/odds-jogos.json).
// Só serve para comparar com a odd justa do modelo: não altera as previsões.
const ODDS_TTL = (Number(process.env.ODDS_TTL_HOURS) || 8) * 3600 * 1000;
const oddsCache = new Map(); // id → { t, o } ou { t, none: true }
let oddsDirty = false, oddsBudget = B('ODDS_BUDGET', 50); // pedidos de odds por execução
const loadOddsCache = (obj) => { for (const [k, v] of Object.entries(obj || {})) oddsCache.set(k, v); };
const dumpOddsCache = () => {
  if (!oddsDirty) return null;
  const keep = Date.now() - 3 * 86400000, out = {};
  for (const [k, v] of oddsCache) if (v.t > keep) out[k] = v;
  return out;
};
const priceOf = (sel) => {
  const v = sel && typeof sel === 'object' ? (sel.last_seen != null ? sel.last_seen : sel.opening) : sel;
  const n = Number(v);
  return n > 1 ? Math.round(n * 100) / 100 : null;
};
// escolhe a casa e converte para os ids dos nossos mercados. Devolve null se não houver nada utilizável.
function parseOdds(j) {
  const d = (j && j.data) || j || {};
  const bks = Array.isArray(d.bookmakers) ? d.bookmakers : [];
  const pick = ['pinnacle', 'bet365'].map((n) => bks.find((b) => String(b.bookmaker || '').toLowerCase().replace(/[^a-z0-9]/g, '').includes(n))).find(Boolean) || bks[0];
  if (!pick || !pick.markets) return null;
  const M = pick.markets, m = {};
  const put = (id, sel) => { const p = priceOf(sel); if (p) m[id] = p; };
  const lines = (mk, prefix, wanted) => {
    const src = M[mk]; if (!src) return;
    const entries = Array.isArray(src) ? src.map((x) => [x.line != null ? x.line : x.key, x]) : Object.entries(src);
    for (const [line, v] of entries) {
      const l = String(Number(line));
      if (!wanted.includes(l) || !v) continue;
      put(prefix + ':o' + l, v.over); put(prefix + ':u' + l, v.under);
    }
  };
  const mo = M.match_odds;
  if (mo) { put('1x2:1', mo.home); put('1x2:X', mo.draw); put('1x2:2', mo.away); }
  lines('total_goals', 'ou', ['0.5', '1.5', '2.5', '3.5', '4.5']);
  if (M.btts) { put('btts:Y', M.btts.yes); put('btts:N', M.btts.no); }
  const dc = M.double_chance;
  if (dc) { put('dc:1X', dc.home_draw); put('dc:12', dc.home_away); put('dc:X2', dc.draw_away); }
  lines('match_corners', 'ck', ['7.5', '8.5', '9.5', '10.5', '11.5', '12.5']);
  return Object.keys(m).length ? { bk: String(pick.bookmaker || ''), m } : null;
}
// devolve { bk, m }, null (sem odds) ou undefined (orçamento esgotado: tenta noutra execução)
async function matchOdds(id) {
  const c = oddsCache.get(String(id));
  if (c && Date.now() - c.t < ODDS_TTL) return c.none ? null : c.o;
  if (oddsBudget <= 0) return c && !c.none ? c.o : undefined;
  oddsBudget--;
  try {
    const j = await get('/football/matches/' + id + '/odds', { bookmaker: 'pinnacle,bet365' });
    const o = parseOdds(j);
    if (!o && !oddsLogged && ((j && j.data && j.data.bookmakers) || []).length) { oddsLogged = true; console.log('odds: formato inesperado:', JSON.stringify(j).slice(0, 300)); }
    oddsCache.set(String(id), o ? { t: Date.now(), o } : { t: Date.now(), none: true }); oddsDirty = true;
    return o;
  } catch (e) {
    if (e.status === 429) throw e;
    oddsCache.set(String(id), { t: Date.now(), none: true }); oddsDirty = true; // 404 = jogo sem odds; outros erros: tenta de novo mais tarde
    return null;
  }
}
let oddsLogged = false;

// Estatísticas de um jogo terminado: escanteios e cartões (amarelos + vermelhos), por equipa. Um pedido por jogo, em cache
// permanente (um jogo terminado não muda), também entre execuções (data/stats-jogos.json).
// Devolve { c: [casa, fora], k: [casa, fora] }, null (sem estatísticas) ou undefined (ainda desconhecido: orçamento esgotado).
const NONE_TTL = 3 * 86400000; // "sem estatísticas" volta a ser tentado ao fim de 3 dias (às vezes chegam depois)
const msCache = new Map();
let msDirty = false;
let msBudget = LIGHT ? 60 : Number(process.env.STATS_BUDGET) || 400; // pedidos de estatísticas por execução
const loadStatsCache = (obj) => { for (const [k, v] of Object.entries(obj || {})) msCache.set(k, v); };
const dumpStatsCache = () => {
  if (!msDirty) return null;
  const keep = Date.now() - 60 * 86400000;
  return Object.fromEntries([...msCache].filter(([, v]) => v.t >= keep));
};
const statsBudgetLeft = () => msBudget;
async function matchStats(id) {
  if (!id) return null;
  const c = msCache.get(id);
  if (c && (!c.none || Date.now() - c.t < NONE_TTL)) return c.none ? null : c;
  if (msBudget <= 0) return undefined;
  msBudget--;
  try {
    const j = await get('/football/matches/' + id + '/stats');
    const ov = ((j && j.data) || j || {}).overview || {};
    const pair = (k) => { const a = ov[k] && ov[k].all; return a && a.home != null && a.away != null ? [Number(a.home), Number(a.away)] : null; };
    const cor = pair('corner_kicks'), y = pair('yellow_cards'), r = pair('red_cards');
    const k = y ? [y[0] + (r ? r[0] : 0), y[1] + (r ? r[1] : 0)] : null;
    const v = cor || k ? { t: Date.now(), c: cor, k } : { t: Date.now(), none: true };
    msCache.set(id, v); msDirty = true;
    return v.none ? null : v;
  } catch (e) {
    if (e.status === 429) throw e;
    if (e.http === 409) return null; // jogo ainda em direto: não guardar
    msCache.set(id, { t: Date.now(), none: true }); msDirty = true; // 404 (sem estatísticas) ou erro: tenta de novo mais tarde
    return null;
  }
}
const quotaInfo = () => quota;
const requestsUsed = () => reqCount;

module.exports = { name: 'statsapi', listFixtures, history, pool, toFixture, teamXg, loadXgCache, dumpXgCache, matchStats, matchOdds, parseOdds, loadOddsCache, dumpOddsCache, standings, loadStandingsCache, dumpStandingsCache, referee, parseReferee, loadRefereeCache, dumpRefereeCache, squad, injured, lineup, parseValue, loadCtxCache, dumpCtxCache, loadStatsCache, dumpStatsCache, statsBudgetLeft, quotaInfo, requestsUsed };
