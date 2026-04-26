# WRS Marketplace Prototype

This workspace now contains your recovered prototype from Trash:

- Frontend: [`public/index.html`](/Users/simonbennett/Documents/Codex/2026-04-26-i-want-to-build-an-app/public/index.html) + [`public/app.js`](/Users/simonbennett/Documents/Codex/2026-04-26-i-want-to-build-an-app/public/app.js)
- Backend: [`server.js`](/Users/simonbennett/Documents/Codex/2026-04-26-i-want-to-build-an-app/server.js)
- Config: [`package.json`](/Users/simonbennett/Documents/Codex/2026-04-26-i-want-to-build-an-app/package.json)

## What Is Already Built

- Customer account registration/login
- Job posting with uploads
- Collector bidding flow
- Offer acceptance + Stripe Checkout handoff
- Booking lifecycle (tipping, completion, WTN download)
- Admin payout actions

## Run Locally

1. Copy `.env.example` to `.env` and set real values.
2. Install dependencies:
   - `npm install`
3. Run quick checks:
   - `npm run check`
4. Start:
   - `npm start`

## Immediate Next Steps

1. Create first staff admin key:
   - `BOOTSTRAP_ADMIN_EMAIL=you@example.com npm run bootstrap:admin`
2. Configure Stripe webhook:
   - `/api/stripe-webhook`
   - event: `checkout.session.completed`
3. Create a local backup:
   - `npm run backup:local`

## Notes

- Frontend null-reference bugs were fixed in `app.js` and `public/app.js`.
- Backend hardening was added for:
  - Stripe webhook raw body verification
  - stricter auth/listing/offer input handling
  - safer query-token behavior (WTN download route only)
  - centralized API error handling

## Planning Docs

- Deployment: [`DEPLOYMENT.md`](/Users/simonbennett/Documents/Codex/2026-04-26-i-want-to-build-an-app/DEPLOYMENT.md)
- Roadmap: [`ROADMAP.md`](/Users/simonbennett/Documents/Codex/2026-04-26-i-want-to-build-an-app/ROADMAP.md)
