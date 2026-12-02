"use strict";
/* SPORT ANALYTICS PRO — serveur : proxy sécurisé vers API-Football + moteur d'analyse.
   La clé API reste ici (variable d'environnement) et n'est jamais envoyée au navigateur. */
const http = require("http"), fs = require("fs"), path = require("path");
try { fs.readFileSync(path.join(__dirname, ".env"), "utf8").split("\n").forEach(l => {
  const m = l.match(/^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/);
  if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
}); } catch {}
const KEY = process.env.API_FOOTBALL_KEY;
const BASE = (process.env.API_BASE || "https://v3.football.api-sports.io").replace(/\/$/, "");
const PORT = process.env.PORT || 3000;
const LEAGUES = [
  { id: 2, name: "Ligue des Champions" }, { id: 39, name: "Premier League" }, { id: 140, name: "Liga" },
  { id: 78, name: "Bundesliga" }, { id: 61, name: "Ligue 1" }, { id: 135, name: "Serie A" },
  { id: 88, name: "Eredivisie" }, { id: 94, name: "Primeira Liga" }, { id: 144, name: "Jupiler Pro League" },
  { id: 203, name: "Süper Lig" }, { id: 71, name: "Brasileirão Série A" }, { id: 128, name: "Liga Profesional argentine" }
];
const FIN = ["FT", "AET", "PEN"];
const httpErr = (code, msg) => Object.assign(new Error(msg), { code });

/* ---------- Limiteur de débit : API_RPM = requêtes/minute autorisées par votre offre (gratuite : 10) ---------- */
const RPM = +process.env.API_RPM || 10, calls = [];
async function slot() {
  for (;;) {
    const now = Date.now(); while (calls.length && now - calls[0] > 60000) calls.shift();
    if (calls.length < RPM) { calls.push(now); return; }
    await new Promise(r => setTimeout(r, calls[0] + 60050 - now));
  }
}
/* ---------- Accès API avec cache (économise le quota) ---------- */
const cache = new Map();
async function api(p, ttl) {
  const hit = cache.get(p);
  if (hit && Date.now() - hit.t < ttl * 1000) return hit.v;
  if (!KEY) throw httpErr(503, "Clé API absente : ajoutez API_FOOTBALL_KEY dans le fichier .env (voir README).");
  await slot();
  let r;
  try { r = await fetch(BASE + "/" + p, { headers: { "x-apisports-key": KEY } }); }
  catch { throw httpErr(502, "Impossible de joindre l’API football."); }
  if (!r.ok) throw httpErr(502, "API football : erreur " + r.status);
  const j = await r.json();
  const e = j.errors && (Array.isArray(j.errors) ? j.errors[0] : Object.values(j.errors)[0]);
  if (e) throw httpErr(502, /free plan/i.test(String(e)) ? "Ton offre gratuite d’API-Football ne permet pas cette fonction (" + e + "). Une offre payante est nécessaire." : "API football : " + e);
  if (cache.size > 500) cache.delete(cache.keys().next().value);
  cache.set(p, { t: Date.now(), v: j.response });
  return j.response;
}

/* ---------- Matchs du jour ---------- */
async function matches(date) {
  const ids = new Set(LEAGUES.map(l => l.id));
  const list = await api(`fixtures?date=${date}&timezone=Africa/Abidjan`, 60);
  return list.filter(f => ids.has(f.league.id)).map(f => ({
    id: f.fixture.id, lg: f.league.id, lgName: LEAGUES.find(l => l.id === f.league.id).name,
    t: f.fixture.date, st: f.fixture.status.short, min: f.fixture.status.elapsed, season: f.league.season,
    h: { id: f.teams.home.id, n: f.teams.home.name, l: f.teams.home.logo },
    a: { id: f.teams.away.id, n: f.teams.away.name, l: f.teams.away.logo },
    gh: f.goals.home, ga: f.goals.away
  })).sort((x, y) => x.t.localeCompare(y.t));
}

/* ---------- Outils statistiques ---------- */
const A = (a, k) => { const v = a.map(x => x[k]).filter(x => x != null); return v.length ? v.reduce((s, x) => s + x, 0) / v.length : null; };
const cnt = (a, k) => a.filter(x => x[k] != null).length;
const pois = (l, k) => { let p = Math.exp(-l); for (let i = 1; i <= k; i++) p *= l / i; return p; };
const mat = (lh, la, M) => Array.from({ length: M + 1 }, (_, i) => Array.from({ length: M + 1 }, (_, j) => pois(lh, i) * pois(la, j)));
const sum = (m, f) => { let s = 0; m.forEach((r, i) => r.forEach((p, j) => { if (f(i, j)) s += p; })); return s; };
const over = (l, line) => { let s = 0; for (let k = 0; k <= Math.floor(line); k++) s += pois(l, k); return 1 - s; };
const risk = p => p >= .65 ? "Faible" : p >= .45 ? "Moyen" : "Élevé";
const opt = (l, p) => ({ l, p: Math.round(p * 100), r: risk(p) });
const f1 = x => x == null ? "–" : x.toFixed(1).replace(".", ",");
const fr = x => String(x).replace(".", ",");
const st = a => ({ n: a.length, gf: A(a, "gf"), ga: A(a, "ga"), cs: a.filter(x => x.ga === 0).length, fts: a.filter(x => x.gf === 0).length,
  w: a.filter(x => x.res === "V").length, d: a.filter(x => x.res === "N").length, l: a.filter(x => x.res === "D").length });

