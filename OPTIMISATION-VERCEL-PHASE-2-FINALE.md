# Optimisation Vercel CPU — phase 2 — rapport final local

24 décembre 2026. Branche : optimisation-vercel-phase-2. Aucun commit, push, merge, déploiement, migration ou changement distant. Aucun paiement, email ou cron réel déclenché. Les tests utilisent des doubles, PostgreSQL PGlite en mémoire et des sous-processus dont les variables des services sont neutralisées. Les fichiers .env ne sont pas modifiés.

## 1. Résultat et décision

Version locale testée : 183 tests réussis (dont 8 ajoutés lors de la revue de fréquence des communications), lint, TypeScript, build de production, audits SEO/langues/schémas/maillage et seuils Lighthouse réussis. Les 547 URL pré-générées sont conservées. Les optimisations sont volontairement limitées aux mécanismes vérifiables ; aucune baisse mensuelle de facturation n’est démontrée. Passer de 190 à 120 minutes sur une même période exigerait 36,8 % de réduction ; les changements ne permettent pas de promettre ce résultat.

**Anomalie à traiter avant publication :** le workflow Guest communications est déclaré actif, mais les cinq derniers runs visibles de l’API GitHub datent des 22-23 novembre 2026. Le dernier est le run 45283257608, schedule, success, créé le 23 novembre à 22:49:09 UTC. L’API annonce 371 runs historiques. Aucun run récent de décembre n’est visible dans cette consultation. Cela ne prouve ni la cause ni l’absence d’envois depuis un autre mécanisme, mais interdit de certifier le fonctionnement actuel des communications. Le workflow n’a été ni déclenché ni réactivé. Examiner la planification et les quotas GitHub ainsi que les journaux de livraison avec le propriétaire ; ne pas assimiler cette absence à une économie réussie.

## 2. Référence et production identifiée

Branche initiale : optimisation-vercel ; commit local ec3b48641865b5223c28c3d8f7ad408143ab20f2. Les cinq rapports déjà modifiés et tous les fichiers non suivis préexistants sont préservés.

L’API GitHub identifie le dernier déploiement Production, 8392390579, au SHA 8c49e6e3dbcc8b6ac115d0cbe77ce3de222890a8. Statut success le 8 décembre à 21:48:41 UTC. Le commit distant et le commit local initial ont exactement le même arbre Git, 6ebb5c7a26e63bb1d87b1a753ec451cf44ddc367. La référence source locale correspond donc au contenu de ce dernier déploiement Production enregistré. Une réaffectation manuelle ultérieure du domaine Vercel n’est pas contrôlée par cette preuve GitHub.

La CLI gh possède un jeton invalide ; les lectures ont finalement utilisé le connecteur et l’API publique GitHub, sans changer l’authentification. Preuves expurgées : reports/phase2/github-evidence.json, deployment-status.json et integrity.json.

Le build de référence est neuf, Next 16.5.1 / webpack, Node 24.15.0. Les guides fournis dans node_modules/next/dist/docs/app/api-reference/file-conventions/proxy.md et app/guides/caching-without-cache-components.md ont été lus avant modification. Les scénarios avant/après emploient les mêmes fixtures ; les mesures Lighthouse utilisent le même Chrome, les mêmes quatre URL et trois runs desktop par URL. Les mesures navigateur et Lighthouse ont parfois coexisté : les quelques millisecondes d’écart ne sont pas des gains de CPU serveur démontrés.

## 3. Modifications et justification

