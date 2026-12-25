import { supabase } from './supabase';
import { isSystemPlayer } from './systemPlayers';
import { recordUserEvent } from './eventNotifications';

export const INVITER_COMMISSION_RATE = 0.10; // 10% from every qualified deposit
export const INVITER_PLAY_THRESHOLD = 0.70;  // Must play >= 70% of deposit before withdrawing

export type InviterDepositStatus =
  | 'pending_play'
  | 'frozen_withdrawal'
  | 'credited'
  | 'void_withdrawn';

export interface InviterDepositEntry {
  deposit_id: string;
  inviter_id: string;
  user_telegram_id: string;
  deposit_amount: number;
  required_play_amount: number;
  played_amount: number;
  commission_rate: number;
  commission_amount: number;
  status: InviterDepositStatus;
  withdrawal_id?: string | null;
  created_at: string;
  qualified_at?: string | null;
  voided_at?: string | null;
}

export interface UserInviterLedger {
  last_accounted_stake: number;
  entries: InviterDepositEntry[];
}

export interface InvitedUserDepositView {
  deposit_id: string;
  amount: number;
  commission_amount: number;
  required_play_amount: number;
  played_amount: number;
  play_percent: number;
  status: InviterDepositStatus | 'legacy_credited' | 'legacy_uncredited';
  created_at: string;
  qualified_at?: string | null;
  voided_at?: string | null;
}

export interface InvitedUserSummary {
  telegram_id: string;
  first_name: string;
  username: string;
  joined_at: string;
  total_games: number;
  total_stake: number;
  has_deposited: boolean;
  deposit_count: number;
  total_deposited: number;
  first_deposit_amount: number;
  first_deposit_date: string | null;
  reward_earned: number;
  pending_reward: number;
  voided_reward: number;
  deposits: InvitedUserDepositView[];
}

export interface InviterSummary {
  is_inviter: boolean;
  inviter_wallet: 'bonus_balance' | 'main_balance';
  total_invited: number;
  deposited_count: number;
  total_deposited: number;
  total_earned: number;
  total_pending: number;
  total_voided: number;
  invited: InvitedUserSummary[];
}

// Fast in-memory cache of depositor IDs known to have zero active pending_play entries
const noPendingCache = new Set<string>();

function ledgerKey(telegramId: string): string {
  return `inviter_dep_ledger_${String(telegramId).trim()}`;
}

export function isUserInviter(user: any): boolean {
  return user?.role === 'inviter' || Boolean(user?.permissions && user.permissions.is_inviter === true);
}

export function getInviterRewardWallet(user: any): 'bonus_balance' | 'main_balance' {
  return user?.permissions?.inviter_wallet === 'bonus_balance' ? 'bonus_balance' : 'main_balance';
}

export async function loadUserInviterLedger(telegramId: string): Promise<UserInviterLedger | null> {
  try {
    const { data, error } = await supabase
      .from('settings')
      .select('value')
      .eq('key', ledgerKey(telegramId))
      .maybeSingle();

    if (error || !data || !data.value) return null;
    const parsed = typeof data.value === 'string' ? JSON.parse(data.value) : data.value;
    if (!parsed || !Array.isArray(parsed.entries)) return null;
    return {
      last_accounted_stake: Number(parsed.last_accounted_stake || 0),
      entries: parsed.entries,
    };
  } catch (err: any) {
    console.error('[inviterCommissions] Failed to load ledger:', err?.message || err);
    return null;
  }
}

export async function saveUserInviterLedger(telegramId: string, ledger: UserInviterLedger): Promise<boolean> {
  try {
    const { error } = await supabase.from('settings').upsert(
      {
        key: ledgerKey(telegramId),
        value: JSON.stringify(ledger),
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'key' }
    );
    if (error) {
      console.error('[inviterCommissions] Failed to save ledger:', error.message);
      return false;
    }
    if (ledger.entries.some((e) => e.status === 'pending_play')) {
      noPendingCache.delete(String(telegramId));
    } else {
      noPendingCache.add(String(telegramId));
    }
    return true;
  } catch (err: any) {
    console.error('[inviterCommissions] Exception saving ledger:', err?.message || err);
    return false;
  }
}

