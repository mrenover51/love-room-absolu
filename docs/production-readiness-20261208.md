# Rapport définitif de préparation — 8 décembre 2026

## Décision

Version locale préparée pour mise en production **sous réserve des contrôles manuels bloquants ci-dessous**. Aucun accès distant n'a été utilisé pour appliquer du SQL, payer, envoyer un message, fusionner ou déployer. Sauvegarde et application SQL sont à la charge du propriétaire. Aucun nouveau travail sur Docker ou l'authentification PostgreSQL.

Ce document complète les conclusions existantes de `OPTIMISATION-VERCEL-FINALE.md` et `AUDIT-VERCEL-CPU.md`. Il prévaut sur leurs instructions de transition. Les risques disponibles sont ceux consignés dans ces fichiers ; le précédent prompt complet n'est pas présent dans cette session. Les vérifications locales ne certifient pas l'état réel de Supabase, Stripe, Resend, GA4 ou Vercel.

## Vérifications réussies

- Les cinq migrations s'exécutent dans PostgreSQL embarqué PGlite après toutes les migrations historiques. Les requêtes opérateur avant/après sont exécutées aux dix frontières correspondantes dans un test dédié.
- Les RPC sensibles sont `security definer`, avec `search_path` vide et qualification des tables. Les RPC introduits/remplacés sont interdits à `public`, `anon`, `authenticated`, et autorisés à `service_role`. Le trigger n'est pas exposé comme RPC public. Les colonnes de preuve restent dans des tables existantes protégées par RLS ; leur politique réelle reste à vérifier sur Supabase.
- Demande publique : statut `new`, aucun checkout direct ; le service et la route refusent le paiement instantané. Attestation manuelle administrative ou synchronisation valide obligatoire avant acceptation ; preuve et audit atomiques ; preuve récente à la création du séjour.
- Le tarif conservé dans la demande est rapproché du montant de réservation ; création SQL sous verrou commun avec les confirmations et imports. Les chevauchements SQL sont revérifiés au paiement, session Stripe liée à la réservation, webhook signé et événements dédupliqués.
- Confirmation : réservation payée, miroir calendrier, demande confirmée et email en file sont désormais atomiques. Une panne de la file annule toute la transition SQL ; une nouvelle tentative peut réussir. Une relance après succès ne crée pas une deuxième confirmation.
- Les lectures publiques de disponibilité utilisent uniquement l'instantané SQL anonymisé. Aucun appel de téléchargement ou parsing iCal dans ce lecteur. Le test charge le lecteur avec une seule dépendance d'accès aux données, le RPC, et vérifie cet appel. Les imports restent accessibles uniquement via administration ou secret cron. Les pages, devis, signaux CRO et assistant passent par les lecteurs existants sans téléchargement public.
- Les blocs persistés sont conservés en cas de panne externe ; flux vide/suspect protégé, deux observations de disparition espacées de quinze minutes, imports inchangés sans réécriture métier. Le verrou commun protège les changements persistés, sans prétendre verrouiller Booking/Airbnb.
- Communications : sélection paginée, statut atomiquement revendiqué, absence d'envoi automatique déjà marqué envoyé, clé d'idempotence fournisseur, backoff, règles Europe/Paris et H-48 testées. La confirmation en file peut être reprise même si le webhook a échoué ensuite.
- Crons : synchronisation et expiration quotidiennes à 05:15 UTC ; SEO le lundi à 05:00 UTC ; communications GitHub toutes les quinze minutes. Authentification obligatoire. Le workflow détecte désormais aussi les échecs partiels HTTP 207.
- Analytics : consentement, regroupement des événements, déduplication UUID, masquage des chemins privés, suppression des query strings, référent réduit à son origine, métadonnées autorisées. GA désactivé sur les chemins sensibles identifiés ; contrôle réel des réglages GA4 requis.
- Cache/CPU : 547 entrées prérendues, dont 528 à 86 400 secondes, 11 à 300 secondes et 8 sans revalidation temporelle. Aucun ancien chemin prérendu supprimé. Lectures publiques SQL bornées, synchronisations mutualisées par instance, Realtime regroupé, exports paginés avec contre-pression, communications ciblées. Aucune nouvelle source importante évitable identifiée dans les chemins vérifiés ; aucune économie CPU chiffrée sans mesures Vercel.
- SEO/HTTP : 537 anciennes URL publiques contrôlées, 527 réponses 200 et 10 redirections 308 conservées. Recherche `noindex`, langues, erreurs 404 et protections HTTP vérifiées par les scripts existants. Aucune modification du rendu, des styles ou des contenus publics dans cette finalisation.