/* ---------- Données d'une équipe : 10 derniers matchs + corners/cartons des 5 derniers ---------- */
async function form(tid, withStats = true, season) {
  // Offre gratuite : le paramètre « last » est interdit. On lit la saison de l'équipe et on garde les 10 derniers matchs terminés.
  const now = new Date(), S = season || (now.getUTCMonth() >= 6 ? now.getUTCFullYear() : now.getUTCFullYear() - 1);
  const get = async y => (await api(`fixtures?team=${tid}&season=${y}`, 3600)).filter(f => FIN.includes(f.fixture.status.short));
  let all = await get(S);
  if (all.length < 10) { try { all = all.concat(await get(S - 1)); } catch {} }
  const fx = all.sort((a, b) => b.fixture.date.localeCompare(a.fixture.date)).slice(0, 10);
  const out = fx.map(f => {
    const home = f.teams.home.id === tid, ht = f.score.halftime || {};
    const gf = home ? f.goals.home : f.goals.away, ga = home ? f.goals.away : f.goals.home;
    return { id: f.fixture.id, tid, d: f.fixture.date, home, gf, ga, hf: home ? ht.home : ht.away, ha: home ? ht.away : ht.home,
      res: gf > ga ? "V" : gf < ga ? "D" : "N" };
  }).sort((x, y) => y.d.localeCompare(x.d));
  await Promise.all((withStats ? out.slice(0, 5) : []).map(async x => {
    try {
      const s = await api("fixtures/statistics?fixture=" + x.id, 86400);
      const me = s.find(t => t.team.id === tid), op = s.find(t => t.team.id !== tid);
      const g = (t, ty) => { const v = t && t.statistics && t.statistics.find(z => z.type === ty); return v && v.value != null ? Number(v.value) : null; };
      if (me && op && me.statistics.length) {
        x.cor = g(me, "Corner Kicks"); x.corA = g(op, "Corner Kicks");
        x.cd = (g(me, "Yellow Cards") || 0) + (g(me, "Red Cards") || 0);
        x.cdA = (g(op, "Yellow Cards") || 0) + (g(op, "Red Cards") || 0);
      }
    } catch {}
  }));
  return out;
}

