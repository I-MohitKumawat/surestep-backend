import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import morgan from 'morgan';
import { createServer } from 'http';
import { Server as SocketIOServer } from 'socket.io';
import { adminAuth } from './config/firebase';

import { errorHandler } from './shared/utils/response';
import { syncUserSocketRooms } from './shared/realtime/socketRooms';
import { isDevAuthBypassAllowed } from './shared/utils/devAuth';
import { authenticate } from './shared/middleware/authenticate';
import { resolvePatientAccessContext } from './shared/middleware/careCircleGuards';
import { canRequesterViewUserPhoto } from './modules/media/profile-photo.service';

// ─── Route Modules ────────────────────────────────────────────────────────────
import authRouter          from './modules/auth/auth.router';
import usersRouter         from './modules/users/users.router';
import relationshipsRouter from './modules/relationships/relationships.router';
import routinesRouter      from './modules/routines/routines.router';
import locationRouter      from './modules/location/location.router';
import awarenessRouter     from './modules/awareness/awareness.router';
import voiceRouter         from './modules/voice/voice.router';
import cognitionRouter     from './modules/cognition/cognition.router';
import reportsRouter       from './modules/cognition/reports.router';
import notificationsRouter from './modules/notifications/notifications.router';
import activityRouter      from './modules/activity/activity.router';
import paymentsRouter      from './modules/payments/payments.router';
import familyRouter        from './modules/family/family.router';
import mediaRouter         from './modules/media/media.router';
import assessmentRouter    from './modules/assessment/assessment.router';
import carePlanRouter      from './modules/careplan/careplan.router';
import discoveryRouter     from './modules/discovery/discovery.router';
import careRequestsRouter  from './modules/care-requests/care-requests.router';
import careCirclesRouter       from './modules/care-circles/care-circles.router';
import memoriesRouter          from './modules/memories/memories.router';
import caregiverMarketplaceRouter from './modules/marketplace/caregiverMarketplace.router';
import marketplaceRouter       from './modules/marketplace/marketplace.router';
import path                from 'path';

// ─── App Setup ────────────────────────────────────────────────────────────────
export const app = express();
app.set('trust proxy', 1);
export const httpServer = createServer(app);

// ─── WebSocket Server ─────────────────────────────────────────────────────────
export const io = new SocketIOServer(httpServer, {
  cors: { origin: '*', methods: ['GET', 'POST'] },
});

// Patient rooms: each patient gets a room `patient:{id}`
// Caregivers/family join rooms for their linked patients on connection.
io.use(async (socket, next) => {
  try {
    const token = socket.handshake.auth?.token as string | undefined;
    if (!token) return next(new Error('UNAUTHORIZED'));

    let firebaseUid: string;
    if (token.startsWith('mock-dev-') && isDevAuthBypassAllowed()) {
      firebaseUid = token.replace('mock-dev-', '').replace('-token', '');
    } else {
      // Verify Firebase ID token
      const decoded = await adminAuth.verifyIdToken(token);
      firebaseUid = decoded.uid;
    }

    const { default: pool } = await import('./db/config');
    const result = await pool.query(
      'SELECT id, role FROM users WHERE firebase_uid = $1 AND is_active = TRUE AND deleted_at IS NULL',
      [firebaseUid],
    );
    if (!result.rows[0]) return next(new Error('USER_NOT_PROVISIONED'));

    (socket as any).userId   = result.rows[0].id;
    (socket as any).userRole = result.rows[0].role;
    next();
  } catch {
    next(new Error('UNAUTHORIZED'));
  }
});

/**
 * Resolves whether a socket user is canonically authorized to access a given patient room.
 * Invariants:
 *  - Patient: can access own room (userId === patientId)
 *  - Family: must have active Care Circle membership (or ownership) in a circle coordinating the patient
 *  - Caregiver: must have an active relationship (or approved NOTICE_PERIOD) AND explicit active patient assignment
 */
async function isAuthorizedForPatientRoom(pool: any, userId: string, userRole: string, patientId: string): Promise<boolean> {
  const access = await resolvePatientAccessContext(patientId, { id: userId, role: userRole }, pool);
  return access.authorized;
}

