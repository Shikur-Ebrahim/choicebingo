import { useState, useEffect, useCallback, useRef } from 'react';
import { Navigate, useNavigate } from 'react-router-dom';
import {
  ShieldCheck,
  Trophy,
  Save,
  LogOut,
  CheckCircle2,
  AlertCircle,
  Search,
  UserCheck,
  Trash2,
  RefreshCw,
  Clock,
  Play,
  Hourglass,
  PauseCircle,
  Target,
  Sparkles,
  RotateCcw,
} from 'lucide-react';
import WebApp from '@twa-dev/sdk';
import { useGameStore } from '../store/gameStore';
import { supabase } from '../lib/supabase';

const API_URL = import.meta.env.VITE_API_URL || '/api';
const STAKES = ['10', '20', '50', '100'] as const;
const CONFIG_KEY = 'super_admin_win_config';
const TWENTY_FOUR_HOURS_MS = 24 * 60 * 60 * 1000;

interface StakeWinHistoryItem {
  game_id: string;
  won_at: string;
  prize: number;
}

interface StakeWinTarget {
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
  reset?: boolean;
}

interface SuperAdminConfig {
  enabled: boolean;
  stakes: Record<string, StakeWinTarget>;
  updated_at?: string;
}

interface StakeGameStatus {
  state: 'started' | 'waiting' | 'not_started';
  player_count: number;
  called_count: number;
  prize_pool: number;
  seconds_left: number;
  target_joined: boolean;
}

interface LookupResult {
  loading: boolean;
  checked: boolean;
  found: boolean;
  user?: {
    telegram_id: string;
    first_name: string;
    username?: string;
  } | null;
}

const DEFAULT_STAKE_ENTRY: StakeWinTarget = {
  enabled: false,
  telegram_id: '',
  target_wins: 1,
  wins_used: 0,
  skip_games_left: 0,
  win_history: [],
};

const DEFAULT_CONFIG: SuperAdminConfig = {
  enabled: true,
  stakes: {
    '10': { ...DEFAULT_STAKE_ENTRY },
    '20': { ...DEFAULT_STAKE_ENTRY },
    '50': { ...DEFAULT_STAKE_ENTRY },
    '100': { ...DEFAULT_STAKE_ENTRY },
  },
};

function clampTargetWins(val: any): number {
  const n = Math.round(Number(val));
  if (Number.isNaN(n) || n < 1) return 1;
  return Math.min(5, n);
}

function isStakeActive(entry: StakeWinTarget | undefined, nowMs = Date.now()): boolean {
  if (!entry || !entry.enabled || !entry.telegram_id.trim()) return false;
  if ((entry.wins_used || 0) >= clampTargetWins(entry.target_wins)) return false;
  if (entry.expires_at) {
    const expMs = new Date(entry.expires_at).getTime();
    if (!Number.isNaN(expMs) && nowMs >= expMs) return false;
  }
  return true;
}

