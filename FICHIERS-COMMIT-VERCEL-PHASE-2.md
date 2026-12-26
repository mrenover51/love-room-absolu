# Fichiers du futur commit — optimisation Vercel phase 2

Liste exacte proposée : 26 fichiers. Aucun staging, commit ou push effectué. Elle comprend la phase 2 locale et la revue horaire, qui conserve le workflow actuel. Le marqueur .gitkeep garantit que le dossier de sortie des scripts isolés existe après un nouveau checkout.

```text
FICHIERS-COMMIT-VERCEL-PHASE-2.md
OPTIMISATION-VERCEL-PHASE-2-FINALE.md
components/assistant/booking-assistant.tsx
components/cro/cro-layer.tsx
components/reservation/date-range-picker.tsx
components/reservation/reservation-engine.tsx
lib/booking/server-pricing.ts
lib/guest-portal/communications.ts
lib/i18n/routing.ts
lib/public/fetch.ts
lib/public/paths.ts
lib/public/single-flight.ts
proxy.ts
reports/phase2/.gitkeep
scripts/audit-fluid-build.mjs
scripts/phase2-audits.mjs
scripts/phase2-benchmark.mjs
scripts/phase2-browser.mjs
scripts/phase2-compare.mjs
scripts/phase2-isolated.mjs
scripts/phase2-public-benchmark.mjs
tests/final-optimization.test.mjs
tests/guest-communications-hourly-review.test.mjs
tests/lighthouse-regressions.test.mjs
tests/phase2-public.test.mjs
vercel.json
```

À exclure de ce commit :

- .github/workflows/guest-communications.yml : aucune modification, fréquence quinze minutes conservée.
- Toutes les migrations SQL, les fichiers .env, données clients et exports de base.
- Les cinq rapports reports/lighthouse.json, performance.json, release-audit.json, security-audit.json, seo-audit.json déjà modifiés avant cette phase.
- Tous les artefacts reports/phase2 sauf le marqueur .gitkeep : ils restent disponibles localement pour revue.
- .next, node_modules, .lighthouseci, les anciens rapports et scripts locaux non suivis, ainsi que le fichier préexistant ntent vercel.json.
- AUDIT-VERCEL-CPU-PHASE-2.md et les anciens rapports d’audit : documents antérieurs à cette phase, à décider séparément.

Ne pas utiliser git add . ou git add -A. Avant staging autorisé, vérifier que les fichiers existent, relire chaque diff et ne sélectionner que cette liste. Le rapport final reste la référence des mesures locales ; l’inventaire réel des communications en attente et la décision de remise en service restent à obtenir séparément. Aucun email réel ne doit servir de test de reprise.