async function creditInviterCommission(
  inviterId: string,
  depositorName: string,
  depositAmount: number,
  commissionAmount: number
): Promise<void> {
  if (!inviterId || commissionAmount <= 0) return;

  const { data: invRecord } = await supabase
    .from('users')
    .select('bonus_balance, main_balance, invited_reward, permissions')
    .eq('telegram_id', inviterId)
    .maybeSingle();

  if (!invRecord) return;

  const walletField = getInviterRewardWallet(invRecord);
  const currentWalletBal = Number((invRecord as any)[walletField] || 0);
  const currentInvitedReward = Number(invRecord.invited_reward || 0);

  const updates: Record<string, any> = {
    [walletField]: Number((currentWalletBal + commissionAmount).toFixed(2)),
    invited_reward: Number((currentInvitedReward + commissionAmount).toFixed(2)),
    updated_at: new Date().toISOString(),
  };

  await supabase.from('users').update(updates).eq('telegram_id', inviterId);

  const walletLabel = walletField === 'main_balance' ? 'Main Balance' : 'Bonus Balance';
  const walletLabelAm = walletField === 'main_balance' ? 'ዋና ሂሳብ' : 'ቦነስ ሂሳብ';

  // In-app notification
  recordUserEvent(inviterId, {
    id: `inv_comm_${inviterId}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    type: 'reward',
    title: `Inviter Commission (+${commissionAmount.toLocaleString('en-US')} ETB)`,
    title_am: `የጋባዥ ኮሚሽን (+${commissionAmount.toLocaleString('en-US')} ብር)`,
    message: `${depositorName} played 70%+ of their ${depositAmount.toLocaleString('en-US')} ETB deposit. You earned +${commissionAmount.toLocaleString('en-US')} ETB (10%) in your ${walletLabel}!`,
    message_am: `የጋበዙት ተጫዋች (${depositorName}) ከ ${depositAmount.toLocaleString('en-US')} ብር ተቀማጭ 70%+ ስለተጫወቱ +${commissionAmount.toLocaleString('en-US')} ብር (10%) ወደ ${walletLabelAm}ዎ ገብቷል።`,
    amount: commissionAmount,
    status: 'success',
    created_at: new Date().toISOString(),
  }).catch(() => {});

  // Telegram notification
  const botToken = process.env.BOT_TOKEN;
  if (botToken) {
    const safeName = (depositorName || 'Your invited user').replace(/[_*[\]()~`>#+\-=|{}.!\\]/g, '\\$&');
    const msg =
      `🎉 *Inviter 10% Commission Credited!*\n\n` +
      `👤 Invited User: *${safeName}*\n` +
      `💵 Deposit Amount: *${depositAmount.toLocaleString('en-US')} ETB*\n` +
      `✅ Play Requirement Met: *70%+ Played*\n` +
      `💰 Commission Earned: *+${commissionAmount.toLocaleString('en-US')} ETB* (10%)\n\n` +
      `Added to your ${walletLabel}.`;

    fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: inviterId, text: msg, parse_mode: 'Markdown' }),
      signal: AbortSignal.timeout(3000),
    }).catch(() => {});
  }
}

/**
 * Pure FIFO stake allocator across pending_play entries.
 * Returns any newly qualified entries that crossed >= 70% play requirement.
 */
