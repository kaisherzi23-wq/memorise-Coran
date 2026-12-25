# Moteur pédagogique (v74)

Le moteur pédagogique se trouve dans `engine.js`. C'est du JavaScript pur, sans dépendance, qui fonctionne hors ligne et qui est testé sous Node. `index.html` l'utilise à travers l'objet global `HKE`.

Il sert à distinguer, pour chaque élève, trois choses :
- ce qu'il a simplement **écouté** ;
- ce qu'il sait **réciter aujourd'hui** ;
- ce qu'il sait **encore réciter sans aide plusieurs jours plus tard**.

## 1. Principe : un journal, un état recalculé

- Chaque tentative est un événement daté, rangé dans le journal versionné `hk.att`.
- L'état (niveau, échéance, difficultés, liaisons) n'est **jamais stocké** comme vérité. Il est recalculé par `HKE.fold()` en rejouant le journal, trié par instant puis par identifiant.
- Conséquences :
  - deux appareils qui ont les mêmes événements calculent le même état ;
  - une synchronisation répétée ne double rien ;
  - un appareil plus récent ne peut pas effacer un échec.
- Toutes les fonctions qui dépendent du temps reçoivent l'instant en paramètre (horloge injectée).

### Format d'une tentative (schéma 1)

| Champ | Sens |
|---|---|
| `id` | identifiant unique (instant en base 36 + suffixe aléatoire) |
| `v` | version du schéma (1) |
| `s`, `a`, `b` | sourate et limites exactes de l'essai : `{v: verset, p: position du mot}` |
| `t` | instant réel (ms) |
| `day` | jour local d'étude `AAAA-MM-JJ`, figé au moment de la tentative |
| `tz` | décalage horaire de l'appareil (min) |
| `mode` | `solo` (je récite seul), `link` (liaison), `mutash` (passages similaires), `diag` (diagnostic), `guided` (test guidé = entraînement) |
| `verdict` | `ok`, `hes` (hésitation ou autocorrection), `help` (avec aide), `ko` (à revoir), `abort` (abandon) |
| `aided` | vrai si un indice a été demandé avant la fin |
| `err` | `{type, at}` facultatif : `word`, `verse`, `transition`, `confusion`, `tajwid` ; `at` = mot touché |
| `link` | clé de liaison `L:s:v>v+1` pour un exercice de rabt |
| `dur`, `n` | durée de la tentative (ms), nombre de mots |

Aucun enregistrement vocal n'est conservé : il reste en mémoire le temps de la vérification.

## 2. Règles pédagogiques retenues

### Évaluation et entraînement
- **Je m'entraîne** (test guidé, mode `guided`). Le début est donné, c'est donc toujours de l'entraînement : il ne règle pas le calendrier.
  - Pour une sélection d'un ou deux mots, l'app fait entendre **ce qui précède**, jamais les mots demandés.
- **Je récite seul** (mode `solo`) :
  - rien n'est joué avant la tentative ;
  - les mots sont invisibles et la sélection n'est pas surlignée, seule la référence est affichée.
- Les indices sont progressifs : d'abord la première lettre, puis le mot entier. Le premier indice marque la tentative comme **aidée**.
- La vérification après « J'ai terminé » (voir le texte, écouter, réécouter sa voix) **ne rend pas** l'essai aidé après coup.
- `aided + ok` devient toujours `help` (dans `makeAttempt` et dans `fold`) : une aide n'est jamais une réussite autonome.
- Un abandon n'est ni une réussite ni un échec. L'écoute, la répétition et l'enchaînement ne créditent rien.

### Calendrier (grille de référence)
- Les intervalles sont de **1, 3, 7, 15, 30 puis 60 jours** après la dernière validation sans aide.
- Les dates sont **calendaires locales** : `addDays()` travaille en jours UTC sur `AAAA-MM-JJ`, jamais par addition de 86 400 000 ms.
- **Première réussite autonome à J0** : niveau 1, échéance J+1.
- **Réussite autonome à l'échéance ou après** : niveau +1, échéance = jour + intervalle.
  - Exemple : J+1 donne J+1+3 = J+4.
