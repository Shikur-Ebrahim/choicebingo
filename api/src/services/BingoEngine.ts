import { supabase } from './supabase';
import { getSettings } from '../routes/adminSettings';
import { randomUUID } from 'crypto';
import { recordUserEvent } from './eventNotifications';
import {
  getSystemPlayersConfig,
  getScheduleStatus,
  getEffectivePlayerRange,
  isWithinSchedule,
  getActiveSystemPlayersPool,
  isSystemPlayer,
  recordSystemPlayerWin,
  ensureDefaultSystemPlayersSeeded,
  DEFAULT_STAKE_RANGES,
  getWeightedBotCartelaCount,
  DEFAULT_WAITER_CONFIG,
} from './systemPlayers';
import { getFixedCartela } from './fixedCartelas';
import {
  getActiveStakeTarget,
  matchesTargetId,
  pickSmartBallForTarget,
  shouldSteerGameForTarget,
  recordSuperAdminWin,
  clearGameSteerDecision,
} from './superAdmin';
import { onUserStakePlayed } from './inviterCommissions';

const TICK_MS = 500; // 500ms tick for exact call_interval_ms execution
const STAKES  = [10, 20, 50, 100];

export { getFixedCartela };

export function generateBingoCard(cartelaNumber?: number): number[][] {
  return getFixedCartela(cartelaNumber || 1);
}

export function checkBingo(card: number[][], called: number[]): boolean {
  if (!card || !called) return false;
  const calledSet = new Set((called || []).map(Number));
  const m = (r: number, c: number) => {
    const val = Number(card[r]?.[c] ?? -1);
    return val === 0 || calledSet.has(val);
  };

  // Outer 4 corners wins immediately
  if (m(0, 0) && m(0, 4) && m(4, 0) && m(4, 4)) return true;

  // Two-line rule: complete any 2 lines (rows, columns, or diagonals)
  let completedLines = 0;
  for (let r = 0; r < 5; r++) if ([0, 1, 2, 3, 4].every(c => m(r, c))) completedLines++;
  for (let c = 0; c < 5; c++) if ([0, 1, 2, 3, 4].every(r => m(r, c))) completedLines++;
  if ([0, 1, 2, 3, 4].every(i => m(i, i))) completedLines++;
  if ([0, 1, 2, 3, 4].every(i => m(i, 4 - i))) completedLines++;

  return completedLines >= 2;
}

// ── Player Play-Mode Registry (Auto vs Manual) ──────────────────────────────
// If a player toggles to manual mode, their telegramId for the current game
// is stored here. BingoEngine will NOT auto-claim for them — they MUST click BINGO!
export const manualPlayers = new Set<string>();

export function setPlayerMode(gameId: string, telegramId: string, isAuto: boolean) {
  const key = `${gameId}:${telegramId}`;
  if (isAuto) {
    manualPlayers.delete(key);
  } else {
    manualPlayers.add(key);
  }
}

interface GameBotSession {
  targetBots: number;
  lastJoinAt: number;
  cadenceMs: number;
}

interface GameWaiterSession {
  triggerAt: number;
  targetWaiters: number;
}

class BingoEngine {
  private timer: ReturnType<typeof setInterval> | null = null;
  private cleanupTimer: ReturnType<typeof setInterval> | null = null;
  private busy = false;
  private busySince = 0;
  private botSessions = new Map<string, GameBotSession>();
  private waiterSessions = new Map<string, GameWaiterSession>();

  start() {
    if (this.timer) return;
    this.timer = setInterval(() => this.tick(), TICK_MS);
    // Recurring cleanup runs every 30 seconds to purge any finished games older than 2 minutes
    this.cleanupTimer = setInterval(() => this.cleanupOldFinishedGames(), 30000);
    console.log('🎰 BingoEngine running — auto-game loop active');

    // Run cleanup immediately on engine startup
    this.cleanupOldFinishedGames().catch(console.error);

    // Auto-seed 1000 Ethiopian players across all regions in background if needed
    ensureDefaultSystemPlayersSeeded().catch((e) => {
      console.error('[BingoEngine] Auto-seed background error:', e);
    });
  }

  /**
   * Schedule 2-minute delayed deletion for a finished game and its bingo_players
   */
  scheduleGameCleanup(gameId: string) {
    clearGameSteerDecision(gameId);
    setTimeout(async () => {
      try {
        await supabase.from('bingo_players').delete().eq('game_id', gameId);
        await supabase.from('bingo_games').delete().eq('id', gameId);
        console.log(`🧹 [BingoEngine] Game #${gameId.slice(0, 8).toUpperCase()} and players deleted (2-minute post-finish window reached)`);
      } catch (err: any) {
        console.error(`[BingoEngine] Failed to delete finished game #${gameId}:`, err?.message || err);
      }
    }, 120_000); // 2 minutes (120 seconds)
  }

  /**
   * Automatically clears finished/cancelled games and their bingo_players
   * older than 2 minutes so the database stays 100% clean, light, and within limits.
   */
  async cleanupOldFinishedGames() {
    try {
      const cutoffTime = new Date(Date.now() - 120_000).toISOString();
      const { data: oldGames } = await supabase
        .from('bingo_games')
        .select('id')
        .or('status.eq.finished,status.eq.cancelled')
        .lte('finished_at', cutoffTime)
        .limit(200);

      if (oldGames && oldGames.length > 0) {
        const ids = oldGames.map(g => g.id);
        await supabase.from('bingo_players').delete().in('game_id', ids);
        await supabase.from('bingo_games').delete().in('id', ids);
        console.log(`🧹 [BingoEngine] Auto-purged ${ids.length} finished games & their players (>2m old)`);
      }

      // Also clean any orphan finished games where finished_at was not recorded or older than 5m
      const fiveMinCutoff = new Date(Date.now() - 300_000).toISOString();
      const { data: ghostGames } = await supabase
        .from('bingo_games')
        .select('id')
        .or('status.eq.finished,status.eq.cancelled')
        .lte('created_at', fiveMinCutoff)
        .limit(100);

      if (ghostGames && ghostGames.length > 0) {
        const gIds = ghostGames.map(g => g.id);
        await supabase.from('bingo_players').delete().in('game_id', gIds);
        await supabase.from('bingo_games').delete().in('id', gIds);
      }
    } catch (e: any) {
      console.error('[BingoEngine] Auto-cleanup error:', e?.message || e);
    }
  }