## Corrections de cette finalisation

1. Migration 049 : confirmation de la demande et insertion de l'email dans la transaction du paiement ; refus explicite d'une session Stripe nulle ou vide ; migration entièrement transactionnelle.
2. Migration 046 : droits explicites sur le RPC remplacé, sans dépendre des ACL héritées.
3. `ensureGuestPortalToken` : écriture conditionnelle sur token nul, réutilisation du token gagnant en concurrence, remontée des erreurs de lecture et absence de faux succès sans ligne mise à jour. Une confirmation et un cron concurrents ne rendent plus caduc le lien que l'autre vient de préparer.
4. Instrumentation : chemin voyageur anonymisé et retrait des messages d'erreur arbitraires susceptibles de contenir une URL privée. Classe d'erreur, digest et route restent disponibles ; les journaux techniques de plateforme doivent aussi être contrôlés.
5. Workflow communications : HTTP 207 devient un échec visible dans GitHub Actions, même si `curl --fail` le considère comme succès HTTP.
6. Onze fichiers SQL de contrôle en lecture seule et tests de leur exécution, plus tests de concurrence token, confidentialité des erreurs et rollback de confirmation.
7. Migration 049 : suppression du seul miroir direct de la réservation lors d'une transition vers `cancelled` ou `refunded`. Un remboursement partiel conserve ce miroir ; les fermetures manuelles et les blocages externes sont préservés. Ces cas sont testés. Aucun ancien bloc n'est supprimé par backfill : l'inventaire signale les miroirs historiques à examiner et à débloquer manuellement seulement après rapprochement.

## Tests réalisés

Commandes locales exécutées et journaux dans `reports/readiness-*` :

| Contrôle | Résultat |
|---|---|
| `npm test` | 155 tests réussis, aucun échec ni test ignoré |
| `node node_modules/typescript/bin/tsc --noEmit` | réussi |
| `npm run lint` | réussi |
| `npm run build` | réussi, avec précontrôles schémas, maillage, SEO et performance |
| `npm run audit:i18n` | réussi |
| `npm run audit:release` | 16 contrôles automatiques réussis, 5 intégrations manuelles |
| `node scripts/final-build-summary.mjs` | 547 entrées, aucune suppression de la référence |
| `node scripts/final-http-checks.mjs` | smoke tests et 537 anciennes URL réussis |

Le serveur des smoke tests est local et ses variables de services externes sont neutralisées par le script. PGlite utilise des coquilles Auth/Storage, sans exercer les extensions `pgcrypto`/`btree_gist` de production. Il ne valide ni les ACL réelles du projet ni les verrous entre connexions concurrentes d'un Supabase distant. Les tests de token utilisent un dépôt simulé. Le build conserve les avertissements `metadataBase` déjà documentés ; le contrôle HTTP ne trouve pas de canonical `localhost:3000` dans les URL vérifiées. Les warnings Node de typage de modules de tests ne sont pas des échecs.

Le contrôle visuel par comparaison de captures, la recette tactile/clavier et le paiement complet dans un navigateur connecté ne sont pas certifiés par ces tests HTTP : ils restent dans la recette manuelle. L'absence de changement JSX/CSS public dans cette finalisation limite le risque visuel sans remplacer cette recette.