io.on('connection', async (socket) => {
  const userId   = (socket as any).userId   as string;
  const userRole = (socket as any).userRole as string;

  // Join user's personal room synchronously
  socket.join(`user:${userId}`);

  // Register event listeners synchronously so no early messages are dropped
  socket.on('location:request', async (data: { patientId: string }) => {
    if (data && data.patientId) {
      try {
        const { default: pool } = await import('./db/config');
        const isAuth = await isAuthorizedForPatientRoom(pool, userId, userRole, data.patientId);
        if (isAuth) {
          const consentRes = await pool.query(
            `SELECT location_sharing_enabled FROM patient_profiles WHERE user_id = $1 LIMIT 1`,
            [data.patientId]
          );
          const sharingVal = consentRes.rows[0]?.location_sharing_enabled;
          if (sharingVal === false) {
            return;
          }
          io.to(`patient:${data.patientId}`).emit('location:request', { patientId: data.patientId });
        } else {
          console.warn(`[WebSocket] User ${userId} unauthorized to request location for patient:${data.patientId}`);
        }
      } catch (err) {
        console.error('[WebSocket] location:request error:', err);
      }
    }
  });

  socket.on('join:patient', async (patientId: string) => {
    if (!patientId) return;
    try {
      const { default: pool } = await import('./db/config');
      const isAuth = await isAuthorizedForPatientRoom(pool, userId, userRole, patientId);
      if (isAuth) {
        socket.join(`patient:${patientId}`);
        console.log(`[WebSocket] User ${userId} (${userRole}) authorized and joined room patient:${patientId}`);
      } else {
        console.warn(`[WebSocket] User ${userId} (${userRole}) UNAUTHORIZED to join room patient:${patientId}`);
        socket.emit('error:unauthorized', {
          code: 'UNAUTHORIZED',
          message: 'Not authorized for this patient room',
          patientId,
        });
      }
    } catch (err) {
      console.error('[WebSocket] join:patient error:', err);
    }
  });

  socket.on('disconnect', () => {
    // rooms auto-cleaned by socket.io
  });

  // Join every canonically authorized patient and circle room in background.
  // The shared helper is also used after access changes so live sockets stay consistent.
  try {
    await syncUserSocketRooms(userId);
    console.log(`[WebSocket] User ${userId} (${userRole}) synchronized authorized rooms`);
  } catch (err) {
    console.error('[WebSocket] Room join error:', err);
  }
});

// ─── Middleware ───────────────────────────────────────────────────────────────
app.use(helmet());
app.use(cors());
app.use(morgan('dev'));
app.use(express.json({ limit: '10mb' }));

// ─── Health Check ─────────────────────────────────────────────────────────────
app.get('/health', (_req, res) => {
  // Show only the hostname — no credentials
  const rawUrl = process.env.DATABASE_URL || '';
  let dbHost: string | null = null;
  try {
    const m = rawUrl.match(/@([^/:?]+)/);
    dbHost = m ? m[1] : null;
  } catch { /* ignore */ }

  res.json({
    status: 'ok',
    version: '1.0.9',
    dbHost,
    region: process.env.RENDER_REGION || process.env.RENDER_SERVICE_NAME || null,
    ts: new Date().toISOString(),
  });
});

