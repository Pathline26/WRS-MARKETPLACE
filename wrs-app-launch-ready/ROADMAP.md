# Build And Launch Roadmap

## Phase 1: Stabilize (done in this pass)

- Recover project into a clean workspace.
- Patch frontend null reference crashes.
- Harden backend input handling and webhook verification flow.
- Add `.env.example`, `.gitignore`, backup/admin bootstrap scripts.
- Add deployment checklist.

## Phase 2: Product Hardening (next)

- Add stronger validation for all admin endpoints.
- Add pagination/filtering for large admin datasets.
- Add structured request logging and error IDs.
- Add automated tests for auth, listings, offers, bookings, webhook.

## Phase 3: Data And Scale

- Move JSON file storage to Postgres or Supabase.
- Add migrations and schema versioning.
- Add transactional booking/payment state updates.

## Phase 4: Stripe And Finance

- Add refund/capture sync with Stripe API (not just manual records).
- Add webhook idempotency event store.
- Add payout ledger with reconciliation exports.

## Phase 5: UX And Mobile

- Improve customer flow clarity (posting, offers, payment state).
- Improve collector job board sorting and map/area filters.
- Finalize Capacitor packaging for iOS and Android.

## Phase 6: Deployment + SRE

- Deploy with managed process (PM2/Docker/Platform).
- Add monitoring/alerts and daily off-site backups.
- Add incident runbook and rollback checklist.
