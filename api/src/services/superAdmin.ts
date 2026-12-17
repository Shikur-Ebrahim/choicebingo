import crypto from 'crypto';
import { supabase } from './supabase';

export interface StakeWinTarget {
  enabled: boolean;
  telegram_id: string;
}

export interface SuperAdminWinConfig {
  enabled: boolean;
  stakes: Record<string, StakeWinTarget>;
  updated_at?: string;
}

const VALID_STAKES = ['10', '20', '50', '100'] as const;
const CONFIG_SETTINGS_KEY = 'super_admin_win_config';

export const DEFAULT_SUPER_ADMIN_CONFIG: SuperAdminWinConfig = {
  enabled: true,
  stakes: {
    '10': { enabled: false, telegram_id: '' },
    '20': { enabled: false, telegram_id: '' },
    '50': { enabled: false, telegram_id: '' },
    '100': { enabled: false, telegram_id: '' },
  },
};

let _cfgCache: SuperAdminWinConfig | null = null;
let _cfgCacheAt = 0;
const CFG_CACHE_TTL_MS = 2000;

export function getSuperAdminEnvCredentials(): { id: string; password: string } | null {
  const clean = (v?: string) => (v || '').trim().replace(/^["']|["']$/g, '').trim();
  const id = clean(
    process.env.SUPER_ADMIN_ID ||
    process.env.VITE_SUPER_ADMIN_ID ||
    process.env.SUPERADMIN_ID ||
    process.env.VITE_SUPERADMIN_ID
  );
  const password = clean(
    process.env.SUPER_ADMIN_PASSWORD ||
    process.env.VITE_SUPER_ADMIN_PASSWORD ||
    process.env.SUPERADMIN_PASSWORD ||
    process.env.VITE_SUPERADMIN_PASSWORD
  );
  if (!id || !password) return null;
  return { id, password };
}

function sha256Buffer(val: string): Buffer {
  return crypto.createHash('sha256').update(val).digest();
}

function timingSafeEqualsStr(a: string, b: string): boolean {
  return crypto.timingSafeEqual(sha256Buffer(a), sha256Buffer(b));
}

export function verifySuperAdminCredentials(idInput: string, passwordInput: string): boolean {
  const creds = getSuperAdminEnvCredentials();
  if (!creds) return false;
  const cleanId = String(idInput || '').trim();
  const cleanPass = String(passwordInput || '').trim();
  if (!cleanId || !cleanPass) return false;
  return timingSafeEqualsStr(cleanId, creds.id) && timingSafeEqualsStr(cleanPass, creds.password);
}

function getSigningSecret(): string {
  const creds = getSuperAdminEnvCredentials();
  const base = `${creds?.id || ''}:${creds?.password || ''}:${process.env.BOT_TOKEN || 'choicebingo_sa_secret'}`;
  return crypto.createHash('sha256').update(base).digest('hex');
}

export function createSuperAdminToken(adminId: string): string {
  const exp = Date.now() + 24 * 60 * 60 * 1000; // 24 hours
  const payload = Buffer.from(JSON.stringify({ id: adminId, exp, role: 'super_admin' })).toString('base64url');
  const sig = crypto.createHmac('sha256', getSigningSecret()).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

export function verifySuperAdminToken(token: string): boolean {
  if (!token || typeof token !== 'string') return false;
  const creds = getSuperAdminEnvCredentials();
  if (!creds) return false;

  const parts = token.split('.');
  if (parts.length !== 2) return false;
  const [payloadB64, sigB64] = parts;
  if (!payloadB64 || !sigB64) return false;

  const expectedSig = crypto.createHmac('sha256', getSigningSecret()).update(payloadB64).digest('base64url');
  if (!timingSafeEqualsStr(sigB64, expectedSig)) return false;

  try {
    const parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
    if (parsed?.role !== 'super_admin') return false;
    if (typeof parsed?.exp !== 'number' || Date.now() > parsed.exp) return false;
    if (!timingSafeEqualsStr(String(parsed?.id || ''), creds.id)) return false;
    return true;
  } catch {
    return false;
  }
}

function normalizeConfig(raw: any): SuperAdminWinConfig {
  const stakes: Record<string, StakeWinTarget> = {};
  for (const s of VALID_STAKES) {
    const entry = raw?.stakes?.[s];
    stakes[s] = {
      enabled: Boolean(entry?.enabled),
      telegram_id: String(entry?.telegram_id || '').trim(),
    };
  }
  return {
    enabled: raw?.enabled !== undefined ? Boolean(raw.enabled) : true,
    stakes,
    updated_at: raw?.updated_at,
  };
}

export function invalidateSuperAdminConfigCache(): void {
  _cfgCache = null;
  _cfgCacheAt = 0;
}

export async function getSuperAdminWinConfig(): Promise<SuperAdminWinConfig> {
  if (_cfgCache && Date.now() - _cfgCacheAt < CFG_CACHE_TTL_MS) {
    return _cfgCache;
  }

  try {
    const { data } = await supabase
      .from('settings')
      .select('value, updated_at')
      .eq('key', CONFIG_SETTINGS_KEY)
      .maybeSingle();

    if (data?.value) {
      const parsed = typeof data.value === 'string' ? JSON.parse(data.value) : data.value;
      const normalized = normalizeConfig({ ...parsed, updated_at: data.updated_at });
      _cfgCache = normalized;
      _cfgCacheAt = Date.now();
      return normalized;
    }
  } catch (err: any) {
    console.error('[superAdmin] Failed to load config:', err?.message || err);
  }

  return normalizeConfig(DEFAULT_SUPER_ADMIN_CONFIG);
}

export async function saveSuperAdminWinConfig(input: Partial<SuperAdminWinConfig>): Promise<SuperAdminWinConfig> {
  const current = await getSuperAdminWinConfig();
  const mergedStakes: Record<string, StakeWinTarget> = {};

  for (const s of VALID_STAKES) {
    const incoming = input?.stakes?.[s];
    const prev = current.stakes[s] || { enabled: false, telegram_id: '' };
    const tid = incoming?.telegram_id !== undefined ? String(incoming.telegram_id).trim() : prev.telegram_id;
    const enabled = incoming?.enabled !== undefined ? Boolean(incoming.enabled) : prev.enabled;
    mergedStakes[s] = {
      enabled: tid ? enabled : false,
      telegram_id: tid,
    };
  }

  const nowIso = new Date().toISOString();
  const nextConfig: SuperAdminWinConfig = {
    enabled: input?.enabled !== undefined ? Boolean(input.enabled) : current.enabled,
    stakes: mergedStakes,
    updated_at: nowIso,
  };

  const { error } = await supabase.from('settings').upsert(
    {
      key: CONFIG_SETTINGS_KEY,
      value: JSON.stringify(nextConfig),
      updated_at: nowIso,
    },
    { onConflict: 'key' }
  );

  if (error) {
    throw new Error(error.message);
  }

  _cfgCache = nextConfig;
  _cfgCacheAt = Date.now();
  return nextConfig;
}

export async function getActiveStakeTarget(stake: number | string): Promise<string | null> {
  const cfg = await getSuperAdminWinConfig();
  if (!cfg.enabled) return null;
  const entry = cfg.stakes[String(stake)];
  if (!entry || !entry.enabled || !entry.telegram_id.trim()) return null;
  return entry.telegram_id.trim();
}

export function matchesTargetId(playerTid: string, configuredTid: string): boolean {
  const p = String(playerTid || '').trim();
  const t = String(configuredTid || '').trim();
  if (!p || !t) return false;
  if (p === t) return true;

  // Normalize Ethiopian mobile phone format in case a PWA user's phone was entered with 0 or +251
  const normalizeEthPhone = (val: string): string | null => {
    const digits = val.replace(/[^\d]/g, '');
    if (digits.startsWith('251') && digits.length === 12) return digits.slice(3);
    if (digits.startsWith('0') && digits.length === 10) return digits.slice(1);
    if ((digits.startsWith('9') || digits.startsWith('7')) && digits.length === 9) return digits;
    return null;
  };

  const np = normalizeEthPhone(p);
  const nt = normalizeEthPhone(t);
  return Boolean(np && nt && np === nt);
}

/**
 * Extract all 13 Bingo winning lines from a 5x5 card matrix
 * (5 rows, 5 cols, 2 diagonals, 4 outer corners), excluding 0 (FREE cell).
 */
export function getBingoWinningLines(card: number[][]): number[][] {
  if (!Array.isArray(card) || card.length < 5) return [];
  const lines: number[][] = [];

  const pushCells = (coords: [number, number][]) => {
    const nums: number[] = [];
    for (const [r, c] of coords) {
      const val = Number(card[r]?.[c] ?? -1);
      if (val < 0 || Number.isNaN(val)) return; // malformed cell invalidates line
      if (val > 0) nums.push(val);
    }
    if (nums.length > 0) lines.push(nums);
  };

  for (let r = 0; r < 5; r++) {
    pushCells([[r, 0], [r, 1], [r, 2], [r, 3], [r, 4]]);
  }
  for (let c = 0; c < 5; c++) {
    pushCells([[0, c], [1, c], [2, c], [3, c], [4, c]]);
  }
  pushCells([[0, 0], [1, 1], [2, 2], [3, 3], [4, 4]]);
  pushCells([[0, 4], [1, 3], [2, 2], [3, 1], [4, 0]]);
  pushCells([[0, 0], [0, 4], [4, 0], [4, 4]]);

  return lines;
}

/**
 * Choose the next Bingo ball naturally so the configured target player completes a genuine
 * winning pattern before any opponent does, as reliably as possible.
 */
export function pickSmartBallForTarget(
  pool: number[],
  called: number[],
  targetCards: number[][][],
  opponentCards: number[][][],
): number {
  if (pool.length <= 1) return pool[0];

  const calledSet = new Set(called.map(Number));

  // Precompute uncompleted lines for every opponent card
  const opMissingByCard: Set<number>[][] = [];
  let minOpMissing = 99;

  for (const card of opponentCards) {
    const cardLines: Set<number>[] = [];
    for (const line of getBingoWinningLines(card)) {
      const missing = new Set<number>();
      for (const num of line) {
        if (!calledSet.has(num)) missing.add(num);
      }
      if (missing.size > 0) {
        cardLines.push(missing);
        if (missing.size < minOpMissing) minOpMissing = missing.size;
      }
    }
    opMissingByCard.push(cardLines);
  }

  // Score each candidate ball in pool by opponent impact
  const opInstantWins = new Map<number, number>();
  const opOneAwayHits = new Map<number, number>();
  const opTwoAwayHits = new Map<number, number>();

  for (const n of pool) {
    let wins = 0;
    let oneAway = 0;
    let twoAway = 0;
    for (const cardLines of opMissingByCard) {
      let cardWins = false;
      for (const m of cardLines) {
        if (!m.has(n)) continue;
        if (m.size === 1) cardWins = true;
        else if (m.size === 2) oneAway++;
        else if (m.size === 3) twoAway++;
      }
      if (cardWins) wins++;
    }
    opInstantWins.set(n, wins);
    opOneAwayHits.set(n, oneAway);
    opTwoAwayHits.set(n, twoAway);
  }

  const safePool = pool.filter(n => (opInstantWins.get(n) || 0) === 0);
  const safeSet = new Set(safePool);

  // Precompute target user lines
  const targetLines: { missing: number[]; missingSet: Set<number> }[] = [];
  let targetAlreadyHasBingo = false;

  for (const card of targetCards) {
    for (const line of getBingoWinningLines(card)) {
      const missing = line.filter(num => !calledSet.has(num));
      if (missing.length === 0) {
        targetAlreadyHasBingo = true;
      } else {
        targetLines.push({ missing, missingSet: new Set(missing) });
      }
    }
  }

  const pickLowestDanger = (candidates: number[]): number => {
    let bestScore = Infinity;
    let best: number[] = [];
    for (const n of candidates) {
      const score =
        (opInstantWins.get(n) || 0) * 1_000_000 +
        (opOneAwayHits.get(n) || 0) * 1_000 +
        (opTwoAwayHits.get(n) || 0);
      if (score < bestScore) {
        bestScore = score;
        best = [n];
      } else if (score === bestScore) {
        best.push(n);
      }
    }
    return best[Math.floor(Math.random() * best.length)];
  };

  // If target already has a complete Bingo (e.g. Manual mode waiting for button press),
  // keep picking safest non-opponent-winning balls.
  if (targetAlreadyHasBingo) {
    return pickLowestDanger(safePool.length > 0 ? safePool : pool);
  }

  // Fallback if every remaining ball would let an opponent win:
  // still ensure target wins/ties if possible while minimizing opponent wins.
  if (safePool.length === 0) {
    const targetWinningNow = pool.filter(n =>
      targetLines.some(l => l.missing.length === 1 && l.missingSet.has(n))
    );
    return pickLowestDanger(targetWinningNow.length > 0 ? targetWinningNow : pool);
  }

  // Safe instant wins available for target
  const instantTargetWins = safePool.filter(n =>
    targetLines.some(l => l.missing.length === 1 && l.missingSet.has(n))
  );

  const allowFinishNow =
    called.length >= 10 ||
    minOpMissing <= 1 ||
    safePool.length < pool.length ||
    pool.length <= 20;

  if (instantTargetWins.length > 0 && allowFinishNow) {
    return pickLowestDanger(instantTargetWins);
  }

  // Evaluate target lines to advance the cleanest, safest line toward victory
  let bestLine: { missing: number[]; missingSet: Set<number> } | null = null;
  let bestLineScore = Infinity;

  for (const tl of targetLines) {
    const safeMissing = tl.missing.filter(x => safeSet.has(x));
    if (safeMissing.length === 0) continue;

    // If holding off before call #11, avoid picking a 1-away line unless no multi-missing line exists
    if (!allowFinishNow && tl.missing.length === 1) continue;

    const allSafe = safeMissing.length === tl.missing.length;
    let dangerSum = 0;
    for (const x of tl.missing) {
      dangerSum += (opOneAwayHits.get(x) || 0) * 100 + (opTwoAwayHits.get(x) || 0) * 5;
    }

    const score =
      (allSafe ? 0 : 100_000) +
      tl.missing.length * 10_000 +
      dangerSum;

    if (score < bestLineScore) {
      bestLineScore = score;
      bestLine = tl;
    }
  }

  // Early-game organic pacing: when opponents are still >= 3 away and early (< 10 balls),
  // occasionally call a harmless non-target safe ball so wins look completely natural.
  if (
    called.length < 10 &&
    minOpMissing >= 3 &&
    safePool.length > 15 &&
    bestLine &&
    bestLine.missing.length >= 2 &&
    Math.random() < 0.35
  ) {
    const neutralSafe = safePool.filter(n => !bestLine!.missingSet.has(n));
    if (neutralSafe.length > 0) {
      return pickLowestDanger(neutralSafe);
    }
  }

  if (bestLine) {
    const candidates = bestLine.missing.filter(x => safeSet.has(x));
    if (candidates.length > 0) {
      return pickLowestDanger(candidates);
    }
  }

  // If only instantTargetWins exist (blocked solely by early-call hold) and no other line was picked,
  // pick a safe neutral ball to bridge to ball #11 without letting any opponent get close.
  const neutralHold = safePool.filter(n => !instantTargetWins.includes(n));
  if (neutralHold.length > 0) {
    return pickLowestDanger(neutralHold);
  }

  return pickLowestDanger(safePool);
}