// ─── Database Health Check ────────────────────────────────────────────────────
// Safe for production — does NOT expose credentials or passwords.
// Tests DNS resolution of the external Render Postgres hostname and a live pool query.
app.get('/health/db', async (_req, res) => {
  if (process.env.NODE_ENV === 'production' && process.env.ENABLE_DIAGNOSTIC_ENDPOINTS !== 'true') {
    return res.status(404).json({ success: false, error: 'Route not found' });
  }
  const rawUrl = process.env.DATABASE_URL || '';

  // Extract raw hostname only (safe to log)
  let rawHost: string | null = null;
  try {
    const m = rawUrl.match(/@([^/:?]+)/);
    rawHost = m ? m[1] : null;
  } catch { /* ignore */ }

  const result: any = { rawHost };

  // 1. DNS check of the external hostname
  try {
    const dns = await import('dns');
    const extHost = rawHost
      ? rawHost.replace(/^(dpg-[a-z0-9]+-[a-z])$/i, '$1.singapore-postgres.render.com')
      : null;
    if (!extHost) throw new Error('Cannot determine hostname');
    const addr = await new Promise<string>((resolve, reject) => {
      dns.lookup(extHost, (err, address) => {
        if (err) reject(err); else resolve(address);
      });
    });
    result.dns = { host: extHost, addr };
  } catch (e: any) {
    result.dns = { error: e.code || e.message };
  }

  // 2. Show outbound IP of this web service (what Render DB sees as connecting IP)
  try {
    const http = await import('http');
    const outboundIp = await new Promise<string>((resolve, reject) => {
      const req = http.get('http://checkip.amazonaws.com', (resp) => {
        let data = '';
        resp.on('data', (chunk: string) => { data += chunk; });
        resp.on('end', () => resolve(data.trim()));
      });
      req.on('error', reject);
      req.setTimeout(5000, () => { req.destroy(); reject(new Error('timeout')); });
    });
    result.outboundIp = outboundIp;
  } catch (e: any) {
    result.outboundIp = { error: e.message };
  }

  // 3. TCP-only connectivity test to port 5432 (no SSL/PostgreSQL protocol)
  try {
    const net = await import('net');
    const extHost = (result.dns?.host) || 'dpg-d9gu3evlk1mc738ldj4g-a.singapore-postgres.render.com';
    const tcpOk = await new Promise<boolean>((resolve) => {
      const sock = net.createConnection({ host: extHost, port: 5432 }, () => {
        sock.destroy();
        resolve(true);
      });
      sock.setTimeout(5000);
      sock.on('error', () => resolve(false));
      sock.on('timeout', () => { sock.destroy(); resolve(false); });
    });
    result.tcpPort5432 = { success: tcpOk };
  } catch (e: any) {
    result.tcpPort5432 = { success: false, error: e.message };
  }

  // 4. Live pool query via db/config.ts (uses fixed connection string with sslmode=require)
  try {
    const { default: pool } = await import('./db/config');
    const q = await pool.query('SELECT 1 AS n, NOW() AS server_ts');
    result.pool = { success: true, n: q.rows[0].n, server_ts: q.rows[0].server_ts };
  } catch (e: any) {
    result.pool = { success: false, error: e.message, code: e.code };
  }

  // 5. Fresh Client (not cached pool) — external URL + ssl object only (no sslmode in URL)
  try {
    const { Client } = await import('pg');
    const parsed = new URL(rawUrl.replace(/^postgresql:/, 'postgres:'));
    const fixedHost = (parsed.hostname || '').replace(
      /^(dpg-[a-z0-9]+-[a-z])$/i,
      '$1.singapore-postgres.render.com',
    );
    const c = new Client({
      host: fixedHost,
      port: 5432,
      database: parsed.pathname.replace(/^\//, ''),
      user: decodeURIComponent(parsed.username),
      password: decodeURIComponent(parsed.password),
      ssl: { rejectUnauthorized: false },
      connectionTimeoutMillis: 10000,
    });
    await c.connect();
    const q = await c.query('SELECT 1 AS n');
    await c.end();
    result.freshClientSsl = { success: true, n: q.rows[0].n };
  } catch (e: any) {
    result.freshClientSsl = { success: false, error: e.message, code: e.code };
  }

  // 6. Fresh Client — external URL string with sslmode=require (URL-based SSL config)
  try {
    const { Client } = await import('pg');
    const parsed = new URL(rawUrl.replace(/^postgresql:/, 'postgres:'));
    const fixedHost = (parsed.hostname || '').replace(
      /^(dpg-[a-z0-9]+-[a-z])$/i,
      '$1.singapore-postgres.render.com',
    );
    parsed.hostname = fixedHost;
    parsed.port = '5432';
    let connUrl = parsed.toString().replace(/^postgres:/, 'postgresql:');
    if (connUrl.includes('sslmode=')) {
      connUrl = connUrl.replace(/sslmode=[^&]+/, 'sslmode=require');
    } else {
      connUrl += (connUrl.includes('?') ? '&' : '?') + 'sslmode=require';
    }
    const c = new Client({ connectionString: connUrl, connectionTimeoutMillis: 10000 });
    await c.connect();
    const q = await c.query('SELECT 1 AS n');
    await c.end();
    result.freshClientSslmodeUrl = { success: true, n: q.rows[0].n };
  } catch (e: any) {
    result.freshClientSslmodeUrl = { success: false, error: e.message, code: e.code };
  }

  res.json(result);
});

// ─── Migrations Endpoint ──────────────────────────────────────────────────────
app.get('/health/migrations', async (_req, res) => {
  if (process.env.NODE_ENV === 'production' && process.env.ENABLE_DIAGNOSTIC_ENDPOINTS !== 'true') {
    return res.status(404).json({ success: false, error: 'Route not found' });
  }
  try {
    const { runMigrations } = await import('./db/migrator');
    const result = await runMigrations();
    res.json({ success: true, ...result });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message, stack: err.stack });
  }
});