  private async tick() {
    if (this.busy) {
      if (Date.now() - this.busySince > 15000) {
        console.warn('[BingoEngine] Busy timeout reached (15s), resetting lock');
        this.busy = false;
      } else {
        return;
      }
    }
    this.busy = true;
    this.busySince = Date.now();
    try { await this.step(); }
    catch (e) { console.error('[BingoEngine]', e); }
    finally { this.busy = false; }
  }

  private async step() {
    for (const stake of STAKES) {
      const { data: games } = await supabase
        .from('bingo_games')
        .select('*')
        .eq('stake', stake)
        .neq('status', 'finished')
        .order('created_at', { ascending: false });

      if (!games || games.length === 0) {
        await this.createGame(stake);
        continue;
      }

      // Prioritize active game with players or currently calling
      const activeGame = games.find(g => g.status === 'calling' || (g.prize_pool && g.prize_pool > 0)) || games[0];

      // Clean up extra empty waiting games if multiple exist
      if (games.length > 1) {
        for (const g of games) {
          if (g.id !== activeGame.id && g.status === 'waiting' && (!g.prize_pool || g.prize_pool === 0)) {
            console.log(`🧹 Cleaning up ghost game #${g.id.slice(0,8).toUpperCase()} (Stake: ${stake})`);
            await supabase.from('bingo_games').update({ status: 'finished', finished_at: new Date().toISOString() }).eq('id', g.id);
          }
        }
      }

      if (activeGame.status === 'waiting') {
        await this.handleWaiting(activeGame);
      } else if (activeGame.status === 'calling') {
        await this.handleCalling(activeGame);
      }
    }
  }

  private async createGame(stake: number) {
    const id = randomUUID();
    const label = id.split('-')[0].toUpperCase(); // for log display only
    const start_at = new Date(Date.now() + 86400000 * 365).toISOString();

    const { data: newGame, error } = await supabase.from('bingo_games').insert({
      id,
      stake,
      prize_pool: 0,
      status: 'waiting',
      called_numbers: [],
      start_at,
    }).select().single();

    if (error) {
      console.error(`[BingoEngine] Failed to create game for stake ${stake}:`, error);
    } else {
      console.log(`🎰 Game #${label} (Stake: ${stake}) created, waiting for first player`);
    }
    return newGame;
  }

  private async handleWaiting(game: any) {
    const cfg = await getSettings();

    // ── Simulate System Players (if enabled and within schedule) ─────────────
    await this.simulateSystemPlayers(game, cfg);

    // ── Simulate Waiter Players (standby bot opponent if real player is waiting alone) ───
    await this.simulateWaiterPlayers(game, cfg);

    const startTime = new Date(game.start_at).getTime();
    if (startTime > Date.now() + 86400000) return;
    if (Date.now() < startTime) return;

    const { data: pRows } = await supabase
      .from('bingo_players')
      .select('id, telegram_id, cartela_number, created_at, bonus_used, main_used')
      .eq('game_id', game.id)
      .order('created_at', { ascending: true });
    
    const players = pRows || [];
    const uniquePlayers = new Set(players.map((r: any) => r.telegram_id)).size;

    if (uniquePlayers < cfg.min_players) {
      if (players.length === 0) {
        // No players at all — reset timer to far future
        await supabase.from('bingo_games').update({
          start_at: new Date(Date.now() + 86400000 * 365).toISOString(),
          prize_pool: 0,
          updated_at: new Date().toISOString(),
        }).eq('id', game.id);
        return;
      }

      const firstJoinedTime = new Date(players[0].created_at).getTime();
      const waitingDurationSec = (Date.now() - firstJoinedTime) / 1000;
      const releaseTimeoutSec = cfg.release_time_s || 60;

      // Has the release time (default 60s) expired?
      if (waitingDurationSec >= releaseTimeoutSec) {
        console.log(`⏰ Game #${game.id.slice(0,8).toUpperCase()} (Stake: ${game.stake}): Release time reached (${Math.round(waitingDurationSec)}s >= ${releaseTimeoutSec}s). Refunding ${players.length} cartelas and releasing player.`);
        await this.refundAndResetGame(game, players);
        return;
      }

      // Still within release time: extend timer by 15s (or remaining time until releaseTimeoutSec)
      const remainingSec = Math.max(5, Math.min(15, Math.ceil(releaseTimeoutSec - waitingDurationSec)));
      await supabase.from('bingo_games').update({
        start_at: new Date(Date.now() + remainingSec * 1000).toISOString(),
        updated_at: new Date().toISOString(),
      }).eq('id', game.id);
      console.log(`🎰 Game #${game.id.slice(0,8).toUpperCase()} extended by ${remainingSec}s (${Math.round(waitingDurationSec)}s elapsed / ${releaseTimeoutSec}s total release limit)`);
      return;
    }

    // 2+ unique players: START GAME!
    this.botSessions.delete(game.id);
    this.waiterSessions.delete(game.id);
    await supabase.from('bingo_games').update({
      status: 'calling',
      called_numbers: [],
      updated_at: new Date().toISOString(),
    }).eq('id', game.id);
    console.log(`🎰 Game #${game.id.slice(0,8).toUpperCase()} started with ${uniquePlayers} unique players!`);

    // Accumulate total_games (+1) and total_stake (+ user purchased cartelas stake sum)
    try {
      const userStakeMap: Record<string, number> = {};
      for (const p of players) {
        if (!p.telegram_id) continue;
        const cartelaStake = (Number(p.main_used || 0) + Number(p.bonus_used || 0)) || Number(game.stake || 0);
        userStakeMap[p.telegram_id] = (userStakeMap[p.telegram_id] || 0) + cartelaStake;
      }

      for (const [telegramId, userStake] of Object.entries(userStakeMap)) {
        const { data: u } = await supabase
          .from('users')
          .select('total_games, total_stake')
          .eq('telegram_id', telegramId)
          .single();

        if (u) {
          const currentTotalGames = Number(u.total_games || 0);
          const currentTotalStake = Number(u.total_stake || 0);
          const nextTotalStake = Number((currentTotalStake + userStake).toFixed(2));
          await supabase.from('users').update({
            total_games: currentTotalGames + 1,
            total_stake: nextTotalStake,
          }).eq('telegram_id', telegramId);
          await onUserStakePlayed(telegramId, nextTotalStake);
        }
      }
    } catch (e: any) {
      console.error(`[BingoEngine] Failed to update user game/stake stats for game #${game.id}:`, e?.message);
    }
  }

