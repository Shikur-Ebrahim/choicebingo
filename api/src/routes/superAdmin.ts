import { Router, Request, Response, NextFunction } from 'express';
import { supabase } from '../services/supabase';
import {
  createSuperAdminToken,
  getSuperAdminEnvCredentials,
  getSuperAdminWinConfig,
  saveSuperAdminWinConfig,
  verifySuperAdminCredentials,
  verifySuperAdminToken,
} from '../services/superAdmin';

const router = Router();

function isTelegramWebAppRequest(req: Request): boolean {
  const initData = String(req.headers['x-telegram-init-data'] || '').trim();
  return Boolean(initData && !initData.startsWith('pwa_phone='));
}

function requireSuperAdmin(req: Request, res: Response, next: NextFunction): void {
  if (isTelegramWebAppRequest(req)) {
    res.status(403).json({ error: 'Super Admin is only accessible from the PWA application.' });
    return;
  }

  const token = String(req.headers['x-super-admin-token'] || '').trim();
  if (!token || !verifySuperAdminToken(token)) {
    res.status(401).json({ error: 'Unauthorized. Please log in as Super Admin.' });
    return;
  }

  next();
}

// POST /api/super-admin/login
router.post('/login', (req: Request, res: Response) => {
  if (isTelegramWebAppRequest(req)) {
    res.status(403).json({ error: 'Super Admin is only accessible from the PWA application.' });
    return;
  }

  const creds = getSuperAdminEnvCredentials();
  if (!creds) {
    res.status(503).json({
      error: 'Super Admin login ID & password are not configured in environment variables.',
    });
    return;
  }

  const id = String(req.body?.id || '').trim();
  const password = String(req.body?.password || '').trim();

  if (!verifySuperAdminCredentials(id, password)) {
    res.status(401).json({ error: 'Invalid Super Admin ID or password.' });
    return;
  }

  const token = createSuperAdminToken(creds.id);
  res.json({ success: true, token });
});

// GET /api/super-admin/config
router.get('/config', requireSuperAdmin, async (_req: Request, res: Response) => {
  try {
    const config = await getSuperAdminWinConfig();
    res.json({ success: true, config });
  } catch (err: any) {
    res.status(500).json({ error: err?.message || 'Failed to load configuration' });
  }
});

// PUT /api/super-admin/config
router.put('/config', requireSuperAdmin, async (req: Request, res: Response) => {
  try {
    const saved = await saveSuperAdminWinConfig(req.body || {});
    res.json({ success: true, config: saved });
  } catch (err: any) {
    res.status(500).json({ error: err?.message || 'Failed to save configuration' });
  }
});

// GET /api/super-admin/lookup-user?telegram_id=...
router.get('/lookup-user', requireSuperAdmin, async (req: Request, res: Response) => {
  try {
    const raw = String(req.query.telegram_id || '').trim();
    if (!raw) {
      res.status(400).json({ error: 'telegram_id is required' });
      return;
    }

    const candidates = new Set<string>([raw]);
    const digits = raw.replace(/[^\d]/g, '');
    if (digits) candidates.add(digits);
    if (digits.startsWith('251') && digits.length === 12) {
      candidates.add(digits.slice(3));
      candidates.add('0' + digits.slice(3));
    } else if (digits.startsWith('0') && digits.length === 10) {
      candidates.add(digits.slice(1));
    } else if ((digits.startsWith('9') || digits.startsWith('7')) && digits.length === 9) {
      candidates.add('0' + digits);
    }

    const { data, error } = await supabase
      .from('users')
      .select('telegram_id, first_name, username')
      .in('telegram_id', Array.from(candidates))
      .limit(1)
      .maybeSingle();

    if (error) {
      res.status(500).json({ error: error.message });
      return;
    }

    res.json({ found: Boolean(data), user: data || null });
  } catch (err: any) {
    res.status(500).json({ error: err?.message || 'Lookup failed' });
  }
});

export default router;