// ─── API Routes ───────────────────────────────────────────────────────────────
const api = '/api/v1';

app.use(`${api}/auth`,          authRouter);
app.use(`${api}/users`,         usersRouter);
app.use(`${api}/profiles`,      usersRouter);
app.use(`${api}/relationships`, relationshipsRouter);
app.use(api,                    routinesRouter);
app.use(`${api}/location`,      locationRouter);
app.use(`${api}/awareness`,     awarenessRouter);
app.use(`${api}/voice`,         voiceRouter);
app.use(`${api}/familiarity`,   voiceRouter);
app.use(`${api}/cognition`,     cognitionRouter);
app.use(`${api}/reports`,       reportsRouter);
app.use(`${api}/alerts`,        notificationsRouter);
app.use(`${api}/activity`,      activityRouter);
app.use(`${api}/payments`,      paymentsRouter);
app.use(`${api}/family`,        familyRouter);
app.use(`${api}/media`,         mediaRouter);
app.use(`${api}/assessments`,   assessmentRouter);
app.use(`${api}/care-plans`,    carePlanRouter);
app.use(`${api}/care/discovery`, discoveryRouter);
app.use(`${api}/care-requests`,  careRequestsRouter);
app.use(`${api}/caregiver`,      caregiverMarketplaceRouter);
app.use(`${api}/marketplace`,    marketplaceRouter);
app.use(`${api}/care-circles`,        careCirclesRouter);
app.use(api,                          memoriesRouter);
app.use('/uploads', authenticate, async (req, res, next) => {
  try {
    const rawRelPath = decodeURIComponent(req.path || '').replace(/^\/+/, '');
    if (!rawRelPath || rawRelPath.includes('..') || rawRelPath.includes('\\')) {
      return res.status(404).json({ success: false, error: 'Route not found' });
    }
    const segments = rawRelPath.split('/').filter(Boolean);
    if (segments.length === 0 || segments.some((seg) => seg.startsWith('.'))) {
      return res.status(404).json({ success: false, error: 'Route not found' });
    }

    const uploadsRoot = path.resolve(process.cwd(), 'uploads');
    const resolvedFile = path.resolve(uploadsRoot, ...segments);
    if (!resolvedFile.startsWith(uploadsRoot + path.sep)) {
      return res.status(404).json({ success: false, error: 'Route not found' });
    }

    const fsPromises = await import('fs/promises');
    let stat;
    try {
      stat = await fsPromises.stat(resolvedFile);
    } catch {
      return res.status(404).json({ success: false, error: 'Route not found' });
    }
    if (!stat.isFile()) {
      return res.status(404).json({ success: false, error: 'Route not found' });
    }

    const uploadPathSuffix = `/uploads/${segments.join('/')}`;
    const { default: pool } = await import('./db/config');

    const userOwnerRes = await pool.query(
      `SELECT id FROM users WHERE photo_url = $1 OR RIGHT(photo_url, LENGTH($1)) = $1
       UNION
       SELECT user_id AS id FROM family_profiles WHERE avatar_url = $1 OR RIGHT(avatar_url, LENGTH($1)) = $1
       LIMIT 1`,
      [uploadPathSuffix],
    );
    if (userOwnerRes.rows[0]?.id) {
      const allowed = await canRequesterViewUserPhoto(req.user!.id, userOwnerRes.rows[0].id);
      if (!allowed) {
        return res.status(403).json({ success: false, error: { code: 'FORBIDDEN', message: 'Not authorized to access this upload' } });
      }
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'private, no-store');
      res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
      return res.sendFile(resolvedFile);
    }

    const patientMediaRes = await pool.query(
      `SELECT patient_id FROM memories WHERE media_key = $1 OR RIGHT(media_key, LENGTH($1)) = $1
       UNION
       SELECT patient_id FROM patient_media_assets WHERE storage_key = $1 OR RIGHT(storage_key, LENGTH($1)) = $1
       LIMIT 1`,
      [uploadPathSuffix],
    );
    if (patientMediaRes.rows[0]?.patient_id) {
      const access = await resolvePatientAccessContext(
        patientMediaRes.rows[0].patient_id,
        { id: req.user!.id, role: req.user!.role },
        pool,
      );
      if (!access.authorized) {
        return res.status(403).json({ success: false, error: { code: 'FORBIDDEN', message: 'Not authorized to access this upload' } });
      }
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'private, no-store');
      res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
      return res.sendFile(resolvedFile);
    }

    return res.status(404).json({ success: false, error: 'Route not found' });
  } catch (err) {
    return next(err);
  }
});