- **Au plus une progression par unité et par jour d'étude.** « Refaire », un double clic ou une synchronisation ne repoussent rien.
- **Révision anticipée** (avant l'échéance) : elle est enregistrée et compte comme preuve de réussite, mais l'échéance ne bouge pas.
- **Hésitation ou autocorrection** : niveau conservé, contrôle le lendemain.
- **Échec ou aide en évaluation** :
  - une difficulté est ouverte tout de suite, l'unité est due le jour même ;
  - le niveau est ramené à 1 au plus (réapprentissage), mais les acquis déclarés restent cochés.
- **Correction** : une réussite autonome qui couvre la difficulté la ferme. L'unité concernée est alors due **le lendemain**, sans saut de niveau.
- **Confirmé en révision** : réussite autonome à une échéance, un jour postérieur à la réussite précédente.
  - Une ancienne échéance (migrée) honorée sans aide confirme aussi.
  - Aucune preuve fictive n'est jamais créée.

### Localisation des erreurs
- Une unité = des limites exactes (`P:s:v.p-v.p`).
- Endroit touché par l'élève : difficulté sur ce mot (ou sur ce verset pour « verset oublié »).
- Endroit non précisé : difficulté sur le bloc testé, sans la répartir sur chaque verset traversé.
- Seule une réussite autonome dont la plage **couvre** la difficulté la ferme. Une répétition guidée ou une réussite sur un passage disjoint ne la ferment pas.
- La couverture affiche quatre états distincts : **confirmé**, **réussi sans aide (à confirmer)**, **déclaré**, **à retravailler**.
  - Un mot avec une erreur ouverte n'est jamais compté comme confirmé.

### Rabt (liaisons)
- Une transition `v → v+1` est une unité à part (`L:s:v>v+1`).
- Elle est **suivie** dès qu'un exercice de liaison est fait, ou qu'une erreur « passage au verset suivant » est notée sur un mot du verset suivant.
- Une récitation autonome qui traverse la transition compte comme preuve, car les deux côtés ont été récités ensemble.
- Un échec de liaison **ne déclasse pas** les deux versets.
- L'exercice ciblé porte sur les 4 derniers mots du verset A et les 4 premiers du verset B.
- Départ autonome depuis le milieu d'un morceau : bouton « Départ au milieu » dans « Mes morceaux ».

### Morceaux non contigus
- `chainPlan()` détecte les trous et l'app demande : **Inclure les intervalles** ou **Morceaux sélectionnés seulement**.
- Le second choix enchaîne chaque bloc séparément, sans fabriquer de continuité.

### Mutashabihat (passages similaires)
- Le lien est fait manuellement, uniquement entre passages déjà étudiés.
- Le texte utilisé est un instantané du texte vérifié affiché au moment du lien.
- Les différences sont calculées sur un texte normalisé, **seulement pour la comparaison** ; l'affichage garde tous les signes.
- Le test alterné donne la sourate et l'amorce commune, puis demande la suite. Chaque réponse est une évaluation `mutash`.
- Rien n'est généré : ni verset, ni traduction, ni tafsir.

## 3. Ma séance du jour (`planSession`)

Ordre de priorité, pour un budget de N minutes :
1. **Sabaqi** : difficultés ouvertes, puis échéances récentes (niveaux 1 à 3).
2. **Manzil** :
   - échéances anciennes (niveau 4 et plus), les plus en retard d'abord ;
   - puis les acquis **déclarés** jamais vérifiés, ou pas vérifiés depuis 30 jours, en blocs de 5 versets au plus, le moins récemment vérifié d'abord, pour que rien ne reste écarté indéfiniment.
3. **Rabt** : liaisons à retravailler ou à revoir. Une liaison comprise dans un passage déjà prévu y est rattachée, et sa durée n'est comptée qu'une fois.
4. **Sabaq** : une nouvelle leçon (le verset suivant le dernier appris), réduite au temps restant. Si ce temps est inférieur à `minNewMin` (3 min), c'est une séance de consolidation et la leçon est reportée, avec explication.

- Parts par défaut (`SHARES`) : récent 30 %, ancien 35 %, liaison 15 %, nouveau 20 %. Pour 20 min, cela donne 6 / 7 / 3 / 4.
  - L'ancien et la liaison ont une **réserve protégée**.
  - Le récent peut prendre le reste.
  - Si le récent prend 10 minutes, le nouveau est reporté.
- **Recalcul** en cours de séance : le temps passé et les exercices commencés sont retirés.
- **Durées** : celles observées pour cet élève si au moins 5 évaluations ont une durée (médiane en secondes par mot), sinon des valeurs modestes (`DEFAULT_RATES`). Le temps d'apprentissage vient de `hk.vtime`.
- **Retour après 14 jours ou plus** : message de reprise, diagnostic d'abord, retard réparti sur plusieurs séances. Pas de double programme, pas d'interdiction de progresser.

## 4. Mode adaptatif (expérimental, désactivable)

Il se règle dans Réglages, « Calendrier des révisions ». Une seule stratégie s'applique à une unité : il n'y a jamais deux calendriers.

L'intervalle de la grille pour le niveau visé est le point de départ `b`, puis :
1. **Crédit de retard** : si la réussite arrive après un délai supérieur à `b`, alors `b = min(délai, b × lateCreditCap)`.
2. **Facteur** `f = 1`, auquel on applique :
   - `+ streakBonus` si les deux dernières évaluations sont des réussites autonomes ;
   - `− helpPenalty` par tentative aidée parmi les 3 dernières ;
   - `− failPenalty` si un échec a eu lieu depuis moins de `failWindowDays` jours.
3. `f` est borné entre `minFactor` et `maxFactor`. L'intervalle vaut `round(b × f)`, entre 1 et `maxInterval` jours.

| Paramètre (`ADAPT_DEFAULTS`) | Valeur |
|---|---|
| `streakBonus` | 0,2 |
| `helpPenalty` | 0,25 |
| `failPenalty` | 0,4 |
| `failWindowDays` | 30 |
| `lateCreditCap` | 2 |
| `minFactor` / `maxFactor` | 0,5 / 1,5 |
| `maxInterval` | 120 jours |

Ce mode **n'est pas FSRS**. FSRS n'a pas été intégré : l'intégrer demanderait une bibliothèque et un calibrage sur des données qui n'existent pas encore pour cette app. Aucune probabilité de mémoire et aucune date d'achèvement ne sont affichées.

## 5. Mesures (locales, aucune télémétrie)

- Fenêtre : les 90 derniers jours, par sourate.
- **Premier essai seul à 7 j et 30 j** : parmi les premières évaluations du jour d'une unité faites au moins 7 (ou 30) jours après sa réussite autonome précédente, la part de réussites sans aide, avec numérateur et dénominateur.
- La mention « données insuffisantes » s'affiche sous 5 mesures.
- Sont aussi affichés : aides (sur le nombre d'évaluations), liaisons réussies, temps passé à réciter seul sur 7 jours, erreurs notées par type.
- Une absence de test ne compte ni comme réussite ni comme échec.

## 6. Migration, sauvegarde, retour arrière

- **Au premier lancement de la v74** (`HKE.migrate`) :
  1. sauvegarde de `hk.parts.*`, `hk.manual.*`, `hk.smanual`, `hk.revLog`, `hk.slast` dans `hk.bak.engine1` ;
  2. relecture pour vérifier la sauvegarde ;
  3. puis création de `hk.base` (anciennes échéances des morceaux « maîtrisés », relues au bon jour malgré les changements d'heure) et du marqueur `hk.engine`.
  - Si la sauvegarde échoue, rien n'est converti.
  - La migration est idempotente. Les anciennes clés ne sont pas modifiées.
- **Coches manuelles** : elles restent des déclarations. Aucun succès autonome historique n'est inventé.
- **Revenir aux données d'avant** : bouton dans Ma progression, rubrique Sauvegarde (`HKE.restore`).
  - Les anciennes clés sont restaurées à l'identique, `hk.base` et `hk.engine` sont supprimés.
  - Le journal est gardé, inerte. Une nouvelle migration reste possible.
- **Code de sauvegarde** (Copier le code / Restaurer) :
  - il inclut désormais les évaluations, `hk.base` et les passages similaires ;
  - une sauvegarde plus ancienne est toujours lisible, et ses échéances sont reprises dans la base ;
  - le journal est **fusionné**, pas remplacé.
- **Synchronisation** :
  - `hk.att` : union par identifiant ; en cas de doublon, la version annotée (type et endroit de l'erreur) gagne ;
  - `hk.parts.*` et `hk.mut` : union par identifiant au lieu de « le dernier appareil gagne » ;
  - `hk.base` : union.

### Coexistence avec une ancienne version de l'app
- La v74 continue de remplir `status`, `level` et `due` des morceaux. Une v73 ouverte sur un autre appareil voit donc des échéances cohérentes.
- Une v73 ignore `hk.att`. Ses propres « Juste » recalculent `level` et `due` à l'ancienne, avec l'ancien défaut. À la prochaine ouverture en v74, l'état est recalculé depuis le journal et ces modifications de la v73 ne sont pas reprises.
- Une v73 qui synchronise des morceaux (tableaux) les remplace en entier, avec l'ancienne règle « le dernier appareil gagne ». La fusion par identifiant ne protège donc que les appareils en v74.

## 7. Limites connues

- **Voyage et heure de l'appareil** :
  - le jour d'étude est celui de l'appareil au moment de la tentative ;
  - les échéances sont comparées au jour local courant : en voyage vers l'est, une révision peut devenir due quelques heures plus tôt ;
  - si l'horloge de l'appareil recule à la main, l'ordre des tentatives peut s'inverser.
- **Plafond du journal** : 6 000 événements. L'entraînement guidé est supprimé en premier.
- **Nouvelle leçon** : les étapes (sens, écoute, lecture, masquage progressif, restitution, liaison, contrôle différé) sont proposées et décrites, mais ne sont pas enchaînées automatiquement.
- **Départs autonomes** : seulement depuis le milieu d'un morceau ; pas encore depuis la fin.
- **Règles d'arrêt (waqf)** : aucune n'est inventée. Les liaisons et les exercices utilisent des versets entiers, ou les limites choisies par l'élève.
- **Tajwid** : aucun verdict automatique. L'app renvoie vers un enseignant qualifié.

## 8. Tests

```
npm test          # 23 tests du moteur (TZ=Europe/Paris, horloge contrôlée)
npm run test:ui   # 40 vérifications d'interface (Playwright + Chromium, données simulées)
```
