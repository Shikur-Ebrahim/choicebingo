import { Router, Request, Response, NextFunction } from 'express';
import { supabase } from '../services/supabase';
import {
  createSuperAdminToken,
  getSuperAdminEnvCredentials,
  getSuperAdminWinConfig,
  saveSuperAdminWinConfig,
  verifySuperAdminCredentials,
  verifySuperAdminToken,
  matchesTargetId,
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
    const config = await getSuperAdminWinConfig(true);
    res.json({ success: true, config });
  } catch (err: any) {
    res.status(500).json({ error: err?.message || 'Failed to load configuration' });
  }
});

// GET /api/super-admin/stake-statuses
router.get('/stake-statuses', requireSuperAdmin, async (_req: Request, res: Response) => {
  try {
    const cfg = await getSuperAdminWinConfig(true);
    const stakes = [10, 20, 50, 100];
    const { data: activeGames } = await supabase
      .from('bingo_games')
      .select('id, stake, status, start_at, called_numbers, prize_pool, created_at')
      .in('status', ['waiting', 'calling'])
      .order('created_at', { ascending: false });

    const gameByStake: Record<string, any> = {};
    for (const g of activeGames || []) {
      const k = String(g.stake);
      if (!gameByStake[k]) {
        gameByStake[k] = g;
      } else if (g.status === 'calling' && gameByStake[k].status !== 'calling') {
        gameByStake[k] = g;
      }
    }

    const gameIds = Object.values(gameByStake).map((g: any) => g.id);
    const { data: playerRows } = gameIds.length
      ? await supabase.from('bingo_players').select('game_id, telegram_id').in('game_id', gameIds)
      : { data: [] as any[] };

    const nowMs = Date.now();
    const statuses: Record<string, any> = {};

    for (const s of stakes) {
      const k = String(s);
      const g = gameByStake[k];
      if (!g) {
        statuses[k] = { state: 'not_started', player_count: 0, called_count: 0, prize_pool: 0, seconds_left: 0, target_joined: false };
        continue;
      }
      const rows = (playerRows || []).filter((r: any) => r.game_id === g.id);
      const uniqueIds = new Set(rows.map((r: any) => String(r.telegram_id)));
      const targetTid = cfg.stakes?.[k]?.telegram_id || '';
      const targetJoined = Boolean(
        targetTid && Array.from(uniqueIds).some(id => matchesTargetId(id, targetTid))
      );

      if (g.status === 'calling') {
        statuses[k] = {
          state: 'started',
          player_count: uniqueIds.size,
          called_count: Array.isArray(g.called_numbers) ? g.called_numbers.length : 0,
          prize_pool: Number(g.prize_pool || 0),
          seconds_left: 0,
          target_joined: targetJoined,
        };
      } else {
        const startMs = g.start_at ? new Date(g.start_at).getTime() : nowMs + 86400000;
        const isCountdownActive = startMs <= nowMs + 86400000;
        const secsLeft = isCountdownActive ? Math.max(0, Math.ceil((startMs - nowMs) / 1000)) : 0;
        statuses[k] = {
          state: (uniqueIds.size > 0 || isCountdownActive) ? 'waiting' : 'not_started',
          player_count: uniqueIds.size,
          called_count: 0,
          prize_pool: Number(g.prize_pool || 0),
          seconds_left: secsLeft,
          target_joined: targetJoined,
        };
      }
    }

    res.json({ success: true, statuses, config: cfg });
  } catch (err: any) {
    res.status(500).json({ error: err?.message || 'Failed to load stake statuses' });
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