/* ---------- Analyse complète d'un match ---------- */
async function analyse(id) {
  const [fx] = await api("fixtures?id=" + id, 60);
  if (!fx) throw httpErr(404, "Match introuvable.");
  const H = fx.teams.home, W = fx.teams.away;
  const [fh, fa, h2h, inj] = await Promise.all([
    form(H.id, true, fx.league.season), form(W.id, true, fx.league.season),
    api(`fixtures/headtohead?h2h=${H.id}-${W.id}`, 86400).then(r => r.sort((a, b) => b.fixture.date.localeCompare(a.fixture.date)).slice(0, 10)).catch(() => []),
    api("injuries?fixture=" + id, 3600).catch(() => null)
  ]);
  if (fh.length < 3 || fa.length < 3) throw httpErr(422, "Pas assez de matchs récents dans l’API pour une analyse fiable de cette rencontre.");

  // Buts attendus : attaque de l'équipe (global + lieu du match) croisée avec la défense adverse
  const val = (t, k, homeV) => { const v = t.filter(x => x.home === homeV), o = A(t, k); return v.length >= 3 ? (o + A(v, k)) / 2 : o; };
  const clamp = x => Math.min(4, Math.max(.3, x));
  const lh = clamp((val(fh, "gf", true) + val(fa, "ga", false)) / 2);
  const la = clamp((val(fa, "gf", false) + val(fh, "ga", true)) / 2);
  const M = mat(lh, la, 8);
  const pH = sum(M, (i, j) => i > j), pN = sum(M, (i, j) => i === j), pA = sum(M, (i, j) => i < j);
  const hn = H.name, an = W.name;
  const picks = [];
  const grp = (title, why, opts) => picks.push({ title, why, opts: opts.sort((x, y) => y.p - x.p) });

  grp("Résultat final", `${hn} marque ${f1(val(fh, "gf", true))} but(s)/match à domicile et ${an} en encaisse ${f1(val(fa, "ga", false))} à l’extérieur. Buts attendus : ${f1(lh)} – ${f1(la)}.`,
    [opt("Victoire " + hn, pH), opt("Match nul", pN), opt("Victoire " + an, pA)]);
  grp("Double chance", "Deux issues sur trois sont couvertes : le risque baisse, mais la probabilité monte.",
    [opt(hn + " ou nul", pH + pN), opt(hn + " ou " + an, pH + pA), opt(an + " ou nul", pA + pN)]);
  const o25 = sum(M, (i, j) => i + j > 2.5);
  grp("Plus / moins de buts", `Total de buts attendu : ${f1(lh + la)} (moyennes récentes des deux équipes, matchs à domicile/extérieur pris en compte).`,
    [opt("Plus de 2,5 buts", o25), opt("Moins de 2,5 buts", 1 - o25)]);
  const bt = (1 - pois(lh, 0)) * (1 - pois(la, 0));
  const sH = st(fh), sA = st(fa);
  grp("Les deux équipes marquent", `${hn} n’a pas marqué dans ${sH.fts} de ses ${sH.n} derniers matchs ; ${an} dans ${sA.fts} de ses ${sA.n}.`,
    [opt("Oui", bt), opt("Non", 1 - bt)]);
  const sc = [];
  M.forEach((r, i) => r.forEach((p, j) => sc.push([i + "-" + j, p])));
  grp("Score exact", "Scores les plus probables d’après le modèle. Un score exact reste toujours très incertain.",
    sc.sort((x, y) => y[1] - x[1]).slice(0, 3).map(([l, p]) => opt(l, p)));

  const lamStat = (k1, k2) => { const a = [A(fh, k1), A(fa, k2)].filter(x => x != null); return a.length === 2 ? a : null; };
  const cH = lamStat("cor", "corA"), cA = [A(fa, "cor"), A(fh, "corA")];
  if (cH && cA.every(x => x != null)) {
    const l = (cH[0] + cH[1]) / 2 + (cA[0] + cA[1]) / 2, line = Math.floor(l) + .5, p = over(l, line);
    grp("Corners", `Environ ${f1(l)} corners attendus (moyennes des 5 derniers matchs de chaque équipe, pour et contre).`,
      [opt(`Plus de ${fr(line)} corners`, p), opt(`Moins de ${fr(line)} corners`, 1 - p)]);
  } else picks.push({ title: "Corners", unavailable: "Statistiques de corners non fournies par l’API pour ces équipes." });
  const dH = lamStat("cd", "cdA"), dA = [A(fa, "cd"), A(fh, "cdA")];
  if (dH && dA.every(x => x != null)) {
    const l = (dH[0] + dH[1]) / 2 + (dA[0] + dA[1]) / 2, line = Math.max(2, Math.floor(l)) + .5, p = over(l, line);
    grp("Cartons", `Environ ${f1(l)} cartons attendus (moyennes des 5 derniers matchs ; jaune et rouge comptés chacun).`,
      [opt(`Plus de ${fr(line)} cartons`, p), opt(`Moins de ${fr(line)} cartons`, 1 - p)]);
  } else picks.push({ title: "Cartons", unavailable: "Statistiques de cartons non fournies par l’API pour ces équipes." });

  // Mi-temps et mi-temps/fin de match (deux demi-temps indépendants)
  const share = (a, k1, k) => { const t = a.reduce((s, x) => s + x[k], 0); return t >= 3 ? a.reduce((s, x) => s + (x[k1] || 0), 0) / t : null; };
  const mean = a => { const v = a.filter(x => x != null); return v.length ? v.reduce((s, x) => s + x, 0) / v.length : .44; };
  const shH = mean([share(fh, "hf", "gf"), share(fa, "ha", "ga")]), shA = mean([share(fa, "hf", "gf"), share(fh, "ha", "ga")]);
  const M1 = mat(lh * shH, la * shA, 6), M2 = mat(lh * (1 - shH), la * (1 - shA), 6);
  const R = (x, y) => x > y ? "1" : x < y ? "2" : "N", hf = {};
  M1.forEach((r, i) => r.forEach((p, j) => M2.forEach((r2, k) => r2.forEach((q, l) => {
    const key = R(i, j) + "/" + R(i + k, j + l); hf[key] = (hf[key] || 0) + p * q; }))));
  const nm = c => c === "1" ? hn : c === "2" ? an : "Nul";
  grp("Mi-temps", `Part des buts en 1re mi-temps : ${hn} ${Math.round(shH * 100)} %, ${an} ${Math.round(shA * 100)} % (d’après leurs derniers matchs).`,
    [opt("Victoire " + hn, sum(M1, (i, j) => i > j)), opt("Nul", sum(M1, (i, j) => i === j)), opt("Victoire " + an, sum(M1, (i, j) => i < j))]);
  grp("Mi-temps / fin du match", "Combinaison de la mi-temps et du résultat final avec le même modèle. Probabilités naturellement basses.",
    Object.entries(hf).sort((x, y) => y[1] - x[1]).slice(0, 3).map(([k, p]) => opt(nm(k[0]) + " / " + nm(k[2]), p)));

  // Confrontations directes
  const hh = h2h.filter(f => FIN.includes(f.fixture.status.short)).map(f => {
    const ish = f.teams.home.id === H.id; return { a: ish ? f.goals.home : f.goals.away, b: ish ? f.goals.away : f.goals.home };
  });
  const h2 = { n: hh.length, hw: hh.filter(x => x.a > x.b).length, d: hh.filter(x => x.a === x.b).length, aw: hh.filter(x => x.a < x.b).length,
    avg: hh.length ? hh.reduce((s, x) => s + x.a + x.b, 0) / hh.length : null,
    btts: hh.length ? Math.round(100 * hh.filter(x => x.a > 0 && x.b > 0).length / hh.length) : null,
    o25: hh.length ? Math.round(100 * hh.filter(x => x.a + x.b > 2).length / hh.length) : null };

  const team = (T, arr, homeV) => ({ name: T.name, logo: T.logo, seq: arr.map(x => x.res).reverse(), all: st(arr), venue: st(arr.filter(x => x.home === homeV)),
    cor: { f: A(arr, "cor"), a: A(arr, "corA"), n: cnt(arr, "cor") }, cards: { f: A(arr, "cd"), a: A(arr, "cdA"), n: cnt(arr, "cd") } });
  return {
    match: { id, lgName: fx.league.name, t: fx.fixture.date },
    home: team(H, fh, true), away: team(W, fa, false), h2h: h2, picks,
    injuries: { available: inj !== null, list: (inj || []).map(i => ({ team: i.team.name, player: i.player.name, why: i.player.reason || i.player.type })) }
  };
}