## Ordre exact des migrations et contrôles

Répertoire des contrôles : `supabase/manual/release-20261208/`. Tous les fichiers de contrôle sont en lecture seule ; ne pas concaténer migrations et contrôles dans une seule exécution. Exécuter avec le propriétaire de la base dans SQL Editor, conserver les résultats dans un emplacement privé. Ne jamais copier les secrets dans Git ou les tickets.

1. Exécuter `000-inventory.sql` **avant toute migration** et rapprocher chaque dossier actif avec Stripe. Les champs privés ne sont pas exportés par cet inventaire.
2. Exécuter `045-before.sql`, puis **`supabase/migrations/202612070045_manual_approval_and_public_snapshot.sql`**, puis `045-after.sql`.
3. Exécuter `046-before.sql`, puis **`supabase/migrations/202612070046_independent_calendar_observations.sql`**, puis `046-after.sql`.
4. Exécuter `047-before.sql`, puis **`supabase/migrations/202612070047_analytics_event_deduplication.sql`**, puis `047-after.sql`.
5. Exécuter `048-before.sql`, puis **`supabase/migrations/202612070048_communications_and_deduplication.sql`**, puis `048-after.sql`.
6. Exécuter `049-before.sql`, puis **`supabase/migrations/202612070049_stripe_session_binding.sql`**, puis `049-after.sql`.
7. **Déployer l'application seulement après la réussite des cinq étapes SQL.**

Tous les champs `must_be_true` doivent être vrais ; `must_be_false` faux. Avant première application, les recherches de nouvelles colonnes doivent être vides. Les requêtes de définitions peuvent être vides pour les RPC nouveaux. Les compteurs `to_investigate` doivent être expliqués dossier par dossier ; ils ne sont pas une autorisation de correction automatique. Après 045, aucune preuve historique ne doit avoir été inventée pendant la transition gelée. Toute anomalie suspend la suite. Les contrôles structurels ne remplacent pas la recette fonctionnelle.

Les précontrôles exportent les définitions et ACL antérieures des fonctions à conserver pour retour arrière. Vérifier également l'absence de doublons sur toute colonne nouvelle déjà présente si un essai précédent a été effectué ; arrêter et comparer au schéma attendu plutôt que relancer aveuglément. Les cinq fichiers représentent une première application ordonnée, pas un script universellement rejouable : 045 et 049 créent des triggers sans `IF NOT EXISTS`. Chaque fichier a sa transaction ; une erreur annule ce fichier. En SQL Editor, exécuter `ROLLBACK;` après une transaction avortée avant de reprendre. Une base volumineuse peut nécessiter une fenêtre plus longue pour les index non concurrents de 047/048 ; ne pas tuer arbitrairement une session de production.

Ne pas rejouer toutes les migrations historiques. Si application manuelle, consigner noms, sommes SHA-256, heure, opérateur et résultats. Ne pas insérer artificiellement une entrée dans `supabase_migrations.schema_migrations` sans rapprocher la convention réelle du projet ; réconcilier cet historique avant un futur `supabase db push`.

## Procédure de production et transition

