/* Mémorise le Coran : moteur pédagogique (sans dépendance, hors ligne).
 *
 * Principe : chaque tentative est un événement daté, rangé dans un journal versionné (hk.att).
 * L'état pédagogique (niveau, échéance, difficultés ouvertes, liaisons) n'est jamais stocké
 * comme vérité : il est recalculé en rejouant le journal dans un ordre déterministe.
 * Conséquences : une synchronisation répétée ne double rien, deux appareils convergent vers
 * le même état, et un échec ne peut pas être « écrasé » par un appareil plus récent.
 *
 * Toutes les fonctions qui dépendent de l'heure reçoivent l'instant en paramètre (horloge injectée).
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.HKE = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const SCHEMA = 1;                       // version du format des tentatives
  const INTERVALS = [1, 3, 7, 15, 30, 60]; // grille de référence, en jours après la dernière validation
  const EVAL_MODES = new Set(['solo', 'link', 'mutash', 'diag']); // modes d'évaluation autonome
  const VERDICTS = new Set(['ok', 'hes', 'help', 'ko', 'abort']);
  const ERR_TYPES = ['word', 'verse', 'transition', 'confusion', 'tajwid', 'other'];
  const MAX_EVENTS = 6000;

  /* ---------- Dates locales (calendrier, jamais d'addition de 86 400 000 ms) ---------- */
  const pad = n => String(n).padStart(2, '0');
  function localDay(t) { const d = new Date(t); return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
  function parseDay(s) { const [y, m, d] = s.split('-').map(Number); return Date.UTC(y, m - 1, d); }
  function addDays(day, n) { const u = new Date(parseDay(day) + n * 864e5); return u.getUTCFullYear() + '-' + pad(u.getUTCMonth() + 1) + '-' + pad(u.getUTCDate()); }
  function diffDays(a, b) { return Math.round((parseDay(b) - parseDay(a)) / 864e5); } // b − a
  // minuit local d'un jour calendaire (pour l'ancienne structure p.due en millisecondes)
  function dayStartMs(day) { const [y, m, d] = day.split('-').map(Number); return new Date(y, m - 1, d, 0, 0, 0, 0).getTime(); }
  // ancienne échéance (minuit + n × 24 h) → jour calendaire voulu, même si un changement d'heure l'a décalée d'une heure
  function legacyDueDay(ms) { return localDay(ms + 12 * 3600e3); }

  /* ---------- Plages, unités, liaisons ---------- */
  const wk = pt => pt.v * 1000 + pt.p;
  const unitKey = r => 'P:' + r.s + ':' + r.a.v + '.' + r.a.p + '-' + r.b.v + '.' + r.b.p;
  const linkKey = (s, v) => 'L:' + s + ':' + v + '>' + (v + 1); // transition ordonnée v → v+1
  function parseKey(k) {
    let m = /^P:(\d+):(\d+)\.(\d+)-(\d+)\.(\d+)$/.exec(k);
    if (m) return { kind: 'P', s: +m[1], a: { v: +m[2], p: +m[3] }, b: { v: +m[4], p: +m[5] } };
    m = /^L:(\d+):(\d+)>(\d+)$/.exec(k);
    if (m) return { kind: 'L', s: +m[1], from: +m[2], to: +m[3] };
    return null;
  }
  const covers = (R, r) => R.s === r.s && wk(R.a) <= wk(r.a) && wk(R.b) >= wk(r.b);
  const overlaps = (R, r) => R.s === r.s && wk(R.a) <= wk(r.b) && wk(r.a) <= wk(R.b);
  // une plage récitée d'un seul tenant couvre-t-elle la liaison v → v+1 ? (les deux côtés récités ensemble)
  const spansLink = (r, v) => r.a.v <= v && r.b.v >= v + 1;

  /* ---------- Tentatives ---------- */
  function rid(rand) { return Math.floor((rand || Math.random)() * 0x7fffffff).toString(36).padStart(6, '0'); }
  /** Crée une tentative. f : {s,a,b,mode,verdict,aided,err,link,dur,n,mut}. now : instant réel (ms). */
  function makeAttempt(f, now, rand) {
    if (!VERDICTS.has(f.verdict)) throw new Error('verdict inconnu : ' + f.verdict);
    const d = new Date(now);
    const e = {
      id: now.toString(36) + '-' + rid(rand), v: SCHEMA, s: f.s, a: f.a, b: f.b,
      t: now, day: localDay(now), tz: -d.getTimezoneOffset(),
      mode: f.mode || 'solo', verdict: f.verdict, aided: !!f.aided,
      err: f.err || null, link: f.link || null
    };
    // une tentative aidée n'est jamais une réussite autonome, même si l'élève choisit « Juste »
    if (e.aided && e.verdict === 'ok') e.verdict = 'help';
    if (f.dur != null) e.dur = Math.max(0, Math.round(f.dur));
    if (f.n != null) e.n = f.n;
    if (f.mut) e.mut = f.mut;
    return e;
  }
  const isEval = e => EVAL_MODES.has(e.mode);
  const isAutoOk = e => isEval(e) && !e.aided && e.verdict === 'ok';
  const cmpEv = (x, y) => (x.t - y.t) || (x.id < y.id ? -1 : x.id > y.id ? 1 : 0);

  /** Fusion de deux journaux : union par identifiant, ordre déterministe, plafond (l'entraînement guidé part en premier). */
  function mergeAttempts(a, b) {
    const m = new Map();
    for (const e of (a || [])) if (e && e.id) m.set(e.id, e);
    // même identifiant : on garde la version annotée (type et endroit de l’erreur précisés après coup)
    for (const e of (b || [])) if (e && e.id && (!m.has(e.id) || (!m.get(e.id).err && e.err))) m.set(e.id, e);
    let out = [...m.values()].sort(cmpEv);
    if (out.length > MAX_EVENTS) {
      let extra = out.length - MAX_EVENTS;
      out = out.filter(e => { if (extra > 0 && !isEval(e)) { extra--; return false; } return true; });
      if (out.length > MAX_EVENTS) out = out.slice(out.length - MAX_EVENTS);
    }
    return out;
  }
  /** Fusion générique de listes d'objets {id} (morceaux, passages similaires) : rien ne se perd. */
  function mergeById(loc, rem, locNewer) {
    const m = new Map();
    const first = locNewer ? rem : loc, second = locNewer ? loc : rem; // la version la plus récente gagne en cas de conflit
    for (const x of (first || [])) if (x && x.id != null) m.set(String(x.id), x);
    for (const x of (second || [])) if (x && x.id != null) m.set(String(x.id), x);
    return [...m.values()];
  }

  /* ---------- Stratégies d'intervalle ---------- */
  const ADAPT_DEFAULTS = {
    streakBonus: 0.2,     // +20 % si les deux dernières évaluations différées sont des réussites autonomes
    helpPenalty: 0.25,    // −25 % par tentative aidée parmi les 3 dernières évaluations
    failPenalty: 0.4,     // −40 % si un échec a eu lieu dans la fenêtre récente
    failWindowDays: 30,
    lateCreditCap: 2,     // une réussite tardive peut allonger la base jusqu'à 2 × l'intervalle de la grille
    minFactor: 0.5, maxFactor: 1.5, maxInterval: 120
  };
  /** Intervalle (jours) pour atteindre le niveau L. Une seule stratégie s'applique à la fois : jamais deux calendriers. */
  function intervalFor(L, u, day, opts) {
    const base = INTERVALS[Math.min(L, INTERVALS.length) - 1];
    if (!opts || opts.strategy !== 'adapt') return base;
    const P = Object.assign({}, ADAPT_DEFAULTS, opts.params || {});
    const h = u.evals || [];
    let b = base;
    // crédit de retard : réussir après un délai plus long que prévu montre une mémoire plus solide
    if (u.prevOk) { const el = diffDays(u.prevOk, day); if (el > base) b = Math.min(el, base * P.lateCreditCap); }
    let f = 1;
    const last2 = h.slice(-2);
    if (last2.length === 2 && last2.every(x => x === 'ok')) f += P.streakBonus;
    f -= P.helpPenalty * h.slice(-3).filter(x => x === 'help').length;
    if (u.lastFail && diffDays(u.lastFail, day) <= P.failWindowDays) f -= P.failPenalty;
    f = Math.min(P.maxFactor, Math.max(P.minFactor, f));
    return Math.max(1, Math.min(P.maxInterval, Math.round(b * f)));
  }

  /* ---------- Rejeu du journal ---------- */
  function newUnit(key) {
    const pk = parseKey(key) || {};
    return Object.assign({ key, level: 0, due: null, confirmed: false, firstOk: null, lastOk: null, prevOk: null,
      progDay: null, lastFail: null, lastSeen: null, lastEval: null, practice: 0, attempts: 0, lapses: 0, hes: 0, tracked: false, evals: [] }, pk);
  }
  /**
   * Rejoue le journal. opts : {base, strategy:'ref'|'adapt', params}.
   * Retourne {units:{clé→état}, diffs:[difficultés]}.
   */
  function fold(events, opts) {
    opts = opts || {};
    const units = {}, diffs = [];
    const U = k => units[k] || (units[k] = newUnit(k));
    // anciennes échéances (migration) : niveau et date gardés, aucune réussite autonome inventée
    for (const k in (opts.base || {})) {
      const b = opts.base[k], u = U(k);
      u.level = b.level || 0; u.due = b.due || null; u.fromBase = true;
    }
    const evs = mergeAttempts(events, []); // dédoublonne et trie
    const progress = (u, day) => {
      if (u.progDay === day) return false;             // au plus une progression par jour d'étude
      if (u.level === 0) { u.level = 1; u.due = addDays(day, intervalFor(1, u, day, opts)); u.firstOk = u.firstOk || day; }
      else if (!u.due || day >= u.due) {
        if (u.due && day >= u.due && u.lastOk && u.lastOk < day) u.confirmed = true; // réussite autonome à une échéance ultérieure
        else if (u.due && day >= u.due && u.fromBase) u.confirmed = true;              // ancienne échéance honorée sans aide
        const L = Math.min(u.level + 1, INTERVALS.length);
        u.due = addDays(day, intervalFor(L, u, day, opts)); u.level = L;
      } else return false;                              // révision anticipée : elle ne repousse pas l'échéance
      u.progDay = day; return true;
    };
    for (const e of evs) {
      if (!e || e.verdict === 'abort') continue;        // un abandon n'est ni une réussite ni un échec
      const r = { s: e.s, a: e.a, b: e.b };
      const key = e.mode === 'link' && e.link ? e.link : unitKey(r);
      const u = U(key); u.lastSeen = e.day; u.attempts++;
      if (e.mode === 'link') u.tracked = true;
      if (!isEval(e)) { u.practice++; continue; }       // écoute, répétition, test guidé : de l'entraînement
      const verdict = e.aided && e.verdict === 'ok' ? 'help' : e.verdict;
      u.lastEval = e.day;
      u.evals.push(verdict); if (u.evals.length > 12) u.evals.shift();
      if (verdict === 'ok') {
        // fermeture des difficultés réellement couvertes par cette récitation autonome
        const closed = [];
        for (const d of diffs) {
          if (d.closed) continue;
          const ok = d.link ? (e.link === d.link || (e.mode !== 'link' && spansLink(r, parseKey(d.link).from) && e.s === d.s))
                            : covers(r, d);
          if (ok) { d.closed = e.day; d.closedBy = e.id; closed.push(d); }
        }
        for (const d of closed) {                        // corrigé : contrôle autonome le lendemain, sans saut de niveau
          const du = U(d.unit); du.due = addDays(e.day, 1); du.progDay = e.day; du.prevOk = du.lastOk; du.lastOk = e.day;
        }
        if (!closed.some(d => d.unit === key)) { const before = u.lastOk; if (progress(u, e.day)) { u.prevOk = before; } u.lastOk = e.day; }
        // liaisons récitées ensemble dans la même plage : preuve pour chaque transition intérieure
        if (e.mode !== 'link') for (let v = r.a.v; v < r.b.v; v++) {
          const lu = U(linkKey(e.s, v)); lu.lastSeen = e.day;
          if (lu.tracked) { const before = lu.lastOk; if (progress(lu, e.day)) lu.prevOk = before; lu.lastOk = e.day; }
          else { lu.lastOk = e.day; }
        }
      } else if (verdict === 'hes') {                   // hésitation autocorrigée : niveau gardé, contrôle rapproché
        u.hes++; const nx = addDays(e.day, 1); if (!u.due || u.due > nx || u.due <= e.day) u.due = nx;
      } else {                                          // échec ou aide en évaluation : difficulté ouverte tout de suite
        const err = e.err || {};
        let d;
        if (err.type === 'transition' && (e.link || (err.at && err.at.v > r.a.v))) {
          const lk = e.link || linkKey(e.s, err.at.v - 1);
          d = { id: e.id, s: e.s, link: lk, unit: lk, type: 'transition' };
          U(lk).tracked = true;
        } else if (e.mode === 'link' && e.link) {
          d = { id: e.id, s: e.s, link: e.link, unit: e.link, type: err.type || 'transition' };
        } else if (err.at) {                            // endroit précisé : difficulté locale
          const at = err.at;
          d = err.type === 'verse' ? { id: e.id, s: e.s, a: { v: at.v, p: 1 }, b: { v: at.v, p: 999 }, unit: key, type: 'verse' }
                                   : { id: e.id, s: e.s, a: at, b: at, unit: key, type: err.type || 'word' };
          if (d.type === 'verse') { d.a = { v: at.v, p: r.a.v === at.v ? r.a.p : 1 }; d.b = { v: at.v, p: r.b.v === at.v ? r.b.p : 999 }; }
        } else {                                        // endroit non précisé : l'erreur reste au niveau du bloc
          d = { id: e.id, s: e.s, a: r.a, b: r.b, unit: key, type: err.type || null, block: true };
        }
        d.since = e.day; d.aided = verdict === 'help'; d.mode = e.mode;
        diffs.push(d);
        const du = U(d.unit);
        du.lapses++; du.lastFail = e.day; du.due = e.day; du.level = Math.min(du.level, 1); du.progDay = null;
        if (d.unit !== key) { u.lastFail = e.day; }
      }
    }
    return { units, diffs };
  }

  /* ---------- Requêtes ---------- */
  const openDiffs = st => st.diffs.filter(d => !d.closed);
  /** Unités dues (jour local ≤ aujourd'hui). Les liaisons n'apparaissent que si elles sont suivies. */
  function dueUnits(st, today) {
    const open = new Set(openDiffs(st).map(d => d.unit));
    return Object.values(st.units).filter(u => u.due && u.due <= today && u.level >= 1 && (u.kind !== 'L' || u.tracked) && !open.has(u.key))
      .sort((x, y) => (x.due < y.due ? -1 : x.due > y.due ? 1 : 0) || (x.key < y.key ? -1 : 1));
  }
  /** Compteur unique « à revoir » : échéances dues + difficultés ouvertes, toutes sourates. */
  function reviewCount(st, today) { return dueUnits(st, today).length + openDiffs(st).length; }

  /**
   * Couverture d'une sourate en quatre états distincts (mots).
   * words : [{v,p}] ; declared : Set des versets déclarés par cœur.
   */
  function coverageLevels(st, s, words, declared) {
    const units = Object.values(st.units).filter(u => u.kind === 'P' && u.s === s);
    const conf = units.filter(u => u.confirmed), okd = units.filter(u => u.lastOk);
    const open = openDiffs(st).filter(d => d.s === s && !d.link);
    const out = { total: words.length, declared: 0, succeeded: 0, confirmed: 0, rework: 0 };
    for (const w of words) {
      const r = { s, a: w, b: w };
      if (open.some(d => covers(d, r))) out.rework++;
      else if (conf.some(u => covers(u, r))) out.confirmed++;
      else if (okd.some(u => covers(u, r))) out.succeeded++;
      else if (declared && declared.has(w.v)) out.declared++;
    }
    return out;
  }

  /* ---------- Enchaînement : blocs contigus ---------- */
  /**
   * parts triés ou non [{a,b}] ; nextWord(pt) → mot suivant ou null.
   * mode 'gaps' : un seul bloc avec les intervalles (comportement d'origine, à demander explicitement).
   * mode 'only' : blocs séparés, aucune continuité fabriquée entre passages éloignés.
   */
  function chainPlan(parts, nextWord, mode) {
    const ps = parts.slice().sort((x, y) => wk(x.a) - wk(y.a));
    const blocks = [];
    for (const p of ps) {
      const cur = blocks[blocks.length - 1];
      if (cur) {
        const nx = nextWord(cur[cur.length - 1].b);
        const end = cur.reduce((m, q) => (wk(q.b) > wk(m) ? q.b : m), cur[0].b);
        if (wk(p.a) <= wk(end) || (nx && wk(nx) === wk(p.a)) || (nextWord(end) && wk(nextWord(end)) === wk(p.a))) { cur.push(p); continue; }
      }
      blocks.push([p]);
    }
    const hasGaps = blocks.length > 1;
    const steps = [];
    const cumul = list => { const a = list[0].a; let b = list[0].b; list.forEach(q => { if (wk(q.b) > wk(b)) b = q.b; steps.push({ a, b }); }); };
    if (mode === 'gaps' || !hasGaps) cumul(ps);
    else blocks.forEach(cumul);
    return { hasGaps, blocks: blocks.map(bl => ({ a: bl[0].a, b: bl.reduce((m, q) => (wk(q.b) > wk(m) ? q.b : m), bl[0].b) })), steps };
  }

  /* ---------- Passages similaires : différences mot à mot ---------- */
  // normalisation pour la comparaison seulement : le texte affiché garde tous ses signes
  function normAr(t) {
    return String(t).replace(/[\u0610-\u061A\u064B-\u065F\u0670\u06D6-\u06ED\u0640]/g, '')
      .replace(/[ٱأإآ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه').trim();
  }
  /** Retourne les indices des mots qui diffèrent dans A et dans B (alignement par plus longue sous-suite commune). */
  function diffWords(A, B) {
    const a = A.map(normAr), b = B.map(normAr), n = a.length, m = b.length;
    const L = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = a[i] === b[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
    const sa = new Set(), sb = new Set(); let i = 0, j = 0;
    while (i < n && j < m) { if (a[i] === b[j]) { i++; j++; } else if (L[i + 1][j] >= L[i][j + 1]) sa.add(i++); else sb.add(j++); }
    while (i < n) sa.add(i++); while (j < m) sb.add(j++);
    let common = 0; while (common < n && common < m && a[common] === b[common]) common++;
    return { a: sa, b: sb, commonStart: common };
  }

  /* ---------- Estimations de durée ---------- */
  const DEFAULT_RATES = { reviewBase: 20, reviewPerWord: 2.5, learnPerWord: 50, linkSec: 60 }; // secondes
  const median = a => { if (!a.length) return null; const s = a.slice().sort((x, y) => x - y), h = s.length >> 1; return s.length % 2 ? s[h] : (s[h - 1] + s[h]) / 2; };
  /** Rythmes observés de cet élève (évaluations avec durée et nombre de mots), sinon valeurs modestes par défaut. */
  function estimateRates(events, learnSecPerWord) {
    const r = Object.assign({}, DEFAULT_RATES, { observed: false, samples: 0 });
    const xs = (events || []).filter(e => isEval(e) && e.mode !== 'link' && e.dur > 0 && e.n > 0 && e.dur < 30 * 60e3).map(e => e.dur / 1000 / e.n);
    if (xs.length >= 5) { r.reviewPerWord = Math.max(1, Math.min(20, median(xs))); r.reviewBase = 5; r.observed = true; r.samples = xs.length; }
    const ls = (events || []).filter(e => e.mode === 'link' && e.dur > 0).map(e => e.dur / 1000);
    if (ls.length >= 3) r.linkSec = Math.max(20, Math.min(300, median(ls)));
    if (learnSecPerWord && learnSecPerWord.samples >= 3) { r.learnPerWord = Math.max(10, Math.min(300, learnSecPerWord.value)); r.learnObserved = true; }
    return r;
  }

  /* ---------- Séance du jour ---------- */
  const SHARES = { recent: 0.30, old: 0.35, link: 0.15, new: 0.20 }; // 20 min → 6 / 7 / 3 / 4
  /**
   * Programme d'une séance. in : {st, today, budgetMin, spentMin, done:[ids], size(range)→mots, rates,
   *   declared:[{s,a,b,label,lastSeen}], lesson:{s,a,b,label}|null, lastActive, shares, minNewMin, label(range)}
   */
  function planSession(inp) {
    const sh = Object.assign({}, SHARES, inp.shares || {});
    const R = inp.rates || DEFAULT_RATES, size = inp.size || (r => (r.b.v - r.a.v + 1) * 10), today = inp.today;
    const done = new Set(inp.done || []);
    const budget = Math.max(0, (inp.budgetMin || 0) - (inp.spentMin || 0));
    const minNew = inp.minNewMin == null ? 3 : inp.minNewMin;
    const label = inp.label || (r => (r.link ? 'Liaison ' + r.link : 'Passage ' + r.s + ':' + r.a.v + '–' + r.b.v));
    const fd = inp.fmtDay || (d => d);
    const revMin = r => (R.reviewBase + R.reviewPerWord * size(r)) / 60;
    const st = inp.st, open = openDiffs(st), due = dueUnits(st, today);
    const away = inp.lastActive ? diffDays(inp.lastActive, today) : 0;
    const item = (cat, id, o) => Object.assign({ cat, id }, o);
    const recent = [], old = [], link = [];
    for (const d of open) {
      if (d.link) { const lk = parseKey(d.link); link.push(item('link', 'd:' + d.id, { s: d.s, link: d.link, from: lk.from, to: lk.to, est: R.linkSec / 60, reason: 'Liaison à retravailler depuis le ' + fd(d.since), action: 'link' })); }
      else recent.push(item('recent', 'd:' + d.id, { s: d.s, a: d.a, b: d.b, unit: d.unit, est: revMin(d), reason: 'Difficulté ouverte depuis le ' + fd(d.since) + (d.block ? ' (endroit non précisé)' : ''), action: 'solo', fix: true }));
    }
    for (const u of due) {
      if (u.kind === 'L') { link.push(item('link', 'u:' + u.key, { s: u.s, link: u.key, from: u.from, to: u.to, est: R.linkSec / 60, reason: 'Liaison à revoir (échéance du ' + fd(u.due) + ')', action: 'link' })); continue; }
      const it = item(u.level <= 3 ? 'recent' : 'old', 'u:' + u.key, { s: u.s, a: u.a, b: u.b, unit: u.key, est: revMin(u), due: u.due,
        reason: (u.level <= 3 ? 'Révision récente' : 'Révision ancienne') + ' prévue le ' + fd(u.due) + (u.due < today ? ' (en retard de ' + diffDays(u.due, today) + ' j)' : ''), action: 'solo' });
      (u.level <= 3 ? recent : old).push(it);
    }
    // acquis déclarés jamais vérifiés ou peu revisités : diagnostic progressif, le plus ancien d'abord (aucun passage écarté indéfiniment)
    const decl = (inp.declared || []).slice().sort((x, y) => ((x.lastSeen || '') < (y.lastSeen || '') ? -1 : 1));
    for (const x of decl) old.push(item('old', 'x:' + x.s + ':' + x.a.v + '-' + x.b.v, { s: x.s, a: x.a, b: x.b, est: revMin(x), reason: x.lastSeen ? 'Acquis ancien, pas revu depuis le ' + fd(x.lastSeen) : 'Acquis déclaré, jamais vérifié sans aide (diagnostic)', action: 'diag' }));
    // sans double comptage : une liaison dont les deux versets sont déjà dans un passage prévu y est rattachée
    const notDone = l => l.filter(x => !done.has(x.id));
    const R1 = notDone(recent), O1 = notDone(old), K1 = notDone(link);
    const sum = l => l.reduce((t, x) => t + x.est, 0);
    const take = (list, cap) => { const out = []; let t = 0; for (const x of list) { if (t + x.est > cap + 1e-9 && out.length) break; if (t + x.est > cap + 1e-9 && cap < x.est * 0.5) break; out.push(x); t += x.est; } return { out, t }; };
    const oldRes = Math.min(sum(O1), budget * sh.old), linkRes = Math.min(sum(K1), budget * sh.link);
    const r = take(R1, Math.max(0, budget - oldRes - linkRes));
    let left = budget - r.t;
    const k = take(K1, Math.min(left, Math.max(linkRes, 0)));
    left -= k.t;
    const o = take(O1, Math.min(left, Math.max(oldRes, 0)));
    left -= o.t;
    const plan = [...r.out, ...o.out, ...k.out];
    for (const it of k.out) { const host = plan.find(p => p.a && p.s === it.s && p.a.v <= it.from && p.b.v >= it.to); if (host) it.with = host.id; }
    let lesson = null, lessonNote = '';
    if (inp.lesson && !done.has('n:lesson')) {
      const L = inp.lesson, words = size(L);
      const fit = Math.floor(left * 60 / R.learnPerWord);
      if (left >= minNew && fit >= 1) {
        const n = Math.min(words, fit);
        lesson = item('new', 'n:lesson', { s: L.s, a: L.a, b: L.b, words: n, wordsTotal: words, est: n * R.learnPerWord / 60, reason: n < words ? 'Nouvelle leçon adaptée au temps restant (' + n + ' mots sur ' + words + ')' : 'Nouvelle leçon', action: 'lesson',
          steps: ['sens (si disponible)', 'écoute', 'lecture', 'masquage progressif', 'restitution autonome', 'liaison avec le passage précédent', 'contrôle différé demain'] });
        plan.push(lesson); left -= lesson.est;
      } else lessonNote = 'Les révisions occupent le temps prévu : séance de consolidation. La nouvelle leçon est reportée à la prochaine séance.';
    }
    // temps restant : on prolonge d'abord les révisions anciennes, puis récentes
    for (const list of [O1, R1]) for (const x of list) { if (plan.includes(x)) continue; if (x.est <= left) { plan.push(x); left -= x.est; } }
    const deferred = [...R1, ...O1, ...K1].filter(x => !plan.includes(x));
    const notes = [];
    if (lessonNote) notes.push(lessonNote);
    if (deferred.length) notes.push(deferred.length + ' révision' + (deferred.length > 1 ? 's' : '') + ' reportée' + (deferred.length > 1 ? 's' : '') + ' aux prochaines séances, les plus en retard d’abord.');
    if (away >= 14) notes.push('Reprise après ' + away + ' jours : commence par un court diagnostic. Le retard est réparti sur plusieurs séances, sans double programme.');
    if (!R.observed) notes.push('Durées estimées avec des valeurs modestes : elles s’ajusteront à ton rythme réel.');
    const order = { recent: 0, old: 1, link: 2, new: 3 };
    plan.sort((x, y) => order[x.cat] - order[y.cat]);
    plan.forEach(x => { if (!x.label) x.label = label(x); x.estMin = Math.max(1, Math.round(x.est)); });
    return { budgetMin: inp.budgetMin, remainingMin: Math.max(0, Math.round(budget)), items: plan, deferred: deferred.length, notes,
      totalMin: Math.round(plan.reduce((t, x) => t + x.est, 0)), away, lessonDeferred: !!lessonNote };
  }

  /* ---------- Mesures (locales, aucune télémétrie) ---------- */
  /**
   * Fenêtre : windowDays derniers jours. Rétention à 7 / 30 j : parmi les premières évaluations autonomes du jour
   * d'une unité, faites au moins 7 (ou 30) jours après sa réussite autonome précédente, part de réussites sans aide.
   * Une absence de test n'est comptée ni comme réussite ni comme échec. n < 5 → « données insuffisantes ».
   */
  function metrics(events, today, opts) {
    const W = (opts && opts.windowDays) || 90, from = addDays(today, -W + 1);
    const evs = mergeAttempts(events, []).filter(e => e.verdict !== 'abort');
    const lastOk = {}, seenDay = {}, r7 = [0, 0], r30 = [0, 0];
    let ev = 0, aided = 0, linkN = 0, linkOk = 0, revSec = 0; const errs = {}, fails = {};
    const from7 = addDays(today, -6);
    for (const e of evs) {
      if (!isEval(e)) continue;
      const key = e.mode === 'link' && e.link ? e.link : unitKey(e);
      const inWin = e.day >= from && e.day <= today;
      const first = seenDay[key] !== e.day; seenDay[key] = e.day;
      const v = e.aided && e.verdict === 'ok' ? 'help' : e.verdict;
      if (inWin) {
        ev++; if (v === 'help') aided++;
        if (e.mode === 'link') { linkN++; if (v === 'ok') linkOk++; }
        if (v === 'ko' || v === 'help') { const t = (e.err && e.err.type) || 'non précisé'; errs[t] = (errs[t] || 0) + 1; fails[key] = (fails[key] || 0) + 1; }
        if (first && lastOk[key]) { const g = diffDays(lastOk[key], e.day); if (g >= 7) { r7[1]++; if (v === 'ok') r7[0]++; } if (g >= 30) { r30[1]++; if (v === 'ok') r30[0]++; } }
      }
      if (e.day >= from7 && e.day <= today && e.dur) revSec += e.dur / 1000;
      if (v === 'ok') lastOk[key] = e.day;
    }
    const rate = ([ok, n]) => ({ ok, n, pct: n ? Math.round(ok * 100 / n) : null, insufficient: n < 5 });
    return { windowDays: W, evaluations: ev, aided, aidedPct: ev ? Math.round(aided * 100 / ev) : null,
      retention7: rate(r7), retention30: rate(r30), links: rate([linkOk, linkN]), errorsByType: errs,
      recurring: Object.entries(fails).filter(([, n]) => n >= 2).map(([k, n]) => ({ key: k, n })).sort((a, b) => b.n - a.n),
      reviewMin7: Math.round(revSec / 60) };
  }

  /* ---------- Migration non destructive ---------- */
  const LEGACY_RE = /^hk\.(parts\.\d+|manual\.\d+|smanual|revLog|slast)$/;
  /**
   * store : {getRaw(k), setRaw(k,s), remove(k), keys()}. Idempotente, réversible.
   * Garde les anciennes échéances valides et les acquis manuels, sans inventer de réussites autonomes.
   */
  function migrate(store, now) {
    const meta = safeParse(store.getRaw('hk.engine'));
    if (meta && meta.v >= 1) return { ran: false, reason: 'déjà migré' };
    const keys = store.keys().filter(k => LEGACY_RE.test(k));
    const bak = { v: 1, t: now, data: {} };
    keys.forEach(k => { bak.data[k] = store.getRaw(k); });
    try {
      store.setRaw('hk.bak.engine1', JSON.stringify(bak));
      if (store.getRaw('hk.bak.engine1') !== JSON.stringify(bak)) throw new Error('vérification');
    } catch (e) { return { ran: false, error: 'sauvegarde impossible : rien n’a été converti' }; }
    const base = safeParse(store.getRaw('hk.base')) || {};
    let n = 0;
    for (const k of keys) {
      const m = /^hk\.parts\.(\d+)$/.exec(k); if (!m) continue;
      n += baseFromParts(+m[1], safeParse(store.getRaw(k)) || [], base, 'v73');
    }
    try {
      store.setRaw('hk.base', JSON.stringify(base));
      store.setRaw('hk.engine', JSON.stringify({ v: 1, t: now, from: 'v73', units: n }));
    } catch (e) { return { ran: false, error: 'écriture impossible : état existant préservé' }; }
    return { ran: true, units: n, backedUp: keys.length };
  }
  /** Anciennes échéances d'une liste de morceaux → base (sans écraser ce qui existe). Retourne le nombre ajouté. */
  function baseFromParts(s, arr, base, from) {
    let n = 0;
    for (const p of arr || []) {
      if (!p || !p.a || !p.b) continue;
      const uk = unitKey({ s, a: p.a, b: p.b });
      if (base[uk]) continue;
      if (p.status === 'mastered' && p.level >= 1 && p.due) { base[uk] = { level: Math.min(p.level, INTERVALS.length), due: legacyDueDay(p.due), from }; n++; }
    }
    return n;
  }
  /** Retour à la version précédente : restaure exactement les anciennes clés ; le journal reste, inerte. */
  function restore(store) {
    const bak = safeParse(store.getRaw('hk.bak.engine1'));
    if (!bak || !bak.data) return { ok: false, reason: 'aucune sauvegarde' };
    for (const k in bak.data) store.setRaw(k, bak.data[k]);
    store.remove('hk.engine'); store.remove('hk.base');
    return { ok: true, keys: Object.keys(bak.data) }; // l'app marque ces clés pour que la synchronisation pousse la version restaurée
  }
  function safeParse(s) { if (s == null) return null; try { return JSON.parse(s); } catch (e) { return null; } }

  return {
    SCHEMA, INTERVALS, ERR_TYPES, ADAPT_DEFAULTS, SHARES, DEFAULT_RATES, MAX_EVENTS,
    localDay, addDays, diffDays, dayStartMs, legacyDueDay,
    unitKey, linkKey, parseKey, covers, overlaps, spansLink,
    makeAttempt, mergeAttempts, mergeById, isEval, isAutoOk,
    intervalFor, fold, openDiffs, dueUnits, reviewCount, coverageLevels,
    chainPlan, normAr, diffWords, estimateRates, planSession, metrics, migrate, restore, baseFromParts
  };
});
