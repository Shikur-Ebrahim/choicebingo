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
const gameTargetPatternMap = new Map<string, Set<number>>();

export function clearGameSteerDecision(gameId: string): void {
  for (const key of Array.from(gameSteerDecisions.keys())) {
    if (key.startsWith(`${gameId}:`)) {
      gameSteerDecisions.delete(key);
    }
  }
  gameTargetPatternMap.delete(gameId);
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
 * Generate minimal winning number sets for a card under the
 * 2-Line OR 4-Outer-Corners Bingo rule (66 line pairs + optional 1 outer corners = 67 sets).
 */
export function getBingoWinningLines(card: number[][], includeCorners = true): number[][] {
  const { lines, corners } = getCardPatterns(card);
  const winningSets: number[][] = [];

  if (includeCorners && corners.length === 4) {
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
 * Choose the next Bingo ball naturally so the configured target player completes a genuine,
 * randomly selected 2-Line winning pattern (never steering toward 4 corners) while mixing
 * normal random balls across the 75-ball pool so the draw looks completely organic.
 */
export function pickSmartBallForTarget(
  pool: number[],
  called: number[],
  targetCards: number[][][],
  opponentCards: number[][][],
  gameId?: string,
): number {
  if (pool.length <= 1) return pool[0];

  const calledSet = new Set(called.map(Number));

  // Precompute ALL 67 winning patterns (2-lines + 4 corners) for every opponent card
  const opMissingByCard: Set<number>[][] = [];
  let minOpMissing = 99;

  for (const card of opponentCards) {
    const cardLines: Set<number>[] = [];
    for (const line of getBingoWinningLines(card, true)) {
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

  // Track target 4-corner sets separately so we avoid accidental 4-corner wins before 2 lines complete
  const targetCornerFinisher = new Set<number>();
  let targetAlreadyHasBingo = false;

  for (const card of targetCards) {
    const { corners } = getCardPatterns(card);
    if (corners.length === 4) {
      const missingCorners = corners.filter(num => !calledSet.has(num));
      if (missingCorners.length === 0) targetAlreadyHasBingo = true;
      else if (missingCorners.length === 1) targetCornerFinisher.add(missingCorners[0]);
    }
  }

  // Collect ONLY 2-Line patterns (includeCorners = false) for the target player
  const twoLineSets: { pattern: Set<number>; missing: number[]; missingSet: Set<number> }[] = [];
  for (const card of targetCards) {
    for (const linePair of getBingoWinningLines(card, false)) {
      const patSet = new Set(linePair);
      const missing = linePair.filter(num => !calledSet.has(num));
      if (missing.length === 0) {
        targetAlreadyHasBingo = true;
      } else {
        twoLineSets.push({ pattern: patSet, missing, missingSet: new Set(missing) });
      }
    }
  }

  const pickRandomSafe = (candidates: number[], avoidCornerFinish = true): number => {
    const nonCorner = avoidCornerFinish
      ? candidates.filter(n => !targetCornerFinisher.has(n))
      : candidates;
    const activeList = nonCorner.length > 0 ? nonCorner : candidates;

    let bestScore = Infinity;
    let best: number[] = [];
    for (const n of activeList) {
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
  // keep picking random safe balls that never let an opponent win.
  if (targetAlreadyHasBingo) {
    return pickRandomSafe(safePool.length > 0 ? safePool : pool, false);
  }

  // Fallback if every remaining ball would let an opponent win
  if (safePool.length === 0) {
    const targetWinningNow = pool.filter(n =>
      twoLineSets.some(l => l.missing.length === 1 && l.missingSet.has(n))
    );
    return pickRandomSafe(targetWinningNow.length > 0 ? targetWinningNow : pool, false);
  }

  // Retrieve or randomly commit to a specific 2-Line pattern for this game
  let committedEntry: { pattern: Set<number>; missing: number[]; missingSet: Set<number> } | null = null;
  if (gameId && gameTargetPatternMap.has(gameId)) {
    const savedPat = gameTargetPatternMap.get(gameId)!;
    const found = twoLineSets.find(
      tl => tl.pattern.size === savedPat.size && Array.from(savedPat).every(x => tl.pattern.has(x))
    );
    if (found && found.missing.some(x => safeSet.has(x))) {
      const allSafe = found.missing.every(x => safeSet.has(x));
      if (allSafe || !twoLineSets.some(tl => tl.missing.every(x => safeSet.has(x)))) {
        committedEntry = found;
      }
    }
  }

  if (!committedEntry && twoLineSets.length > 0) {
    // Prefer 2-line patterns whose remaining balls are all safe (no instant opponent win)
    const allSafePatterns = twoLineSets.filter(tl => tl.missing.every(x => safeSet.has(x)));
    const candidatePatterns = allSafePatterns.length > 0 ? allSafePatterns : twoLineSets.filter(tl => tl.missing.some(x => safeSet.has(x)));

    if (candidatePatterns.length > 0) {
      // Avoid patterns that overlap heavily with 4 corners when other pure 2-line options exist
      const ranked = candidatePatterns.map(tl => {
        let dangerSum = 0;
        for (const x of tl.missing) {
          dangerSum += (opOneAwayHits.get(x) || 0) * 50 + (opTwoAwayHits.get(x) || 0) * 3;
        }
        return { tl, score: tl.missing.length * 100 + dangerSum + Math.random() * 450 };
      });
      ranked.sort((a, b) => a.score - b.score);
      // Randomly pick among top 8 diverse 2-line patterns so every game feels completely fresh!
      const topSlice = ranked.slice(0, Math.min(8, ranked.length));
      committedEntry = topSlice[Math.floor(Math.random() * topSlice.length)].tl;
      if (gameId && committedEntry) {
        gameTargetPatternMap.set(gameId, committedEntry.pattern);
      }
    }
  }

  if (!committedEntry) {
    return pickRandomSafe(safePool);
  }

  const patternMissing = committedEntry.missing;
  const safePatternMissing = patternMissing.filter(x => safeSet.has(x));

  // If opponents are NOT in immediate danger (minOpMissing >= 2) and we have room,
  // pace the 2-line completion organically over ~16-24 calls mixed with random BINGO balls!
  const dangerUrgent =
    minOpMissing <= 1 ||
    safePool.length < pool.length ||
    pool.length <= 22;

  const canFinishNow = called.length >= 16 || dangerUrgent;

  // 1. If committed 2-line pattern only needs 1 final ball:
  if (patternMissing.length === 1) {
    const finalBall = patternMissing[0];
    if (safeSet.has(finalBall) && canFinishNow) {
      return finalBall;
    }
    // Hold final winning ball briefly until natural call length (>= 16) or opponent pressure
    const neutralHold = safePool.filter(n => n !== finalBall && !targetCornerFinisher.has(n));
    if (neutralHold.length > 0 && !dangerUrgent) {
      return pickRandomSafe(neutralHold);
    }
    if (safeSet.has(finalBall)) return finalBall;
  }

  // 2. While building the 2-line pattern organically (no immediate danger):
  // Mix random safe neutral balls (~50% early, ~25% mid-game) with random pattern numbers
  const neutralSafe = safePool.filter(n => !committedEntry!.missingSet.has(n));
  if (!dangerUrgent && neutralSafe.length >= 6 && safePatternMissing.length >= 2) {
    const neutralChance = called.length < 8 ? 0.55 : called.length < 15 ? 0.40 : 0.15;
    if (Math.random() < neutralChance) {
      // Pick randomly among low-danger neutral safe balls across the board
      const lowDangerNeutral = neutralSafe.filter(n => (opOneAwayHits.get(n) || 0) === 0);
      const poolChoice = lowDangerNeutral.length > 0 ? lowDangerNeutral : neutralSafe;
      return poolChoice[Math.floor(Math.random() * poolChoice.length)];
    }
  }

  // 3. Pick a ball from the committed 2-line pattern (random among safe pattern balls when safe)
  if (safePatternMissing.length > 0) {
    const nonCornerPattern = safePatternMissing.filter(n => !targetCornerFinisher.has(n));
    const patChoices = nonCornerPattern.length > 0 ? nonCornerPattern : safePatternMissing;

    if (!dangerUrgent && patChoices.length > 1) {
      // Random selection among safe pattern cells so balls don't fill top-to-bottom predictably
      const safePat = patChoices.filter(n => (opOneAwayHits.get(n) || 0) === 0);
      const finalChoices = safePat.length > 0 ? safePat : patChoices;
      return finalChoices[Math.floor(Math.random() * finalChoices.length)];
    }
    return pickRandomSafe(patChoices);
  }

  return pickRandomSafe(safePool);
}