/* ===================== COMBINAISONS · COUPONS · RÉSULTATS ===================== */
const sleep = ms => new Promise(r => setTimeout(r, ms));
const pct = p => Math.round(p * 100);
const pctS = p => p < .01 ? "moins de 1 %" : pct(p) + " %";
const dateOf = d => new Date(Date.now() + d * 864e5).toLocaleDateString("sv-SE", { timeZone: "Africa/Abidjan" });
const R3 = (x, y) => x > y ? "1" : x < y ? "2" : "N";
const skey = s => [s.m, s.v, s.line || ""].join("|");
const okOdd = x => { const o = Number(x); return o > 1 && o < 1000 ? Math.round(o * 100) / 100 : null; };
const known = new Map(); // id -> match
const toMatch = f => {
  const m = { id: f.fixture.id, lg: f.league.id, lgName: f.league.name, t: f.fixture.date, st: f.fixture.status.short, min: f.fixture.status.elapsed, season: f.league.season,
    h: { id: f.teams.home.id, n: f.teams.home.name, l: f.teams.home.logo }, a: { id: f.teams.away.id, n: f.teams.away.name, l: f.teams.away.logo }, gh: f.goals.home, ga: f.goals.away };
  known.set(m.id, m); return m;
};
const dayFixtures = async d => (await api(`fixtures?date=${dateOf(d)}&timezone=Africa/Abidjan`, 300)).map(toMatch);
const inLeagues = m => LEAGUES.some(l => l.id === m.lg);
async function upcoming(days) {
  const out = [];
  for (let d = 0; d < days; d++) out.push(...(await dayFixtures(d)).filter(m => inLeagues(m) && m.st === "NS"));
  return out.sort((x, y) => x.t.localeCompare(y.t));
}

/* ---------- Sélections : format, validation, libellés ---------- */
const VALID = s => s && ((s.m === "1X2" && ["1", "N", "2"].includes(s.v)) || (s.m === "DC" && ["1N", "12", "N2"].includes(s.v)) ||
  (s.m === "OU" && ["O", "U"].includes(s.v) && [0.5, 1.5, 2.5, 3.5, 4.5].includes(Number(s.line))) ||
  (s.m === "BTTS" && ["Y", "N"].includes(s.v)) || (s.m === "HT" && ["1", "N", "2"].includes(s.v)));
const cleanSpec = s => { if (!s || typeof s !== "object") return null; const c = { m: s.m, v: String(s.v) }; if (s.m === "OU") c.line = Number(s.line); return VALID(c) ? c : null; };
const SPECS = [{ m: "1X2", v: "1" }, { m: "1X2", v: "N" }, { m: "1X2", v: "2" }, { m: "DC", v: "1N" }, { m: "DC", v: "12" }, { m: "DC", v: "N2" },
  ...[1.5, 2.5, 3.5].flatMap(line => [{ m: "OU", v: "O", line }, { m: "OU", v: "U", line }]), { m: "BTTS", v: "Y" }, { m: "BTTS", v: "N" }];
const label = (s, hn, an) => ({ "1X2": { 1: "Victoire " + hn, N: "Match nul", 2: "Victoire " + an }, DC: { "1N": hn + " ou nul", 12: hn + " ou " + an, N2: an + " ou nul" },
  HT: { 1: "Mi-temps : " + hn, N: "Mi-temps : nul", 2: "Mi-temps : " + an }, BTTS: { Y: "Les deux équipes marquent : oui", N: "Les deux équipes marquent : non" } }[s.m] || {})[s.v]
  || (s.m === "OU" ? `${s.v === "O" ? "Plus" : "Moins"} de ${fr(s.line)} buts` : "");
// Prédicat sur (buts dom. 1re MT, buts ext. 1re MT, buts dom. 2e MT, buts ext. 2e MT)
function pred(s) {
  const v = s.v, L = s.line;
  switch (s.m) {
    case "1X2": return (a, b, c, d) => R3(a + c, b + d) === v;
    case "DC": return (a, b, c, d) => v.includes(R3(a + c, b + d));
    case "OU": return (a, b, c, d) => v === "O" ? a + b + c + d > L : a + b + c + d < L;
    case "BTTS": return (a, b, c, d) => (a + c > 0 && b + d > 0) === (v === "Y");
    case "HT": return (a, b) => R3(a, b) === v;
  }
  return () => false;
}
const swapSpec = s => s.m === "1X2" || s.m === "HT" ? { ...s, v: s.v === "1" ? "2" : s.v === "2" ? "1" : s.v } : s.m === "DC" ? { ...s, v: { "1N": "N2", N2: "1N", 12: "12" }[s.v] } : s;
const safer = s => s.m === "1X2" ? (s.v === "1" ? { m: "DC", v: "1N" } : s.v === "2" ? { m: "DC", v: "N2" } : null)
  : s.m === "OU" ? (s.v === "O" ? (s.line > 0.5 ? { ...s, line: s.line - 1 } : null) : (s.line < 4.5 ? { ...s, line: s.line + 1 } : null)) : null;

