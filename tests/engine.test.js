// Tests du moteur pédagogique : node --test tests/  (lancés avec TZ=Europe/Paris)
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const E = require('../engine.js');

assert.equal(Intl.DateTimeFormat().resolvedOptions().timeZone, 'Europe/Paris', 'lancer avec TZ=Europe/Paris');

// horloge contrôlable : instant local « AAAA-MM-JJ HH:MM » à Paris
const at = (day, hm = '09:00') => { const [y, m, d] = day.split('-').map(Number); const [h, mi] = hm.split(':').map(Number); return new Date(y, m - 1, d, h, mi).getTime(); };
let seq = 0; const rand = () => ((++seq * 7919) % 10007) / 10007;
const S = 18;
const R = (av, ap, bv, bp) => ({ s: S, a: { v: av, p: ap }, b: { v: bv, p: bp } });
const att = (r, verdict, when, extra = {}) => E.makeAttempt(Object.assign({}, r, { mode: 'solo', verdict }, extra), when, rand);
const unit = (st, r) => st.units[E.unitKey(r)];
const J0 = '2026-11-02';

test('01 · six réussites le même jour → révision demain, jamais dans 60 jours', () => {
  const r = R(22, 1, 22, 9);
  const evs = [1, 2, 3, 4, 5, 6].map(i => att(r, 'ok', at(J0, '09:0' + i)));
  const u = unit(E.fold(evs), r);
  assert.equal(u.level, 1);
  assert.equal(u.due, E.addDays(J0, 1));
});

test('02 · réussite à J+1 puis « Refaire » → échéance J+4', () => {
  const r = R(22, 1, 22, 9);
  const evs = [att(r, 'ok', at(J0)), att(r, 'ok', at(E.addDays(J0, 1), '08:00')), att(r, 'ok', at(E.addDays(J0, 1), '08:05'))];
  const u = unit(E.fold(evs), r);
  assert.equal(u.due, E.addDays(J0, 4));
  assert.equal(u.level, 2);
  assert.equal(u.confirmed, true, 'réussite autonome à une échéance ultérieure');
});

test('02b · révision anticipée et synchronisation répétée ne repoussent pas l’échéance', () => {
  const r = R(22, 1, 22, 9);
  const a = att(r, 'ok', at(J0)), early = att(r, 'ok', at(E.addDays(J0, 1)));
  const evs = [a, early, att(r, 'ok', at(E.addDays(J0, 2)))]; // J+2 < échéance J+4
  const u = unit(E.fold(E.mergeAttempts(evs, evs)), r);
  assert.equal(u.due, E.addDays(J0, 4));
});

test('04 · indice puis « Juste » → tentative assistée, aucune validation autonome', () => {
  const r = R(22, 1, 22, 2);
  const e = att(r, 'ok', at(J0), { aided: true });
  assert.equal(e.verdict, 'help');
  assert.equal(E.isAutoOk(e), false);
  const st = E.fold([e]);
  assert.equal(unit(st, r).level, 0);
  assert.equal(unit(st, r).lastOk, null);
  assert.equal(E.openDiffs(st).length, 1);
  assert.equal(E.openDiffs(st)[0].aided, true);
});

test('05 · vérification après une récitation terminée : l’essai reste autonome', () => {
  const r = R(22, 1, 22, 9);
  const e = att(r, 'ok', at(J0), { aided: false }); // la vérification se fait après « J’ai terminé » : aided reste faux
  assert.equal(E.isAutoOk(e), true);
  assert.equal(unit(E.fold([e]), r).level, 1);
});

test('abandon : ni réussite ni échec ; entraînement guidé : aucun effet sur le calendrier', () => {
  const r = R(22, 1, 22, 9);
  const st = E.fold([att(r, 'abort', at(J0)), E.makeAttempt(Object.assign({}, r, { mode: 'guided', verdict: 'ko' }), at(J0, '10:00'), rand)]);
  const u = unit(st, r);
  assert.equal(u.level, 0); assert.equal(u.due, null); assert.equal(E.openDiffs(st).length, 0); assert.equal(u.practice, 1);
});