export function allocateStakeToLedgerEntries(
  ledger: UserInviterLedger,
  newTotalStake: number,
  nowIso = new Date().toISOString()
): { changed: boolean; newlyCredited: InviterDepositEntry[] } {
  const safeTotal = Math.max(0, Number(newTotalStake || 0));
  const rawDelta = Number((safeTotal - Number(ledger.last_accounted_stake || 0)).toFixed(2));
  const newlyCredited: InviterDepositEntry[] = [];

  if (rawDelta <= 0) {
    if (safeTotal !== ledger.last_accounted_stake) {
      ledger.last_accounted_stake = safeTotal;
      return { changed: true, newlyCredited };
    }
    return { changed: false, newlyCredited };
  }

  let remainingDelta = rawDelta;
  let changed = false;

  for (const entry of ledger.entries) {
    if (entry.status !== 'pending_play') continue;
    if (remainingDelta <= 0) break;

    const needed = Math.max(0, Number((entry.required_play_amount - entry.played_amount).toFixed(2)));
    const applied = Math.min(remainingDelta, needed);

    if (applied > 0) {
      entry.played_amount = Number((entry.played_amount + applied).toFixed(2));
      remainingDelta = Number((remainingDelta - applied).toFixed(2));
      changed = true;
    }

    if (entry.played_amount + 0.001 >= entry.required_play_amount) {
      entry.played_amount = entry.required_play_amount;
      entry.status = 'credited';
      entry.qualified_at = nowIso;
      newlyCredited.push(entry);
      changed = true;
    }
  }

  ledger.last_accounted_stake = safeTotal;
  changed = true;
  return { changed, newlyCredited };
}

/**
 * Called whenever a deposit is approved.
 * If the depositor's inviter has `permissions.is_inviter === true`:
 *   - Tracks EVERY deposit (1st, 2nd, 3rd, ...) for 10% commission.
 *   - Commission stays in `pending_play` until depositor plays >= 70% of that deposit.
 * If inviter is NOT set up as an Inviter, returns handledByInviterProgram: false so legacy 1st-deposit logic runs.
 */
export async function onInvitedUserDepositApproved(params: {
  depositId: string;
  depositorTelegramId: string;
  depositAmount: number;
  inviterId?: string | null;
  currentDepositorTotalStake?: number;
  createdAt?: string;
}): Promise<{ handledByInviterProgram: boolean }> {
  const { depositId, depositorTelegramId, depositAmount, inviterId, currentDepositorTotalStake = 0, createdAt } = params;
  if (!inviterId || depositAmount <= 0) {
    return { handledByInviterProgram: false };
  }

  const { data: inviter } = await supabase
    .from('users')
    .select('telegram_id, role, permissions')
    .eq('telegram_id', inviterId)
    .maybeSingle();

  if (!inviter || !isUserInviter(inviter)) {
    return { handledByInviterProgram: false };
  }

  noPendingCache.delete(String(depositorTelegramId));
  const existingLedger = await loadUserInviterLedger(depositorTelegramId);
  const ledger: UserInviterLedger = existingLedger || {
    last_accounted_stake: Number(currentDepositorTotalStake || 0),
    entries: [],
  };

  // Deduplicate if admin double-approved the same deposit
  if (ledger.entries.some((e) => e.deposit_id === depositId)) {
    return { handledByInviterProgram: true };
  }

  const hasOpenPending = ledger.entries.some((e) => e.status === 'pending_play');
  if (!hasOpenPending) {
    // Only stake played AFTER this deposit is approved counts toward this deposit
    ledger.last_accounted_stake = Number(currentDepositorTotalStake || 0);
  } else {
    // Settle any stake delta accumulated prior to this deposit first
    const { newlyCredited } = allocateStakeToLedgerEntries(ledger, Number(currentDepositorTotalStake || 0));
    for (const c of newlyCredited) {
      const { data: depUser } = await supabase
        .from('users')
        .select('first_name, username')
        .eq('telegram_id', depositorTelegramId)
        .maybeSingle();
      const displayName = depUser?.first_name || depUser?.username || depositorTelegramId;
      await creditInviterCommission(c.inviter_id, displayName, c.deposit_amount, c.commission_amount);
    }
  }

  const requiredPlay = Number((depositAmount * INVITER_PLAY_THRESHOLD).toFixed(2));
  const commissionAmt = Number((depositAmount * INVITER_COMMISSION_RATE).toFixed(2));

  ledger.entries.push({
    deposit_id: depositId,
    inviter_id: inviter.telegram_id,
    user_telegram_id: depositorTelegramId,
    deposit_amount: Number(depositAmount),
    required_play_amount: requiredPlay,
    played_amount: 0,
    commission_rate: INVITER_COMMISSION_RATE,
    commission_amount: commissionAmt,
    status: 'pending_play',
    withdrawal_id: null,
    created_at: createdAt || new Date().toISOString(),
    qualified_at: null,
    voided_at: null,
  });

  await saveUserInviterLedger(depositorTelegramId, ledger);
  return { handledByInviterProgram: true };
}

