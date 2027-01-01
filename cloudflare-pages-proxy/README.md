# UpcharDesk — Cloudflare Pages Custom Domain Proxy

This directory deploys a minimal **Cloudflare Pages (Advanced Mode)** reverse proxy directly from GitHub so that **`https://upchardesk.krusone.com`** routes to the existing **`upchardesk`** Cloudflare Worker (`https://upchardesk.njrathod.workers.dev`) while keeping **`krusone.com` authoritative DNS on Porkbun** (zero nameserver changes).

## How It Works

```text
Browser / Patient QR Scan
  └─▶ https://upchardesk.krusone.com
        └─▶ Porkbun DNS (single CNAME record for `upchardesk`)
              └─▶ Cloudflare Pages (`upchardesk-domain.pages.dev`)
                    └─▶ `_worker.js` (Advanced Mode)
                          └─▶ Service Binding `UPCHARDESK`
                                └─▶ Existing `upchardesk` Worker + D1 (`upchardesk-db`) + Static Assets
```

- `_worker.js` sits at the root of the Pages deployment output directory, enabling Cloudflare Pages **Advanced Mode**.
- Every HTTP method, header, Bearer authorization token, query string, request body (JSON / file uploads), and response is forwarded intact to `env.UPCHARDESK.fetch(request)`.
- Because `_worker.js` forwards every path to `UPCHARDESK` and never invokes `env.ASSETS.fetch`, files in this folder (`README.md`, `robots.txt`) are not served publicly; `robots.txt` is present solely to satisfy Pages static asset directory upload requirements.
- No secrets, API tokens, or credentials are stored in this directory.
- Updates to the main UpcharDesk application continue to deploy via the existing `upchardesk` Worker; this proxy does **not** need to be redeployed for application updates.

---

## Step 1: Connect This Directory to Cloudflare Pages (GitHub Integration)

1. Open **Cloudflare Dashboard → Workers & Pages → Create → Pages → Connect to Git**.
2. Select your existing **UpcharDesk** GitHub repository.
3. Configure the build settings exactly as follows:
   - **Project name:** `upchardesk-domain`
   - **Production branch:** `main`
   - **Framework preset:** `None`
   - **Build command:** *(leave completely blank — no build step)*
   - **Build output directory:** `.` *(evaluated relative to Root directory below; if the UI strips `.`, leave it as `/` or blank so the Root directory itself is deployed)*
   - **Root directory (advanced):** `cloudflare-pages-proxy`
4. Click **Save and Deploy**.

> **Why `Root directory` must be `cloudflare-pages-proxy`:** Setting the Root directory isolates the Pages build from the main repository's root `package.json`, preventing unnecessary dependency installs and ensuring `_worker.js` is detected directly at the root of the Pages output directory. Do **not** point Build output directory to the main `dist` frontend folder.
>
> **Fallback if the UI rejects `.` as Build output directory:** Leave **Root directory** blank, leave **Build command** blank, and set **Build output directory** to `cloudflare-pages-proxy` (note that Cloudflare may run an unused dependency install on the root `package.json`, so setting **Root directory** to `cloudflare-pages-proxy` with **Build output directory** `.` is preferred).

---

## Step 2: Configure the Service Binding (`UPCHARDESK`)

Until the Service Binding is attached, requests to `upchardesk-domain.pages.dev` safely return `503 UpcharDesk service binding is not configured.`

1. Go to **Cloudflare Dashboard → Workers & Pages → `upchardesk-domain` → Settings → Bindings**.
2. Under **Production**, click **Add → Service binding**:
   - **Variable name:** `UPCHARDESK`
   - **Service:** `upchardesk`
   - **Environment:** `production`
3. Click **Save**.
4. **Redeploy required:** Go to **Deployments**, open the menu (`...`) on the latest production deployment, and click **Retry deployment** so Cloudflare binds `env.UPCHARDESK` to the live Pages Worker.
5. Verify that `https://upchardesk-domain.pages.dev/` loads UpcharDesk and `https://upchardesk-domain.pages.dev/api/health` returns `{"status":"ok",...}`.

---

## Step 3: Attach `upchardesk.krusone.com` and Add the Porkbun CNAME

Keep `krusone.com` nameservers on Porkbun. Do **not** add `krusone.com` as a Cloudflare zone, do **not** change nameservers, and do **not** modify any existing DNS records (GitHub Pages, Zoho Mail, Brevo, or other subdomains).

1. In **Cloudflare Dashboard → Workers & Pages → `upchardesk-domain` → Custom domains**, click **Set up a custom domain**.
2. Enter **`upchardesk.krusone.com`** and click **Continue**.
3. Cloudflare will recognize that `krusone.com` uses external DNS and instruct you to add a **CNAME** record pointing to `upchardesk-domain.pages.dev` (use the exact target displayed in the Cloudflare UI if it differs).
4. In **Porkbun → Domain Management → `krusone.com` → DNS Records**, add **only** this record:
   - **Type:** `CNAME`
   - **Host:** `upchardesk`
   - **Answer / Target:** `upchardesk-domain.pages.dev` *(or the exact target shown by Cloudflare)*
   - **TTL:** `600` *(or Porkbun default)*
5. Return to **Cloudflare Pages → Custom domains** and wait **2–10 minutes** for DNS verification and automatic SSL/TLS certificate issuance until the status becomes **Active**.
6. Verify **`https://upchardesk.krusone.com/`** loads over HTTPS without redirects to `workers.dev` or `pages.dev`.

---

## Step 4 (Optional): Configure `PRIMARY_DOMAIN` and `APP_URL` on the Main Worker

The UpcharDesk frontend automatically builds QR booking URLs from `window.location.origin` (so opening the app at `https://upchardesk.krusone.com` automatically generates `https://upchardesk.krusone.com/book/<id>` QR codes), and `/api/public/bootstrap` falls back to the incoming `Host` header when `PRIMARY_DOMAIN` is unset.

To also ensure server-generated links (such as WhatsApp webhook URLs and Super Admin booking URL responses) always use the custom subdomain even when queried via another hostname, you may optionally set these **Text** variables on the **`upchardesk`** Worker (**Settings → Variables and Secrets**):

- `PRIMARY_DOMAIN` = `upchardesk.krusone.com`
- `APP_URL` = `https://upchardesk.krusone.com`