test('06 · échec, fermeture et réouverture → correction toujours accessible et comptée', () => {
  const r = R(23, 1, 23, 12);
  const saved = JSON.stringify([att(r, 'ok', at(J0)), att(r, 'ko', at(E.addDays(J0, 1)))]); // « fermeture » : journal sérialisé
  const st = E.fold(JSON.parse(saved));                                                // « réouverture »
  assert.equal(E.openDiffs(st).length, 1);
  assert.equal(E.reviewCount(st, E.addDays(J0, 1)), 1);
  assert.equal(E.reviewCount(st, E.addDays(J0, 5)), 1, 'reste ouverte les jours suivants');
});

test('07 · correction le même jour → contrôle demain, sans saut de niveau', () => {
  const r = R(23, 1, 23, 12), J1 = E.addDays(J0, 1);
  const st = E.fold([att(r, 'ok', at(J0)), att(r, 'ko', at(J1, '08:00')), att(r, 'ok', at(J1, '08:30'))]);
  const u = unit(st, r);
  assert.equal(E.openDiffs(st).length, 0);
  assert.equal(u.due, E.addDays(J1, 1));
  assert.equal(u.level, 1);
  // le lendemain, réussite autonome → progression normale
  const st2 = E.fold([...[att(r, 'ok', at(J0)), att(r, 'ko', at(J1, '08:00')), att(r, 'ok', at(J1, '08:30'))], att(r, 'ok', at(E.addDays(J1, 1)))]);
  assert.equal(unit(st2, r).level, 2);
});

test('hésitation autocorrigée : niveau conservé, contrôle rapproché', () => {
  const r = R(24, 1, 24, 10);
  const st = E.fold([att(r, 'ok', at(J0)), att(r, 'ok', at(E.addDays(J0, 1))), att(r, 'hes', at(E.addDays(J0, 4)))]);
  const u = unit(st, r);
  assert.equal(u.level, 2); assert.equal(u.due, E.addDays(J0, 5)); assert.equal(E.openDiffs(st).length, 0);
});

test('08 · échec sur deux mots d’un verset connu → difficulté locale, acquis préservés', () => {
  const words = Array.from({ length: 10 }, (_, i) => ({ v: 25, p: i + 1 }));
  const big = R(25, 1, 25, 10);
  const small = R(25, 4, 25, 5);
  const evs = [att(big, 'ok', at(J0)), att(big, 'ok', at(E.addDays(J0, 1))), att(small, 'ko', at(E.addDays(J0, 2)), { err: { type: 'word', at: { v: 25, p: 5 } } })];
  const st = E.fold(evs);
  const d = E.openDiffs(st)[0];
  assert.deepEqual([d.a, d.b], [{ v: 25, p: 5 }, { v: 25, p: 5 }]);
  assert.equal(unit(st, big).confirmed, true, 'le grand passage confirmé reste confirmé');
  const cov = E.coverageLevels(st, S, words, new Set([25]));
  assert.equal(cov.rework, 1);
  assert.equal(cov.confirmed, 9);
  assert.notEqual(cov.confirmed, cov.total, 'jamais « 100 % confirmé » avec une erreur ouverte');
  // sans endroit précisé, l’erreur reste au niveau du bloc testé (2 mots), pas sur tout le verset
  const st2 = E.fold([att(big, 'ok', at(J0)), att(small, 'ko', at(E.addDays(J0, 2)))]);
  const d2 = E.openDiffs(st2)[0];
  assert.equal(d2.block, true); assert.deepEqual([d2.a, d2.b], [small.a, small.b]);
  // une répétition guidée ou un succès disjoint ne ferme pas l’erreur ; un contrôle autonome qui la couvre la ferme
  const g = E.makeAttempt(Object.assign({}, small, { mode: 'guided', verdict: 'ok' }), at(E.addDays(J0, 2), '10:00'), rand);
  const disj = att(R(25, 7, 25, 10), 'ok', at(E.addDays(J0, 2), '10:05'));
  assert.equal(E.openDiffs(E.fold([...evs, g, disj])).length, 1);
  assert.equal(E.openDiffs(E.fold([...evs, g, disj, att(R(25, 3, 25, 6), 'ok', at(E.addDays(J0, 2), '10:10'))])).length, 0);
});