| Modification | Justification | Fraîcheur et protection | Gain attendu | Risque résiduel |
|---|---|---|---|---|
| lib/public/fetch.ts | Partager seulement les GET anonymes identiques et simultanés | Liste fermée de quatre API ; aucune session/conversation ; suppression après succès ou erreur ; disponibilités no-store ; annulation par consommateur jusqu’à fin du corps | Moins d’invocations lorsque les appels se chevauchent | Mémoire temporaire du corps JSON ; aucun gain si les appels sont séquentiels |
| Calendrier public | Nettoyer l’effet et ignorer son ancienne réponse | AbortController et drapeau actif ; pas de réponse antérieure publiée après nettoyage | évite travail devenu inutile | Validation métier toujours indépendante |
| ReservationEngine | Partager l’appel de configuration simultané | Trois tentatives conservées ; contrôle du signal après parsing | Déduplication des montages simultanés | Un remontage ultérieur refait une lecture fraîche |
| Assistant | Mutualiser uniquement pricing et nettoyer son effet | Historique, sessions et messages privés gardent leurs propres appels | évite prix concurrents et mise à jour après fermeture | Aucun partage des conversations |
| CRO | Exclure les réservations dans sept langues ; partager GET ; annuler les devis dépassés | Contrôle du signal avant publication ; ancien devis ignoré ; consentement analytics inchangé | Un appel cro-signals supprimé par chargement de réservation localisée | Bandeau CRO désormais exclu comme sur réservation française historique |
| lib/public/single-flight.ts + server-pricing | Regrouper les lectures simultanées d’une configuration publique ou de règles | Aucun résultat conservé après règlement ; aucune erreur durable ; aucune utilisation dans le repository contractuel | Moins de lectures dans une même instance chaude | Pas de regroupement entre instances |
| server-pricing : import différé du service | Les lecteurs publics n’ont pas besoin du service de mutation à l’initialisation | Service chargé à l’appel explicite de calculateServerPrice | Réduit le graphe d’initialisation statique | Aucun gain de démarrage chiffré isolément |
| lib/i18n/routing.ts | Remplacer recherche et allocations répétées par tables immuables | Même résultat sur sept langues, routes connues et absentes ; section vide reste null | Micro-optimisation mesurée | Ne constitue pas un levier de dizaines de minutes |
| proxy.ts | Exclure uniquement le fichier HTML exact de vérification Google déjà présent dans public | Aucune extension HTML générale exclue ; admin, RSC, prefetch et chemins sensibles conservés | Supprime cette invocation statique spécifique | Faible trafic probable, non mesuré |
| Communications | Charger les paramètres privés seulement lorsqu’un candidat existe | Paramètres non mis en cache publiquement ; logique d’envoi, fréquence et idempotence inchangées | Une lecture settings évitée pour un traitement vide | Exécution distante récente non certifiée |
| vercel.json | Désactiver le déploiement automatique de la branche locale | Crons strictement identiques | Protection de publication | Aucun déploiement effectué |
| Script audit-fluid-build | Retirer les groupes (site) des URL reconstruites | Corrige un faux positif de routes disparues | Fiabilise les tests | Aucun effet en production |

## 4. Cache, invalidation et opérations sensibles

Aucun nouveau cache durable de configuration n’est introduit. La validité au-delà des lectures en cours est donc **nulle** : l’appel suivant relit la source après règlement. Une modification administrative ou un import ne nécessite pas d’invalidation de ce mécanisme. Une lecture déjà en cours peut terminer avec son propre instantané, comme avant ; les opérations sensibles relisent indépendamment les données contractuelles.

Ce choix évite de prétendre couvrir toutes les mutations directes, imports et modifications SQL par une invalidation applicative incomplète. Les caches préexistants des horaires publics et les en-têtes HTTP existants de pricing/CRO sont conservés. Le helper conserve le comportement de cache HTTP de pricing/CRO et utilise no-store pour disponibilités/booking-config. Il ne maintient aucun cache applicatif après réponse, ni dans localStorage ni entre utilisateurs.

Le regroupement serveur est local à chaque instance ; plusieurs instances fonctionnent correctement avec lectures éventuellement dupliquées. Aucun Redis, abonnement ou service n’est ajouté. SupabasePricingRepository.getConfig demeure frais pour ReservationService et les opérations de paiement. Les chemins de soumission/validation, conflits, webhooks, idempotence, remboursements et calendriers ne sont pas modifiés.

booking-flow conserve volontairement sa vérification explicite de disponibilité lors du passage à l’étape suivante ; les messages et vérifications ponctuelles de l’assistant restent propres à la conversation. La validation serveur reste l’autorité. Les appels iCal publics n’existent pas dans le lecteur de disponibilité et aucun n’est ajouté.

## 5. Proxy, dépendances et ISR écartés

Les ressources _next, images, vidéos, fontes et extensions courantes étaient déjà exclues. Une exclusion générale des 404, extensions HTML, requêtes RSC ou prefetch n’a pas été retenue : une URL inconnue ou une navigation Flight peut porter un comportement applicatif. La maintenance garde son contrôle serveur, son cache mémoire de 30 secondes, son regroupement et son repli d’erreur de 5 secondes. L’authentification admin demeure intégralement inchangée.

Les pages éditoriales et touristiques ne sont pas rendues statiques à vie : leur document partagé dépend d’horaires publics administrables utilisés notamment dans les données structurées. Les réglages de réservation et avis ne justifient pas un TTL arbitrairement plus long. Aucun TTL global modifié. Une statification supplémentaire exigerait une séparation des dépendances publiques et une validation d’invalidation hors du bénéfice démontré ici.