1. **Préproduction isolée** : restaurer une copie autorisée de la base, anonymiser les données personnelles, désactiver les envois réels et les crons, utiliser Stripe test et une boîte email de recette. Appliquer exactement les cinq fichiers et leurs contrôles. Vérifier les extensions et rôles Supabase réels. Valider tous les scénarios ci-dessous avant la fenêtre de production.
2. **Figer la version** : créer le commit candidat sur une branche dédiée, enregistrer son SHA et les empreintes des cinq SQL. Identifier le SHA/déploiement antérieur et préparer une version de repli qui conserve l'interdiction de checkout direct et les nouvelles preuves. Aucun push avant vérification des déclencheurs GitHub/Vercel ; un push peut provoquer un déploiement automatique selon la branche.
3. **Sauvegarde par le propriétaire** : exporter schéma, données et objets nécessaires, vérifier date/taille/empreinte, et surtout tester une restauration dans une base isolée. Inclure les paramètres de production et les définitions/ACL des fonctions remplacées dans une sauvegarde privée. Ne pas placer le dump dans le dépôt. La sauvegarde seule sans restauration validée n'est pas un feu vert.
4. **Geler les écritures métier** : bloquer les nouvelles demandes et acceptations, arrêter les tâches planifiées et imports manuels sur l'ancienne version. Une page de maintenance publique seule ne suffit pas : vérifier que les routes API et les sessions admin ne peuvent plus créer de réservation. Ne pas désactiver les protections SQL pour faciliter la transition.
5. **Drainer les paiements** : exécuter l'inventaire, rapprocher les sessions et PaymentIntents dans Stripe, traiter les webhooks déjà reçus. Choisir la voie simple : attendre la clôture de tous les anciens liens `accepted`/`pending_payment` et de tous les paiements asynchrones/en cours. Aucun lien ancien ne doit rester utilisable au changement de version. Si nécessaire, le propriétaire expire explicitement les seules sessions encore impayées après rapprochement et réémet ensuite des demandes réellement vérifiées dans la nouvelle version. Ne jamais marquer payé/annuler/rembourser automatiquement pour vider l'inventaire. Aucun backfill fictif de `verified_at`/`verified_by`.
6. **Suspendre le traitement des webhooks pendant la coupure** : après drainage, faire retourner une erreur temporaire par le point d'entrée pendant les migrations, afin que Stripe puisse réessayer ; ne pas répondre 200 sans traitement et ne pas supprimer un événement. Vérifier l'absence de paiement en vol avant de commencer. Toute session non réconciliée bloque la coupure, car l'ancien webhook et le nouveau trigger sont incompatibles pour des dossiers non prouvés.
7. **Appliquer manuellement les cinq migrations dans l'ordre ci-dessus**, sous gel des écritures, contrôler après chacune, conserver les preuves. L'ancienne application ne doit pas servir de nouvelles acceptations entre 045 et le déploiement. Si une étape échoue, rester en maintenance et diagnostiquer ; ne pas déployer avec un schéma partiel.
8. **Déployer le commit candidat autorisé par le propriétaire**, puis contrôler domaine, variables, disponibilité, connexion admin et retour Stripe. Réactiver le webhook vers cette version et vérifier/rejouer les événements en attente depuis Stripe. Ne rouvrir ni demandes ni acceptations avant les contrôles critiques.
9. **Recette production contrôlée** : vérifier les pages et le calendrier public, puis un dossier autorisé de bout en bout avec le propriétaire. Un test live implique un vrai paiement et ne doit pas être confondu avec la recette Stripe test isolée. Vérifier confirmation unique, blocage calendrier, email, export iCal anonyme, import manuel et absence de conflit. Tout montant/remboursement éventuel est décidé par le propriétaire.
10. **Réactiver une seule source par tâche** : crons Vercel aux cadences du fichier, workflow communications GitHub avec secret correct et URL de production. Ne pas doubler le workflow par un cron Vercel. Vérifier l'horaire UTC et les fenêtres Europe/Paris, les statuts 200/207 et les logs sans secret. Réouvrir demandes/acceptations après feu vert.
11. **Surveiller** : erreurs webhook, paiements non rapprochés, confirmations manquantes, communications `failed`/`processing`, conflits et âge des instantanés ; comparer CPU/invocations/lectures à trafic équivalent après 24–72 h puis sur une semaine. Conserver les preuves du commit et du schéma effectivement servis.

## Plan de retour arrière