test('09 · deux versets connus, liaison échouée → exercice de rabt ciblé', () => {
  const v3 = R(30, 1, 30, 8), v4 = R(31, 1, 31, 6), both = R(30, 1, 31, 6), J2 = E.addDays(J0, 2);
  const evs = [att(v3, 'ok', at(J0)), att(v4, 'ok', at(J0, '09:10')), att(both, 'ko', at(J2), { err: { type: 'transition', at: { v: 31, p: 1 } } })];
  const st = E.fold(evs);
  const d = E.openDiffs(st)[0];
  assert.equal(d.link, E.linkKey(S, 30));
  assert.equal(unit(st, v3).level, 1, 'verset 30 non déclassé');
  assert.equal(unit(st, v4).level, 1, 'verset 31 non déclassé');
  const plan = E.planSession({ st, today: J2, budgetMin: 20, size: r => (r.b.v - r.a.v + 1) * 8 });
  assert.ok(plan.items.some(x => x.action === 'link' && x.link === E.linkKey(S, 30)));
  // l’exercice de liaison réussi ferme la difficulté
  const ok = E.makeAttempt(Object.assign({}, R(30, 5, 31, 3), { mode: 'link', link: E.linkKey(S, 30), verdict: 'ok' }), at(J2, '10:00'), rand);
  assert.equal(E.openDiffs(E.fold([...evs, ok])).length, 0);
});

test('10 · morceaux disjoints → aucune inclusion silencieuse ni fausse liaison', () => {
  const lens = { 1: 5, 2: 5, 3: 5, 4: 5, 5: 5, 6: 5 };
  const next = pt => (pt.p < lens[pt.v] ? { v: pt.v, p: pt.p + 1 } : lens[pt.v + 1] ? { v: pt.v + 1, p: 1 } : null);
  const parts = [{ a: { v: 1, p: 1 }, b: { v: 1, p: 5 } }, { a: { v: 2, p: 1 }, b: { v: 2, p: 5 } }, { a: { v: 5, p: 1 }, b: { v: 5, p: 5 } }];
  const only = E.chainPlan(parts, next, 'only');
  assert.equal(only.hasGaps, true);
  assert.equal(only.blocks.length, 2);
  assert.ok(only.steps.every(s => !(s.a.v <= 2 && s.b.v >= 5)), 'aucune étape ne traverse les versets 3–4');
  const gaps = E.chainPlan(parts, next, 'gaps');
  assert.deepEqual(gaps.steps[gaps.steps.length - 1], { a: { v: 1, p: 1 }, b: { v: 5, p: 5 } }, 'intervalles inclus seulement sur demande');
  assert.equal(E.chainPlan(parts.slice(0, 2), next, 'only').hasGaps, false);
});

test('11 · écouter une portion ne change pas les autres échéances de la sourate', () => {
  const a = R(40, 1, 40, 9), b = R(41, 1, 41, 9);
  const base = [att(a, 'ok', at(J0)), att(b, 'ok', at(J0, '09:30'))];
  const before = E.fold(base);
  const listen = E.makeAttempt(Object.assign({}, a, { mode: 'guided', verdict: 'ok' }), at(E.addDays(J0, 1)), rand);
  const after = E.fold([...base, listen]);
  assert.equal(unit(after, b).due, unit(before, b).due);
  assert.equal(unit(after, a).due, unit(before, a).due);
});

test('12 · deux appareils synchronisent deux fois les mêmes données → aucun doublon, aucun échec perdu', () => {
  const r = R(42, 1, 42, 9);
  const phone = [att(r, 'ok', at(J0))];
  const tablet = [...phone, att(r, 'ko', at(E.addDays(J0, 1)))];
  const phone2 = [...phone, att(r, 'ok', at(E.addDays(J0, 1), '07:00'))]; // réussite antérieure à l’échec, autre appareil
  let x = E.mergeAttempts(phone2, tablet), y = E.mergeAttempts(tablet, phone2);
  x = E.mergeAttempts(x, y); y = E.mergeAttempts(y, x); // deuxième synchronisation
  assert.equal(x.length, 3); assert.deepEqual(x, y);
  const st = E.fold(x);
  assert.equal(E.openDiffs(st).length, 1, 'l’échec récent est toujours là');
  assert.equal(unit(st, r).level, 1, 'pas de double progression');
  // fusion des morceaux (tableaux) : union par identifiant, rien ne se perd
  const m = E.mergeById([{ id: 1, x: 'a' }], [{ id: 2 }, { id: 1, x: 'b' }], true);
  assert.equal(m.length, 2); assert.equal(m.find(p => p.id === 1).x, 'a');
});