Les traces finales des routes pricing/availability/booking-config ne contiennent aucun fichier npm Stripe, React Email/Resend ou iCal. Cela ne constitue pas une comparaison de taille avant/après ; aucune suppression massive de dépendance n’est justifiée. Le client Supabase admin était déjà mutualisé. Aucun index ni SQL modifié.

L’instrumentation de production optionnelle n’est pas ajoutée : son intérêt n’est pas suffisamment établi par un classement réel des routes. Les mesures locales ne génèrent aucun endpoint, écriture SQL ou télémétrie. Une étape ultérieure pourrait activer un échantillonnage désactivé par défaut de 0,1 %, sans paramètres ni données privées, après validation de son surcoût.

## 6. Appels et CPU : résultats et limites

| Scénario | Avant | Après | Interprétation |
|---|---|---|---|
| 100 lots de 5 consommateurs simultanés pricing, mock | 500 appels API, 2500 lectures SQL simulées | 100 appels API, 500 lectures SQL simulées | 400 appels et 2000 lectures simulées évités ; pas des lectures réelles de production |
| Deux appels serveur de config simultanés, fixture | Deux appels repository sans regroupement | Un appel repository | Test réel du wrapper avec repository simulé ; pas une mesure Supabase |
| Disponibilités identiques simultanées | Deux requêtes indépendantes | Une requête ; un appel après règlement en déclenche une nouvelle | Aucun cache persistant ; les dates différentes ne partagent pas de résultat |
| Trois chargements navigateur réservation FR localisée | 3 appels cro-signals | 0 appel cro-signals | 3 appels navigateur évités ; zéro lecture Supabase réelle dans l’environnement neutralisé |
| Communications : aucun candidat | Lecture settings avant recherche | Zéro lecture settings | Une lecture évitable par run vide ; pas de total mensuel extrapolé |

Le benchmark de routage exécute 665000 recherches par lot, sept séries alternées avant/après ; la première sert de chauffe. CPU processus médian local : 156 ms avant, 16 ms après. Durée médiane locale : environ 155,5 ms et 18,0 ms. Le résultat prouve le bénéfice de ce calcul isolé ; rapporté à une recherche par requête, le gain absolu est minuscule. Il ne démontre pas une réduction globale du proxy ou de la facture.

Le benchmark public inclut le coût JS du helper et des réponses HTTP simulées. Les compteurs CPU Windows de ces petits lots sont très quantifiés, avec valeurs nulles possibles. Ils ne permettent pas de conclure à un gain fiable de CPU client. Le JSON brut publie toutes les séries, pas seulement la meilleure. Les économies attendues concernent les handlers évités sous chevauchement, non un calcul hypothétique de facturation. Attente réseau, durée murale et CPU processus sont distincts. En Fluid concurrent, process.cpuUsage englobe les requêtes voisines et n’est jamais le CPU facturé exact d’une requête.

Preuves reproductibles : scripts/phase2-benchmark.mjs ; scripts/phase2-public-benchmark.mjs ; reports/phase2/lookup-benchmark.json ; public-benchmark.json ; tests/phase2-public.test.mjs. Aucun générateur de charge de production n’a été utilisé.

## 7. Validation finale

| Contrôle | Résultat |
|---|---|
| Suite complète | 183/183, dont 24 nouveaux tests sur la phase 2 et sa revue horaire ; aucun ignoré |
| Lint | Réussi |
| TypeScript --noEmit --incremental false | Réussi |
| Build Next de production | Réussi ; voir final-build.log pour les avertissements complets |
| Schémas / maillage | 22 types, 403 fichiers ; 5 clusters, 60 ancres ; réussis |
| SEO statique | 100/100 ; aucune erreur ni avertissement de cet audit |
| Audit international | 77 URL ; sept langues et huit hreflang, canonical, lang, metadata, redirections et noindex validés |
| Release | 16 contrôles automatiques réussis ; cinq recettes externes restent manuelles |
| Routes pré-générées | Même ensemble et mêmes TTL, aucune URL supprimée |
| Maintenance et sécurité | Tests HTML/RSC/prefetch, admin, chemins sensibles, ressources statiques |
| Métier | Tests existants de validation manuelle, conflits, Stripe/idempotence, communications et calendriers, exécutés avec doubles/PGlite |
| Données privées | Aucun changement de cache public sensible ; aucune donnée réelle utilisée |

La première suite de référence faisait 158/159 à cause de sa fixture qui laissait une variable primaire vide masquer une variable de secours simulée. La fixture est corrigée et restaure les quatre variables. Le test SSR du calendrier reçoit aussi la nouvelle dépendance réseau, en interdisant tout fetch pendant le rendu. Le script de comparaison historique des routes échouait sur les groupes de dossiers ; sa correction est distincte des optimisations de production. Aucun échec initial n’est dissimulé : les logs sont conservés.