/* ---------- Modèle : buts attendus + deux mi-temps (Poisson) ---------- */
const shareOf = (a, k1, k) => { const t = a.reduce((s, x) => s + x[k], 0); return t >= 3 ? a.reduce((s, x) => s + (x[k1] || 0), 0) / t : null; };
const meanOf = a => { const v = a.filter(x => x != null); return v.length ? v.reduce((s, x) => s + x, 0) / v.length : .44; };
function makeModel(fh, fa) {
  const val = (t, k, hv) => { const v = t.filter(x => x.home === hv), o = A(t, k); return v.length >= 3 ? (o + A(v, k)) / 2 : o; };
  const clamp = x => Math.min(4, Math.max(.3, x));
  const lh = clamp((val(fh, "gf", true) + val(fa, "ga", false)) / 2), la = clamp((val(fa, "gf", false) + val(fh, "ga", true)) / 2);
  const shH = meanOf([shareOf(fh, "hf", "gf"), shareOf(fa, "ha", "ga")]), shA = meanOf([shareOf(fa, "hf", "gf"), shareOf(fh, "ha", "ga")]);
  return { lh, la, shH, shA, fh, fa, M1: mat(lh * shH, la * shA, 6), M2: mat(lh * (1 - shH), la * (1 - shA), 6) };
}
// Probabilité que TOUTES les sélections d'un même match soient gagnantes (dépendances exactes)
function joint(mod, specs) {
  const fs = specs.map(pred); let p = 0, tot = 0;
  mod.M1.forEach((r, i) => r.forEach((p1, j) => mod.M2.forEach((r2, k) => r2.forEach((p2, l) => {
    const q = p1 * p2; tot += q; if (fs.every(f => f(i, j, k, l))) p += q; }))));
  return p / tot;
}
async function quickModel(m) {
  const [fh, fa] = await Promise.all([form(m.h.id, false, m.season), form(m.a.id, false, m.season)]);
  return fh.length < 3 || fa.length < 3 ? null : makeModel(fh, fa);
}
function why(s, mod, hn, an) {
  if (s.m === "OU") return `Total de buts attendu : ${f1(mod.lh + mod.la)} (moyennes récentes des deux équipes).`;
  if (s.m === "BTTS") { const a = st(mod.fh), b = st(mod.fa); return `${hn} n’a pas marqué dans ${a.fts} de ses ${a.n} derniers matchs ; ${an} dans ${b.fts} de ses ${b.n}.`; }
  if (s.m === "HT") return `Part des buts en 1re mi-temps : ${hn} ${pct(mod.shH)} %, ${an} ${pct(mod.shA)} %.`;
  mod.px = mod.px || ["1", "N", "2"].map(v => joint(mod, [{ m: "1X2", v }]));
  return `Buts attendus ${f1(mod.lh)} – ${f1(mod.la)} : ${hn} ${pct(mod.px[0])} %, nul ${pct(mod.px[1])} %, ${an} ${pct(mod.px[2])} %.`;
}
const riskTotal = p => p >= .45 ? "Faible" : p >= .20 ? "Moyen" : p >= .08 ? "Élevé" : "Très élevé";

/* ---------- Cotes réelles (jamais estimées) ---------- */
async function oddsFor(id) {
  let resp; try { resp = await api("odds?fixture=" + id, 900); } catch { return {}; }
  const out = {};
  const put = (s, odd, bk) => { const o = okOdd(odd); if (o && s.v && !out[skey(s)]) out[skey(s)] = { odd: o, bk }; };
  const W = { Home: "1", Draw: "N", Away: "2" }, D = { "Home/Draw": "1N", "Home/Away": "12", "Draw/Away": "N2" };
  for (const bm of (resp && resp[0] && resp[0].bookmakers) || []) for (const b of bm.bets || []) for (const x of b.values || []) {
    const v = String(x.value);
    if (b.name === "Match Winner") put({ m: "1X2", v: W[v] }, x.odd, bm.name);
    else if (b.name === "Double Chance") put({ m: "DC", v: D[v] }, x.odd, bm.name);
    else if (b.name === "Both Teams Score") put({ m: "BTTS", v: { Yes: "Y", No: "N" }[v] }, x.odd, bm.name);
    else if (b.name === "First Half Winner") put({ m: "HT", v: W[v] }, x.odd, bm.name);
    else if (b.name === "Goals Over/Under") { const g = v.match(/^(Over|Under) (\d\.\d)$/); if (g) put({ m: "OU", v: g[1] === "Over" ? "O" : "U", line: Number(g[2]) }, x.odd, bm.name); }
  }
  return out;
}

/* ---------- Évaluation d'une liste de sélections (coupon ou combinaison) ---------- */
async function evaluate(sels, prog) {
  const items = [], models = new Map(), byFx = new Map(), notes = [], tips = [];
  for (let i = 0; i < sels.length; i++) {
    const s = sels[i]; prog && prog(i, sels.length, `Analyse de la sélection ${i + 1}/${sels.length}…`);
    let m = known.get(s.fixture);
    if (!m) { const [f] = await api("fixtures?id=" + s.fixture, 300); if (!f) throw httpErr(404, "Match introuvable."); m = toMatch(f); }
    const it = { fixture: m.id, match: m, spec: s.spec, label: label(s.spec, m.h.n, m.a.n), odd: okOdd(s.odd), bk: s.bk || null, flags: [], status: "ok" };
    if (!models.has(m.id)) { try { models.set(m.id, await quickModel(m)); } catch { models.set(m.id, null); } }
    const mod = models.get(m.id);
    if (!mod) { it.status = "unavailable"; it.flags.push("Données insuffisantes pour analyser ce match : sélection exclue du calcul."); }
    else {
      it.p = joint(mod, [s.spec]); it.fair = it.p >= .01 ? 1 / it.p : null; it.risk = risk(it.p); it.why = why(s.spec, mod, m.h.n, m.a.n);
      if (it.p < .45) it.flags.push("Sélection risquée (probabilité estimée inférieure à 45 %).");
      if (it.odd && it.fair && it.p * it.odd < .85) it.flags.push(`Cote basse par rapport à la probabilité estimée (cote équitable ≈ ${it.fair.toFixed(2).replace(".", ",")}).`);
    }
    if (m.st !== "NS") it.flags.push("Ce match a déjà commencé ou est terminé.");
    items.push(it); if (!byFx.has(m.id)) byFx.set(m.id, []); byFx.get(m.id).push(it);
  }
  let tp = 1, counted = 0;
  for (const [id, grp] of byFx) {
    const ok = grp.filter(x => x.status === "ok"); if (!ok.length) continue;
    counted += ok.length; let gp = ok[0].p;
    if (ok.length > 1) {
      gp = joint(models.get(id), ok.map(x => x.spec));
      const ind = ok.reduce((a, x) => a * x.p, 1), nm = `${ok[0].match.h.n} – ${ok[0].match.a.n}`;
      notes.push(gp < .005 ? `Sélections contradictoires sur ${nm} : elles ne peuvent pas être gagnantes ensemble.`
        : `Plusieurs sélections sur ${nm} : probabilité conjointe ${pct(gp)} % (au lieu de ${pct(ind)} % si elles étaient indépendantes). La plupart des bookmakers n’acceptent pas de combiner deux paris du même match.`);
      ok.forEach(x => x.flags.push("Liée à une autre sélection du même match."));
    }
    tp *= gp;
  }
  if (byFx.size > 1) notes.push("Les matchs différents sont considérés comme indépendants (hypothèse du modèle).");
  const unav = items.filter(x => x.status !== "ok").length;
  if (unav) notes.push(`${unav} sélection(s) exclue(s) du calcul : la probabilité porte sur les ${counted} sélection(s) analysée(s).`);
  const missing = items.filter(x => !x.odd).length;
  if (missing) notes.push(`Cote indisponible ou non renseignée pour ${missing} sélection(s) : la cote totale ne peut pas être calculée (les cotes ne sont jamais estimées).`);
  const odds = items.length && !missing ? Math.round(items.reduce((a, x) => a * x.odd, 1) * 100) / 100 : null;
  const risky = items.filter(x => x.status === "ok" && x.p < .45).sort((a, b) => a.p - b.p);
  const single = x => byFx.get(x.fixture).filter(y => y.status === "ok").length === 1;
  for (const x of risky.slice(0, 3)) {
    const alt = safer(x.spec); if (!alt) continue;
    const pa = joint(models.get(x.fixture), [alt]);
    if (pa > x.p + .03) tips.push(`Remplacer « ${x.label} » par « ${label(alt, x.match.h.n, x.match.a.n)} » : ${pct(x.p)} % → ${pct(pa)} %` + (single(x) && x.p >= .01 ? ` (coupon : ${pctS(tp)} → ${pctS(tp / x.p * pa)})` : "") + ".");
  }
  if (risky.length && counted > 1 && single(risky[0]) && risky[0].p >= .01) tips.push(`Retirer « ${risky[0].label} » : probabilité du coupon ${pctS(tp)} → ${pctS(tp / risky[0].p)}.`);
  if (counted >= 6) tips.push("Réduire le nombre de sélections : chaque match ajouté multiplie le risque d’échec.");
  if (counted && !risky.length && tp < .45) tips.push("Aucune sélection isolée n’est très risquée : le risque vient surtout du cumul de plusieurs matchs.");
  return { items, total: { p: counted ? tp : null, odds, missing, risk: counted ? riskTotal(tp) : null, counted, total: items.length }, notes, tips };
}