  /**
   * Paced, organic simulation of System (virtual) players across the 30-second waiting interval.
   * Bots select cartelas gradually and randomly across the entire 1-100 board (not all at once).
   */
  private async simulateSystemPlayers(game: any, cfg: any) {
    try {
      const botCfg = await getSystemPlayersConfig();
      const stakeNum = Number(game.stake);

      // Check if engine is enabled and stake is in target stakes
      if (!botCfg.enabled || !botCfg.target_stakes.includes(stakeNum)) {
        this.botSessions.delete(game.id);
        return;
      }

      // Check schedule status (organic ramp up, peak, ramp down, trickle)
      const scheduleStatus = getScheduleStatus(botCfg);
      if (!scheduleStatus.isActive) {
        this.botSessions.delete(game.id);
        return;
      }

      // Determine target bot count for this game based on its stake
      const stakeKey = String(stakeNum);
      const stakeRanges = botCfg.stake_player_ranges || DEFAULT_STAKE_RANGES;
      const targetRange = stakeRanges[stakeKey] || {
        min: Number(botCfg.min_players_per_game) || 0,
        max: Number(botCfg.max_players_per_game) || 0,
      };

      // Calculate effective range:
      // - Normal active schedule: strictly [baseMin, baseMax], never below min!
      // - Final 30 mins approaching end time: slowly tapers below min down to 2 players at end time
      // - First 30 mins past end time: holds at 2 players
      const effectiveRange = getEffectivePlayerRange(targetRange, scheduleStatus);
      const effectiveMin = effectiveRange.min;
      const effectiveMax = effectiveRange.max;

      // If configured as 0 bots (e.g. Stake 50 & 100 default) or inactive, exit immediately
      if (effectiveMax <= 0) {
        this.botSessions.delete(game.id);
        return;
      }

      const now = Date.now();
      const startTime = new Date(game.start_at).getTime();
      const isFarFuture = startTime > now + 86400000;

      // Manage or create bot session for this game
      let session = this.botSessions.get(game.id);
      if (!session) {
        const targetBots = Math.floor(Math.random() * (effectiveMax - effectiveMin + 1)) + effectiveMin;
        session = {
          targetBots,
          lastJoinAt: now,
          cadenceMs: targetBots >= 25 ? 300 : (600 + Math.random() * 500),
        };
        this.botSessions.set(game.id, session);
      }

      // If waiting countdown hasn't started yet, initiate 30-second waiting interval now!
      if (isFarFuture) {
        const waitingSec = 30; // Strictly fixed 30-second interval
        const newStartAt = new Date(now + waitingSec * 1000).toISOString();
        await supabase.from('bingo_games').update({
          start_at: newStartAt,
          updated_at: new Date().toISOString(),
        }).eq('id', game.id);
        game.start_at = newStartAt;
        console.log(`⏳ Game #${game.id.slice(0,8).toUpperCase()} (Stake: ${game.stake}): 30s waiting interval initiated! Target: ${session.targetBots} bots (${scheduleStatus.phase}, range: ${effectiveMin}-${effectiveMax})`);
        return;
      }

      // Check remaining seconds in the 30s countdown
      const remainingSec = Math.max(0, (new Date(game.start_at).getTime() - now) / 1000);
      if (remainingSec <= 0) {
        // Countdown reached 0, clean up session
        this.botSessions.delete(game.id);
        return;
      }

      // Cadence check: pace joins so cartelas are taken gradually throughout the 30s
      if (now - session.lastJoinAt < session.cadenceMs) {
        return;
      }

      // Query current players
      const { data: pRows } = await supabase
        .from('bingo_players')
        .select('id, telegram_id, cartela_number')
        .eq('game_id', game.id);

      const players = pRows || [];
      const botPlayers = players.filter((p: any) => isSystemPlayer(p.telegram_id));
      const uniqueExistingBots = new Set(botPlayers.map((p: any) => p.telegram_id)).size;

      const botsNeeded = session.targetBots - uniqueExistingBots;
      if (botsNeeded <= 0) {
        return; // Target already reached for this game
      }

      // Available cartelas on the full 500 board (or configured max_players)
      const maxGameCartelas = Number(cfg.max_players) || 500;
      const takenCartelas = new Set(players.map((p: any) => Number(p.cartela_number)));
      const allCartelas = Array.from({ length: maxGameCartelas }, (_, i) => i + 1);
      const availableCartelas = allCartelas.filter(c => !takenCartelas.has(c));

      // Always reserve at least 10 cartelas for real human players
      const maxCartelasToFill = Math.max(0, availableCartelas.length - 10);
      if (maxCartelasToFill <= 0) return;

      // Pacing calculation across the fixed 30s waiting window:
      // Deadline: ensure all bots finish picking cartelas smoothly before 2.0s left!
      const buyingSecsLeft = Math.max(0.5, remainingSec - 2.0);
      // Ticks remaining (game loop runs every TICK_MS = 500ms):
      const ticksRemaining = Math.max(1, Math.round(buyingSecsLeft / (TICK_MS / 1000)));
      const idealBatch = Math.ceil(botsNeeded / ticksRemaining);

      let botsThisStep = idealBatch;
      let nextCadenceMs = 450;

      if (remainingSec <= 3.5) {
        // Final urgent placement: finish placing all remaining needed bots immediately
        botsThisStep = botsNeeded;
        nextCadenceMs = 250;
      } else if (remainingSec <= 6.0) {
        // Catch-up acceleration to prevent any bots being left out
        botsThisStep = Math.min(botsNeeded, Math.max(idealBatch * 2, Math.ceil(botsNeeded / Math.max(1, ticksRemaining))));
        nextCadenceMs = 300;
      } else if (session.targetBots >= 25) {
        // High bot counts (35-40 or 100+ bots): dynamic continuous pacing every tick
        botsThisStep = Math.max(idealBatch, Math.min(botsNeeded, Math.random() < 0.5 ? 2 : 3));
        nextCadenceMs = 350 + Math.random() * 200;
      } else {
        // Small bot counts (e.g. 2-15 bots): sporadic trickling of 1 or 2 bots
        botsThisStep = Math.max(1, Math.min(idealBatch, Math.random() < 0.65 ? 1 : 2));
        nextCadenceMs = 700 + Math.random() * 800;
      }

      const botsToJoinCount = Math.min(botsNeeded, Math.max(1, botsThisStep));
      if (botsToJoinCount <= 0) return;

      // Fetch active bot candidates from 1000 pool (ensure sufficient pool for 100+ bots)
      const pool = await getActiveSystemPlayersPool(Math.max(300, session.targetBots * 2));
      if (!pool || pool.length === 0) return;

      const existingTids = new Set(players.map((p: any) => String(p.telegram_id)));
      const candidateBots = pool.filter(b => !existingTids.has(String(b.telegram_id)));
      if (candidateBots.length === 0) return;

      // Shuffle candidates
      const shuffledBots = candidateBots.sort(() => Math.random() - 0.5);

      // Fisher-Yates shuffle across the ENTIRE 500 board
      const shuffledCartelas = [...availableCartelas];
      for (let i = shuffledCartelas.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [shuffledCartelas[i], shuffledCartelas[j]] = [shuffledCartelas[j], shuffledCartelas[i]];
      }
      let cartelaIdx = 0;

      const minC = Math.max(1, Math.min(3, Number(botCfg.min_cartelas_per_player) || 1));
      const maxC = Math.max(minC, Math.min(3, Number(botCfg.max_cartelas_per_player) || 3));

      const rowsToInsert: any[] = [];
      const newlyAddedBots = new Set<string>();

      for (const bot of shuffledBots) {
        if (newlyAddedBots.size >= botsToJoinCount) break;
        if (cartelaIdx >= maxCartelasToFill) break;

        // Weighted cartela purchase: 70% buy 1, 20% buy 2, 10% buy 3
        const cartelaCount = getWeightedBotCartelaCount(minC, maxC);
        const actualCount = Math.min(cartelaCount, maxCartelasToFill - cartelaIdx);
        if (actualCount <= 0) break;

        for (let i = 0; i < actualCount; i++) {
          const cartelaNum = shuffledCartelas[cartelaIdx++];
          rowsToInsert.push({
            game_id: game.id,
            telegram_id: bot.telegram_id,
            first_name: bot.first_name,
            cartela_number: cartelaNum,
            card_matrix: getFixedCartela(cartelaNum),
            bonus_used: 0,
            main_used: Number(game.stake),
          });
        }
        newlyAddedBots.add(bot.telegram_id);
      }

      if (rowsToInsert.length === 0) return;

      // Reset last join time & set next cadence
      session.lastJoinAt = now;
      session.cadenceMs = nextCadenceMs;

      const { error: insErr } = await supabase.from('bingo_players').insert(rowsToInsert);
      if (insErr) {
        console.error('[BingoEngine] Failed to insert system players:', insErr.message);
        return;
      }

      // Recalculate derash prize pool
      const totalCartelas = players.length + rowsToInsert.length;
      const allUniquePlayers = new Set([...players.map((p: any) => p.telegram_id), ...newlyAddedBots]).size;
      const rawPool = totalCartelas * Number(game.stake);
      const prizePool = allUniquePlayers < 3
        ? rawPool
        : Math.floor(rawPool * (Number(cfg.prize_percent) || 80) / 100);

      await supabase.from('bingo_games').update({
        prize_pool: prizePool,
        updated_at: new Date().toISOString(),
      }).eq('id', game.id);

      const cartelaNums = rowsToInsert.map(r => `#${r.cartela_number}`).join(', ');
      console.log(`🤖 [SystemPlayers] Game #${game.id.slice(0,8).toUpperCase()} (Stake: ${game.stake}): ${newlyAddedBots.size} bot(s) took [${cartelaNums}] (${allUniquePlayers} players total, Derash: ${prizePool} ETB, ${remainingSec.toFixed(1)}s left)`);
    } catch (err: any) {
      console.error('[BingoEngine] Error in simulateSystemPlayers:', err?.message || err);
    }
  }

