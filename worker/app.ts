import { Hono } from 'hono';
import type { WorkerEnv } from './types.ts';
import type { AppVariables } from './middleware/auth.ts';
import { securityHeadersMiddleware, sessionAuthMiddleware } from './middleware/auth.ts';
import authRoutes from './routes/auth.ts';
import clinicRoutes from './routes/clinic.ts';
import patientRoutes from './routes/patients.ts';
import appointmentRoutes from './routes/appointments.ts';
import clinicalRoutes from './routes/clinical.ts';
import notificationRoutes from './routes/notifications.ts';
import patientPortalRoutes from './routes/patient-portal.ts';
import superAdminRoutes from './routes/superadmin.ts';
import publicBookingRoutes from './routes/public-booking.ts';

export function createWorkerApp() {
  const app = new Hono<{ Bindings: WorkerEnv; Variables: AppVariables }>();

  app.use('/api/*', securityHeadersMiddleware);
  app.use('/api/*', sessionAuthMiddleware);

  // Database health check endpoint (no clinical or secret data exposed)
  app.get('/api/health', async (c) => {
    try {
      const check = await c.env.DB.prepare('SELECT 1 AS ok').first<{ ok: number }>();
      return c.json({
        status: check?.ok === 1 ? 'ok' : 'degraded',
        runtime: 'cloudflare-d1-compatible',
        timestamp: new Date().toISOString(),
      });
    } catch {
      return c.json({ status: 'error', message: 'Database connectivity check failed.' }, 503);
    }
  });

  app.route('/', authRoutes);
  app.route('/', clinicRoutes);
  app.route('/', patientRoutes);
  app.route('/', appointmentRoutes);
  app.route('/', clinicalRoutes);
  app.route('/', notificationRoutes);
  app.route('/', patientPortalRoutes);
  app.route('/', superAdminRoutes);
  app.route('/', publicBookingRoutes);

  app.all('/api/*', (c) => c.json({ error: 'API endpoint not found.' }, 404));

  app.onError((err, c) => {
    console.error('[API Error]', err.message);
    return c.json({ error: 'An unexpected server error occurred. Please try again.' }, 500);
  });

  return app;
}

export const workerApp = createWorkerApp();
export default workerApp;