test('13 · changement d’heure à Paris → bonnes dates de révision en été comme en hiver', () => {
  const r = R(43, 1, 43, 9);
  // veille du passage à l’heure d’hiver (25 oct. 2026) et à l’heure d’été (28 mars 2027), tard le soir
  for (const [day, next] of [['2026-10-24', '2026-10-25'], ['2027-03-27', '2027-03-28']]) {
    const e = att(r, 'ok', at(day, '23:30'));
    assert.equal(e.day, day);
    const st = E.fold([e]);
    assert.equal(unit(st, r).due, next);
    assert.equal(E.dueUnits(st, E.localDay(at(next, '00:30'))).length, 1, 'due dès 0 h 30 le lendemain');
    assert.equal(E.dueUnits(st, E.localDay(at(day, '23:59'))).length, 0, 'pas avant');
    const e2 = att(r, 'ok', at(next, '00:15'));
    assert.equal(unit(E.fold([e, e2]), r).due, E.addDays(next, 3));
  }
  // l’ancienne structure (minuit + n × 24 h) est relue au bon jour calendaire malgré le changement d’heure
  const oldMidnight = new Date(2026, 9, 24).getTime();
  assert.equal(E.legacyDueDay(oldMidnight + 3 * 864e5), '2026-10-27');
  assert.equal(E.localDay(oldMidnight + 3 * 864e5), '2026-10-26', 'le bogue de l’ancienne méthode est bien réel');
  assert.equal(E.addDays('2027-03-27', 1), '2027-03-28');
});

function memStore(init) {
  const m = new Map(Object.entries(init));
  return { m, getRaw: k => (m.has(k) ? m.get(k) : null), setRaw: (k, v) => m.set(k, String(v)), remove: k => m.delete(k), keys: () => [...m.keys()] };
}
test('14 · migration exécutée deux fois puis restauration → progression et préférences conservées', () => {
  const due = new Date(2026, 9, 24).getTime() + 3 * 864e5;
  const init = {
    'hk.parts.18': JSON.stringify([{ id: 1, a: { v: 1, p: 1 }, b: { v: 3, p: 7 }, status: 'mastered', level: 2, due, on: true },
                                   { id: 2, a: { v: 4, p: 1 }, b: { v: 4, p: 9 }, status: 'learning', level: 0, due: 0, on: true }]),
    'hk.manual.18': JSON.stringify({ 1: 'm', 2: 'm', 43: 'l' }), 'hk.smanual': JSON.stringify({ 1: 'm' }),
    'hk.settings': JSON.stringify({ reps: 5, speed: 1.25 })
  };
  const s = memStore(init);
  const r1 = E.migrate(s, at(J0)); const r2 = E.migrate(s, at(J0, '10:00'));
  assert.equal(r1.ran, true); assert.equal(r2.ran, false);
  const base = JSON.parse(s.getRaw('hk.base'));
  assert.deepEqual(base[E.unitKey({ s: 18, a: { v: 1, p: 1 }, b: { v: 3, p: 7 } })], { level: 2, due: '2026-10-27', from: 'v73' });
  assert.equal(Object.keys(base).length, 1, 'aucune échéance inventée pour un morceau « en cours »');
  const st = E.fold([], { base });
  assert.equal(Object.values(st.units)[0].confirmed, false, 'aucune preuve fictive de réussite');
  for (const k in init) assert.equal(s.getRaw(k), init[k], 'anciennes données intactes après migration : ' + k);
  // échec de la sauvegarde → rien n’est converti
  const s2 = memStore(init); s2.setRaw = (k, v) => { if (k === 'hk.bak.engine1') throw new Error('quota'); };
  assert.equal(E.migrate(s2, at(J0)).ran, false); assert.equal(s2.getRaw('hk.engine'), null);
  // restauration
  s.setRaw('hk.parts.18', '[]'); // l’app a modifié des données depuis
  assert.equal(E.restore(s).ok, true);
  for (const k in init) assert.equal(s.getRaw(k), init[k], 'restauré : ' + k);
  assert.equal(s.getRaw('hk.engine'), null);
  assert.equal(E.migrate(s, at(J0, '11:00')).ran, true, 'une nouvelle migration reste possible');
});

