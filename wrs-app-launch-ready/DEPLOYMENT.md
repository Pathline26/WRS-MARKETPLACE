# Deployment Guide

## 1. Prepare Environment

1. Copy `.env.example` to `.env`.
2. Set real values for:
   - `JWT_SECRET` (32+ chars)
   - `ADMIN_KEY`
   - `STRIPE_SECRET_KEY`
   - `STRIPE_WEBHOOK_SECRET`
   - `DOMAIN`
   - `ALLOWED_ORIGINS`
3. Keep `NODE_ENV=production` in live.

## 2. Install and Run

1. Install dependencies:
   - `npm install`
2. Run validation check:
   - `npm run check`
3. Start server:
   - `npm start`

## 3. Stripe Web hook

1. Configure endpoint:
   - `https://your-domain.com/api/stripe-webhook`
2. Subscribe to:
   - `checkout.session.completed`
3. Copy Stripe signing secret to `STRIPE_WEBHOOK_SECRET`.

## 4. Security Checklist

1. Use HTTPS only.
2. Restrict `ALLOWED_ORIGINS` to trusted domains.
3. Rotate `ADMIN_KEY` and any admin API keys regularly.
4. Store backups outside server disk (cloud bucket or secure vault).
5. Restrict server file permissions for `data/`, `uploads/`, `wtns/`.

## 5. Operations Checklist

1. Run local backup script daily:
   - `npm run backup:local`
2. Create owner admin account once:
   - `BOOTSTRAP_ADMIN_EMAIL=you@example.com npm run bootstrap:admin`
3. Monitor:
   - `/health`
   - error logs
   - Stripe webhook delivery dashboard
