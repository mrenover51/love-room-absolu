# Simple iCal projection

Imports write external occupations, never commercial reservations. Each provider has one bounded state and at most one unresolved candidate. Existing reservations, payments, customer requests and manual decisions remain authoritative. Public availability, admin calendars, checkout and payment confirmation read the same active projection. Outbound feeds continue to export direct/manual occupations only, to prevent feed echoes.

`ical-simple-install.sql` is the generated, additive **054** installation. It verifies the seven preceding function bodies and the preceding ledger version, creates an inactive projection, and records the exact executed DDL in the migration ledger atomically. Do not execute it through a second migration runner or replay prior migrations. The generator is `scripts/build-ical-simple-install.mjs`; core and operator SQL are its inputs. This manually qualified installation intentionally remains outside automatic migration discovery.

Deployment order:

1. Read the current migration ledger, deployment revision and activation control. An interrupted or uncertain execution must be inspected before any retry.
2. Verify the privately prepared, closed transition manifest against current row metadata, dependencies, source fingerprints and stored snapshots. Use `last_seen_at` for repeated identical snapshots; `observed_at` remains the original observation. Never fetch a provider to perform this check.
3. Install 054 once, with the projection inactive. Deploy the application compatible with the new views. No environment variable or cron schedule changes are required.
4. Call `activate_calendar_simple` as `postgres`, using the qualified private manifest, owner identifier, batch identifier and explicit execution authorization. It locks writers, logically archives only demonstrated technical artifacts, reconstructs the projection and aborts unless occupied days and business rows are unchanged. Historical records remain in their original tables and a reversible archive registry. Rebuilt baseline health is audited separately; download and healthy-sync dates are not fabricated.
5. Verify the committed receipt, public/admin occupation union, unchanged business records and source metadata in read-only mode. Observe the next scheduled cron; do not trigger a validation download.

The operator manifest and production reports contain private operational data and **must not be committed**. Tests use synthetic identifiers, titles, email addresses and source URLs.

Technical removals require two independent daily observations at least 20 hours apart and at most seven disappearing nights. Large losses and empty feeds keep the prior occupations and one candidate. A missing or moved reservation remains protected until expiry or exact explicit cancellation evidence. Core business reservations are never cancelled by iCal. Source changes, invalid input and stale observations fail closed. Cross-source/direct reservation overlaps remain visible. Manual approval before payment and the shared daily download budget remain in force.

For exceptional proven technical changes, `review_calendar_simple_technical` accepts an exact candidate digest and an owner evidence note. It cannot accept a candidate carrying a missing real reservation, owner conflict or reservation overlap. The decision changes technical state only and does not fabricate a healthy-sync date.

Rollback: call `rollback_calendar_simple` as `postgres` with the activation batch, owner and explicit rollback authorization, then deploy the preceding compatible application. Archived originals must still match their recorded state. The rollback preserves all newly received commercial records and refuses to switch if doing so would expose a newly received external occupation. On that refusal, keep the current protected state and prepare a targeted correction; do not restore an old database or force an unsafe switch. Source health remains flagged for review after rollback. Archives and audit records are retained.

Local qualification: `node --test tests/ical-simple-transition.test.mjs`. It exercises an inactive install, ledger conservation, atomic availability equality, preserved business data, malformed/empty/stale input, repeated imports, explicit cancellation, independent technical removals, candidate review, owner decisions, checkout/Stripe guards and safe rollback. It never connects to a provider or a production database.