test('15 · séances de 10 et 20 minutes, retard important, retour après 30 jours', () => {
  const size = r => (r.b.v - r.a.v + 1) * 10;
  const evs = [];
  for (let v = 1; v <= 30; v++) evs.push(att(R(v, 1, v, 10), 'ok', at('2026-09-01', '08:' + String(v).padStart(2, '0'))));
  const st = E.fold(evs); // tout est dû le 2 sept. : gros retard au 2 oct.
  const today = '2026-10-02';
  const lesson = { s: S, a: { v: 31, p: 1 }, b: { v: 31, p: 12 } };
  for (const budget of [10, 20]) {
    const p = E.planSession({ st, today, budgetMin: budget, size, lesson, lastActive: '2026-09-01' });
    assert.ok(p.totalMin <= budget + 1, budget + ' min : programme réaliste (' + p.totalMin + ')');
    assert.ok(p.deferred > 0, 'report visible');
    assert.ok(p.notes.some(n => /Reprise après 31 jours/.test(n)));
    assert.ok(p.items.length > 0);
  }
  // exemple de référence : 20 min sans retard → 6 / 7 / 3 / 4
  const R0 = { reviewBase: 0, reviewPerWord: 6, learnPerWord: 30, linkSec: 180, observed: true };
  const mk = (cat, id, est) => ({ cat, id, est });
  const fake = { units: {}, diffs: [] };
  const recentU = R(50, 1, 50, 60), oldU = R(60, 1, 60, 35), oldU2 = R(61, 1, 61, 35);
  const put = (r, level) => { fake.units[E.unitKey(r)] = Object.assign({ key: E.unitKey(r), kind: 'P', level, due: today, tracked: false }, r); };
  put(recentU, 2); put(oldU, 5); put(oldU2, 6);
  fake.diffs.push({ id: 'x', s: S, link: E.linkKey(S, 70), unit: E.linkKey(S, 70), since: today });
  const words = r => r.b.p - r.a.p + 1; // ici, nombre de mots = longueur de la plage fictive
  const p20 = E.planSession({ st: fake, today, budgetMin: 20, size: words, rates: R0, lesson: { s: S, a: { v: 80, p: 1 }, b: { v: 80, p: 20 } } });
  const by = c => Math.round(p20.items.filter(x => x.cat === c).reduce((t, x) => t + x.est, 0));
  assert.deepEqual([by('recent'), by('old'), by('link'), by('new')], [6, 7, 3, 4]);
  // si le récent prend 10 minutes : la suite est recalculée et le nouveau est reporté
  const heavy = JSON.parse(JSON.stringify(fake));
  const recentU2 = R(51, 1, 51, 40); heavy.units[E.unitKey(recentU2)] = Object.assign({ key: E.unitKey(recentU2), kind: 'P', level: 1, due: today }, recentU2);
  const R1 = R0; // récent : 60 + 40 mots × 6 s = 10 min
  const ph = E.planSession({ st: heavy, today, budgetMin: 20, size: words, rates: R1, lesson: { s: S, a: { v: 80, p: 1 }, b: { v: 80, p: 20 } } });
  assert.equal(Math.round(ph.items.filter(x => x.cat === 'recent').reduce((t, x) => t + x.est, 0)), 10);
  assert.equal(ph.lessonDeferred, true);
  // recalcul en cours de séance : le temps passé et les exercices faits sont retirés
  const again = E.planSession({ st: heavy, today, budgetMin: 20, spentMin: 12, done: ph.items.filter(x => x.cat === 'recent').map(x => x.id), size: words, rates: R1 });
  assert.ok(again.items.every(x => x.cat !== 'recent'));
  assert.ok(again.totalMin <= 8);
});

test('16 · mode adaptatif activé puis désactivé → historique intact, une seule échéance', () => {
  const r = R(44, 1, 44, 9);
  const evs = [att(r, 'ok', at(J0)), att(r, 'ok', at(E.addDays(J0, 1))), att(r, 'ok', at(E.addDays(J0, 4))), att(r, 'ok', at(E.addDays(J0, 15)))];
  const copy = JSON.stringify(evs);
  const ref = E.fold(evs), ad = E.fold(evs, { strategy: 'adapt' }), back = E.fold(evs, { strategy: 'ref' });
  assert.equal(JSON.stringify(evs), copy, 'journal non modifié');
  for (const st of [ref, ad, back]) assert.equal(typeof unit(st, r).due, 'string');
  assert.deepEqual(unit(back, r), unit(ref, r), 'désactivé = grille de référence exacte');
  assert.notEqual(unit(ad, r).due, unit(ref, r).due, 'le mode adaptatif tient compte du retard et de la série');
  assert.equal(Object.keys(ad.units).filter(k => k.startsWith('P:')).length, 1, 'une seule unité, une seule échéance');
});