Les nouveaux tests couvrent : partage simultané, corps de réponse indépendants, non-cache après règlement, annulations indépendantes et dernière annulation pendant le corps, endpoints privés refusés, erreurs/retries, périodes différentes, ancienne réponse calendrier ignorée, devis CRO dépassé ignoré, changement de configuration visible, traitement communications vide, maintien de la maintenance HTML/RSC/prefetch et des matchers admin.

### Lighthouse

Seuils inchangés : performance/accessibilité/bonnes pratiques >=95 ; SEO 100 ; LCP <=2500 ms ; CLS <=0,1 ; TBT <=200 ms et audits spécifiques ARIA/contraste/console. Trois runs desktop par URL avant et après. Les assertions finales passent. Les valeurs suivantes sont les médianes locales :

| URL | Performance avant/après | Accessibilité avant/après | SEO avant/après | LCP avant/après, ms |
|---|---|---|---|---|
| / | 99/99 | 100/100 | 100/100 | 861/861 |
| /la-suite | 100/100 | 100/100 | 100/100 | 811/788 |
| /reservation | 99/99 | 100/100 | 100/100 | 823/829 |
| /love-room/avize | 100/100 | 96/96 | 100/100 | 759/754 |

Les scores d’accessibilité d’Avize, 96, étaient déjà ceux de la référence. Les différences de LCP de quelques millisecondes ne sont pas interprétées comme une amélioration démontrée. Rapports bruts dans baseline/.lighthouseci et final/.lighthouseci ; aucune commande upload exécutée. Le dossier after contient une campagne intermédiaire, pas la version finale.

### Comparaison visuelle

Douze captures avant et finales : accueil FR, suite FR, réservation FR et Avize à 390, 768 et 1350 px. Aucun débordement horizontal ni erreur JS sur ces pages. Titres, canonical et hreflang identiques sur les douze cas. Huit images sont identiques au pixel (tolérance de différence couleur 10), les trois captures réservation différent de moins de 0,04 % et l’accueil mobile de 5,10 %. La différence de texte détectée concerne le bandeau CRO désormais exclu en réservation et l’état initial du panneau de consentement sur la toute première capture mobile. Les composants de consentement et styles ne sont pas modifiés ; ce cas transitoire empêche néanmoins d’affirmer une égalité parfaite des pixels. Ces douze échantillons ne prouvent pas tous les états interactifs du site.

### Routes

- Avant et après : 547 URL, dont 8 entièrement statiques et 539 ISR ; 11 URL à 300 s, 528 à 86400 s, 8 sans revalidation.
- Classification des motifs finaux : {"ISR":47,"static":8,"dynamic":68,"ISR/SSG":20}. Les modèles ISR/SSG ne s’ajoutent pas aux 547 URL ; ce sont deux niveaux de comptage distincts.
- Aucun retrait, ajout ou changement de TTL. Les routes privées et transactionnelles restent dynamiques.

## 8. Communications et crons

Horaires strictement conservés : SEO lundi 05:00 UTC ; Booking/Airbnb quotidien 05:15 UTC ; expiration quotidienne 05:15 UTC. GitHub communications garde */15 * * * *, secret obligatoire et concurrence sérialisée. Aucun doublon de planification communications dans vercel.json. Les 77 invocations Vercel fournies ne représentent pas les runs GitHub.

Le traitement vide évite la lecture privée guest_experience et n’appelle aucun email. Le chargement différé ne change pas la sélection paginée des candidats, les droits d’accès H-48, la reprise des erreurs ou l’idempotence. Les cinq derniers runs historiques consultés sont réussis, mais anciens ; fonctionnement quotidien actuel non certifié. Aucun contenu de réservation ni email n’est exposé.

## 9. Intégrité et fichiers

Aucun fichier préexistant supprimé. Tous les rapports préexistants sont identiques à leur empreinte initiale ; les audits qui les régénèrent en conservent une copie sous phase2/audits puis restaurent les anciens octets. L’intégrité de toutes les migrations, et particulièrement des cinq migrations de décembre, est vérifiée par SHA-256 avant/après. Aucune migration ajoutée ou exécutée.

