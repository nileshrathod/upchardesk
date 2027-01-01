# UpcharDesk — Clinic Management Simplified

UpcharDesk is a multi-tenant, bilingual (**English** & **ગુજરાતી / Gujarati**) clinic management SaaS platform for independent doctors and multi-doctor clinics in India, engineered to run on **Cloudflare Workers + Cloudflare D1**.

## Architecture Overview

- **Single Cloudflare Worker (`worker/index.ts`)**: Serves both the Hono REST API (`/api/*`) and the built React SPA static assets (`dist/` via `env.ASSETS` with `run_worker_first: ["/api/*"]` and SPA fallback for client routes such as `/book/:publicId`).
- **Frontend**: React 19, TypeScript, Tailwind CSS v4 (Light / Dark / System mode + per-clinic white-label themes & logos), Recharts, QR code generation, and jsPDF + HarfBuzz Canvas A4 Gujarati/English PDF export.
- **Database**: **Cloudflare D1** (`DB` binding → `upchardesk-db`) with 7 ordered SQL migrations (`migrations/0001`–`0007`), including idempotent reference data (`roles`, `permissions`, `role_permissions`, `subscription_plans`, `plan_entitlements`) and zero demo users in production.
- **Scheduled Jobs**: Cloudflare Workers Cron Trigger (`*/15 * * * *`) dispatching durable `notification_jobs` + manual on-demand recovery endpoint (`POST /api/notifications/process`).
- **Local Development**: Node.js 22 (`server.ts`) wrapping the exact same Hono app with `LocalSqliteD1Adapter` (`node:sqlite`, strictly excluded from the Cloudflare Worker bundle).

---

## Local Development Setup

1. **Install dependencies**:
   ```bash
   bun install --frozen-lockfile
   # or: npm install
   ```
2. **Copy environment placeholders** (never commit `.env` or `.dev.vars`):
   ```bash
   cp .env.example .env
   ```
3. **Run locally** (port `3000`; automatically applies `migrations/0001`–`0007` and seeds two isolated dev clinics in development mode):
   ```bash
   npm run dev
   ```
4. **Run automated tests, type-check, and production build**:
   ```bash
   npm run lint
   npm test
   npm run build
   ```
5. **Validate Cloudflare Worker bundle & D1 migrations locally** (non-destructive):
   ```bash
   npm run db:migrate:local
   npm run cf:dry-run
   ```

---

## Cloudflare Workers + D1 Production Deployment (`workers.dev`)

`wrangler.jsonc` is pre-configured for the existing D1 database:

- **Worker name**: `upchardesk`
- **D1 binding**: `DB`
- **D1 database name**: `upchardesk-db`
- **D1 database ID**: `527b54db-843e-42a0-a037-37666ba095ab`
- **Routing**: `workers_dev: true` (deploys directly to `https://upchardesk.<your-subdomain>.workers.dev` without requiring a custom domain)

### 1. Authenticate Wrangler
```bash
npx wrangler login
```

### 2. Set Required Production Secrets in Cloudflare
Never commit secrets to GitHub or `wrangler.jsonc`. Configure them via Wrangler:

```bash
# Required: random 32+ char secret for session & prescription approval HMAC signing
npx wrangler secret put SESSION_SECRET --env production
```

**Optional secrets** (leave unset until ready to enable live Meta WhatsApp Cloud API or Email — the app starts safely and runs all core clinic & QR booking workflows without them, and never falsely marks WhatsApp messages as sent):

```bash
# Required ONLY when enabling live WhatsApp Cloud API (must be >= 32 random chars for AES-256-GCM token encryption)
npx wrangler secret put WHATSAPP_CREDENTIALS_KEY --env production
npx wrangler secret put WHATSAPP_APP_SECRET --env production
npx wrangler secret put WHATSAPP_VERIFY_TOKEN --env production

# Optional: set after first deploy to your workers.dev or custom origin for absolute QR/webhook links
npx wrangler secret put APP_URL --env production

# Optional: external transactional email / payment webhooks
npx wrangler secret put EMAIL_API_KEY --env production
npx wrangler secret put PAYMENT_WEBHOOK_SECRET --env production
```