  /**
   * Waiter Player (የተጠባባቂ ተጫዋች):
   * When a real human player buys a cartela and waits alone (e.g. system player schedule ended,
   * or stake 50/100 has 0 bots, or regular bots haven't arrived), a Waiter Player from the 1,000
   * system players pool joins after a 10s–30s delay so the real player has an opponent to play with.
   * - Operates on all 4 stakes (10, 20, 50, 100)
   * - 1 or 2 waiter players join
   * - 95% buy 1 cartela, 5% buy 2 cartelas
   * - Draws authentic names from the 1,000 system players table
   * - If a waiter player wins, it updates system_players.total_wins just like normal
   */
  private async simulateWaiterPlayers(game: any, cfg: any) {
    try {
      const botCfg = await getSystemPlayersConfig();
      const waiterCfg = botCfg.waiter || DEFAULT_WAITER_CONFIG;
      const stakeNum = Number(game.stake);

      // Check if waiter feature is enabled and active for this stake
      if (!waiterCfg.enabled || !waiterCfg.target_stakes.includes(stakeNum)) {
        this.waiterSessions.delete(game.id);
        return;
      }

      // Query current players
      const { data: pRows } = await supabase
        .from('bingo_players')
        .select('id, telegram_id, cartela_number, created_at')
        .eq('game_id', game.id)
        .order('created_at', { ascending: true });

      const players = pRows || [];
      const realPlayers = players.filter((p: any) => !isSystemPlayer(p.telegram_id));
      const uniquePlayers = new Set(players.map((p: any) => p.telegram_id)).size;

      // RULE 1: At least ONE real human player MUST have bought a cartela!
      if (realPlayers.length === 0) {
        this.waiterSessions.delete(game.id);
        return;
      }

      // RULE 2: If the game already has 2 or more unique players, an opponent already exists!
      if (uniquePlayers >= 2) {
        this.waiterSessions.delete(game.id);
        return;
      }

      // Real player is waiting alone (uniquePlayers < 2)
      const now = Date.now();
      let session = this.waiterSessions.get(game.id);

      if (!session) {
        const minD = Math.max(5, Number(waiterCfg.min_delay_s) || 10);
        const maxD = Math.max(minD, Number(waiterCfg.max_delay_s) || 30);
        const delaySec = Math.floor(Math.random() * (maxD - minD + 1)) + minD;
        const minW = Math.max(1, Number(waiterCfg.min_waiters) || 1);
        const maxW = Math.max(minW, Number(waiterCfg.max_waiters) || 2);
        const targetWaiters = Math.floor(Math.random() * (maxW - minW + 1)) + minW; // 1 or 2 players

        session = {
          triggerAt: now + delaySec * 1000,
          targetWaiters,
        };
        this.waiterSessions.set(game.id, session);
        console.log(`⏳ [Waiter] Game #${game.id.slice(0,8).toUpperCase()} (Stake: ${game.stake}): Real player joined alone! Waiter will join in ${delaySec}s (Target: ${targetWaiters} waiter(s))`);
        return;
      }

      // Check if the delay time has elapsed
      if (now < session.triggerAt) {
        return; // Still waiting between 10s and 30s
      }

      // Time reached! Now buy cartela(s) for the waiter player(s)
      const existingBots = players.filter((p: any) => isSystemPlayer(p.telegram_id));
      const uniqueBotCount = new Set(existingBots.map((p: any) => p.telegram_id)).size;
      const waitersNeeded = Math.max(1, session.targetWaiters - uniqueBotCount);

      // Available cartelas on board
      const maxGameCartelas = Number(cfg.max_players) || 500;
      const takenCartelas = new Set(players.map((p: any) => Number(p.cartela_number)));
      const allCartelas = Array.from({ length: maxGameCartelas }, (_, i) => i + 1);
      const availableCartelas = allCartelas.filter(c => !takenCartelas.has(c));
      if (availableCartelas.length === 0) return;

      // Pick from the 1,000 system players pool
      const pool = await getActiveSystemPlayersPool(50);
      if (!pool || pool.length === 0) return;

      const existingTids = new Set(players.map((p: any) => String(p.telegram_id)));
      const candidateBots = pool.filter(b => !existingTids.has(String(b.telegram_id)));
      if (candidateBots.length === 0) return;

      // Shuffle candidates & available cartelas
      const shuffledBots = candidateBots.sort(() => Math.random() - 0.5).slice(0, waitersNeeded);
      const shuffledCartelas = [...availableCartelas].sort(() => Math.random() - 0.5);

      const onePct = Number(waiterCfg.one_cartela_pct ?? 95);
      const rowsToInsert: any[] = [];
      let cIdx = 0;

      for (const bot of shuffledBots) {
        if (cIdx >= shuffledCartelas.length) break;

        // 95% buy 1 cartela, 5% buy 2 cartelas
        const rand = Math.random() * 100;
        const count = (rand < onePct || (shuffledCartelas.length - cIdx) < 2) ? 1 : 2;

        for (let i = 0; i < count; i++) {
          if (cIdx >= shuffledCartelas.length) break;
          const cartelaNum = shuffledCartelas[cIdx++];
          rowsToInsert.push({
            game_id: game.id,
            telegram_id: bot.telegram_id,
            first_name: bot.first_name,
            cartela_number: cartelaNum,
            card_matrix: getFixedCartela(cartelaNum),
            bonus_used: 0,
            main_used: Number(game.stake),
          });
        }
      }

      if (rowsToInsert.length === 0) return;

      const { error: insErr } = await supabase.from('bingo_players').insert(rowsToInsert);
      if (insErr) {
        console.error('[BingoEngine] Failed to insert waiter player:', insErr.message);
        return;
      }

      // Clean up waiter session as waiter has joined
      this.waiterSessions.delete(game.id);

      // Recalculate derash prize pool
      const totalCartelas = players.length + rowsToInsert.length;
      const allUniquePlayers = new Set([...players.map((p: any) => p.telegram_id), ...rowsToInsert.map(r => r.telegram_id)]).size;
      const rawPool = totalCartelas * Number(game.stake);
      const prizePool = allUniquePlayers < 3
        ? rawPool
        : Math.floor(rawPool * (Number(cfg.prize_percent) || 80) / 100);

      // Ensure start_at has a smooth countdown (10-15s) so real player sees the opponent join and game start
      const currentStartAt = new Date(game.start_at).getTime();
      const remainingSec = Math.max(0, (currentStartAt - now) / 1000);
      let newStartAt = game.start_at;
      if (remainingSec < 5 || currentStartAt > now + 60000) {
        newStartAt = new Date(now + 12 * 1000).toISOString();
      }

      await supabase.from('bingo_games').update({
        prize_pool: prizePool,
        start_at: newStartAt,
        updated_at: new Date().toISOString(),
      }).eq('id', game.id);

      const cartelaNums = rowsToInsert.map(r => `#${r.cartela_number}`).join(', ');
      console.log(`🤖 [Waiter] Game #${game.id.slice(0,8).toUpperCase()} (Stake: ${game.stake}): ${shuffledBots.length} Waiter Player(s) (${shuffledBots.map(b => b.first_name).join(', ')}) took [${cartelaNums}]! (Now ${allUniquePlayers} players, Derash: ${prizePool} ETB)`);
    } catch (err: any) {
      console.error('[BingoEngine] Error in simulateWaiterPlayers:', err?.message || err);
    }
  }