/* ---------- Générateur de combinaisons ---------- */
const TYPES = { prudente: { t: .85, lo: .68, hi: 1, name: "Prudente" }, equilibree: { t: .62, lo: .50, hi: .72, name: "Équilibrée" }, audacieuse: { t: .42, lo: .28, hi: .55, name: "Audacieuse" } };
async function generate({ n, type, exclude = [], avoid = [] }, prog) {
  const T = TYPES[type];
  if (!T || ![2, 3, 5, 7, 10].includes(n)) throw httpErr(400, "Paramètres invalides.");
  const ex = new Set(exclude.map(Number)), av = new Set(avoid.map(Number)), notes = [];
  const pool = []; let days = 0;
  for (let d = 0; d < 3; d++) {
    if (d > 0 && pool.filter(m => !ex.has(m.id)).length >= n + 2) break;
    pool.push(...(await dayFixtures(d)).filter(m => inLeagues(m) && m.st === "NS")); days = d;
  }
  if (days) notes.push(days === 1 ? "Les matchs de demain ont été ajoutés (pas assez de matchs aujourd’hui)." : "Les matchs de demain et d’après-demain ont été ajoutés (pas assez de matchs aujourd’hui).");
  const usable = pool.filter(m => !ex.has(m.id)).sort((a, b) => (av.has(a.id) - av.has(b.id)) || a.t.localeCompare(b.t));
  if (!usable.length) throw httpErr(422, "Aucun match à venir disponible pour générer une combinaison.");
  const K = Math.min(usable.length, 14, n + 4), cands = []; let skipped = 0, fail = null;
  for (let k = 0; k < K; k++) {
    const m = usable[k]; prog && prog(k, K, `Analyse du match ${k + 1}/${K} : ${m.h.n} – ${m.a.n}`);
    try {
      const mod = await quickModel(m);
      if (!mod) { skipped++; continue; }
      const od = await oddsFor(m.id);
      const ok = SPECS.map(s => ({ spec: s, p: joint(mod, [s]), ...(od[skey(s)] || {}) })).filter(o => o.p >= T.lo && o.p <= T.hi);
      if (!ok.length) continue;
      const sc = o => Math.abs(o.p - T.t) - (o.odd ? .03 : 0);
      const best = ok.sort((a, b) => sc(a) - sc(b))[0];
      cands.push({ m, best, d: Math.abs(best.p - T.t) + (av.has(m.id) ? .2 : 0) });
    } catch (e) { fail = e.message; if (/limit|quota|key|token|Clé/i.test(e.message)) break; skipped++; }
  }
  if (!cands.length) throw httpErr(422, fail || "Aucun match ne correspond à ce style avec les données disponibles.");
  const chosen = cands.sort((a, b) => a.d - b.d).slice(0, n).sort((a, b) => a.m.t.localeCompare(b.m.t));
  if (chosen.length < n) notes.push(`Seulement ${chosen.length} match(s) correspondent au style « ${T.name} » parmi les ${K} analysés : la combinaison est plus courte que demandée.`);
  if (skipped) notes.push(`${skipped} match(s) ignoré(s) : données insuffisantes.`);
  if (K < usable.length) notes.push(`Analyse limitée à ${K} match(s) sur ${usable.length} disponible(s) pour économiser le quota de l’API.`);
  const ev = await evaluate(chosen.map(c => ({ fixture: c.m.id, spec: c.best.spec, odd: c.best.odd || null, bk: c.best.bk })));
  return { key: type, type: T.name, requested: n, ...ev, notes: [...notes, ...ev.notes] };
}

