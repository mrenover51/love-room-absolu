# PR n°1 — corrections Lighthouse sur optimisation-vercel

## Périmètre et état

Travail exclusivement local sur `optimisation-vercel`. Aucun commit, push, merge, déploiement, paiement ou email réel. Aucun fichier SQL modifié et aucune migration appliquée à Supabase. Les tests existants de SQL utilisent uniquement leur base PGlite isolée. `vercel.json` conserve `git.deploymentEnabled.optimisation-vercel: false`.

La mise en page, les polices, les dimensions, les couleurs dominantes, les textes publics et les règles métier sont conservés. Les trois seuls ajustements de contraste autorisés par le propriétaire sont appliqués aux textes signalés. Aucun style global ou fond modifié. Les audits correspondants restent actifs et une assertion explicite impose désormais la réussite de `color-contrast`.

## Rapports sources réellement analysés

Les quatre HTML ont été téléchargés et leur objet Lighthouse JSON a été extrait, avec la version Lighthouse **12.6.1** :

- [Accueil](https://storage.googleapis.com/lighthouse-infrastructure.appspot.com/reports/1796763148398-33670.report.html)
- [La suite](https://storage.googleapis.com/lighthouse-infrastructure.appspot.com/reports/1796763148819-39761.report.html)
- [Réservation](https://storage.googleapis.com/lighthouse-infrastructure.appspot.com/reports/1796763149283-82966.report.html)
- [Love Room Avize](https://storage.googleapis.com/lighthouse-infrastructure.appspot.com/reports/1796763149863-89751.report.html)

L'extraction exhaustive des audits en échec, leurs éléments DOM, ratios et détails est conservée dans `reports/lighthouse-input/analysis.json`. Les fichiers `.html` et `.json` individuels restent dans ce même répertoire. Ces quatre rapports détaillés ne donnent pas accès aux huit autres exécutions historiques : les nouvelles mesures locales comprennent bien trois exécutions pour chacune des quatre URL.

## Défauts identifiés et traitement

| Audit / page | Cause précise | Correction ou état |
|---|---|---|
| `aria-required-children`, réservation | Deux mois avec `role="grid"`, mais `columnheader` et `gridcell` directement enfants du grid, sans rangées | Mois exposés comme tableaux, en-têtes et semaines dans des `row`, dates dans des `cell` contenant de vrais boutons. Sélection via `aria-pressed`. Les boutons gardent le clavier natif ; aucun faux modèle grid exigeant une navigation aux flèches non implémentée. |
| `aria-required-parent`, réservation | 81 éléments signalés sans parent `row` dans le rapport | Même correction structurelle, sans changement de règles de disponibilité ou de sélection. |
| `label-content-name-mismatch`, quatre pages | Bouton visuellement « FR » avec seul nom accessible « Choisir la langue » | Nom accessible « FR — Choisir la langue », localisé et adapté à la langue courante. Texte visible identique. Cet audit avait un poids nul dans les scores sources, mais le défaut a été corrigé. |
| `inspector-issues`, quatre pages | Violation CSP `script-src`, `kEvalViolation` | Diagnostic CDP : Zod appelle `Function("")` pour tester le JIT ; l'exception est interceptée, mais Chrome inscrit une violation. `z.config({jitless:true})` avant création du schéma, uniquement dans le navigateur. Les validations restent identiques ; aucun ajout de `unsafe-eval`. Le serveur conserve son mode et ses optimisations CPU. |
| `errors-in-console`, Avize | Préchargement RSC vers `https://localhost:3000/fr?...`, `ERR_SSL_PROTOCOL_ERROR` | La CSP omet `upgrade-insecure-requests` seulement pour les hôtes loopback exacts `localhost` et `127.0.0.1`. Le test HTTP vérifie que le même serveur conserve cette directive pour `Host: love-room-absolu.fr`. La production et les previews Vercel restent protégées. |
| `errors-in-console` / CSP, Avize | Iframe Google Maps déjà présent dans le site, mais bloqué par `frame-src` | Autorisation limitée à `https://www.google.com/maps` et ses sous-chemins. Aucun wildcard ajouté. Les sources Stripe restent intactes. |
| `color-contrast`, suite | « AMBIANCE ET DÉTAILS » : `#8b6b36` sur `#eee7dd`, ratio **4,02**, requis **4,5** | Texte seul en `#806332`, ratio calculé **4,56:1**. Le doré dominant `#C9A86A` reste identique. |
| `color-contrast`, Avize | Avertissement établissements/alcool : `#707070` calculé sur `#111111`, ratio **3,81**, requis **4,5** | `text-white/40` devient `text-white/45`, soit environ `#7c7c7c` sur le même fond et **4,52:1**. |
| `color-contrast`, Avize | « QUESTIONS PRATIQUES » : `#8b6b36` sur `#f6f2ec`, ratio **4,42**, requis **4,5** | Texte seul en `#896935`, ratio calculé **4,55:1**. Les trois icônes de la page conservent leur doré initial. |
| `lcp-discovery-insight`, Avize | Image héro préchargée, mais sans priorité de téléchargement explicite | Ajout de `fetchPriority="high"`, sans changer l'image, les dimensions ou la qualité. |
| Diagnostic Chrome complémentaire, accueil | Sélecteur de devise dépourvu de `name` et d'`id`, `FormEmptyIdAndNameAttributesForInputError` | Ajout du seul attribut `name="display-currency"`. Aucun changement de conversion, de prix ou d'affichage. |

Les contrôles Chrome finaux, dans `reports/lighthouse-browser/diagnostics.json`, ne constatent plus d'erreur JavaScript non interceptée, de violation CSP, de requête échouée ou d'image cassée sur les quatre pages. Une première tentative de diagnostic a enregistré l'annulation `ERR_ABORTED` d'un candidat d'image responsive ; elle ne correspondait pas à une image cassée. Le script conserve ces annulations dans les preuves, distingue les annulations du navigateur des erreurs réseau et contrôle indépendamment le chargement effectif des images. La dernière exécution ne comporte aucune requête échouée ou annulée.

## Diagnostics de performance conservés et expliqués

Les scores performance sources sont 99/99/100/100. Leur LCP est compris entre environ **753 et 850 ms**, très inférieur au budget de 2 500 ms : le seuil de 100/100 transformait de faibles variations en échec CI.

Les rapports contiennent aussi des opportunités, détaillées dans l'extraction, qui ne sont pas toutes des erreurs fonctionnelles :

- `redirects` : les anciennes URL `/`, `/la-suite`, `/reservation` passent par leurs redirections permanentes vers `/fr...`, pour environ 168–170 ms dans les rapports sources. Les URL historiques continuent volontairement d'être testées ; aucune redirection SEO supprimée.
- `document-latency-insight` : coût de ces redirections ; Avize ne comporte pas cette chaîne. Pas d'ajout de rendu serveur dynamique pour obtenir un score artificiel.
- `render-blocking-resources` / `render-blocking-insight` : deux CSS locaux, environ 27 Ko transférés, gains estimés 25–64 ms suivant la page. Pas de suppression de styles ou de chargement tardif risquant de changer le rendu.
- `unused-javascript` : environ 96–100 Kio estimés sur la vue initiale. Il s'agit d'une mesure de couverture de ce chargement, pas d'une preuve que les interactions ne nécessitent jamais ces modules. Aucun retrait de validation, d'hydratation, d'accessibilité ou de compatibilité navigateur.
- `legacy-javascript` / `legacy-javascript-insight` : environ 12 Kio de compatibilité dans le bundle de framework (`Array.at`, `flat`, `flatMap`, `Object.fromEntries`, `Object.hasOwn`, `trimStart`, `trimEnd`). Aucune modification du support navigateur ou de la chaîne Next pour les supprimer.
- `uses-responsive-images` : gains estimés de 19 Kio sur l'accueil, 55 Kio sur la suite, 21 Kio sur Avize. Les cadrages, `sizes`, formats et caches d'images existants sont conservés pour respecter le rendu ; la priorité de l'image LCP Avize est corrigée.
- `forced-reflow-insight` : environ 34,4 ms sur la suite et 32,5 ms sur réservation, source non attribuée par les rapports. Sans attribution précise ni dépassement de budget, aucune animation ou fonctionnalité retirée.
- `network-dependency-tree-insight`, Avize : chaîne la plus longue d'environ 123 ms, jusqu'au manifeste PWA. Aucun téléchargement iCal ou service de réservation externe dans cette chaîne.

Ces audits ne sont ni ignorés ni désactivés. Leurs estimations ne sont pas additionnées comme une économie garantie. Aucun gain CPU Vercel n'est déduit d'un score Lighthouse.

## Configuration CI

- Performance **95**, accessibilité **95**, bonnes pratiques **95**, SEO **100**, toujours au niveau `error`.
- Budgets conservés : LCP ≤ **2 500 ms**, CLS ≤ **0,1**, TBT ≤ **200 ms**.
- Trois exécutions par URL, preset desktop et quatre URL historiques conservés. Aucun `skipAudits`, suppression de catégorie ou filtrage de résultats.
- Assertions individuelles supplémentaires à 100 % : contraste, structure ARIA, noms accessibles correspondant au texte, erreurs console et problèmes DevTools. Un score global de 95 ne doit pas cacher leur réapparition.
- CLI épinglé à `@lhci/cli@0.15.1` dans le workflow, comme dans la reproduction locale, au lieu de `0.15.x`.
- Serveur d'audit lancé via `scripts/start-lighthouse-server.mjs` : variables des services externes neutralisées, y compris les noms susceptibles de provenir uniquement des fichiers `.env`. Le site utilise son fonctionnement local isolé. Ce lanceur n'est utilisé ni par `npm start` normal ni par Vercel.
- Le générateur `scripts/release-audit.mjs` lit désormais les seuils dans `lighthouserc.json` ; il ne continue pas d'annoncer artificiellement des objectifs 100/100.

## Vérifications et protections conservées

- **159 tests locaux réussis**, aucun échec ni test ignoré. Nouveaux tests : seuils et budgets, maintien de la désactivation Vercel, CSP par hôte, structure accessible du calendrier, égalité des résultats de validation serveur/navigateur en mode sans JIT.
- **ESLint, TypeScript et build de production relancés après les trois corrections : réussis.** Journaux `reports/contrast-tests.log`, `reports/contrast-lint.log`, `reports/contrast-typecheck.log` et `reports/contrast-build.log`. L'audit i18n et le contrôle release de la passe précédente étaient également réussis.
- **12 mesures Lighthouse sur quatre URL**, puis assertions locales, sans étape d'upload. Résultats détaillés dans `reports/lighthouse-local-summary.json` et `.lighthouseci/`. Le workflow GitHub lui-même n'a pas été relancé, puisque rien n'a été poussé.
- Contrôle Chrome du calendrier : sélection de deux dates avec le clavier, état sélectionné annoncé, deux mois sur bureau, absence de débordement à 390 px ; captures bureau et mobile inspectées. Aucun formulaire de demande soumis, aucun checkout ouvert.
- **547 entrées prérendues**, aucune URL de référence supprimée ; TTL inchangés : 528 à 86 400 s, 11 à 300 s, 8 sans revalidation temporelle. Aucun changement de stratégie de cache, Realtime, cron ou lecture publique des disponibilités.
- Aucun changement aux services de demande/approbation, au webhook Stripe, aux fonctions de synchronisation, aux protections calendaires ou aux cinq migrations déjà appliquées. Le seul changement dans le schéma de validation est son mode d'exécution dans le navigateur, couvert par le test d'équivalence.

La finalisation des contrastes est contrôlée par comparaison avec les deux sources copiées au début de cette intervention : en inversant les trois remplacements de teinte, leur contenu redevient strictement identique. Aucun changement de police, taille, espacement, dimension, disposition ou logique n'est inclus dans cette étape. Les ratios indiqués utilisent la luminance relative sRGB et la composition du blanc à 45 % sur le fond `#111111`.

Les empreintes **SHA-256 des octets** des cinq migrations `202612070045` à `202612070049` et de `vercel.json` ont été relevées avant et après l'intervention : elles sont identiques. Leur diff Git est également vide, et la valeur de désactivation du déploiement de `optimisation-vercel` est toujours `false`. Les preuves temporaires et journaux de cette finalisation sont dans `reports/contrast-*`, exclus du commit.

Les mesures locales ne garantissent pas des scores identiques sur les machines GitHub : les seuils de 95 absorbent une variation raisonnable. La CI mesurera à nouveau au prochain push réalisé par le propriétaire. Les scores desktop ne constituent pas une mesure Lighthouse mobile ; le contrôle mobile réalisé ici porte sur l'affichage et la sélection du calendrier.

Résultats de la série finale, trois exécutions par page, scores médians sur 100 :

| Page | Performance | Accessibilité | Bonnes pratiques | SEO |
|---|---:|---:|---:|---:|
| Accueil | 98 | 100 | 100 | 100 |
| La suite | 98 | 100 | 100 | 100 |
| Réservation | 99 | 100 | 100 | 100 |
| Love Room Avize | 99 | 100 | 100 | 100 |

Toutes les exécutions individuelles atteignent aussi les minima demandés : performance entre 98 et 99, accessibilité, bonnes pratiques et SEO à 100. `color-contrast` réussit sur les douze mesures, sans aucun audit d'accessibilité en échec. `lhci assert` termine avec un code de sortie **0** ; les budgets LCP, CLS et TBT sont satisfaits. Aucune erreur console ni anomalie DevTools relevée par ces rapports. Les preuves finales sont `reports/contrast-lighthouse-summary.json`, `reports/contrast-lighthouse-collect.log` et `reports/contrast-lighthouse-assert.log` ; elles restent locales, hors commit.

## Liste exacte des fichiers à inclure dans le prochain commit

Fichiers existants modifiés :

1. `.github/workflows/performance.yml`
2. `app/(site)/love-room/[ville]/page.tsx`
3. `components/i18n/currency-selector.tsx`
4. `components/i18n/language-selector.tsx`
5. `components/reservation/date-range-picker.tsx`
6. `components/suite/visual-suite.tsx`
7. `lib/booking/validation.ts`
8. `lighthouserc.json`
9. `next.config.ts`
10. `scripts/release-audit.mjs`
11. `tests/release.test.mjs`

Fichiers créés :

12. `scripts/start-lighthouse-server.mjs`
13. `tests/lighthouse-regressions.test.mjs`
14. `docs/lighthouse-pr1-corrections.md`

Cette liste inclut les corrections Lighthouse de la demande précédente, encore non commitées, et les trois ajustements de contraste. Le lanceur de serveur est requis par la configuration CI ; les tests source de non-régression sont utiles et ne sont pas des artefacts générés.

**À exclure de ce commit :** l'intégralité de `.lighthouseci/`, de `reports/` (JSON, HTML, captures, copies de référence et journaux), ainsi que `.next/`, les fichiers `.tsbuildinfo`, tout `.env*`, dump ou sauvegarde. Les cinq rapports suivis dans Git étaient déjà modifiés avant cette intervention : ils sont conservés dans le dossier de travail, sans les recommander au commit. Ne pas utiliser `git add .`.

Les outils ponctuels `scripts/inspect-lighthouse-reports.mjs`, `scripts/probe-lighthouse-browser.mjs` et `scripts/summarize-lighthouse.mjs` restent disponibles localement pour l'investigation, mais ne sont pas nécessaires à l'application, à ses tests source ou au workflow et sont exclus de la liste de commit. Les autres fichiers non suivis déjà présents, notamment `AUDIT-VERCEL-CPU.md`, `OPTIMISATION-VERCEL-FINALE.md` et `ntent vercel.json`, sont conservés et exclus de ce commit ciblé.

## Réexécution locale sans publication

```powershell
npm test
npm run lint
node node_modules/typescript/bin/tsc --noEmit
npm run build
npm run audit:i18n
npm run audit:release
npm exec --yes --package=@lhci/cli@0.15.1 -- lhci collect
npm exec --yes --package=@lhci/cli@0.15.1 -- lhci assert
git diff --check
git diff -- supabase/migrations vercel.json
```

Ne pas utiliser `lhci autorun` pour une reproduction strictement locale : la configuration historique contient une étape d'upload public, conservée dans le workflow. Les commandes utilisées ici se limitent à `collect` et `assert`.