- Si l'échec arrive avant application SQL : garder la version précédente et annuler la fenêtre, sans modifier la base.
- Si un fichier SQL échoue : sa transaction doit être annulée ; conserver les migrations antérieures déjà validées, rester en maintenance. Ne pas relancer 045 si elle est déjà appliquée. Privilégier la correction en avant et la reprise à l'étape exacte.
- Après application SQL : **ne pas simplement restaurer l'ancien déploiement**. Il peut créer des paiements sans preuve et ne sait pas exploiter les nouveaux garde-fous. Revenir uniquement à la version de repli compatible préparée, garder le checkout direct fermé et conserver colonnes de preuve, audits, sessions et file de communications.
- Les commentaires historiques de rollback dans les migrations sont des repères de définitions, pas une procédure autonome autorisée. Restaurer les anciennes fonctions de 046/049 ferait perdre respectivement la protection d'observations indépendantes et la liaison de session/file atomique : uniquement sous maintenance après analyse et rapprochement financier. Ne pas supprimer triggers/colonnes pour faire fonctionner l'ancienne application.
- Ne pas supprimer automatiquement les index/colonnes additifs ; aucun script destructif de downgrade n'est fourni. Si une restauration complète est nécessaire, restaurer d'abord en base isolée, rapprocher tous les paiements et écritures arrivés depuis la sauvegarde, puis organiser une nouvelle coupure approuvée. Un retour au dump ancien sans réconciliation perdrait des réservations et des paiements. Garder les événements Stripe en attente pour reprise contrôlée.
- Conditions de réouverture après repli : paiements rapprochés, disponibilité correcte, aucune acceptation non vérifiée, une seule file email, anciens tokens et liens clients encore valides.

## Vérifications manuelles restantes et risques résiduels

**Bloquants avant mise en production :**

- Supabase : restauration testée, schéma/ACL/RLS réels, droits `anon`/`authenticated` refusés sur chaque RPC sensible, fonctions utilisables par le seul serveur, cinq pré/postcontrôles satisfaits. Tester en préproduction deux acceptations simultanées sur les mêmes dates, import concurrent et paiement concurrent ; un seul séjour direct doit être confirmé.
- Stripe : signature invalide refusée ; bonne session payée confirmée une seule fois ; doublon/rejeu sans double email ; mauvaise session refusée ; dates devenues occupées signalées sans confirmation ; remboursement total/partiel et expiration rapprochés avec disponibilité et statut de demande. Traiter manuellement un paiement encaissé mais refusé pour conflit : l'erreur webhook ne rembourse pas automatiquement.
- Transition : **zéro ancien lien de paiement ou paiement en cours non réconcilié**. Les dossiers historiques sans preuve sont volontairement refusés par les nouveaux garde-fous. Il n'existe pas de migration automatique des preuves.
- Calendriers : vérifier les vraies URL et sources activées, instantané après import, export site → Booking/Airbnb et retour ; une consultation publique répétée ne doit ajouter aucune ligne `sync_logs` ni modifier `calendar_sources.last_sync`. Noter ces valeurs avant/après des visites au calendrier, devis et assistant ; les journaux réseau navigateur seuls ne prouvent pas l'absence de téléchargement serveur. Réaliser le test sans cron/import simultané pour l'attribution.
- Communications : boîte de recette, H-48 réel incluant changement d'heure, confirmation, pré-arrivée, départ et avis, fournisseur/délivrabilité/secret webhook Resend. Contrôler les lignes `processing` anciennes : une interruption du worker après revendication n'a pas de reprise automatique par bail. Après rapprochement avec Resend et sa fenêtre d'idempotence, décider manuellement de la remise en file ; aucune réémission aveugle. Les emails de demande/rejet/expiration sont envoyés directement avec journal d'erreur, sans file durable : vérifier leur réception et prévoir reprise opérateur.
- GA4 : désactiver la mesure automatique des changements d'historique et les collectes automatiques susceptibles de lire URL/query/formulaires ; ne pas installer un deuxième tag via GTM. Dans DevTools, tester refus/acceptation/retrait du consentement et navigations SPA vers portail, succès Stripe et admin : aucune URL brute, token, email ni session de paiement dans les requêtes de collecte. Contrôler DebugView, les destinations, audiences et paramètres personnalisés. Ne pas transmettre de capture contenant un vrai token. Vérifier aussi Plausible/Meta si configurés.
- Visuel/SEO : recette mobile et bureau, clavier, formulaire de demande, admin de vérification, recherche et pages dans les sept langues ; canonical/hreflang, partage social et pages privées `noindex`. Comparer les captures aux écrans de référence disponibles chez le propriétaire. Les réponses HTTP et tests de code ne remplacent pas cette validation visuelle.