/**
 * Called by BingoEngine right after updating a player's `total_stake` when a game starts calling.
 */
export async function onUserStakePlayed(telegramId: string, newTotalStake: number): Promise<void> {
  if (!telegramId || isSystemPlayer(telegramId)) return;
  if (noPendingCache.has(String(telegramId))) return;

  try {
    const ledger = await loadUserInviterLedger(telegramId);
    if (!ledger || !ledger.entries.some((e) => e.status === 'pending_play')) {
      noPendingCache.add(String(telegramId));
      return;
    }

    const { changed, newlyCredited } = allocateStakeToLedgerEntries(ledger, newTotalStake);
    if (!changed) return;

    await saveUserInviterLedger(telegramId, ledger);

    if (newlyCredited.length > 0) {
      const { data: depUser } = await supabase
        .from('users')
        .select('first_name, username')
        .eq('telegram_id', telegramId)
        .maybeSingle();
      const displayName = depUser?.first_name || depUser?.username || telegramId;

      for (const c of newlyCredited) {
        await creditInviterCommission(c.inviter_id, displayName, c.deposit_amount, c.commission_amount);
      }
    }
  } catch (err: any) {
    console.error('[inviterCommissions] Error in onUserStakePlayed:', err?.message || err);
  }
}

/**
 * Called when a user submits a withdrawal request.
 * Any `pending_play` deposits (where user has NOT yet played 70%) are frozen pending approval.
 */
export async function onUserWithdrawalRequested(telegramId: string, withdrawalId: string): Promise<void> {
  if (!telegramId || !withdrawalId) return;
  try {
    const ledger = await loadUserInviterLedger(telegramId);
    if (!ledger) return;

    let changed = false;
    for (const entry of ledger.entries) {
      if (entry.status === 'pending_play') {
        entry.status = 'frozen_withdrawal';
        entry.withdrawal_id = withdrawalId;
        changed = true;
      }
    }

    if (changed) {
      await saveUserInviterLedger(telegramId, ledger);
    }
  } catch (err: any) {
    console.error('[inviterCommissions] Error in onUserWithdrawalRequested:', err?.message || err);
  }
}

/**
 * Called when admin approves a withdrawal.
 * Any deposits frozen by this withdrawal (or still pending_play without reaching 70%) are permanently voided.
 */
export async function onUserWithdrawalApproved(telegramId: string, withdrawalId: string): Promise<void> {
  if (!telegramId) return;
  try {
    const ledger = await loadUserInviterLedger(telegramId);
    if (!ledger) return;

    const nowIso = new Date().toISOString();
    let changed = false;
    for (const entry of ledger.entries) {
      if (
        (entry.status === 'frozen_withdrawal' && (!entry.withdrawal_id || entry.withdrawal_id === withdrawalId)) ||
        entry.status === 'pending_play'
      ) {
        entry.status = 'void_withdrawn';
        entry.voided_at = nowIso;
        changed = true;
      }
    }

    if (changed) {
      await saveUserInviterLedger(telegramId, ledger);
    }
  } catch (err: any) {
    console.error('[inviterCommissions] Error in onUserWithdrawalApproved:', err?.message || err);
  }
}

/**
 * Called when admin rejects a withdrawal: restores frozen entries back to `pending_play`.
 */
