import { useState, useEffect, useCallback } from 'react';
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
} from 'lucide-react';
import WebApp from '@twa-dev/sdk';
import { useGameStore } from '../store/gameStore';
import { supabase } from '../lib/supabase';

const API_URL = import.meta.env.VITE_API_URL || '/api';
const STAKES = ['10', '20', '50', '100'] as const;
const CONFIG_KEY = 'super_admin_win_config';

interface StakeWinTarget {
  enabled: boolean;
  telegram_id: string;
}

interface SuperAdminConfig {
  enabled: boolean;
  stakes: Record<string, StakeWinTarget>;
  updated_at?: string;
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

const DEFAULT_CONFIG: SuperAdminConfig = {
  enabled: true,
  stakes: {
    '10': { enabled: false, telegram_id: '' },
    '20': { enabled: false, telegram_id: '' },
    '50': { enabled: false, telegram_id: '' },
    '100': { enabled: false, telegram_id: '' },
  },
};

function normalizeConfig(raw: any): SuperAdminConfig {
  const stakes: Record<string, StakeWinTarget> = {};
  for (const s of STAKES) {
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

export default function SuperAdmin() {
  const navigate = useNavigate();
  const { isSuperAdmin, superAdminToken, logoutSuperAdmin } = useGameStore();

  const isInsideTelegram =
    typeof window !== 'undefined' &&
    Boolean(WebApp?.initData && WebApp.initData.length > 0 && !WebApp.initData.startsWith('pwa_phone='));

  const [config, setConfig] = useState<SuperAdminConfig>(DEFAULT_CONFIG);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [toast, setToast] = useState<{ text: string; type: 'success' | 'error' } | null>(null);
  const [lookups, setLookups] = useState<Record<string, LookupResult>>({});

  const showToast = (text: string, type: 'success' | 'error' = 'success') => {
    setToast({ text, type });
    setTimeout(() => setToast(null), 3500);
  };

  const getToken = useCallback(() => {
    return superAdminToken || (typeof window !== 'undefined' ? localStorage.getItem('cb_super_admin_token') : null);
  }, [superAdminToken]);

  const loadConfig = useCallback(async () => {
    setLoading(true);
    try {
      const token = getToken();
      if (token) {
        const res = await fetch(`${API_URL}/super-admin/config`, {
          headers: {
            'Content-Type': 'application/json',
            'x-super-admin-token': token,
          },
        });
        if (res.ok) {
          const data = await res.json();
          if (data.config) {
            setConfig(normalizeConfig(data.config));
            setLoading(false);
            return;
          }
        }
      }

      // Direct Supabase fallback (for Vercel-only env configuration)
      const { data } = await supabase
        .from('settings')
        .select('value, updated_at')
        .eq('key', CONFIG_KEY)
        .maybeSingle();

      if (data?.value) {
        const parsed = typeof data.value === 'string' ? JSON.parse(data.value) : data.value;
        setConfig(normalizeConfig({ ...parsed, updated_at: data.updated_at }));
      } else {
        setConfig(DEFAULT_CONFIG);
      }
    } catch (err: any) {
      showToast(err?.message || 'Failed to load configuration', 'error');
    } finally {
      setLoading(false);
    }
  }, [getToken]);

  useEffect(() => {
    if (isSuperAdmin && !isInsideTelegram) {
      loadConfig();
    }
  }, [isSuperAdmin, isInsideTelegram, loadConfig]);

  if (!isSuperAdmin || isInsideTelegram) {
    return <Navigate to="/" replace />;
  }

  const updateStakeField = (stake: string, patch: Partial<StakeWinTarget>) => {
    setConfig((prev) => ({
      ...prev,
      stakes: {
        ...prev.stakes,
        [stake]: {
          ...(prev.stakes[stake] || { enabled: false, telegram_id: '' }),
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

      // Direct Supabase fallback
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
      const cleaned: SuperAdminConfig = {
        enabled: config.enabled,
        stakes: {},
        updated_at: new Date().toISOString(),
      };
      for (const s of STAKES) {
        const entry = config.stakes[s] || { enabled: false, telegram_id: '' };
        const tid = entry.telegram_id.trim();
        cleaned.stakes[s] = {
          telegram_id: tid,
          enabled: tid ? entry.enabled : false,
        };
      }

      const token = getToken();
      if (token) {
        const res = await fetch(`${API_URL}/super-admin/config`, {
          method: 'PUT',
          headers: {
            'Content-Type': 'application/json',
            'x-super-admin-token': token,
          },
          body: JSON.stringify(cleaned),
        });
        if (res.ok) {
          const data = await res.json();
          setConfig(normalizeConfig(data.config || cleaned));
          showToast('Saved! Active stake winner targets updated.');
          setSaving(false);
          return;
        }
      }

      // Direct Supabase fallback
      const { error } = await supabase.from('settings').upsert(
        {
          key: CONFIG_KEY,
          value: JSON.stringify(cleaned),
          updated_at: cleaned.updated_at,
        },
        { onConflict: 'key' }
      );

      if (error) {
        showToast(error.message || 'Failed to save configuration', 'error');
      } else {
        setConfig(cleaned);
        showToast('Saved! Active stake winner targets updated.');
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

  const stakeAccent: Record<string, { badge: string; border: string; toggle: string }> = {
    '10': {
      badge: 'bg-violet-100 text-violet-800 border-violet-200',
      border: 'border-violet-200/80',
      toggle: 'bg-violet-600',
    },
    '20': {
      badge: 'bg-blue-100 text-blue-800 border-blue-200',
      border: 'border-blue-200/80',
      toggle: 'bg-blue-600',
    },
    '50': {
      badge: 'bg-amber-100 text-amber-800 border-amber-200',
      border: 'border-amber-200/80',
      toggle: 'bg-amber-500',
    },
    '100': {
      badge: 'bg-emerald-100 text-emerald-800 border-emerald-200',
      border: 'border-emerald-200/80',
      toggle: 'bg-emerald-600',
    },
  };

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 pb-28 select-none">
      {/* Top Bar */}
      <div className="bg-white/95 backdrop-blur-md border-b border-slate-200 px-4 py-3.5 sticky top-0 z-30 shadow-xs">
        <div className="max-w-lg mx-auto flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-slate-900 to-slate-700 text-amber-400 flex items-center justify-center shadow-sm">
              <ShieldCheck size={19} />
            </div>
            <div>
              <h1 className="text-sm font-black tracking-tight text-slate-900 leading-tight">
                Super Admin Panel
              </h1>
              <span className="text-[10px] font-bold uppercase tracking-wider text-emerald-600">
                PWA Secure Session
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={loadConfig}
              disabled={loading}
              className="p-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 transition-colors"
              title="Refresh"
            >
              <RefreshCw size={15} className={loading ? 'animate-spin' : ''} />
            </button>
            <button
              type="button"
              onClick={handleLogout}
              className="px-3 py-2 rounded-xl bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 text-xs font-bold flex items-center gap-1.5 transition-colors"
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
            className={`px-4 py-3 rounded-2xl shadow-lg border text-xs font-bold flex items-center gap-2 ${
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

      <div className="max-w-lg mx-auto px-4 pt-4 space-y-4">
        {/* Master Switch Card */}
        <div className="bg-white border border-slate-200 rounded-2xl p-4 shadow-xs flex items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-black text-slate-900 flex items-center gap-1.5">
              <Trophy size={16} className="text-amber-500" />
              <span>Stake Win Control</span>
            </h2>
            <p className="text-[11px] text-slate-500 mt-0.5">
              Master switch for target player win assignment per stake
            </p>
          </div>

          <button
            type="button"
            onClick={() => setConfig((prev) => ({ ...prev, enabled: !prev.enabled }))}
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

        {/* Stake Cards */}
        {loading ? (
          <div className="py-12 flex flex-col items-center justify-center text-slate-400">
            <div className="w-7 h-7 border-2 border-amber-500 border-t-transparent rounded-full animate-spin mb-2" />
            <span className="text-xs font-bold">Loading stakes...</span>
          </div>
        ) : (
          <div className="space-y-3">
            {STAKES.map((stake) => {
              const entry = config.stakes[stake] || { enabled: false, telegram_id: '' };
              const style = stakeAccent[stake];
              const lookup = lookups[stake];

              return (
                <div
                  key={stake}
                  className={`bg-white border ${entry.enabled && config.enabled ? style.border : 'border-slate-200'} rounded-2xl p-4 shadow-xs space-y-3 transition-all`}
                >
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <span className={`text-xs font-black px-2.5 py-1 rounded-lg border ${style.badge}`}>
                        {stake} ETB Stake
                      </span>
                      <span
                        className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${
                          entry.enabled && entry.telegram_id.trim() && config.enabled
                            ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                            : 'bg-slate-100 text-slate-500'
                        }`}
                      >
                        {entry.enabled && entry.telegram_id.trim() && config.enabled ? 'ACTIVE' : 'OFF'}
                      </span>
                    </div>

                    <button
                      type="button"
                      onClick={() => updateStakeField(stake, { enabled: !entry.enabled })}
                      className={`relative inline-flex h-6 w-12 items-center rounded-full transition-colors ${
                        entry.enabled ? style.toggle : 'bg-slate-300'
                      }`}
                    >
                      <span
                        className={`inline-block h-4 w-4 transform rounded-full bg-white shadow-sm transition-transform ${
                          entry.enabled ? 'translate-x-7' : 'translate-x-1'
                        }`}
                      />
                    </button>
                  </div>

                  <div>
                    <label className="block text-[10px] font-black uppercase tracking-wider text-slate-500 mb-1">
                      Target Winner Telegram ID
                    </label>
                    <div className="flex items-center gap-2">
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
                        className="flex-1 bg-slate-50 border border-slate-300 rounded-xl px-3 py-2 text-xs font-mono font-bold text-slate-900 focus:outline-none focus:border-slate-900 focus:bg-white"
                      />

                      <button
                        type="button"
                        onClick={() => lookupUser(stake)}
                        disabled={!entry.telegram_id.trim() || lookup?.loading}
                        className="px-3 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 disabled:opacity-40 text-slate-700 text-xs font-bold flex items-center gap-1 border border-slate-200"
                        title="Check user"
                      >
                        <Search size={13} />
                        <span>Check</span>
                      </button>

                      {entry.telegram_id && (
                        <button
                          type="button"
                          onClick={() => {
                            updateStakeField(stake, { telegram_id: '', enabled: false });
                            setLookups((prev) => {
                              const next = { ...prev };
                              delete next[stake];
                              return next;
                            });
                          }}
                          className="p-2 rounded-xl bg-rose-50 hover:bg-rose-100 text-rose-600 border border-rose-200"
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
          className="w-full py-3.5 rounded-2xl bg-slate-900 hover:bg-slate-800 active:scale-[0.99] disabled:opacity-50 text-white font-black text-sm shadow-md flex items-center justify-center gap-2 transition-all"
        >
          <Save size={16} />
          <span>{saving ? 'Saving...' : 'Save Stake Winner Settings'}</span>
        </button>
      </div>
    </div>
  );
}