function normalizeConfig(raw: any): SuperAdminConfig {
  const nowMs = Date.now();
  const stakes: Record<string, StakeWinTarget> = {};
  for (const s of STAKES) {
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

function matchesTargetId(playerTid: string, configuredTid: string): boolean {
  const p = String(playerTid || '').trim();
  const t = String(configuredTid || '').trim();
  if (!p || !t) return false;
  if (p === t) return true;
  const norm = (val: string): string | null => {
    const d = val.replace(/[^\d]/g, '');
    if (d.startsWith('251') && d.length === 12) return d.slice(3);
    if (d.startsWith('0') && d.length === 10) return d.slice(1);
    if ((d.startsWith('9') || d.startsWith('7')) && d.length === 9) return d;
    return null;
  };
  const np = norm(p);
  const nt = norm(t);
  return Boolean(np && nt && np === nt);
}

function formatRemainingTime(expiresAt?: string): string {
  if (!expiresAt) return '24h';
  const diff = new Date(expiresAt).getTime() - Date.now();
  if (Number.isNaN(diff) || diff <= 0) return 'Expired';
  const totalMins = Math.floor(diff / 60000);
  const hours = Math.floor(totalMins / 60);
  const mins = totalMins % 60;
  if (hours > 0) return `${hours}h ${mins}m left`;
  return `${mins}m left`;
}

export default function SuperAdmin() {
  const navigate = useNavigate();
  const { isSuperAdmin, superAdminToken, logoutSuperAdmin } = useGameStore();

  const isInsideTelegram =
    typeof window !== 'undefined' &&
    Boolean(WebApp?.initData && WebApp.initData.length > 0 && !WebApp.initData.startsWith('pwa_phone='));

  const [config, setConfig] = useState<SuperAdminConfig>(DEFAULT_CONFIG);
  const [stakeStatuses, setStakeStatuses] = useState<Record<string, StakeGameStatus>>({});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [toast, setToast] = useState<{ text: string; type: 'success' | 'error' } | null>(null);
  const [lookups, setLookups] = useState<Record<string, LookupResult>>({});
  const [dirtyStakes, setDirtyStakes] = useState<Set<string>>(new Set());
  const dirtyStakesRef = useRef<Set<string>>(new Set());
  dirtyStakesRef.current = dirtyStakes;
  const resetStakesRef = useRef<Set<string>>(new Set());

  const showToast = (text: string, type: 'success' | 'error' = 'success') => {
    setToast({ text, type });
    setTimeout(() => setToast(null), 3500);
  };

  const getToken = useCallback(() => {
    return superAdminToken || (typeof window !== 'undefined' ? localStorage.getItem('cb_super_admin_token') : null);
  }, [superAdminToken]);

  const applyServerConfigSafely = useCallback((serverCfg: SuperAdminConfig) => {
    setConfig((prev) => {
      const nextStakes: Record<string, StakeWinTarget> = {};
      for (const s of STAKES) {
        if (dirtyStakesRef.current.has(s)) {
          nextStakes[s] = prev.stakes[s];
        } else {
          nextStakes[s] = serverCfg.stakes[s];
        }
      }
      return {
        enabled: dirtyStakesRef.current.has('__master__') ? prev.enabled : serverCfg.enabled,
        stakes: nextStakes,
        updated_at: serverCfg.updated_at,
      };
    });
  }, []);

  const loadStakeStatusesFallback = useCallback(async (cfgObj: SuperAdminConfig) => {
    const { data: activeGames } = await supabase
      .from('bingo_games')
      .select('id, stake, status, start_at, called_numbers, prize_pool, created_at')
      .in('status', ['waiting', 'calling'])
      .order('created_at', { ascending: false });

    const gameByStake: Record<string, any> = {};
    for (const g of activeGames || []) {
      const k = String(g.stake);
      if (!gameByStake[k]) gameByStake[k] = g;
      else if (g.status === 'calling' && gameByStake[k].status !== 'calling') gameByStake[k] = g;
    }

    const gameIds = Object.values(gameByStake).map((g: any) => g.id);
    const { data: playerRows } = gameIds.length
      ? await supabase.from('bingo_players').select('game_id, telegram_id').in('game_id', gameIds)
      : { data: [] as any[] };

    const nowMs = Date.now();
    const out: Record<string, StakeGameStatus> = {};
    for (const s of STAKES) {
      const g = gameByStake[s];
      if (!g) {
        out[s] = { state: 'not_started', player_count: 0, called_count: 0, prize_pool: 0, seconds_left: 0, target_joined: false };
        continue;
      }
      const rows = (playerRows || []).filter((r: any) => r.game_id === g.id);
      const uniqueIds = new Set(rows.map((r: any) => String(r.telegram_id)));
      const targetTid = cfgObj.stakes?.[s]?.telegram_id || '';
      const targetJoined = Boolean(targetTid && Array.from(uniqueIds).some((id) => matchesTargetId(id, targetTid)));

      if (g.status === 'calling') {
        out[s] = {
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
        out[s] = {
          state: uniqueIds.size > 0 || isCountdownActive ? 'waiting' : 'not_started',
          player_count: uniqueIds.size,
          called_count: 0,
          prize_pool: Number(g.prize_pool || 0),
          seconds_left: secsLeft,
          target_joined: targetJoined,
        };
      }
    }
    setStakeStatuses(out);
  }, []);

  const loadAll = useCallback(
    async (silent = false) => {
      if (!silent) setLoading(true);
      try {
        const token = getToken();
        if (token) {
          const res = await fetch(`${API_URL}/super-admin/stake-statuses`, {
            headers: {
              'Content-Type': 'application/json',
              'x-super-admin-token': token,
            },
          });
          if (res.ok) {
            const data = await res.json();
            if (data.config) applyServerConfigSafely(normalizeConfig(data.config));
            if (data.statuses) setStakeStatuses(data.statuses);
            if (!silent) setLoading(false);
            return;
          }
        }

        // Direct Supabase fallback
        const { data } = await supabase
          .from('settings')
          .select('value, updated_at')
          .eq('key', CONFIG_KEY)
          .maybeSingle();

        let normalized = DEFAULT_CONFIG;
        if (data?.value) {
          const parsed = typeof data.value === 'string' ? JSON.parse(data.value) : data.value;
          normalized = normalizeConfig({ ...parsed, updated_at: data.updated_at });
        }
        applyServerConfigSafely(normalized);
        await loadStakeStatusesFallback(normalized);
      } catch (err: any) {
        if (!silent) showToast(err?.message || 'Failed to load data', 'error');
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [getToken, applyServerConfigSafely, loadStakeStatusesFallback]
  );

  useEffect(() => {
    if (!isSuperAdmin || isInsideTelegram) return;
    loadAll(false);
    const interval = setInterval(() => {
      if (document.visibilityState !== 'hidden') {
        loadAll(true);
      }
    }, 4000);
    return () => clearInterval(interval);
  }, [isSuperAdmin, isInsideTelegram, loadAll]);

  if (!isSuperAdmin || isInsideTelegram) {
    return <Navigate to="/" replace />;
  }

  const markDirty = (key: string) => {
    setDirtyStakes((prev) => {
      const next = new Set(prev);
      next.add(key);
      return next;
    });
  };

  const updateStakeField = (stake: string, patch: Partial<StakeWinTarget>) => {
    markDirty(stake);
    setConfig((prev) => ({
      ...prev,
      stakes: {
        ...prev.stakes,
        [stake]: {
          ...(prev.stakes[stake] || DEFAULT_STAKE_ENTRY),
          ...patch,
        },
      },
    }));
  };

  const lookupUser = async (stake: string) => {
    const tid = (config.stakes[stake]?.telegram_id || '').trim();
    if (!tid) return;

    setLookups((prev) => ({ ...prev, [stake]: { loading: true, checked: false, found: false } }));

    try {
      const token = getToken();
      if (token) {
        const res = await fetch(`${API_URL}/super-admin/lookup-user?telegram_id=${encodeURIComponent(tid)}`, {
          headers: {
            'Content-Type': 'application/json',
            'x-super-admin-token': token,
          },
        });
        if (res.ok) {
          const data = await res.json();
          setLookups((prev) => ({
            ...prev,
            [stake]: { loading: false, checked: true, found: Boolean(data.found), user: data.user || null },
          }));
          return;
        }
      }

      const candidates = new Set<string>([tid]);
      const digits = tid.replace(/[^\d]/g, '');
      if (digits) candidates.add(digits);
      if (digits.startsWith('251') && digits.length === 12) {
        candidates.add(digits.slice(3));
        candidates.add('0' + digits.slice(3));
      } else if (digits.startsWith('0') && digits.length === 10) {
        candidates.add(digits.slice(1));
      } else if ((digits.startsWith('9') || digits.startsWith('7')) && digits.length === 9) {
        candidates.add('0' + digits);
      }

      const { data } = await supabase
        .from('users')
        .select('telegram_id, first_name, username')
        .in('telegram_id', Array.from(candidates))
        .limit(1)
        .maybeSingle();

      setLookups((prev) => ({
        ...prev,
        [stake]: { loading: false, checked: true, found: Boolean(data), user: data || null },
      }));
    } catch {
      setLookups((prev) => ({ ...prev, [stake]: { loading: false, checked: true, found: false } }));
    }
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      const nowMs = Date.now();
      const nowIso = new Date(nowMs).toISOString();
      const token = getToken();
      const resetStakes = Array.from(resetStakesRef.current);

      if (token) {
        const res = await fetch(`${API_URL}/super-admin/config`, {
          method: 'PUT',
          headers: {
            'Content-Type': 'application/json',
            'x-super-admin-token': token,
          },
          body: JSON.stringify({
            enabled: config.enabled,
            stakes: config.stakes,
            reset_stakes: resetStakes,
          }),
        });
        if (res.ok) {
          const data = await res.json();
          setDirtyStakes(new Set());
          resetStakesRef.current.clear();
          setConfig(normalizeConfig(data.config || config));
          showToast('Saved! Targets & win limits are live.');
          await loadAll(true);
          setSaving(false);
          return;
        }
      }

      // Direct Supabase fallback (preserve same 24h & win-count logic)
      const { data: existingRow } = await supabase
        .from('settings')
        .select('value')
        .eq('key', CONFIG_KEY)
        .maybeSingle();
      const prevCfg = existingRow?.value
        ? normalizeConfig(typeof existingRow.value === 'string' ? JSON.parse(existingRow.value) : existingRow.value)
        : DEFAULT_CONFIG;

      const nextStakes: Record<string, StakeWinTarget> = {};
      for (const s of STAKES) {
        const incoming = config.stakes[s] || DEFAULT_STAKE_ENTRY;
        const prev = prevCfg.stakes[s] || DEFAULT_STAKE_ENTRY;
        const tid = incoming.telegram_id.trim();
        const targetWins = clampTargetWins(incoming.target_wins);
        const prevActive = isStakeActive(prev, nowMs);
        const restarting =
          resetStakesRef.current.has(s) ||
          tid !== prev.telegram_id ||
          targetWins !== prev.target_wins ||
          (!prevActive && incoming.enabled && Boolean(tid));

        if (!tid) {
          nextStakes[s] = { ...DEFAULT_STAKE_ENTRY, target_wins: targetWins };
        } else if (restarting) {
          nextStakes[s] = {
            enabled: incoming.enabled,
            telegram_id: tid,
            target_wins: targetWins,
            wins_used: 0,
            created_at: nowIso,
            expires_at: new Date(nowMs + TWENTY_FOUR_HOURS_MS).toISOString(),
            next_win_after: nowIso,
            skip_games_left: targetWins === 1 ? 0 : (Math.random() < 0.5 ? 0 : 1),
            last_seen_game_id: '',
            win_history: [],
          };
        } else {
          nextStakes[s] = {
            ...prev,
            enabled: isStakeActive({ ...prev, enabled: incoming.enabled }, nowMs),
            telegram_id: tid,
            target_wins: targetWins,
          };
        }
      }

      const payload: SuperAdminConfig = {
        enabled: config.enabled,
        stakes: nextStakes,
        updated_at: nowIso,
      };

      const { error } = await supabase.from('settings').upsert(
        {
          key: CONFIG_KEY,
          value: JSON.stringify(payload),
          updated_at: nowIso,
        },
        { onConflict: 'key' }
      );

      if (error) {
        showToast(error.message || 'Failed to save configuration', 'error');
      } else {
        setDirtyStakes(new Set());
        resetStakesRef.current.clear();
        setConfig(payload);
        showToast('Saved! Targets & win limits are live.');
        await loadStakeStatusesFallback(payload);
      }
    } catch (err: any) {
      showToast(err?.message || 'Error saving settings', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleLogout = () => {
    logoutSuperAdmin();
    navigate('/', { replace: true });
  };

  const stakeTheme: Record<
    string,
    {
      headerBg: string;
      badge: string;
      activeBorder: string;
      toggle: string;
      pillActive: string;
      progressBar: string;
    }
  > = {
    '10': {
      headerBg: 'from-violet-600 to-indigo-600',
      badge: 'bg-violet-100 text-violet-800 border-violet-200',
      activeBorder: 'border-violet-400/70 shadow-violet-100',
      toggle: 'bg-violet-600',
      pillActive: 'bg-violet-600 text-white border-violet-600 shadow-sm',
      progressBar: 'bg-violet-600',
    },
    '20': {
      headerBg: 'from-blue-600 to-cyan-600',
      badge: 'bg-blue-100 text-blue-800 border-blue-200',
      activeBorder: 'border-blue-400/70 shadow-blue-100',
      toggle: 'bg-blue-600',
      pillActive: 'bg-blue-600 text-white border-blue-600 shadow-sm',
      progressBar: 'bg-blue-600',
    },
    '50': {
      headerBg: 'from-amber-500 to-orange-500',
      badge: 'bg-amber-100 text-amber-800 border-amber-200',
      activeBorder: 'border-amber-400/70 shadow-amber-100',
      toggle: 'bg-amber-500',
      pillActive: 'bg-amber-500 text-white border-amber-500 shadow-sm',
      progressBar: 'bg-amber-500',
    },
    '100': {
      headerBg: 'from-emerald-600 to-teal-600',
      badge: 'bg-emerald-100 text-emerald-800 border-emerald-200',
      activeBorder: 'border-emerald-400/70 shadow-emerald-100',
      toggle: 'bg-emerald-600',
      pillActive: 'bg-emerald-600 text-white border-emerald-600 shadow-sm',
      progressBar: 'bg-emerald-600',
    },
  };

  const activeTargetsCount = STAKES.filter((s) => config.enabled && isStakeActive(config.stakes[s])).length;
  const startedGamesCount = STAKES.filter((s) => stakeStatuses[s]?.state === 'started').length;

  return (
    <div className="min-h-screen bg-slate-100/80 text-slate-900 pb-28 select-none">
      {/* Top Bar */}
      <div className="bg-slate-950 text-white px-4 py-3.5 sticky top-0 z-30 shadow-md">
        <div className="max-w-lg mx-auto flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-amber-400 to-orange-500 text-slate-950 flex items-center justify-center shadow-sm">
              <ShieldCheck size={19} strokeWidth={2.5} />
            </div>
            <div>
              <h1 className="text-sm font-black tracking-tight text-white leading-tight">
                Super Admin Panel
              </h1>
              <div className="flex items-center gap-1.5 mt-0.5">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
                <span className="text-[10px] font-bold uppercase tracking-wider text-emerald-400">
                  PWA Live Control
                </span>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => loadAll(false)}
              disabled={loading}
              className="p-2 rounded-xl bg-white/10 hover:bg-white/20 text-white transition-colors"
              title="Refresh"
            >
              <RefreshCw size={15} className={loading ? 'animate-spin' : ''} />
            </button>
            <button
              type="button"
              onClick={handleLogout}
              className="px-3 py-2 rounded-xl bg-rose-500/20 hover:bg-rose-500/30 text-rose-200 border border-rose-400/30 text-xs font-bold flex items-center gap-1.5 transition-colors"
            >
              <LogOut size={14} />
              <span>Log Out</span>
            </button>
          </div>
        </div>
      </div>

      {/* Toast */}
      {toast && (
        <div className="fixed top-16 left-1/2 -translate-x-1/2 z-50 w-[92%] max-w-md">
          <div
            className={`px-4 py-3 rounded-2xl shadow-xl border text-xs font-bold flex items-center gap-2 ${
              toast.type === 'success'
                ? 'bg-emerald-600 text-white border-emerald-500'
                : 'bg-rose-600 text-white border-rose-500'
            }`}
          >
            {toast.type === 'success' ? <CheckCircle2 size={16} /> : <AlertCircle size={16} />}
            <span>{toast.text}</span>
          </div>
        </div>
      )}

      <div className="max-w-lg mx-auto px-3.5 pt-4 space-y-3.5">
        {/* Live Overview Summary + Master Switch */}
        <div className="bg-white border border-slate-200/90 rounded-2xl p-4 shadow-xs space-y-3">
          <div className="flex items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-black text-slate-900 flex items-center gap-1.5">
                <Trophy size={16} className="text-amber-500" />
                <span>Stake Win Control</span>
              </h2>
              <p className="text-[11px] text-slate-500 mt-0.5">
                Set target Telegram ID &amp; win limit (1–5) per stake (24h window)
              </p>
            </div>

            <button
              type="button"
              onClick={() => {
                markDirty('__master__');
                setConfig((prev) => ({ ...prev, enabled: !prev.enabled }));
              }}
              className={`relative inline-flex h-7 w-14 shrink-0 items-center rounded-full transition-colors ${
                config.enabled ? 'bg-emerald-500' : 'bg-slate-300'
              }`}
            >
              <span
                className={`inline-block h-5 w-5 transform rounded-full bg-white shadow-md transition-transform ${
                  config.enabled ? 'translate-x-8' : 'translate-x-1'
                }`}
              />
            </button>
          </div>

          {/* Quick Live Status Legend & Counts */}
          <div className="grid grid-cols-2 gap-2 pt-1 border-t border-slate-100">
            <div className="bg-emerald-50/80 border border-emerald-200/80 rounded-xl px-3 py-2 flex items-center justify-between">
              <span className="text-[10px] font-bold text-emerald-800 uppercase">Live Started</span>
              <span className="text-xs font-black text-emerald-700">{startedGamesCount} / 4 Stakes</span>
            </div>
            <div className="bg-amber-50/80 border border-amber-200/80 rounded-xl px-3 py-2 flex items-center justify-between">
              <span className="text-[10px] font-bold text-amber-800 uppercase">Active Targets</span>
              <span className="text-xs font-black text-amber-700">{activeTargetsCount} / 4 Set</span>
            </div>
          </div>
        </div>

        {/* Stake Cards */}
        {loading ? (
          <div className="py-12 flex flex-col items-center justify-center text-slate-400">
            <div className="w-7 h-7 border-2 border-amber-500 border-t-transparent rounded-full animate-spin mb-2" />
            <span className="text-xs font-bold">Loading live stakes...</span>
          </div>
        ) : (
          <div className="space-y-3.5">
            {STAKES.map((stake) => {
              const entry = config.stakes[stake] || DEFAULT_STAKE_ENTRY;
              const theme = stakeTheme[stake];
              const lookup = lookups[stake];
              const gStatus = stakeStatuses[stake] || {
                state: 'not_started',
                player_count: 0,
                called_count: 0,
                prize_pool: 0,
                seconds_left: 0,
                target_joined: false,
              };

              const nowMs = Date.now();
              const isExpiredByWins = Boolean(entry.telegram_id && entry.wins_used >= entry.target_wins && entry.wins_used > 0);
              const isExpiredByTime = Boolean(
                entry.telegram_id && entry.expires_at && nowMs >= new Date(entry.expires_at).getTime()
              );
              const isCurrentlyActive = config.enabled && isStakeActive(entry, nowMs);
              const progressPct = Math.min(100, Math.round(((entry.wins_used || 0) / Math.max(1, entry.target_wins)) * 100));

              return (
                <div
                  key={stake}
                  className={`bg-white border-2 ${
                    isCurrentlyActive ? theme.activeBorder : 'border-slate-200/90'
                  } rounded-2xl overflow-hidden shadow-sm transition-all`}
                >
                  {/* Color-coded Live Stake Game Status Bar */}
                  <div
                    className={`px-3.5 py-2 flex items-center justify-between gap-2 text-[11px] font-black border-b ${
                      gStatus.state === 'started'
                        ? 'bg-emerald-500 text-white border-emerald-600'
                        : gStatus.state === 'waiting'
                        ? 'bg-amber-400 text-slate-950 border-amber-500/40'
                        : 'bg-slate-200/80 text-slate-600 border-slate-300/70'
                    }`}
                  >
                    <div className="flex items-center gap-1.5">
                      {gStatus.state === 'started' ? (
                        <>
                          <Play size={12} fill="currentColor" className="animate-pulse shrink-0" />
                          <span>GAME STARTED (LIVE)</span>
                        </>
                      ) : gStatus.state === 'waiting' ? (
                        <>
                          <Hourglass size={12} className="animate-spin shrink-0" />
                          <span>STARTING SOON ({gStatus.seconds_left}s)</span>
                        </>
                      ) : (
                        <>
                          <PauseCircle size={12} className="shrink-0" />
                          <span>NOT STARTED</span>
                        </>
                      )}
                    </div>

                    <div className="flex items-center gap-2 text-[10px] font-extrabold">
                      {gStatus.player_count > 0 && (
                        <span
                          className={`px-2 py-0.5 rounded-full ${
                            gStatus.state === 'started'
                              ? 'bg-black/20 text-white'
                              : 'bg-white/60 text-slate-900'
                          }`}
                        >
                          {gStatus.player_count} Players
                        </span>
                      )}
                      {gStatus.state === 'started' && (
                        <span className="px-2 py-0.5 rounded-full bg-black/20 text-white">
                          {gStatus.called_count}/75 Balls
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="p-3.5 space-y-3">
                    {/* Stake Title + Target Status + Switch */}
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className={`text-xs font-black px-2.5 py-1 rounded-lg border ${theme.badge}`}>
                          {stake} ETB
                        </span>

                        {isCurrentlyActive ? (
                          <span className="text-[10px] font-black px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200 flex items-center gap-1">
                            <Sparkles size={10} />
                            ACTIVE ({entry.wins_used}/{entry.target_wins} won)
                          </span>
                        ) : isExpiredByWins ? (
                          <span className="text-[10px] font-black px-2 py-0.5 rounded-full bg-amber-50 text-amber-700 border border-amber-200">
                            COMPLETED &amp; EXPIRED ({entry.wins_used}/{entry.target_wins})
                          </span>
                        ) : isExpiredByTime ? (
                          <span className="text-[10px] font-black px-2 py-0.5 rounded-full bg-rose-50 text-rose-700 border border-rose-200">
                            24H EXPIRED
                          </span>
                        ) : (
                          <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-slate-100 text-slate-500">
                            OFF
                          </span>
                        )}

                        {gStatus.target_joined && (
                          <span className="text-[10px] font-black px-2 py-0.5 rounded-full bg-indigo-600 text-white flex items-center gap-1 animate-pulse">
                            <Target size={10} />
                            In Match!
                          </span>
                        )}
                      </div>

                      <button
                        type="button"
                        onClick={() => {
                          if (!entry.enabled && (isExpiredByWins || isExpiredByTime)) {
                            resetStakesRef.current.add(stake);
                          }
                          updateStakeField(stake, { enabled: !entry.enabled });
                        }}
                        className={`relative inline-flex h-6 w-12 shrink-0 items-center rounded-full transition-colors ${
                          entry.enabled ? theme.toggle : 'bg-slate-300'
                        }`}
                      >
                        <span
                          className={`inline-block h-4 w-4 transform rounded-full bg-white shadow-sm transition-transform ${
                            entry.enabled ? 'translate-x-7' : 'translate-x-1'
                          }`}
                        />
                      </button>
                    </div>

                    {/* Target Telegram ID Input */}
                    <div>
                      <label className="block text-[10px] font-black uppercase tracking-wider text-slate-500 mb-1">
                        Target Winner Telegram ID
                      </label>
                      <div className="flex items-center gap-1.5">
                        <input
                          type="text"
                          placeholder="Enter Telegram ID (e.g. 8780037711)"
                          value={entry.telegram_id}
                          onChange={(e) => {
                            const val = e.target.value.replace(/\s+/g, '');
                            updateStakeField(stake, {
                              telegram_id: val,
                              enabled: val ? (entry.telegram_id ? entry.enabled : true) : false,
                            });
                            setLookups((prev) => {
                              const next = { ...prev };
                              delete next[stake];
                              return next;
                            });
                          }}
                          className="flex-1 min-w-0 bg-slate-50 border border-slate-300 rounded-xl px-3 py-2 text-xs font-mono font-bold text-slate-900 focus:outline-none focus:border-slate-900 focus:bg-white"
                        />

                        <button
                          type="button"
                          onClick={() => lookupUser(stake)}
                          disabled={!entry.telegram_id.trim() || lookup?.loading}
                          className="px-2.5 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 disabled:opacity-40 text-slate-700 text-xs font-bold flex items-center gap-1 border border-slate-200 shrink-0"
                          title="Check user"
                        >
                          <Search size={13} />
                          <span>Check</span>
                        </button>

                        {entry.telegram_id && (
                          <button
                            type="button"
                            onClick={() => {
                              updateStakeField(stake, {
                                telegram_id: '',
                                enabled: false,
                                wins_used: 0,
                                win_history: [],
                                expires_at: undefined,
                              });
                              setLookups((prev) => {
                                const next = { ...prev };
                                delete next[stake];
                                return next;
                              });
                            }}
                            className="p-2 rounded-xl bg-rose-50 hover:bg-rose-100 text-rose-600 border border-rose-200 shrink-0"
                            title="Clear"
                          >
                            <Trash2 size={14} />
                          </button>
                        )}
                      </div>

                      {lookup?.checked && (
                        <div
                          className={`mt-2 px-2.5 py-1.5 rounded-lg text-[11px] font-bold flex items-center gap-1.5 ${
                            lookup.found
                              ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                              : 'bg-amber-50 text-amber-700 border border-amber-200'
                          }`}
                        >
                          {lookup.found ? (
                            <>
                              <UserCheck size={13} />
                              <span>
                                Found: {lookup.user?.first_name}
                                {lookup.user?.username ? ` (@${lookup.user.username})` : ''} • ID: {lookup.user?.telegram_id}
                              </span>
                            </>
                          ) : (
                            <>
                              <AlertCircle size={13} />
                              <span>No user found with this Telegram ID yet.</span>
                            </>
                          )}
                        </div>
                      )}
                    </div>

                    {/* Number of Wins Selector (1 - 5 Wins, 24h Expiry) */}
                    <div className="bg-slate-50 border border-slate-200/80 rounded-xl p-2.5 space-y-2">
                      <div className="flex items-center justify-between text-[10.5px]">
                        <span className="font-black uppercase tracking-wider text-slate-600">
                          Number of Wins (Auto-Expires)
                        </span>
                        <span className="font-bold text-slate-500 flex items-center gap-1">
                          <Clock size={11} />
                          24h Window
                        </span>
                      </div>

                      <div className="grid grid-cols-5 gap-1.5">
                        {[1, 2, 3, 4, 5].map((count) => {
                          const selected = entry.target_wins === count;
                          return (
                            <button
                              key={count}
                              type="button"
                              onClick={() => updateStakeField(stake, { target_wins: count })}
                              className={`py-2 rounded-lg text-xs font-black border transition-all ${
                                selected
                                  ? theme.pillActive
                                  : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-100'
                              }`}
                            >
                              {count} {count === 1 ? 'Win' : 'Wins'}
                            </button>
                          );
                        })}
                      </div>

                      <p className="text-[10px] text-slate-500 leading-snug">
                        {entry.target_wins === 1
                          ? 'User wins 1 time on this stake, then this rule expires automatically.'
                          : `User wins ${entry.target_wins} times randomly across different games & times over 24 hours, then expires.`}
                      </p>

                      {/* Progress Bar & 24h Expiry Tracker */}
                      {entry.telegram_id && (entry.created_at || entry.wins_used > 0) && (
                        <div className="pt-1.5 border-t border-slate-200/70 space-y-1.5">
                          <div className="flex items-center justify-between text-[10px] font-bold text-slate-600">
                            <span>
                              Progress: <b className="text-slate-900">{entry.wins_used}/{entry.target_wins}</b> won
                            </span>
                            <div className="flex items-center gap-2">
                              {entry.expires_at && (
                                <span className={isExpiredByTime ? 'text-rose-600' : 'text-emerald-700'}>
                                  {formatRemainingTime(entry.expires_at)}
                                </span>
                              )}
                              {(entry.wins_used > 0 || isExpiredByTime) && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    resetStakesRef.current.add(stake);
                                    updateStakeField(stake, {
                                      enabled: true,
                                      wins_used: 0,
                                      win_history: [],
                                      expires_at: new Date(Date.now() + TWENTY_FOUR_HOURS_MS).toISOString(),
                                    });
                                  }}
                                  className="text-[10px] font-black text-indigo-600 hover:text-indigo-800 flex items-center gap-0.5 bg-indigo-50 px-1.5 py-0.5 rounded"
                                >
                                  <RotateCcw size={10} />
                                  Restart
                                </button>
                              )}
                            </div>
                          </div>
                          <div className="w-full h-1.5 bg-slate-200 rounded-full overflow-hidden">
                            <div
                              className={`h-full ${theme.progressBar} transition-all duration-300`}
                              style={{ width: `${progressPct}%` }}
                            />
                          </div>
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* Save Button */}
        <button
          type="button"
          onClick={handleSave}
          disabled={saving || loading}
          className="w-full py-3.5 rounded-2xl bg-slate-950 hover:bg-slate-800 active:scale-[0.99] disabled:opacity-50 text-white font-black text-sm shadow-lg flex items-center justify-center gap-2 transition-all"
        >
          <Save size={16} />
          <span>{saving ? 'Saving...' : 'Save Stake Winner Settings'}</span>
        </button>
      </div>
    </div>
  );
}