export async function onUserWithdrawalRejected(telegramId: string, withdrawalId: string): Promise<void> {
  if (!telegramId) return;
  try {
    const ledger = await loadUserInviterLedger(telegramId);
    if (!ledger) return;

    let changed = false;
    for (const entry of ledger.entries) {
      if (entry.status === 'frozen_withdrawal' && (!entry.withdrawal_id || entry.withdrawal_id === withdrawalId)) {
        entry.status = 'pending_play';
        entry.withdrawal_id = null;
        changed = true;
      }
    }

    if (changed) {
      const { data: u } = await supabase
        .from('users')
        .select('total_stake')
        .eq('telegram_id', telegramId)
        .maybeSingle();
      if (u) {
        ledger.last_accounted_stake = Number(u.total_stake || 0);
      }
      await saveUserInviterLedger(telegramId, ledger);
    }
  } catch (err: any) {
    console.error('[inviterCommissions] Error in onUserWithdrawalRejected:', err?.message || err);
  }
}

/**
 * Build complete Inviter summary with collapsible per-user & per-deposit commission details.
 */
export async function getInviterSummary(inviterTelegramId: string): Promise<InviterSummary> {
  const { data: inviterUser } = await supabase
    .from('users')
    .select('telegram_id, role, permissions, invited_reward')
    .eq('telegram_id', inviterTelegramId)
    .maybeSingle();

  const isInviter = isUserInviter(inviterUser);
  const inviterWallet = getInviterRewardWallet(inviterUser);

  const { data: invitedUsers } = await supabase
    .from('users')
    .select('telegram_id, first_name, username, total_games, total_stake, created_at')
    .eq('inviter_id', inviterTelegramId)
    .order('created_at', { ascending: false });

  if (!invitedUsers || invitedUsers.length === 0) {
    return {
      is_inviter: isInviter,
      inviter_wallet: inviterWallet,
      total_invited: 0,
      deposited_count: 0,
      total_deposited: 0,
      total_earned: 0,
      total_pending: 0,
      total_voided: 0,
      invited: [],
    };
  }

  const invitedIds = invitedUsers.map((u: any) => String(u.telegram_id));

  // Batch fetch all ledgers + all approved deposits for these invited users
  const [ledgerRes, depRes] = await Promise.all([
    supabase
      .from('settings')
      .select('key, value')
      .in('key', invitedIds.map((id) => ledgerKey(id))),
    supabase
      .from('deposits')
      .select('id, telegram_id, amount, created_at')
      .in('telegram_id', invitedIds)
      .eq('status', 'approved')
      .order('created_at', { ascending: true }),
  ]);

  const ledgerByUid: Record<string, UserInviterLedger> = {};
  for (const row of ledgerRes.data || []) {
    const uid = String(row.key || '').replace('inviter_dep_ledger_', '');
    try {
      const parsed = typeof row.value === 'string' ? JSON.parse(row.value) : row.value;
      if (parsed && Array.isArray(parsed.entries)) {
        ledgerByUid[uid] = parsed;
      }
    } catch {}
  }

  const depositsByUid: Record<string, any[]> = {};
  for (const d of depRes.data || []) {
    const uid = String(d.telegram_id);
    if (!depositsByUid[uid]) depositsByUid[uid] = [];
    depositsByUid[uid].push(d);
  }

  const invited: InvitedUserSummary[] = invitedUsers.map((u: any) => {
    const uid = String(u.telegram_id);
    const ledger = ledgerByUid[uid];
    const approvedDeps = depositsByUid[uid] || [];
    const ledgerMap = new Map<string, InviterDepositEntry>();
    if (ledger) {
      for (const e of ledger.entries) {
        if (!e.inviter_id || e.inviter_id === inviterTelegramId) {
          ledgerMap.set(e.deposit_id, e);
        }
      }
    }

    const depositsView: InvitedUserDepositView[] = [];
    let rewardEarned = 0;
    let pendingReward = 0;
    let voidedReward = 0;
    let totalDeposited = 0;

    for (let idx = 0; idx < approvedDeps.length; idx++) {
      const d = approvedDeps[idx];
      const depAmt = Number(d.amount || 0);
      totalDeposited += depAmt;
      const entry = ledgerMap.get(d.id);

      if (entry) {
        const reqPlay = Number(entry.required_play_amount || depAmt * INVITER_PLAY_THRESHOLD);
        const played = Number(entry.played_amount || 0);
        const playPct = reqPlay > 0 ? Math.min(100, Math.round((played / reqPlay) * 100)) : 100;
        const commAmt = Number(entry.commission_amount || depAmt * INVITER_COMMISSION_RATE);

        if (entry.status === 'credited') rewardEarned += commAmt;
        else if (entry.status === 'pending_play' || entry.status === 'frozen_withdrawal') pendingReward += commAmt;
        else if (entry.status === 'void_withdrawn') voidedReward += commAmt;

        depositsView.push({
          deposit_id: d.id,
          amount: depAmt,
          commission_amount: commAmt,
          required_play_amount: reqPlay,
          played_amount: played,
          play_percent: playPct,
          status: entry.status,
          created_at: entry.created_at || d.created_at,
          qualified_at: entry.qualified_at || null,
          voided_at: entry.voided_at || null,
        });
      } else {
        // Historical deposit approved prior to ledger tracking
        const isFirstLegacy = idx === 0;
        const legacyComm = isFirstLegacy ? Number((depAmt * INVITER_COMMISSION_RATE).toFixed(2)) : 0;
        if (isFirstLegacy) rewardEarned += legacyComm;

        depositsView.push({
          deposit_id: d.id,
          amount: depAmt,
          commission_amount: legacyComm,
          required_play_amount: Number((depAmt * INVITER_PLAY_THRESHOLD).toFixed(2)),
          played_amount: isFirstLegacy ? Number((depAmt * INVITER_PLAY_THRESHOLD).toFixed(2)) : 0,
          play_percent: isFirstLegacy ? 100 : 0,
          status: isFirstLegacy ? 'legacy_credited' : 'legacy_uncredited',
          created_at: d.created_at,
          qualified_at: isFirstLegacy ? d.created_at : null,
          voided_at: null,
        });
      }
    }

    // Most recent deposit first when expanded
    const sortedDeposits = [...depositsView].sort(
      (a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
    );

    const firstDep = approvedDeps[0];
    return {
      telegram_id: uid,
      first_name: u.first_name || 'User',
      username: u.username || '',
      joined_at: u.created_at,
      total_games: Number(u.total_games || 0),
      total_stake: Number(u.total_stake || 0),
      has_deposited: approvedDeps.length > 0,
      deposit_count: approvedDeps.length,
      total_deposited: Number(totalDeposited.toFixed(2)),
      first_deposit_amount: firstDep ? Number(firstDep.amount || 0) : 0,
      first_deposit_date: firstDep ? firstDep.created_at : null,
      reward_earned: Number(rewardEarned.toFixed(2)),
      pending_reward: Number(pendingReward.toFixed(2)),
      voided_reward: Number(voidedReward.toFixed(2)),
      deposits: sortedDeposits,
    };
  });

  const depositedCount = invited.filter((u) => u.has_deposited).length;
  const totalDepositedAll = Number(invited.reduce((s, u) => s + u.total_deposited, 0).toFixed(2));
  const totalEarnedAll = Number(invited.reduce((s, u) => s + u.reward_earned, 0).toFixed(2));
  const totalPendingAll = Number(invited.reduce((s, u) => s + u.pending_reward, 0).toFixed(2));
  const totalVoidedAll = Number(invited.reduce((s, u) => s + u.voided_reward, 0).toFixed(2));

  return {
    is_inviter: isInviter,
    inviter_wallet: inviterWallet,
    total_invited: invited.length,
    deposited_count: depositedCount,
    total_deposited: totalDepositedAll,
    total_earned: totalEarnedAll,
    total_pending: totalPendingAll,
    total_voided: totalVoidedAll,
    invited,
  };
}