// ─── 404 Not Found Handler ───────────────────────────────────────────────────
app.use((_req, res) => {
  res.status(404).json({
    success: false,
    data: null,
    error: { code: 'NOT_FOUND', message: 'Route not found' },
  });
});

// ─── Global Error Handler ─────────────────────────────────────────────────────
app.use(errorHandler);

// ─── Graceful Shutdown ────────────────────────────────────────────────────────
let reminderFallbackTimer: NodeJS.Timeout | null = null;

function setupGracefulShutdown() {
  let isShuttingDown = false;

  const shutdown = async (signal: string) => {
    if (isShuttingDown) return;
    isShuttingDown = true;
    console.log(`\n[Server] Received ${signal}. Starting graceful shutdown...`);

    if (reminderFallbackTimer) {
      clearInterval(reminderFallbackTimer);
      reminderFallbackTimer = null;
    }

    const forceTimer = setTimeout(() => {
      console.error('[Server] Graceful shutdown timed out. Forcing process exit.');
      process.exit(1);
    }, 10000);
    forceTimer.unref();

    // io.close() disconnects active Socket.IO clients and closes the underlying httpServer
    io.close(async (ioErr) => {
      if (ioErr) {
        console.error('[Server] Error closing Socket.IO/HTTP server:', ioErr.message);
      } else {
        console.log('[Server] HTTP and WebSocket server closed.');
      }

      try {
        const { default: pool } = await import('./db/config');
        await pool.end();
        console.log('[Server] Database pool closed.');
      } catch (dbErr: any) {
        console.error('[Server] Error closing database pool:', dbErr?.message || dbErr);
      }

      clearTimeout(forceTimer);
      process.exit(ioErr ? 1 : 0);
    });
  };

  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

// ─── Start ────────────────────────────────────────────────────────────────────
if (require.main === module) {
  setupGracefulShutdown();
  const PORT = parseInt(process.env.PORT || '3000', 10);

  httpServer.on('error', (err: NodeJS.ErrnoException) => {
    console.error('[Server] Startup error:', err.code || err.message);
    process.exit(1);
  });

  httpServer.listen(PORT, async () => {
    console.log(`\n🚀 SureStep API running on http://localhost:${PORT}`);
    console.log(`   WebSocket server ready`);
    console.log(`   Environment: ${process.env.NODE_ENV ?? 'development'}\n`);

    // Run database migrations
    try {
      const { runMigrations } = await import('./db/migrator');
      const migrationRes = await runMigrations();
      console.log('[Startup] Migrations applied:', migrationRes.applied.length ? migrationRes.applied : 'none (up to date)');
    } catch (migErr: any) {
      console.error('[Startup] Migration runner error:', migErr?.message || migErr);
    }

    // Start Bull background job queues and verify durable PostgreSQL scheduler fallback
    let bullActive = false;
    try {
      const { scheduleJobs } = await import('./jobs/queues');
      await scheduleJobs();
      bullActive = true;
    } catch (err) {
      console.warn('[Jobs] Could not start Redis/Bull job queues; PostgreSQL routine scheduler fallback remains active:', (err as Error).message);
    }
    process.env.SURESTEP_REDIS_BULL_ACTIVE = bullActive ? 'true' : 'false';

    if (!bullActive) {
      const runSafeSweep = async () => {
        try {
          const { runRoutineReminderSweep } = await import('./modules/notifications/routine-reminder.scheduler');
          await runRoutineReminderSweep(new Date());
        } catch (err: any) {
          console.warn('[RoutineSchedulerFallback] Sweep error:', err?.message || err);
        }
      };
      void runSafeSweep();
      reminderFallbackTimer = setInterval(() => {
        void runSafeSweep();
      }, 60 * 1000);
      reminderFallbackTimer.unref();
    }
  });
}

export default app;