| Migration protégée | SHA-256 inchangé |
|---|---|
| supabase/migrations/202612070045_manual_approval_and_public_snapshot.sql | 0a0b8934aaaaf138ccb7c884ef9201f91b097f85cc341c59b8d7662cbea9867e |
| supabase/migrations/202612070046_independent_calendar_observations.sql | 3d1a5ebfcc4790fa54ceb988cd6b2e454b3acdcbc6bd977267254790d4f4b365 |
| supabase/migrations/202612070047_analytics_event_deduplication.sql | a88017dda43da0a856dd101554b78a3d7c59a7d289e71a76fd2c4626118e4816 |
| supabase/migrations/202612070048_communications_and_deduplication.sql | 6dd441a00fcc55de1b5e68c1e10fafef9d4ec2ba0ef93fca1f9d176d1bdace8f |
| supabase/migrations/202612070049_stripe_session_binding.sql | 770cba9afad14804dbbe98e773fe51748bed43a4a690fd355198e688dfb960db |

Fichiers préexistants modifiés par cette phase (hors différences déjà présentes à son début) :

- components/assistant/booking-assistant.tsx
- components/cro/cro-layer.tsx
- components/reservation/date-range-picker.tsx
- components/reservation/reservation-engine.tsx
- lib/booking/server-pricing.ts
- lib/guest-portal/communications.ts
- lib/i18n/routing.ts
- proxy.ts
- scripts/audit-fluid-build.mjs
- tests/final-optimization.test.mjs
- tests/lighthouse-regressions.test.mjs
- vercel.json

Les fichiers créés et toutes les preuves sont inventoriés dans reports/phase2/file-manifest.json, généré à partir de la référence SHA-256 initiale. Ce manifeste distingue les sources, scripts/tests et artefacts de mesure. Les centaines de fichiers node_modules, .git et .next sont exclus du manifeste ; .next ne contient que des artefacts régénérés, pas une livraison source.

## 10. Risques, déploiement et retour arrière

Aucune économie réelle mensuelle n’est revendiquée. Le regroupement dépend de la simultanéité et des instances ; il peut apporter peu à faible concurrence. Les vérifications locales ne certifient pas les services réels, la branche par défaut, le domaine Vercel actuellement affecté ou la distribution robots. L’écart d’historique des communications doit être résolu avec le propriétaire avant publication, sans manipulation automatique du workflow.

Après autorisation explicite seulement : examiner le diff par rapport à ec3b486 et les preuves ; décider séparément du traitement des communications ; effectuer un commit des seuls fichiers de cette phase en excluant secrets et artefacts volumineux ; publier sur une branche approuvée avec services de test ; vérifier maintenance/RSC, configuration, langue et réservations ; puis déployer le SHA approuvé sur production. La branche locale reste interdite de déploiement automatique dans vercel.json. Aucun de ces actes n’a été effectué.

Mesure après publication : relever CPU et invocations du seul projet pendant 7-14 jours, même période de facturation et trafic comparable ; distinguer requêtes CDN et invocations ; normaliser CPU par 1000 invocations et conserver proportions robots/cache. Les exports de logs gratuits peuvent être incomplets : ne pas extrapoler un échantillon à un mois sans bornes d’incertitude. Ne pas augmenter le trafic pour mesurer.

Retour arrière après un éventuel déploiement : redéployer le précédent artefact Production approuvé 8c49e6e… via Vercel, après autorisation. Aucune restauration SQL, donnée client ou calendrier n’est nécessaire car aucun schéma ni flux métier n’a changé. Pour annuler uniquement le travail local, rétablir les fichiers listés depuis la référence ec3b486 après sauvegarde du diff ; ne jamais utiliser reset --hard ou supprimer les fichiers préexistants. Un retour arrière ne résoudrait pas l’absence récente de communications déjà constatée avant cette phase.

## Annexe : fichiers créés et reproduction

Sources et utilitaires créés :

- lib/public/fetch.ts
- lib/public/paths.ts
- lib/public/single-flight.ts
- tests/phase2-public.test.mjs
- scripts/phase2-isolated.mjs
- scripts/phase2-audits.mjs
- scripts/phase2-benchmark.mjs
- scripts/phase2-public-benchmark.mjs
- scripts/phase2-browser.mjs
- scripts/phase2-compare.mjs
- OPTIMISATION-VERCEL-PHASE-2-FINALE.md

Les 155 artefacts de mesure créés avant ce manifeste sont listés individuellement dans reports/phase2/file-manifest.json ; ce manifeste est lui-même un nouvel artefact. Aucun artefact préexistant n’a été supprimé ou remplacé durablement.

Commandes locales de reproduction, depuis la racine :

```text
node scripts/phase2-isolated.mjs tests --test tests/*.test.mjs
node scripts/phase2-isolated.mjs lint node_modules/eslint/bin/eslint.js .
node scripts/phase2-isolated.mjs final-build node_modules/next/dist/bin/next build --webpack
node scripts/phase2-isolated.mjs final-typecheck node_modules/typescript/bin/tsc --noEmit --incremental false
node scripts/phase2-isolated.mjs audits scripts/phase2-audits.mjs
node scripts/phase2-benchmark.mjs
node scripts/phase2-public-benchmark.mjs
```