test('17 · passages similaires → texte source intact, différences et références correctes', () => {
  const A = ['وَلَقَدْ', 'صَرَّفْنَا', 'فِى', 'هَٰذَا', 'ٱلْقُرْءَانِ', 'لِلنَّاسِ'];
  const B = ['وَلَقَدْ', 'صَرَّفْنَا', 'فِى', 'هَٰذَا', 'ٱلْقُرْءَانِ', 'لِيَذَّكَّرُوا۟'];
  const a0 = A.slice(), b0 = B.slice();
  const d = E.diffWords(A, B);
  assert.deepEqual(A, a0); assert.deepEqual(B, b0);
  assert.deepEqual([...d.a], [5]); assert.deepEqual([...d.b], [5]); assert.equal(d.commonStart, 5);
  const k = E.unitKey({ s: 17, a: { v: 89, p: 1 }, b: { v: 89, p: 6 } });
  assert.deepEqual(E.parseKey(k), { kind: 'P', s: 17, a: { v: 89, p: 1 }, b: { v: 89, p: 6 } });
  assert.deepEqual(E.parseKey(E.linkKey(18, 5)), { kind: 'L', s: 18, from: 5, to: 6 });
});

test('mesures : fenêtres, dénominateurs, données insuffisantes', () => {
  const r = R(45, 1, 45, 9);
  const evs = [att(r, 'ok', at('2026-09-01')), att(r, 'ok', at('2026-09-10'), { dur: 60000, n: 9 }), att(r, 'ko', at('2026-10-15'), { err: { type: 'word', at: { v: 45, p: 3 } } })];
  const m = E.metrics(evs, '2026-10-20');
  assert.deepEqual([m.retention7.ok, m.retention7.n], [1, 2]);
  assert.equal(m.retention7.insufficient, true);
  assert.deepEqual([m.retention30.ok, m.retention30.n], [0, 1]);
  assert.equal(m.errorsByType.word, 1);
});

test('estimations : valeurs modestes sans historique, rythme observé ensuite', () => {
  assert.equal(E.estimateRates([]).observed, false);
  const evs = [1, 2, 3, 4, 5].map(i => att(R(46, 1, 46, 10), 'ok', at(E.addDays(J0, i)), { dur: 40000, n: 10 }));
  const r = E.estimateRates(evs);
  assert.equal(r.observed, true); assert.equal(r.reviewPerWord, 4);
});

test('annotation après coup : la version avec le type d’erreur gagne à la fusion', () => {
  const r = R(47, 1, 47, 9);
  const e = att(r, 'ko', at(J0));
  const ann = Object.assign({}, e, { err: { type: 'word', at: { v: 47, p: 4 } } });
  assert.deepEqual(E.mergeAttempts([e], [ann])[0].err, ann.err);
  assert.deepEqual(E.mergeAttempts([ann], [e])[0].err, ann.err);
  const d = E.openDiffs(E.fold(E.mergeAttempts([e], [ann])))[0];
  assert.deepEqual([d.a, d.b], [{ v: 47, p: 4 }, { v: 47, p: 4 }]);
});

test('sauvegarde par code d’avant la mise à jour : anciennes échéances reprises, sans écraser', () => {
  const base = { 'P:18:9.1-9.6': { level: 4, due: '2027-01-10', from: 'v73' } };
  const parts = [{ a: { v: 9, p: 1 }, b: { v: 9, p: 6 }, status: 'mastered', level: 1, due: new Date(2026, 11, 20).getTime() },
                 { a: { v: 12, p: 1 }, b: { v: 12, p: 8 }, status: 'mastered', level: 3, due: new Date(2026, 11, 20).getTime() }];
  assert.equal(E.baseFromParts(18, parts, base, 'sauvegarde'), 1);
  assert.equal(base['P:18:9.1-9.6'].level, 4);
  assert.deepEqual(base['P:18:12.1-12.8'], { level: 3, due: '2026-12-20', from: 'sauvegarde' });
});
