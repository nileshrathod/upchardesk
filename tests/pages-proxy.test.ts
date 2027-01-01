import { describe, expect, it, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import proxyWorker from '../cloudflare-pages-proxy/_worker.js';
import mainWorker from '../worker/index.ts';
import {
  LocalSqliteD1Adapter,
  applyMigrations,
  seedReferenceData,
} from '../worker/db/sqlite-d1-adapter.ts';
import type { WorkerEnv } from '../worker/types.ts';

describe('Cloudflare Pages Proxy (cloudflare-pages-proxy/_worker.js)', () => {
  let db: LocalSqliteD1Adapter;
  let workerEnv: WorkerEnv;

  beforeAll(async () => {
    db = new LocalSqliteD1Adapter(':memory:');
    await applyMigrations(db, path.resolve(process.cwd(), 'migrations'));
    await seedReferenceData(db);
    workerEnv = {
      DB: db,
      APP_ENV: 'production',
      SESSION_SECRET: 'test-session-secret-for-pages-proxy-suite-32chars',
      ASSETS: {
        fetch: async (input: RequestInfo | URL) => {
          const reqUrl = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
          const pathname = new URL(reqUrl).pathname;
          return new Response(`<!doctype html><title>UpcharDesk SPA (${pathname})</title>`, {
            status: 200,
            headers: { 'Content-Type': 'text/html; charset=utf-8' },
          });
        },
      },
    };
  });

  afterAll(() => {
    db.close();
  });

  it('1. Directory structure contains required Pages Advanced Mode files and no fake package.json or secrets', () => {
    const proxyDir = path.resolve(process.cwd(), 'cloudflare-pages-proxy');
    expect(fs.existsSync(path.join(proxyDir, '_worker.js'))).toBe(true);
    expect(fs.existsSync(path.join(proxyDir, 'robots.txt'))).toBe(true);
    expect(fs.existsSync(path.join(proxyDir, 'README.md'))).toBe(true);
    expect(fs.existsSync(path.join(proxyDir, 'package.json'))).toBe(false);

    const workerSource = fs.readFileSync(path.join(proxyDir, '_worker.js'), 'utf8');
    expect(workerSource).toContain('env.UPCHARDESK.fetch(request)');
    expect(workerSource).not.toMatch(/Bearer\s+[A-Za-z0-9._-]{12,}/i);
    expect(workerSource).not.toMatch(/CLOUDFLARE_API_TOKEN|SESSION_SECRET/i);
  });

  it('2. Returns 503 with plain text and no-store header when UPCHARDESK service binding is missing', async () => {
    const req = new Request('https://upchardesk.krusone.com/api/health');
    const res = await proxyWorker.fetch(req, {});
    expect(res.status).toBe(503);
    expect(res.headers.get('Content-Type')).toBe('text/plain; charset=utf-8');
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(await res.text()).toBe('UpcharDesk service binding is not configured.');
  });

  it('3. Forwards HTTP method, query params, headers, cookies, Authorization, and JSON/binary bodies intact', async () => {
    let captured: Request | null = null;
    let capturedBodyText = '';
    const mockBinding = {
      fetch: async (request: Request) => {
        captured = request;
        capturedBodyText = await request.clone().text();
        return new Response(JSON.stringify({ ok: true, proxied: true }), {
          status: 201,
          headers: {
            'Content-Type': 'application/json',
            'Set-Cookie': 'ud_test=1; Path=/; HttpOnly; Secure; SameSite=Lax',
            'X-Custom-Upstream': 'preserved',
          },
        });
      },
    };

    const req = new Request('https://upchardesk.krusone.com/api/patients?search=aarav&page=2', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer test-token-1234567890abcdef',
        'Content-Type': 'application/json',
        'X-Clinic-Id': 'clinic-123',
        Cookie: 'pref=gu',
      },
      body: JSON.stringify({ fullName: 'Aarav Patel', phone: '9825011223' }),
    });

    const res = await proxyWorker.fetch(req, { UPCHARDESK: mockBinding });
    expect(res.status).toBe(201);
    expect(res.headers.get('X-Custom-Upstream')).toBe('preserved');
    expect(res.headers.get('Set-Cookie')).toContain('ud_test=1');
    expect(await res.json()).toEqual({ ok: true, proxied: true });

    expect(captured).not.toBeNull();
    expect(captured!.method).toBe('POST');
    expect(captured!.url).toBe('https://upchardesk.krusone.com/api/patients?search=aarav&page=2');
    expect(captured!.headers.get('Authorization')).toBe('Bearer test-token-1234567890abcdef');
    expect(captured!.headers.get('X-Clinic-Id')).toBe('clinic-123');
    expect(captured!.headers.get('Cookie')).toBe('pref=gu');
    expect(JSON.parse(capturedBodyText)).toEqual({ fullName: 'Aarav Patel', phone: '9825011223' });
  });

  it('4. End-to-end Service Binding integration with main UpcharDesk Worker (/api/health, /api/public/bootstrap, QR SPA route, no redirect loop)', async () => {
    const liveServiceBinding = {
      fetch: (request: Request) =>
        mainWorker.fetch(request, workerEnv, {
          waitUntil: () => {},
        }),
    };

    // 4a. Health API through proxy
    const healthRes = await proxyWorker.fetch(
      new Request('https://upchardesk.krusone.com/api/health'),
      { UPCHARDESK: liveServiceBinding }
    );
    expect(healthRes.status).toBe(200);
    const healthJson = await healthRes.json();
    expect(healthJson.status).toBe('ok');
    expect(healthRes.headers.get('X-Content-Type-Options')).toBe('nosniff');

    // 4b. Public bootstrap preserves custom domain hostname when PRIMARY_DOMAIN is unset
    const bootRes = await proxyWorker.fetch(
      new Request('https://upchardesk.krusone.com/api/public/bootstrap', {
        headers: { Host: 'upchardesk.krusone.com' },
      }),
      { UPCHARDESK: liveServiceBinding }
    );
    expect(bootRes.status).toBe(200);
    const bootJson = await bootRes.json();
    expect(bootJson.primaryDomain).toBe('upchardesk.krusone.com');
    expect(bootRes.headers.get('Location')).toBeNull();

    // 4c. Public QR booking SPA route resolves via Worker ASSETS without redirect loop
    const qrPageRes = await proxyWorker.fetch(
      new Request('https://upchardesk.krusone.com/book/hari-om-clinic'),
      { UPCHARDESK: liveServiceBinding }
    );
    expect(qrPageRes.status).toBe(200);
    expect(qrPageRes.headers.get('Location')).toBeNull();
    expect(await qrPageRes.text()).toContain('UpcharDesk SPA (/book/hari-om-clinic)');

    // 4d. Requesting /README.md is forwarded to UpcharDesk Worker (not served as a raw proxy doc)
    const readmeRes = await proxyWorker.fetch(
      new Request('https://upchardesk.krusone.com/README.md'),
      { UPCHARDESK: liveServiceBinding }
    );
    expect(readmeRes.status).toBe(200);
    const readmeBody = await readmeRes.text();
    expect(readmeBody).not.toContain('Cloudflare Pages Custom Domain Proxy');
  });

  it('5. Respects explicit PRIMARY_DOMAIN when configured on main Worker', async () => {
    const envWithPrimaryDomain: WorkerEnv = {
      ...workerEnv,
      PRIMARY_DOMAIN: 'upchardesk.krusone.com',
    };
    const binding = {
      fetch: (request: Request) =>
        mainWorker.fetch(request, envWithPrimaryDomain, {
          waitUntil: () => {},
        }),
    };

    const res = await proxyWorker.fetch(
      new Request('https://upchardesk-domain.pages.dev/api/public/bootstrap', {
        headers: { Host: 'upchardesk-domain.pages.dev' },
      }),
      { UPCHARDESK: binding }
    );
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.primaryDomain).toBe('upchardesk.krusone.com');
  });
});
