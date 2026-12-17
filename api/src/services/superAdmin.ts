import crypto from 'crypto';
import { supabase } from './supabase';

export interface StakeWinHistoryItem {
  game_id: string;
  won_at: string;
  prize: number;
}

export interface StakeWinTarget {
  enabled: boolean;
  telegram_id: string;
  target_wins: number;
  wins_used: number;
  created_at?: string;
  expires_at?: string;
  next_win_after?: string;
  skip_games_left: number;
  last_seen_game_id?: string;
  win_history?: StakeWinHistoryItem[];
}

export interface SuperAdminWinConfig {
  enabled: boolean;
  stakes: Record<string, StakeWinTarget>;
  updated_at?: string;
}

const VALID_STAKES = ['10', '20', '50', '100'] as const;
const CONFIG_SETTINGS_KEY = 'super_admin_win_config';
const TWENTY_FOUR_HOURS_MS = 24 * 60 * 60 * 1000;

export const DEFAULT_SUPER_ADMIN_CONFIG: SuperAdminWinConfig = {
  enabled: true,
  stakes: {
    '10': { enabled: false, telegram_id: '', target_wins: 1, wins_used: 0, skip_games_left: 0, win_history: [] },
    '20': { enabled: false, telegram_id: '', target_wins: 1, wins_used: 0, skip_games_left: 0, win_history: [] },
    '50': { enabled: false, telegram_id: '', target_wins: 1, wins_used: 0, skip_games_left: 0, win_history: [] },
    '100': { enabled: false, telegram_id: '', target_wins: 1, wins_used: 0, skip_games_left: 0, win_history: [] },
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

function clampTargetWins(val: any): number {
  const n = Math.round(Number(val));
  if (Number.isNaN(n) || n < 1) return 1;
  return Math.min(5, n);
}

export function isStakeTargetActive(entry: StakeWinTarget | undefined, nowMs = Date.now()): boolean {
  if (!entry || !entry.enabled || !entry.telegram_id.trim()) return false;
  if ((entry.wins_used || 0) >= clampTargetWins(entry.target_wins)) return false;
  if (entry.expires_at) {
    const expMs = new Date(entry.expires_at).getTime();
    if (!Number.isNaN(expMs) && nowMs >= expMs) return false;
  }
  return true;
}

function normalizeConfig(raw: any): SuperAdminWinConfig {
  const nowMs = Date.now();
  const stakes: Record<string, StakeWinTarget> = {};
  for (const s of VALID_STAKES) {
    const entry = raw?.stakes?.[s] || {};
    const targetWins = clampTargetWins(entry.target_wins ?? 1);
    const winsUsed = Math.max(0, Math.round(Number(entry.wins_used ?? 0)) || 0);
    const expiresAt = entry.expires_at ? String(entry.expires_at) : undefined;
    const isExpiredByTime = Boolean(expiresAt && !Number.isNaN(new Date(expiresAt).getTime()) && nowMs >= new Date(expiresAt).getTime());
    const isExpiredByWins = winsUsed >= targetWins;

    stakes[s] = {
      enabled: Boolean(entry.enabled) && Boolean(String(entry.telegram_id || '').trim()) && !isExpiredByTime && !isExpiredByWins,
      telegram_id: String(entry.telegram_id || '').trim(),
      target_wins: targetWins,
      wins_used: winsUsed,
      created_at: entry.created_at ? String(entry.created_at) : undefined,
      expires_at: expiresAt,
      next_win_after: entry.next_win_after ? String(entry.next_win_after) : undefined,
      skip_games_left: Math.max(0, Math.round(Number(entry.skip_games_left ?? 0)) || 0),
      last_seen_game_id: entry.last_seen_game_id ? String(entry.last_seen_game_id) : undefined,
      win_history: Array.isArray(entry.win_history) ? entry.win_history : [],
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

export async function getSuperAdminWinConfig(forceFresh = false): Promise<SuperAdminWinConfig> {
  if (!forceFresh && _cfgCache && Date.now() - _cfgCacheAt < CFG_CACHE_TTL_MS) {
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

async function persistSuperAdminWinConfig(config: SuperAdminWinConfig): Promise<void> {
  const nowIso = new Date().toISOString();
  config.updated_at = nowIso;

  const { error } = await supabase.from('settings').upsert(
    {
      key: CONFIG_SETTINGS_KEY,
      value: JSON.stringify(config),
      updated_at: nowIso,
    },
    { onConflict: 'key' }
  );

  if (error) {
    throw new Error(error.message);
  }

  _cfgCache = config;
  _cfgCacheAt = Date.now();
}

export async function saveSuperAdminWinConfig(input: Partial<SuperAdminWinConfig> & { reset_stakes?: string[] }): Promise<SuperAdminWinConfig> {
  const current = await getSuperAdminWinConfig(true);
  const mergedStakes: Record<string, StakeWinTarget> = {};
  const resetSet = new Set(Array.isArray(input?.reset_stakes) ? input.reset_stakes.map(String) : []);
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();

  for (const s of VALID_STAKES) {
    const incoming: any = input?.stakes?.[s];
    const prev = current.stakes[s] || DEFAULT_SUPER_ADMIN_CONFIG.stakes[s];

    const tid = incoming?.telegram_id !== undefined ? String(incoming.telegram_id).trim() : prev.telegram_id;
    const requestedEnabled = incoming?.enabled !== undefined ? Boolean(incoming.enabled) : prev.enabled;
    const targetWins = clampTargetWins(incoming?.target_wins !== undefined ? incoming.target_wins : prev.target_wins);

    const prevWasActive = isStakeTargetActive(prev, nowMs);
    const idChanged = tid !== prev.telegram_id;
    const winsChanged = targetWins !== prev.target_wins;
    const restarting = resetSet.has(s) || Boolean(incoming?.reset) || (!prevWasActive && requestedEnabled && Boolean(tid));

    if (!tid) {
      mergedStakes[s] = {
        enabled: false,
        telegram_id: '',
        target_wins: targetWins,
        wins_used: 0,
        skip_games_left: 0,
        win_history: [],
      };
    } else if (idChanged || winsChanged || restarting) {
      // Fresh 24-hour target window
      const firstSkip = targetWins === 1 ? 0 : (Math.random() < 0.5 ? 0 : 1);
      mergedStakes[s] = {
        enabled: requestedEnabled,
        telegram_id: tid,
        target_wins: targetWins,
        wins_used: 0,
        created_at: nowIso,
        expires_at: new Date(nowMs + TWENTY_FOUR_HOURS_MS).toISOString(),
        next_win_after: nowIso,
        skip_games_left: firstSkip,
        last_seen_game_id: '',
        win_history: [],
      };
    } else {
      const stillValid = isStakeTargetActive({ ...prev, enabled: requestedEnabled }, nowMs);
      mergedStakes[s] = {
        ...prev,
        enabled: stillValid,
        telegram_id: tid,
        target_wins: targetWins,
      };
    }
  }

  const nextConfig: SuperAdminWinConfig = {
    enabled: input?.enabled !== undefined ? Boolean(input.enabled) : current.enabled,
    stakes: mergedStakes,
    updated_at: nowIso,
  };

  await persistSuperAdminWinConfig(nextConfig);
  return nextConfig;
}

const gameSteerDecisions = new Map<string, boolean>();

export function clearGameSteerDecision(gameId: string): void {
  for (const key of Array.from(gameSteerDecisions.keys())) {
    if (key.startsWith(`${gameId}:`)) {
      gameSteerDecisions.delete(key);
    }
  }
}

export async function getActiveStakeTarget(stake: number | string): Promise<string | null> {
  const cfg = await getSuperAdminWinConfig();
  if (!cfg.enabled) return null;
  const entry = cfg.stakes[String(stake)];
  if (!isStakeTargetActive(entry, Date.now())) return null;
  return entry.telegram_id.trim();
}

/**
 * Decide (once per game) whether this specific game should be steered for the target user,
 * respecting target_wins (1..5), 24-hour expiration, and random spacing across different games/times.
 */
export async function shouldSteerGameForTarget(
  stake: number | string,
  gameId: string,
  targetTid: string,
): Promise<boolean> {
  const key = `${gameId}:${stake}`;
  if (gameSteerDecisions.has(key)) {
    return gameSteerDecisions.get(key)!;
  }

  const cfg = await getSuperAdminWinConfig(true);
  const stakeKey = String(stake);
  const entry = cfg.stakes[stakeKey];
  const nowMs = Date.now();

  if (!cfg.enabled || !isStakeTargetActive(entry, nowMs) || !matchesTargetId(targetTid, entry.telegram_id)) {
    gameSteerDecisions.set(key, false);
    return false;
  }

  const nextAfterMs = entry.next_win_after ? new Date(entry.next_win_after).getTime() : 0;
  const waitingCooldown = !Number.isNaN(nextAfterMs) && nowMs < nextAfterMs;
  const waitingSkip = (entry.skip_games_left || 0) > 0;

  if (waitingSkip || waitingCooldown) {
    // Let this game run 100% randomly and decrement skip counter once per unique game
    if (entry.last_seen_game_id !== gameId) {
      entry.skip_games_left = Math.max(0, (entry.skip_games_left || 0) - 1);
      entry.last_seen_game_id = gameId;
      try {
        await persistSuperAdminWinConfig(cfg);
      } catch (e: any) {
        console.error('[superAdmin] Failed to update skip counter:', e?.message || e);
      }
    }
    gameSteerDecisions.set(key, false);
    return false;
  }

  if (entry.last_seen_game_id !== gameId) {
    entry.last_seen_game_id = gameId;
    try {
      await persistSuperAdminWinConfig(cfg);
    } catch {}
  }

  gameSteerDecisions.set(key, true);
  return true;
}

/**
 * Record a completed win for the configured target user on a stake.
 * Updates wins_used, schedules the next random cooldown (if wins remain),
 * or immediately expires the rule once target_wins is reached.
 */
export async function recordSuperAdminWin(
  stake: number | string,
  winnerTelegramIds: string,
  gameId: string,
  prize: number,
): Promise<void> {
  clearGameSteerDecision(gameId);

  try {
    const cfg = await getSuperAdminWinConfig(true);
    const stakeKey = String(stake);
    const entry = cfg.stakes[stakeKey];
    if (!entry || !entry.enabled || !entry.telegram_id.trim()) return;

    const winnerIds = String(winnerTelegramIds || '')
      .split(',')
      .map(s => s.trim())
      .filter(Boolean);

    const matched = winnerIds.some(wid => matchesTargetId(wid, entry.telegram_id));
    if (!matched) return;

    const history = Array.isArray(entry.win_history) ? [...entry.win_history] : [];
    if (history.some(h => h.game_id === gameId)) return; // Already recorded

    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();

    entry.wins_used = (entry.wins_used || 0) + 1;
    history.push({ game_id: gameId, won_at: nowIso, prize: Number(prize || 0) });
    entry.win_history = history;

    if (entry.wins_used >= clampTargetWins(entry.target_wins)) {
      // All configured wins completed -> auto-expire immediately
      entry.enabled = false;
      entry.skip_games_left = 0;
      console.log(`👑 [SuperAdmin] Target ${entry.telegram_id} on Stake ${stakeKey} completed ${entry.wins_used}/${entry.target_wins} wins — auto-expired.`);
    } else {
      // Schedule next win randomly across different games and different times within 24h window
      const skip = 1 + Math.floor(Math.random() * 3); // 1 to 3 games skipped randomly
      const expMs = entry.expires_at ? new Date(entry.expires_at).getTime() : (nowMs + TWENTY_FOUR_HOURS_MS);
      const msRemaining = Math.max(0, expMs - nowMs);
      const delayMin = msRemaining > 45 * 60 * 1000 ? (2 + Math.floor(Math.random() * 9)) : 0; // 2-10 min spacing
      entry.skip_games_left = skip;
      entry.next_win_after = new Date(nowMs + delayMin * 60 * 1000).toISOString();
      console.log(`👑 [SuperAdmin] Target ${entry.telegram_id} on Stake ${stakeKey} won ${entry.wins_used}/${entry.target_wins}. Next win in ~${skip} games / ${delayMin}m.`);
    }

    await persistSuperAdminWinConfig(cfg);
  } catch (err: any) {
    console.error('[superAdmin] Failed to record win:', err?.message || err);
  }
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
 * Extract the 12 standard Bingo lines (5 rows, 5 cols, 2 diagonals)
 * and the 4 outer corners pattern from a 5x5 card matrix, excluding 0 (FREE cell).
 */
export function getCardPatterns(card: number[][]): { lines: number[][]; corners: number[] } {
  if (!Array.isArray(card) || card.length < 5) return { lines: [], corners: [] };
  const lines: number[][] = [];

  const readCells = (coords: [number, number][]): number[] | null => {
    const nums: number[] = [];
    for (const [r, c] of coords) {
      const val = Number(card[r]?.[c] ?? -1);
      if (val < 0 || Number.isNaN(val)) return null;
      if (val > 0) nums.push(val);
    }
    return nums;
  };

  for (let r = 0; r < 5; r++) {
    const nums = readCells([[r, 0], [r, 1], [r, 2], [r, 3], [r, 4]]);
    if (nums) lines.push(nums);
  }
  for (let c = 0; c < 5; c++) {
    const nums = readCells([[0, c], [1, c], [2, c], [3, c], [4, c]]);
    if (nums) lines.push(nums);
  }
  const d1 = readCells([[0, 0], [1, 1], [2, 2], [3, 3], [4, 4]]);
  if (d1) lines.push(d1);
  const d2 = readCells([[0, 4], [1, 3], [2, 2], [3, 1], [4, 0]]);
  if (d2) lines.push(d2);

  const corners = readCells([[0, 0], [0, 4], [4, 0], [4, 4]]) || [];
  return { lines, corners };
}

/**
 * Generate all minimal winning number sets for a card under the
 * 2-Line OR 4-Outer-Corners Bingo rule (66 line pairs + 1 outer corners = 67 sets).
 */
export function getBingoWinningLines(card: number[][]): number[][] {
  const { lines, corners } = getCardPatterns(card);
  const winningSets: number[][] = [];

  if (corners.length === 4) {
    winningSets.push(corners);
  }

  for (let i = 0; i < lines.length; i++) {
    for (let j = i + 1; j < lines.length; j++) {
      const union = Array.from(new Set([...lines[i], ...lines[j]]));
      if (union.length > 0) winningSets.push(union);
    }
  }

  return winningSets;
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