### 3. Apply Migrations to Remote Cloudflare D1 (`upchardesk-db`)
```bash
npm run db:migrate:prod
# Equivalent:
# npx wrangler d1 migrations apply upchardesk-db --env production --remote
```

### 4. Build & Deploy to Cloudflare Workers
```bash
npm run cf:deploy
# Equivalent:
# npm run build && npx wrangler deploy --env production
```

### 5. Post-Deploy Verification (`workers.dev`)
1. Open `https://upchardesk.<your-subdomain>.workers.dev/api/health` → confirm HTTP `200` and `"status": "ok"`.
2. Open `https://upchardesk.<your-subdomain>.workers.dev` → confirm the UpcharDesk SPA loads with brand assets.
3. Complete the **First-Run Super Admin Setup** (`POST /api/auth/setup-super-admin`), which permanently locks itself once claimed.
4. Create a clinic, generate its public QR booking link (`/book/<publicId>`), and verify booking submission & tenant isolation.
5. Confirm that WhatsApp remains safely unconfigured (`not_connected`) until Meta credentials and secrets are added.

---

## Recommended: Deploy Directly from Cloudflare Dashboard (Zero Secrets in GitHub)

If your GitHub repository is public and you want to keep **all** secrets inside Cloudflare only:

1. Open **Cloudflare Dashboard → Workers & Pages → Create → Workers → Import a repository (Connect to Git)** and select your GitHub repository.
2. Configure the build settings:
   - **Project / Worker name**: `upchardesk`
   - **Production branch**: `main`
   - **Build command**: `npm run build`
   - **Deploy command**: `npx wrangler d1 migrations apply upchardesk-db --remote -y && npx wrangler deploy`
3. After the first deploy, open **Workers & Pages → `upchardesk` → Settings → Variables and Secrets** and add your encrypted runtime secrets directly in Cloudflare (`SESSION_SECRET`, and optionally `APP_URL` / WhatsApp secrets when ready).
4. GitHub Actions (`.github/workflows/deploy-cloudflare.yml`) automatically runs lint, all tests, production build, and Wrangler dry-run on every push/PR without needing any Cloudflare tokens in GitHub.

---

## Backup & Rollback Procedure

- **Pre-migration D1 Backup**:
  ```bash
  mkdir -p backups
  npx wrangler d1 export upchardesk-db --remote --output=backups/upchardesk-$(date +%F).sql
  ```
- **Worker Rollback** (instant rollback to a previous deployment version without dropping D1 data):
  ```bash
  npx wrangler deployments list --env production
  npx wrangler rollback --env production
  ```
- **Database & Security Reference**: See [`docs/DATABASE_AND_SECURITY.md`](docs/DATABASE_AND_SECURITY.md) for ERD, RBAC matrix, tenant isolation guarantees, and backup restoration drills.

---

## Free-Tier Compatibility vs. Optional Paid Services

| Component | Free-Tier Status & Known Limitations |
| :--- | :--- |
| **Cloudflare Workers + Static Assets** | Runs on Cloudflare Free plan (subject to daily request & CPU time limits). |
| **Cloudflare D1 (SQLite)** | Runs on Cloudflare Free plan (daily row read/write & 500 MB per-database limits). |
| **Cloudflare Cron Triggers** | Free plan supports up to 5 Cron Triggers. Reminders run in **15-minute batches**. |
| **A4 English & Gujarati PDFs** | Generated **on-demand** in browser (`Noto Sans Gujarati` + `jsPDF`) — zero R2 fees. |
| **Meta WhatsApp Business Cloud API** *(Optional)* | May incur Meta conversation fees and requires approved templates. Core clinic & QR booking workflows work fully without WhatsApp. |

---

## Brand Assets & Favicon Maintenance

- All UpcharDesk SVG and PNG brand assets live in `public/brand/` (plus `public/favicon.ico` and `public/site.webmanifest`).
- Always render platform logos through `src/components/UpcharDeskLogo.tsx` so Light, Dark, and System themes switch automatically.
- To regenerate PNGs after editing source SVGs, run `node scripts/generate-brand-pngs.mjs`, then rebuild (`npm run build`).