/* ---------- Résultats réels ---------- */
async function results(items) {
  const ids = [...new Set(items.map(i => i.fixture).filter(Number.isInteger))], by = new Map();
  for (let k = 0; k < ids.length; k += 20) for (const f of await api("fixtures?ids=" + ids.slice(k, k + 20).join("-"), 60)) by.set(f.fixture.id, f);
  return items.map(it => {
    const f = by.get(it.fixture); if (!f || !it.spec) return { status: "unknown" };
    const s = f.fixture.status.short;
    if (["CANC", "ABD", "AWD", "WO"].includes(s)) return { status: "void" };
    if (!FIN.includes(s)) return { status: "pending" };
    const ft = f.score.fulltime || {}, ht = f.score.halftime || {};
    const gh = ft.home ?? f.goals.home, ga = ft.away ?? f.goals.away;
    if (it.spec.m === "HT" && ht.home == null) return { status: "unknown" };
    const a = ht.home ?? 0, b = ht.away ?? 0;
    return { status: pred(it.spec)(a, b, gh - a, ga - b) ? "won" : "lost", score: `${gh}-${ga}` };
  });
}

/* ---------- Lecture d'un coupon par IA (capture d'écran) ---------- */
const norm = s => String(s || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9 ]/g, " ").replace(/\b(fc|cf|ac|as|sc|afc|club|de|the|sv|fk)\b/g, " ").replace(/\s+/g, " ").trim();
const toks = s => norm(s).split(" ").filter(Boolean);
const sim = (a, b) => { const x = toks(a), y = toks(b); if (!x.length || !y.length) return 0; const [s, l] = x.length <= y.length ? [x, y] : [y, x];
  return s.filter(t => l.some(u => u === t || (t.length >= 3 && u.startsWith(t)) || (u.length >= 3 && t.startsWith(u)))).length / s.length; };
async function findMatch(home, away) {
  let best = null;
  for (const d of [0, 1, 2, 3, -1]) {
    for (const m of await dayFixtures(d)) for (const sw of [false, true]) {
      const a = sim(home, sw ? m.a.n : m.h.n), b = sim(away, sw ? m.h.n : m.a.n);
      if (a >= .6 && b >= .6 && (!best || a + b > best.s)) best = { m, swapped: sw, s: a + b };
    }
    if (best && best.s >= 1.8) break;
  }
  return best;
}
const PROMPT = `Tu lis une capture d’écran de coupon de paris sportifs. Réponds UNIQUEMENT par un objet JSON : {"selections":[{"home":"équipe 1","away":"équipe 2","market":"1X2|DC|OU|BTTS|HT|OTHER","value":"...","line":nombre ou null,"odd":nombre ou null,"text":"pari tel qu’écrit"}],"total_odd":nombre ou null}. Règles : 1X2 → value 1 (victoire équipe 1), N ou 2 ; DC → 1N, 12 ou N2 ; OU → value O (plus) ou U (moins) et line ; BTTS → Y (les deux marquent) ou N ; HT → résultat à la mi-temps 1, N ou 2 ; tout autre pari (corners, buteur, handicap, score exact, etc.) → market OTHER. Recopie uniquement ce qui est visible. Si une cote ou un nom est illisible, mets null. N’invente rien et ne devine pas.`;
async function readCoupon(b64, mime) {
  const AK = process.env.ANTHROPIC_API_KEY;
  if (!AK) throw httpErr(501, "Lecture automatique indisponible : ajoutez ANTHROPIC_API_KEY (voir README) ou saisissez le coupon manuellement.");
  if (!/^image\/(jpeg|png|webp)$/.test(mime) || typeof b64 !== "string" || !b64) throw httpErr(400, "Image invalide.");
  let r;
  try {
    r = await fetch((process.env.ANTHROPIC_BASE || "https://api.anthropic.com") + "/v1/messages", { method: "POST", signal: AbortSignal.timeout(60000),
      headers: { "x-api-key": AK, "anthropic-version": "2023-06-01", "content-type": "application/json" },
      body: JSON.stringify({ model: process.env.ANTHROPIC_MODEL || "claude-sonnet-5-5", max_tokens: 2000,
        messages: [{ role: "user", content: [{ type: "image", source: { type: "base64", media_type: mime, data: b64 } }, { type: "text", text: PROMPT }] }] }) });
  } catch { throw httpErr(502, "Lecture IA indisponible pour le moment."); }
  if (!r.ok) throw httpErr(502, "Lecture IA indisponible (erreur " + r.status + ").");
  const j = await r.json(); let data;
  try { const t = (j.content || []).filter(c => c.type === "text").map(c => c.text).join(""); data = JSON.parse(t.slice(t.indexOf("{"), t.lastIndexOf("}") + 1)); }
  catch { throw httpErr(422, "Impossible de lire ce coupon : essayez une capture plus nette ou saisissez-le manuellement."); }
  const rows = [];
  for (const x of (Array.isArray(data.selections) ? data.selections : []).slice(0, 15)) {
    const home = String(x.home || "").slice(0, 60), away = String(x.away || "").slice(0, 60);
    let spec = x.market === "OTHER" ? null : cleanSpec({ m: x.market, v: x.value, line: x.line });
    const fm = home && away ? await findMatch(home, away) : null;
    if (spec && fm && fm.swapped) spec = swapSpec(spec);
    rows.push({ home, away, text: String(x.text || "").slice(0, 80), spec, odd: okOdd(x.odd), match: fm ? fm.m : null });
  }
  if (!rows.length) throw httpErr(422, "Aucune sélection lisible sur cette image.");
  return { rows, totalOdd: okOdd(data.total_odd) };
}

