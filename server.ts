import 'dotenv/config';
import crypto from 'node:crypto';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { createServer as createViteServer } from 'vite';
import workerApp from './worker/app.ts';
import { processDueNotificationJobs } from './worker/routes/notifications.ts';
import {
  LocalSqliteD1Adapter,
  applyMigrations,
  seedDevelopmentDemoData,
  seedReferenceData,
} from './worker/db/sqlite-d1-adapter.ts';
import type { WorkerEnv } from './worker/types.ts';

const PORT = 3000;
const ROOT_DIR = process.cwd();
const MIGRATIONS_DIR = path.join(ROOT_DIR, 'migrations');
const DB_PATH = path.resolve(ROOT_DIR, process.env.LOCAL_DB_PATH || './data/upchardesk.sqlite');

async function startServer() {
  const db = new LocalSqliteD1Adapter(DB_PATH);
  await applyMigrations(db, MIGRATIONS_DIR);
  await seedReferenceData(db);

  const appEnv = process.env.APP_ENV || 'development';
  if (appEnv !== 'production') {
    await seedDevelopmentDemoData(db);
  }

  const ephemeralSessionSecret = crypto.randomBytes(32).toString('hex');
  const localEnv: WorkerEnv = {
    DB: db,
    APP_ENV: appEnv,
    APP_URL: process.env.APP_URL || `http://localhost:${PORT}`,
    PRIMARY_DOMAIN: process.env.PRIMARY_DOMAIN || `localhost:${PORT}`,
    SESSION_SECRET: process.env.SESSION_SECRET || (appEnv === 'production' ? '' : ephemeralSessionSecret),
    SUPER_ADMIN_BOOTSTRAP_PASSWORD: process.env.SUPER_ADMIN_BOOTSTRAP_PASSWORD,
    WHATSAPP_API_VERSION: process.env.WHATSAPP_API_VERSION || 'v21.0',
    WHATSAPP_API_BASE_URL: process.env.WHATSAPP_API_BASE_URL,
    WHATSAPP_VERIFY_TOKEN: process.env.WHATSAPP_VERIFY_TOKEN,
    WHATSAPP_APP_SECRET: process.env.WHATSAPP_APP_SECRET,
    WHATSAPP_CREDENTIALS_KEY: process.env.WHATSAPP_CREDENTIALS_KEY,
    EMAIL_API_KEY: process.env.EMAIL_API_KEY,
    EMAIL_FROM: process.env.EMAIL_FROM,
    PAYMENT_PROVIDER: process.env.PAYMENT_PROVIDER || 'manual',
    PAYMENT_WEBHOOK_SECRET: process.env.PAYMENT_WEBHOOK_SECRET,
  };

  const app = express();
  app.set('trust proxy', 1);

  // Forward all /api/* requests directly to the Cloudflare Worker Hono app with D1-compatible SQLite binding
  app.use('/api', async (req, res) => {
    try {
      const protocol = req.protocol || 'http';
      const host = req.get('host') || `localhost:${PORT}`;
      const url = `${protocol}://${host}${req.originalUrl}`;

      const headers = new Headers();
      for (const [k, v] of Object.entries(req.headers)) {
        if (typeof v === 'string') headers.set(k, v);
        else if (Array.isArray(v)) headers.set(k, v.join(', '));
      }

      let bodyBuffer: ArrayBuffer | undefined;
      if (!['GET', 'HEAD'].includes(req.method.toUpperCase())) {
        const chunks: Buffer[] = [];
        for await (const chunk of req) {
          chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
        }
        const raw = Buffer.concat(chunks);
        bodyBuffer = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength);
      }

      const webReq = new Request(url, {
        method: req.method,
        headers,
        body: bodyBuffer,
      });

      const webRes = await workerApp.fetch(webReq, localEnv);
      res.status(webRes.status);
      webRes.headers.forEach((value, key) => {
        res.setHeader(key, value);
      });
      const out = Buffer.from(await webRes.arrayBuffer());
      res.send(out);
    } catch (err) {
      console.error('[Server Bridge Error]', err);
      res.status(500).json({ error: 'Internal server error.' });
    }
  });

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.join(ROOT_DIR, 'dist');
    app.use(express.static(distDir));
    app.use((_req, res) => {
      const idx = path.join(distDir, 'index.html');
      if (fs.existsSync(idx)) res.sendFile(idx);
      else res.status(404).send('Build output not found.');
    });
  }

  // Mirror Cloudflare Cron Trigger (every 15 min) when running on Node.js runtime
  const reminderTimer = setInterval(() => {
    processDueNotificationJobs(localEnv.DB, localEnv).catch((err) => {
      console.error('[Node Reminder Scheduler Error]', err);
    });
  }, 15 * 60_000);
  reminderTimer.unref?.();

  const server = app.listen(PORT, '0.0.0.0', () => {
    console.log(`UpcharDesk — Clinic Management Simplified listening on http://0.0.0.0:${PORT}`);
  });

  const shutdown = () => {
    clearInterval(reminderTimer);
    server.close();
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