Les scripts de build directs et les quatre contrôles prebuild sont exécutés séparément pour conserver les rapports initiaux. Les benchmarks utilisent uniquement des doubles et n’ont pas besoin de clés. Pour Lighthouse, démarrer le serveur avec le wrapper isolé sur 127.0.0.1:3102 puis exécuter collect et assert avec la configuration locale phase2/final/lhci.json. Ne pas exécuter upload ou autorun avec la configuration racine, qui prévoit un stockage public temporaire. Les serveurs locaux lancés pendant cette phase sont arrêtés.

## Complément — revue de la fréquence des communications (24 décembre 2026)

### Décision : conserver */15 * * * *

La proposition 17 * * * * n’est pas appliquée. Avec le code actuel, sa compatibilité avec toutes les exigences n’est pas démontrée : elle retarde la confirmation finale après paiement et peut supprimer une occasion d’envoi des accès avant l’arrivée, ou une nouvelle tentative avant la fermeture d’une fenêtre journalière. Les quinze minutes actuelles ne garantissent pas non plus un envoi immédiat ou ponctuel, et ne corrigent pas l’arrêt observé depuis novembre. Aucun workflow réel déclenché, réactivé ou modifié ; le fichier YAML local reste identique octet pour octet à la référence.

Les délais ci-dessous sont **théoriques, avec un ordonnanceur ponctuel**. Le minuteur GitHub est en UTC ; les règles métier sont en Europe/Paris. La minute 17 reste la minute 17 en heure de Paris en hiver comme en été. Aucun engagement de délai réel GitHub n’est déduit de ces calculs.

### Confirmation : deux familles d’emails à distinguer

- Réception d’une demande : sendReservationRequestEmail("received") est appelé directement par le service de demande (lib/booking/manual-request-service.ts:42 et :139). L’acceptation avec lien de paiement est aussi envoyée directement (:216), tout comme les refus (:285). Ces appels tentent l’envoi dans le parcours concerné ; les erreurs sont journalisées et absorbées par safelyEmail. Ils ne constituent pas une confirmation finale après paiement et n’ont pas de reprise automatique par la file guest-communications.
- Confirmation finale du séjour payé : le webhook Stripe met la réservation à jour puis appelle **uniquement queueConfirmation** (app/api/stripe/webhook/route.ts:81). queueConfirmation crée/récupère le token et inscrit une ligne confirmation/pending (lib/guest-portal/communications.ts:54-69) ; aucun email n’est envoyé dans cette fonction. L’envoi automatique dépend ensuite du traitement appelé par le workflow. Aucun autre mécanisme automatique d’envoi immédiat de cette confirmation n’a été trouvé dans app/ ou lib/.
- Des voies manuelles existent : sendCommunicationNow dans app/(site)/admin/reservations/[id]/portal-actions.ts:13 et resendReservationEmail dans app/(site)/admin/notifications/actions.ts:2. Elles ne s’exécutent pas toutes seules et ne remplacent pas le workflow.

Exemple testé : paiement/inscription en file à 08:18 UTC, prochaine échéance nominale à 08:30 avec quinze minutes, contre 09:17 avec l’horaire proposé : **12 contre 59 minutes**. Tant que la confirmation finale n’a pas de voie immédiate fiable séparée, ce retard supplémentaire ne peut pas être accepté implicitement. Aucun webhook n’est modifié dans cette revue.

### Conséquences par communication