/* ---------- Tâches longues (suivi de progression) et limites ---------- */
const jobs = new Map(), hits = new Map();
function startJob(fn) {
  const id = Math.random().toString(36).slice(2) + Date.now().toString(36), j = { done: false, msg: "Démarrage…", pct: 0 };
  jobs.set(id, j);
  fn((i, t, m) => { j.msg = m; j.pct = Math.round(100 * i / t); }).then(r => { j.result = r; j.done = true; }, e => { j.error = e.code ? e.message : "Erreur interne du serveur."; j.done = true; });
  setTimeout(() => jobs.delete(id), 30 * 60e3); return id;
}
const tooMany = (k, max, win) => { const now = Date.now(), a = (hits.get(k) || []).filter(t => now - t < win); a.push(now); hits.set(k, a); return a.length > max; };
const readBody = (req, max = 6e6) => new Promise((ok, ko) => { let b = ""; req.on("data", c => { b += c; if (b.length > max) { ko(httpErr(413, "Fichier trop volumineux.")); req.destroy(); } });
  req.on("end", () => { try { ok(JSON.parse(b || "{}")); } catch { ko(httpErr(400, "Requête invalide.")); } }); });
const cleanSels = a => { if (!Array.isArray(a) || !a.length || a.length > 20) throw httpErr(400, "Entre 1 et 20 sélections.");
  return a.map(s => { const spec = cleanSpec(s.spec), fixture = Number(s.fixture); if (!spec || !Number.isInteger(fixture) || fixture < 1) throw httpErr(400, "Sélection invalide.");
    return { fixture, spec, odd: s.odd, bk: typeof s.bk === "string" ? s.bk.slice(0, 40) : null }; }); };

/* ---------- Serveur HTTP ---------- */
const MIME = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".png": "image/png", ".svg": "image/svg+xml", ".json": "application/json" };
const send = (res, code, obj) => { res.writeHead(code, { "Content-Type": "application/json; charset=utf-8" }); res.end(JSON.stringify(obj)); };
const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, "http://x");
  if (u.pathname.startsWith("/api/")) {
    try {
      if (u.pathname === "/api/leagues") return send(res, 200, { leagues: LEAGUES, configured: !!KEY });
      if (u.pathname === "/api/matches") {
        const d = u.searchParams.get("date") || "";
        if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) throw httpErr(400, "Date invalide.");
        return send(res, 200, await matches(d));
      }
      if (u.pathname === "/api/analysis") {
        const id = u.searchParams.get("fixture") || "";
        if (!/^\d{1,10}$/.test(id)) throw httpErr(400, "Match invalide.");
        return send(res, 200, await analyse(+id));
      }
      const ip = String(req.headers["x-forwarded-for"] || req.socket.remoteAddress || "").split(",")[0].trim();
      if (u.pathname === "/api/upcoming") return send(res, 200, await upcoming(3));
      if (u.pathname === "/api/job") { const j = jobs.get(u.searchParams.get("id")); if (!j) throw httpErr(404, "Tâche introuvable."); return send(res, 200, j); }
      if (req.method === "POST") {
        const b = await readBody(req);
        if (u.pathname === "/api/combos") {
          if (tooMany("c" + ip, 20, 36e5)) throw httpErr(429, "Trop de demandes. Réessayez plus tard.");
          const n = Number(b.n), type = String(b.type), exclude = (Array.isArray(b.exclude) ? b.exclude : []).slice(0, 60), avoid = (Array.isArray(b.avoid) ? b.avoid : []).slice(0, 60);
          return send(res, 200, { job: startJob(p => generate({ n, type, exclude, avoid }, p)) });
        }
        if (u.pathname === "/api/evaluate") { const sels = cleanSels(b.sels); return send(res, 200, { job: startJob(p => evaluate(sels, p)) }); }
        if (u.pathname === "/api/coupon/read") {
          if (tooMany("r" + ip, 20, 36e5)) throw httpErr(429, "Trop de lectures de coupons. Réessayez plus tard.");
          return send(res, 200, await readCoupon(b.image, b.mime));
        }
        if (u.pathname === "/api/results") {
          const items = (Array.isArray(b.items) ? b.items : []).slice(0, 200).map(i => ({ fixture: Number(i.fixture), spec: cleanSpec(i.spec) }));
          return send(res, 200, { results: await results(items) });
        }
      }
      throw httpErr(404, "Route inconnue.");
    } catch (e) { return send(res, e.code || 500, { error: e.code ? e.message : "Erreur interne du serveur." }); }
  }
  // Dossier "public" si présent ; sinon, index.html placé à côté de server.js (envoi simplifié depuis un téléphone).
  const hasPub = fs.existsSync(path.join(__dirname, "public", "index.html"));
  const pub = hasPub ? path.join(__dirname, "public") : __dirname;
  if (!hasPub && u.pathname !== "/" && u.pathname !== "/index.html") { res.writeHead(404); return res.end("Not found"); }
  const f = path.join(pub, u.pathname === "/" ? "index.html" : decodeURIComponent(u.pathname));
  if (!f.startsWith(pub + path.sep) || !fs.existsSync(f) || !fs.statSync(f).isFile()) { res.writeHead(404); return res.end("Not found"); }
  res.writeHead(200, { "Content-Type": MIME[path.extname(f)] || "application/octet-stream" });
  fs.createReadStream(f).pipe(res);
});
if (require.main === module) server.listen(PORT, () => console.log(`SPORT ANALYTICS PRO : http://localhost:${PORT}` + (KEY ? "" : "  (clé API absente : voir README)")));
module.exports = { pred, joint, makeModel, cleanSpec, skey, evaluate, swapSpec };