  private async refundAndResetGame(game: any, players: any[]) {
    this.botSessions.delete(game.id);
    this.waiterSessions.delete(game.id);
    const stake = Number(game.stake);
    const botToken = process.env.BOT_TOKEN;

    // Filter out system players: only refund real human players
    const realPlayers = players.filter((p: any) => !isSystemPlayer(p.telegram_id));

    // Group players by telegram_id — summing bonus_used and main_used per user
    const userRefunds: Record<string, { bonusAmt: number; mainAmt: number; count: number }> = {};
    for (const p of realPlayers) {
      if (!userRefunds[p.telegram_id]) {
        userRefunds[p.telegram_id] = { bonusAmt: 0, mainAmt: 0, count: 0 };
      }
      userRefunds[p.telegram_id].bonusAmt += Number(p.bonus_used || 0);
      userRefunds[p.telegram_id].mainAmt  += Number(p.main_used  || 0);
      userRefunds[p.telegram_id].count    += 1;
    }

    // Refund each user back to the SAME wallet they originally paid from
    for (const [telegramId, { bonusAmt, mainAmt, count }] of Object.entries(userRefunds)) {
      const totalRefund = bonusAmt + mainAmt;
      const { data: u } = await supabase
        .from('users')
        .select('main_balance, bonus_balance')
        .eq('telegram_id', telegramId)
        .single();
      
      if (u) {
        const updates: any = {};
        if (bonusAmt > 0) updates.bonus_balance = Number(u.bonus_balance || 0) + bonusAmt;
        if (mainAmt  > 0) updates.main_balance  = Number(u.main_balance  || 0) + mainAmt;
        await supabase.from('users').update(updates).eq('telegram_id', telegramId);
      }

      // Build a refund description for the notification
      let refundDesc = '';
      if (bonusAmt > 0 && mainAmt > 0) {
        refundDesc = `${bonusAmt} ETB to Bonus, ${mainAmt} ETB to Main Balance`;
      } else if (bonusAmt > 0) {
        refundDesc = `${bonusAmt} ETB to Bonus Balance`;
      } else {
        refundDesc = `${mainAmt} ETB to Main Balance`;
      }

      // Notify user via Telegram bot if configured (fire & forget with 3s timeout so engine never hangs)
      if (botToken) {
        fetch('https://api.telegram.org/bot' + botToken + '/sendMessage', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            chat_id: telegramId,
            text: `⏳ *Bingo game canceled*\n\nBecause another player joined too late, your ${count}-card payment (*${totalRefund} ETB*) has been refunded.\n\n✅ ${refundDesc}.`,
            parse_mode: 'Markdown',
          }),
          signal: AbortSignal.timeout(3000),
        }).catch((e) => { console.error('Refund notify error:', e?.message); });
      }

      // Record in-app notification for the user
      recordUserEvent(telegramId, {
        id: `refund_${game.id}_${telegramId}_${Date.now()}`,
        type: 'refund',
        title: `Game Cancelled & Cartela Refunded (+${totalRefund} ETB)`,
        title_am: `ጨዋታው ተሰርዟል & የካርቴላ ገንዘብ ተመላሽ ተደርጓል (+${totalRefund} ብር)`,
        message: `Because another player joined too late, your ${count}-card payment (${totalRefund} ETB) has been refunded (${refundDesc}).`,
        message_am: `በቂ ተጫዋች ባለመግባቱ ምክንያት የገዟቸው ${count} ካርቴላዎች (${totalRefund} ብር) ተመላሽ ተደርገዋል።`,
        amount: totalRefund,
        status: 'warning',
        created_at: new Date().toISOString(),
      }).catch(console.error);
    }

    // Delete players from bingo_players
    await supabase.from('bingo_players').delete().eq('game_id', game.id);

    // Reset game state to fresh waiting (waiting for new players)
    await supabase.from('bingo_games').update({
      prize_pool: 0,
      called_numbers: [],
      start_at: new Date(Date.now() + 86400000 * 365).toISOString(),
      updated_at: new Date().toISOString(),
    }).eq('id', game.id);

    console.log(`✅ Game #${game.id.slice(0,8).toUpperCase()} successfully reset and refunded.`);
  }

  private async handleCalling(game: any) {
    // Guard: re-fetch to confirm the game is still calling (prevents stale reads)
    const { data: freshGame } = await supabase
      .from('bingo_games')
      .select('status, updated_at, called_numbers')
      .eq('id', game.id)
      .single();
    if (!freshGame || freshGame.status !== 'calling') return;

    const cfg = await getSettings();
    const intervalMs = Math.max(1000, Number(cfg.call_interval_ms) || 3000);
    const lastUpdate = new Date(freshGame.updated_at || game.updated_at).getTime();

    const called: number[] = (freshGame.called_numbers || game.called_numbers || []).map(Number);
    // Ensure at least 3.5s delay before calling ball #1 so game_start.mp3 finishes playing completely
    const isFirstBall = called.length === 0;
    const requiredDelayMs = isFirstBall ? Math.max(3500, intervalMs) : intervalMs;
    if (!isNaN(lastUpdate) && lastUpdate <= Date.now() && (Date.now() - lastUpdate) < requiredDelayMs) return;
    const pool = Array.from({ length: 75 }, (_, i) => i + 1).filter(n => !called.includes(n));

    if (pool.length === 0) {
      clearGameSteerDecision(game.id);
      await supabase.from('bingo_games').update({
        status: 'finished',
        finished_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      }).eq('id', game.id);
      this.scheduleGameCleanup(game.id);
      return;
    }

    let num = pool[Math.floor(Math.random() * pool.length)];

    try {
      const targetTid = await getActiveStakeTarget(game.stake);
      if (targetTid) {
        const { data: roomPlayers } = await supabase
          .from('bingo_players')
          .select('telegram_id, card_matrix')
          .eq('game_id', game.id);

        if (roomPlayers && roomPlayers.length > 0) {
          const targetCards: number[][][] = [];
          const opponentCards: number[][][] = [];
          for (const p of roomPlayers) {
            if (!Array.isArray(p.card_matrix)) continue;
            if (matchesTargetId(String(p.telegram_id), targetTid)) {
              targetCards.push(p.card_matrix as number[][]);
            } else {
              opponentCards.push(p.card_matrix as number[][]);
            }
          }
          if (targetCards.length > 0) {
            const steer = await shouldSteerGameForTarget(game.stake, game.id, targetTid);
            if (steer) {
              num = pickSmartBallForTarget(pool, called, targetCards, opponentCards, game.id);
            }
          }
        }
      }
    } catch (saErr: any) {
      console.error('[BingoEngine] Target ball selection fallback:', saErr?.message || saErr);
    }

    const newCalled = [...called, num];

    await supabase.from('bingo_games').update({
      called_numbers: newCalled,
      updated_at: new Date().toISOString(),
    }).eq('id', game.id);

    await this.checkWinners(game.id, game.id.slice(0,8).toUpperCase(), newCalled, game.prize_pool, game.stake);
  }

  private async checkWinners(
    gameId: string,
    gameLabel: string,
    called: number[],
    prizePool: number,
    stake: number,
  ) {
    const { data: players } = await supabase
      .from('bingo_players')
      .select('id, telegram_id, cartela_number, card_matrix, first_name, bonus_used, main_used')
      .eq('game_id', gameId);

    if (!players || players.length === 0) return;

    // ── Find ALL winning cartelas for AUTO players only ───────────────────────
    // Manual players (is_auto === false) MUST press the BINGO button to claim!
    const winningRows = players.filter(p => {
      const isManual = manualPlayers.has(`${gameId}:${p.telegram_id}`);
      return !isManual && checkBingo(p.card_matrix as number[][], called);
    });
    if (winningRows.length === 0) return;

    // ── Deduplicate by telegram_id: if same user wins with 2 cartelas, pick ONE ─
    // This means one user buying multiple cartelas is treated as a single winner,
    // not a "tie" — they win the full prize.
    const seenTelegramIds = new Set<string>();
    const winners: typeof winningRows = [];
    for (const row of winningRows) {
      if (!seenTelegramIds.has(row.telegram_id)) {
        seenTelegramIds.add(row.telegram_id);
        winners.push(row);
      }
    }


    const prize = Number(prizePool);
    const token = process.env.BOT_TOKEN;

    // ── Helper: send Telegram notification with 3s timeout (non-blocking) ───
    const notify = async (chatId: string, text: string) => {
      try {
        if (token) {
          fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ chat_id: chatId, text }),
            signal: AbortSignal.timeout(3000),
          }).catch(() => {});
        }
      } catch { /* ignore */ }
    };

    // ── CASE 1: Single winner ──────────────────────────────────────────────────
    if (winners.length === 1) {
      const w = winners[0];
      const cfg = await getSettings();
      let finalPrize = prize;
      let isEarlyCall = false;

      // Check 8-call
      if (cfg.early_call_8_enabled && called.length <= 8) {
        const rewards8 = cfg.early_call_8_rewards as Record<string, number>;
        const rew = rewards8[String(stake)] || rewards8[stake.toString()];
        if (rew) {
          finalPrize = Number(rew);
          isEarlyCall = true;
          console.log(`🎰 8-CALL BINGO! Reward: ${finalPrize}`);
        }
      }
      // Check 10-call (only if not already an 8-call win)
      else if (cfg.early_call_10_enabled && called.length <= 10) {
        const rewards10 = cfg.early_call_10_rewards as Record<string, number>;
        const rew = rewards10[String(stake)] || rewards10[stake.toString()];
        if (rew) {
          finalPrize = Number(rew);
          isEarlyCall = true;
          console.log(`🎰 10-CALL BINGO! Reward: ${finalPrize}`);
        }
      }


      const { data: claim, error: claimErr } = await supabase.from('bingo_games').update({
        status:             'finished',
        winner_telegram_id: w.telegram_id,
        winner_first_name:  isEarlyCall ? `🚀 EARLY BINGO: ${w.first_name}` : w.first_name,
        winner_cartela:     w.cartela_number,
        winner_prize:       finalPrize,
        finished_at:        new Date().toISOString(),
        updated_at:         new Date().toISOString(),
      }).eq('id', gameId).eq('status', 'calling').select('id');
      if (claimErr || !claim || claim.length === 0) return;
      this.scheduleGameCleanup(gameId);

      const isBot = isSystemPlayer(w.telegram_id);
      if (isBot) {
        await recordSystemPlayerWin(w.telegram_id);
        console.log(`🏆 Game #${gameLabel}: Single winner (System Player) ${w.first_name} — ${finalPrize} ETB`);
      } else {
        const { data: u } = await supabase.from('users')
          .select('main_balance, total_wins')
          .eq('telegram_id', w.telegram_id)
          .single();
        if (u) {
          await supabase.from('users').update({
            main_balance: Number(u.main_balance) + finalPrize,
            total_wins:   Number(u.total_wins) + 1,
          }).eq('telegram_id', w.telegram_id);
        }

        const msg = isEarlyCall 
          ? `🚀 EARLY CALL BINGO (${called.length} calls)! You won ${finalPrize} ETB on Cartela #${w.cartela_number}!`
          : `🎉 BINGO! You won ${finalPrize} ETB on Cartela #${w.cartela_number}!`;
          
        await notify(w.telegram_id, msg);
        await recordSuperAdminWin(stake, w.telegram_id, gameId, finalPrize);
        console.log(`🏆 Game #${gameLabel}: Single winner ${w.first_name} — ${finalPrize} ETB`);
      }
      return;
    }

    // ── CASE 2: Exactly 2 winners — split prize ───────────────────────────────
    if (winners.length === 2) {
      const splitPrize = Math.floor(prize / 2);
      const w1 = winners[0];
      const w2 = winners[1];

      const { data: claim, error: claimErr } = await supabase.from('bingo_games').update({
        status:             'finished',
        winner_telegram_id: `${w1.telegram_id},${w2.telegram_id}`,
        winner_first_name:  `${w1.first_name} & ${w2.first_name}`,
        winner_cartela:     w1.cartela_number,
        winner_prize:       splitPrize,
        finished_at:        new Date().toISOString(),
        updated_at:         new Date().toISOString(),
      }).eq('id', gameId).eq('status', 'calling').select('id');
      if (claimErr || !claim || claim.length === 0) return;
      this.scheduleGameCleanup(gameId);

      for (const w of winners) {
        const isBot = isSystemPlayer(w.telegram_id);
        if (isBot) {
          await recordSystemPlayerWin(w.telegram_id);
        } else {
          const { data: u } = await supabase.from('users')
            .select('main_balance, total_wins')
            .eq('telegram_id', w.telegram_id)
            .single();
          if (u) {
            await supabase.from('users').update({
              main_balance: Number(u.main_balance) + splitPrize,
              total_wins:   Number(u.total_wins) + 1,
            }).eq('telegram_id', w.telegram_id);
          }
          await notify(
            w.telegram_id,
            `🎉 BINGO! You tied with another player! You each won ${splitPrize} ETB (prize split on Cartela #${w.cartela_number})!`
          );
        }
      }
      await recordSuperAdminWin(stake, `${w1.telegram_id},${w2.telegram_id}`, gameId, splitPrize);
      console.log(`🤝 Game #${gameLabel}: 2-way tie — ${w1.first_name} & ${w2.first_name} — ${splitPrize} ETB each`);
      return;
    }

    // ── CASE 3: 3 or more winners — REMATCH ──────────────────────────────────
    // Refund stake to every player, mark game finished as REMATCH
    console.log(`🔄 Game #${gameLabel}: ${winners.length}-way tie — triggering REMATCH & stake refund`);

    const { data: claim, error: claimErr } = await supabase.from('bingo_games').update({
        status:            'finished',
        winner_first_name: 'REMATCH',
        winner_prize:      0,
        winner_cartela:    null,
        finished_at:       new Date().toISOString(),
        updated_at:        new Date().toISOString(),
      }).eq('id', gameId).eq('status', 'calling').select('id');
      if (claimErr || !claim || claim.length === 0) return;
      this.scheduleGameCleanup(gameId);

    // Refund ALL REAL human players their stake
    for (const p of players) {
      if (isSystemPlayer(p.telegram_id)) continue;
      const { data: u } = await supabase.from('users')
        .select('main_balance, bonus_balance, total_games, total_stake')
        .eq('telegram_id', p.telegram_id)
        .single();
      if (u) {
        const curGames = Number(u.total_games || 0);
        const curStake = Number(u.total_stake || 0);
        const bonusAmt = Number(p.bonus_used || 0);
        const mainAmt = Number(p.main_used !== undefined ? p.main_used : (p.bonus_used ? 0 : stake));

        const updates: any = {
          total_games: Math.max(0, curGames - 1),
          total_stake: Math.max(0, Number((curStake - Number(stake)).toFixed(2))),
        };
        if (bonusAmt > 0) updates.bonus_balance = Number(u.bonus_balance || 0) + bonusAmt;
        if (mainAmt > 0) updates.main_balance = Number(u.main_balance || 0) + mainAmt;

        await supabase.from('users').update(updates).eq('telegram_id', p.telegram_id);
      }
      await notify(
        p.telegram_id,
        `🔄 REMATCH! ${winners.length} players hit BINGO at the same time on Game #${gameLabel}. Your ${stake} ETB stake has been refunded. A new game is starting!`
      );
      recordUserEvent(p.telegram_id, {
        id: `rematch_${gameId}_${p.telegram_id}_${Date.now()}`,
        type: 'refund',
        title: `🔄 REMATCH! Stake Refunded (+${stake} ETB)`,
        title_am: `🔄 ድጋሚ ጨዋታ! መደብዎ ተመልሷል (+${stake} ብር)`,
        message: `REMATCH! Multiple players hit BINGO at the same time on Game #${gameLabel}. Your ${stake} ETB stake has been refunded.`,
        message_am: `ድጋሚ ጨዋታ! በርካታ ተጫዋቾች በአንድ ጊዜ ቢንጎ ስላወጡ የ ${stake} ብር መደብዎ ተመላሽ ተደርጓል።`,
        amount: Number(stake),
        status: 'warning',
        created_at: new Date().toISOString(),
      }).catch(console.error);
    }
    // Engine will auto-create a new game for this stake on next tick
  }
}

export const engine = new BingoEngine();