| Fonction | Dépendance effective | Conséquence d’une heure | Conclusion |
|---|---|---|---|
| Confirmation finale après paiement | Ligne pending puis traitement planifié | Jusqu’à près de 60 min nominales avant premier essai, hors délai GitHub | Changement métier, non retenu |
| Pré-arrivée | J-2 à partir de 10:00 Paris, même date uniquement | Envoi nominal 10:17 au lieu de 10:00 ; reprise tardive susceptible de passer au lendemain et d’être abandonnée | Tolérance métier non établie |
| Portail client | Token créé par queueConfirmation ; page privée force-dynamic, droits évalués à chaque visite | Le portail et le déverrouillage du code ne nécessitent pas le cron si le client possède déjà le lien ; réception du lien par email peut être retardée | Ne pas confondre accès calculé et notification envoyée |
| Notification et instructions d’arrivée | Email access_48h, fenêtre [arrivée - délai configuré, arrivée[ | Notification H-48 nominalement +17 min pour arrivée à 16:00 ; jusqu’à près de 60 min selon heure configurée ; dernier essai peut passer après arrivée | Risque de perte de notification avant arrivée |
| Rappel du départ | Jour du départ dès 08:30 Paris | 09:17 nominal, soit +47 min par rapport à l’heure métier ; horaire départ configurable, aucune garantie de rappel préalable dans tous les cas | Non équivalent |
| Après-départ / avis | J+1 dès 10:00 Paris, cette date seulement | 10:17 nominal ; pas de rattrapage global des jours perdus | Pas de garantie de rattrapage |
| Nouvelles tentatives | next_attempt_at, puis prochain passage, dans la fenêtre encore ouverte | Temporisations d’une minute à une heure arrondies au prochain passage ; occasions d’envoi perdues près des limites | Risque confirmé par test |
| Dernière minute | Selon règles configurées ou création administrative/externe ; pas d’envoi immédiat garanti | Une réservation ou une reprise près de l’arrivée peut dépasser la fenêtre avant le prochain passage | Ne pas supposer que le délai minimum public écarte tous ces cas |

Le délai minimum public par défaut est **un jour** (lib/booking/minimum-advance-days.ts:1) : les tests ne prétendent pas qu’une réservation directe du jour est toujours autorisée. Le contre-exemple principal utilise une **nouvelle tentative d’une réservation ancienne**, donc ne dépend pas de l’autorisation des réservations du jour.

Le portail crée ses droits à la lecture (lib/guest-portal/repository.ts:21-27, lib/guest-portal/eligibility.ts:80-94) : statut confirmé et paiement compatible, H-48 configurable atteint, instant strictement antérieur à l’arrivée, et portail non expiré. Un client doit revisiter/actualiser une page déjà ouverte pour obtenir un nouveau rendu ; ce n’est pas un déverrouillage provoqué par email ou cron. Les instructions et le code du mail access_48h sont construits dans communications.ts:166-209 et emails/templates/guest-communication.tsx:59 et suivantes. Le type access_ready existe dans les modèles et les actions manuelles, mais **n’est pas dans la liste des types automatiques** (communications.ts:110-120) : ne pas compter sur un deuxième mail automatique à l’heure d’arrivée pour compenser une notification manquée.

### Contre-exemples testés et reprises

1. Arrivée le 26 décembre à 16:00 Paris, reprise éligible à 15:18 Paris : quinze minutes permet un essai à 15:30 ; une heure décale à 16:17, hors fenêtre access_48h. La règle now < checkInAt interdit alors l’envoi. Les tests emploient 2032 comme date fictive, pas une réservation réelle.
2. Pré-arrivée en échec, prochain essai éligible à 23:18 Paris le jour J-2 : essai possible à 23:30 avec quinze minutes ; prochain passage horaire à 00:17 le lendemain, où communicationWindowOpen retourne false. Le même mécanisme journalier concerne checkout_reminder et post_stay_review.
3. Les temporisations d’échec sont 60, 120, 240, 480, 960, 1920 puis au maximum 3600 secondes selon attempt_count (communications.ts:233). Ce sont des dates de prochaine éligibilité, pas des appels différés autonomes. La fréquence d’une heure arrondit les petits délais au passage suivant. Pas de plafond global de nombre de tentatives visible ; une confirmation en échec peut rester reprise tant qu’elle reste candidate.

Le workflow refuse les retours autres que 200 (.github/workflows/guest-communications.yml:35), alors que l’API retourne 207 en cas d’envoi échoué (app/api/cron/guest-communications/route.ts:4). Un tel run signale un échec mais ne remet pas en cause les emails déjà envoyés avec succès. Aucun retry immédiat du curl n’est configuré ; la reprise dépend d’un passage ultérieur. Concurrency empêche le chevauchement de ce workflow, pas les actions manuelles ou autres invocations ; les claims en base restent nécessaires.

### Remise en service : risques du stock en attente

**Le stock réel en production n’a pas été lu dans cette revue. Aucun nombre de communications en attente, aucun destinataire et aucun contenu client n’est supposé.** Les constats suivants portent sur le code et sur PostgreSQL PGlite isolé, avec les migrations existantes appliquées uniquement en mémoire.

- La RPC guest_communication_candidates (supabase/migrations/202612070048_communications_and_deduplication.sql:15-29) inclut toutes les réservations encore confirmed portant une confirmation pending/failed non envoyée et dont next_attempt_at est atteint, **sans borne d’ancienneté du séjour**. Le test confirme qu’une confirmation de 2020 peut être candidate en 2032. Le processeur considère confirmation comme due sans vérifier la date du séjour (communications.ts:125-136). Une remise en service peut donc envoyer des confirmations périmées, avec lien vers un portail déjà expiré.
- Une confirmation autrefois envoyée manuellement par resendReservationEmail n’est pas nécessairement marquée sent dans reservation_communications : cette action appelle sendConfirmation et audite l’action sans mettre à jour cette file. Si une ancienne ligne pending y subsiste, un doublon commercial à la reprise est possible. Le claim atomique évite les doubles prises de la même ligne, pas ce rapprochement entre deux voies d’envoi différentes.
- Les lignes avec sent_at non nul sont ignorées ; le claim automatique n’accepte que pending/failed avec prochaine tentative atteinte (communications.ts:124 et :159). processing n’a pas de récupération après expiration de bail visible. Des lignes laissées processing à l’arrêt d’un ancien traitement peuvent donc rester bloquées. cancelled/skipped ne sont pas repris automatiquement.
- scheduled_for n’est pas un garde-fou de sélection/claim : le test SQL prouve qu’une confirmation pending avec scheduled_for dans le futur est déjà candidate si next_attempt_at n’est pas différé. Les files créées par queueConfirmation ont normalement scheduled_for=maintenant ; ne pas utiliser ce champ seul pour mettre en quarantaine une ancienne ligne.
- Les autres communications ne sont pas rattrapées indéfiniment : pré-arrivée uniquement J-2, rappel uniquement jour de départ, avis uniquement J+1 ; accès H-48 seulement avant arrivée. Des messages perdus pendant l’arrêt peuvent donc rester perdus. Une confirmation absente de la file n’est pas créée automatiquement par la boucle de confirmation ; les séjours anciens sans ligne pending/failed ne sont pas sélectionnés pour ce motif.
- Le processeur peut parcourir plusieurs pages de 100 candidats : 100 n’est pas une limite de lot total. Un stock élevé peut provoquer beaucoup d’envois et dépasser les 120 s d’attente HTTP ou les 3 min du job. L’arrêt du client HTTP ne constitue pas une garantie d’arrêt du serveur. L’absence de récupération processing et les erreurs entre envoi et marquage sent exigent une revue avant toute reprise massive.
- Les conditions de statut, paiement et adresse valide restent appliquées ; elles ne suffisent pas à exclure une confirmation ancienne pour une réservation toujours confirmed et paid. Aucune clause n’est retirée ou affaiblie.

### Contrôle préalable conseillé, sans exécution dans cette phase

Avant toute remise en service, obtenir un état **agrégé en lecture seule**, sans email, token ni donnée client : nombres par type/statut, ancienneté des séjours liés, nombre de confirmations non envoyées après départ, processing anciens, prochain essai futur et incohérences sent_at/statut. Recouper ensuite, avec accès autorisé au prestataire, les éventuels envois manuels et les lignes encore pending. Ne pas déclencher workflow_dispatch comme simple test : ce serait un vrai traitement du stock.

Toute décision de reclasser, annuler, renvoyer ou marquer une ligne nécessite une autorisation distincte et une revue métier. Une remise en service sûre n’est pas certifiable sans cet inventaire et cette décision. Aucune requête SQL de production, migration, correction de file ou tentative d’envoi n’a été exécutée ici.

### Tests et périmètre de cette revue

Nouveau fichier : tests/guest-communications-hourly-review.test.mjs. **8/8 tests ciblés, 183/183 tests complets et lint réussis.** Preuves : reports/phase2/hourly-review.log, hourly-full-tests.log, hourly-lint.log. Tests SQL exclusivement PGlite en mémoire, emails remplacés par des doubles qui échoueraient s’ils étaient invoqués par queueConfirmation. Les tests de calendrier sont des simulations de ticks UTC, pas des exécutions GitHub.

Aucun fichier applicatif ni workflow n’a été modifié dans ce complément : seuls tests, documentation et artefacts locaux sont ajoutés/mis à jour. Le build, TypeScript et Lighthouse de la phase précédente portent toujours sur les mêmes octets applicatifs ; ils n’ont pas été relancés pour des ajouts de tests/documentation. Les cinq migrations restent identiques. La liste exacte du futur commit est préparée dans FICHIERS-COMMIT-VERCEL-PHASE-2.md, sans staging ni commit.

La proposition horaire ferait passer théoriquement 96 à 24 appels par jour (-72, soit -75 % des passages), **si la planification fonctionnait**. Ce n’est ni une mesure de CPU ni une économie réelle actuelle : aucune exécution automatique récente n’est observée. Le gain ne justifie pas les pertes de fenêtre et retards identifiés.
