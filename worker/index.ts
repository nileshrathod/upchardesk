import workerApp from './app.ts';
import { processDueNotificationJobs } from './routes/notifications.ts';
import type { WorkerEnv } from './types.ts';

export default {
  async fetch(request: Request, env: WorkerEnv, ctx: { waitUntil(promise: Promise<unknown>): void }): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/api/')) {
      return workerApp.fetch(request, env, ctx as any);
    }

    if (env.ASSETS) {
      return env.ASSETS.fetch(request);
    }

    return new Response('Static assets binding not configured.', { status: 404 });
  },

  async scheduled(_controller: unknown, env: WorkerEnv, ctx: { waitUntil(promise: Promise<unknown>): void }): Promise<void> {
    ctx.waitUntil(processDueNotificationJobs(env.DB, env));
  },
};