**Risques à accepter/surveiller :**

- iCal périodique n'offre pas de verrou interplateformes ; une vente externe entre vérification et paiement reste possible. L'import quotidien peut être ancien ; l'attestation manuelle exige un véritable contrôle des plateformes. Ne pas interpréter `synchronizedAt` comme une synchronisation à chaque visite.
- Aucune mesure distante de Fluid Active CPU. Le cache éditorial quotidien et les lectures SQL fraîches des disponibilités sont conservés volontairement ; les limites mémoire et la mutualisation sont propres à chaque instance.
- L'audit de dépendances précédemment enregistré signale 8 alertes élevées de production et 0 critique (`reports/final-dependency-audit.json`). Aucun nouvel audit réseau ni mise à jour forcée dans cette finalisation ; refaire l'analyse d'exploitabilité et valider ce risque avant publication. Le fichier historique ne constitue pas un résultat de sécurité au 8 décembre.
- Les URLs de portail sont des secrets porteurs, conservés en base pour servir le client. Vérifier les accès aux logs Vercel/proxy/monitoring et leur rétention : le masquage applicatif ne contrôle pas les journaux gérés par des tiers. La rotation volontaire d'un token invalide les anciens liens et relève de l'administration.
- Les compteurs promotionnels et certains effets secondaires historiques du webhook ne sont pas une transaction distribuée avec Stripe/Resend. Rapprocher les promotions et les paiements lors de la recette ; ne pas annoncer une garantie d'envoi exactement une fois au-delà des protections présentes.

## Commandes Git à exécuter par le propriétaire

Revoir d'abord le diff et les fichiers non suivis déjà présents. Les commandes suivantes ne fusionnent pas et ne déploient pas ; ne pas ajouter `.env*`, dump ou logs contenant des données privées.

```powershell
git status --short
git diff --check
git diff --stat
git switch -c preparation-production-20261208
git add -- supabase/migrations/202612070046_independent_calendar_observations.sql supabase/migrations/202612070049_stripe_session_binding.sql
git add -- supabase/manual/release-20261208 scripts/prepare-readiness-sql.mjs docs/production-readiness-20261208.md
git add -- instrumentation.ts lib/guest-portal/repository.ts .github/workflows/guest-communications.yml
git add -- tests/final-postgres.test.mjs tests/final-optimization.test.mjs tests/postgres-fixture.mjs tests/guest-communications-cron.test.mjs
git diff --cached --check
git diff --cached
git commit -m "Secure production cutover and atomic booking confirmation"
git rev-parse HEAD
Get-FileHash supabase/migrations/20261207*.sql -Algorithm SHA256
```

Les migrations 045, 047 et 048 sont déjà suivies dans le commit existant `a94b0fb` ; ne pas les recréer sous de nouveaux numéros. Les rapports historiques non suivis sont conservés ; les ajouter seulement après revue explicite. Aucun `git push`, merge vers `main`, `supabase db push` ou déploiement Vercel n'a été exécuté. Si la branche proposée existe déjà, choisir un nom libre. Le push et la fusion éventuels attendent le feu vert manuel et le contrôle des automatismes de déploiement.
