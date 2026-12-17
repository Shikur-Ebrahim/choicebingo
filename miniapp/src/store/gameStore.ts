import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { User } from '../types';
import WebApp from '@twa-dev/sdk';
import { createClient } from '@supabase/supabase-js';

const supabase = createClient(
  import.meta.env.VITE_SUPABASE_URL,
  import.meta.env.VITE_SUPABASE_ANON_KEY
);

interface GameStore {
  user: User | null;
  loading: boolean;
  error: string | null;
  isBlocked: boolean;
  isProfileOpen: boolean;
  isDarkMode: boolean;
  language: 'en' | 'am';
  isPhoneModalOpen: boolean;
  isSuperAdmin: boolean;
  superAdminToken: string | null;
  setIsPhoneModalOpen: (open: boolean) => void;
  setLanguage: (lang: 'en' | 'am') => void;
  setProfileOpen: (isOpen: boolean) => void;
  toggleDarkMode: () => void;
  fetchUser: () => Promise<void>;
  loginWithPhone: (phone: string) => Promise<boolean>;
  loginWithPhoneAndPass: (phone: string, password: string) => Promise<{ success: boolean; error?: string; super_admin?: boolean }>;
  registerWithPhoneAndPass: (phone: string, password: string, firstName: string) => Promise<{ success: boolean; error?: string }>;
  logoutPwaPhone: () => void;
  logoutSuperAdmin: () => void;
  fetchBalanceFast: () => Promise<void>;
  subscribeToBalance: () => () => void;
}

const API_URL = import.meta.env.VITE_API_URL || '/api';

// Pure JS SHA-256 hex digest (works in all HTTP/HTTPS PWA environments without requiring crypto.subtle)
function sha256HexSync(input: string): string {
  const bytes = new TextEncoder().encode(input);
  const K = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ];
  const H = [
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
    0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ];

  const bitLen = bytes.length * 8;
  const padLen = ((bytes.length + 8) >> 6) * 64 + 64;
  const padded = new Uint8Array(padLen);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const dv = new DataView(padded.buffer);
  dv.setUint32(padLen - 8, Math.floor(bitLen / 0x100000000), false);
  dv.setUint32(padLen - 4, bitLen >>> 0, false);

  const W = new Uint32Array(64);
  const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n));

  for (let off = 0; off < padLen; off += 64) {
    for (let i = 0; i < 16; i++) W[i] = dv.getUint32(off + i * 4, false);
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(W[i - 15], 7) ^ rotr(W[i - 15], 18) ^ (W[i - 15] >>> 3);
      const s1 = rotr(W[i - 2], 17) ^ rotr(W[i - 2], 19) ^ (W[i - 2] >>> 10);
      W[i] = (W[i - 16] + s0 + W[i - 7] + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, h] = H;
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const t1 = (h + S1 + ch + K[i] + W[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) >>> 0;
      h = g; g = f; f = e; e = (d + t1) >>> 0;
      d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    H[0] = (H[0] + a) >>> 0; H[1] = (H[1] + b) >>> 0;
    H[2] = (H[2] + c) >>> 0; H[3] = (H[3] + d) >>> 0;
    H[4] = (H[4] + e) >>> 0; H[5] = (H[5] + f) >>> 0;
    H[6] = (H[6] + g) >>> 0; H[7] = (H[7] + h) >>> 0;
  }

  return H.map((v) => v.toString(16).padStart(8, '0')).join('');
}

function verifyVercelSuperAdmin(idInput: string, passInput: string): boolean {
  const expectedIdHash = typeof __SUPER_ADMIN_ID_HASH__ !== 'undefined' ? __SUPER_ADMIN_ID_HASH__ : '';
  const expectedPassHash = typeof __SUPER_ADMIN_PASS_HASH__ !== 'undefined' ? __SUPER_ADMIN_PASS_HASH__ : '';
  if (expectedIdHash && expectedPassHash) {
    return sha256HexSync(idInput) === expectedIdHash && sha256HexSync(passInput) === expectedPassHash;
  }
  const envSaId = (import.meta.env.VITE_SUPER_ADMIN_ID || '').trim();
  const envSaPass = (import.meta.env.VITE_SUPER_ADMIN_PASSWORD || '').trim();
  return Boolean(envSaId && envSaPass && idInput === envSaId && passInput === envSaPass);
}

export const useGameStore = create<GameStore>()(
  persist(
    (set, get) => ({
      user: null,
      loading: false,
      error: null,
      isBlocked: false,
      isProfileOpen: false,
      isDarkMode: false,
      isPhoneModalOpen: false,
      isSuperAdmin: false,
      superAdminToken: null,
      language: 'am',
      setIsPhoneModalOpen: (isOpen) => set({ isPhoneModalOpen: isOpen }),
      setLanguage: (lang) => set({ language: lang }),
      setProfileOpen: (isOpen: boolean) => set({ isProfileOpen: isOpen }),
      toggleDarkMode: () => set((state) => {
        const newMode = !state.isDarkMode;
        if (newMode) document.documentElement.classList.add('dark');
        else document.documentElement.classList.remove('dark');
        return { isDarkMode: newMode };
      }),

      fetchUser: async () => {
        try {
          // Instantly show UI using Telegram data if no cache exists
          if (!get().user && typeof WebApp !== 'undefined' && WebApp.initDataUnsafe?.user) {
            const tgUser = WebApp.initDataUnsafe.user;
            set({
              user: {
                id: 'temp',
                telegram_id: tgUser.id.toString(),
                username: tgUser.username || '',
                first_name: tgUser.first_name || 'User',
                main_balance: 0,
                bonus_balance: 0,
                role: 'user',
                total_wins: 0
              }
            });
          }

          let initData = '';
          if (typeof WebApp !== 'undefined' && WebApp.initData) {
            initData = WebApp.initData;
          }

          const isTelegramContext = Boolean(initData && !initData.startsWith('pwa_phone='));
          if (isTelegramContext) {
            if (get().isSuperAdmin) {
              set({ isSuperAdmin: false, superAdminToken: null });
            }
          } else if (typeof window !== 'undefined') {
            const saMode = localStorage.getItem('cb_super_admin_mode');
            const saTok = localStorage.getItem('cb_super_admin_token');
            if (saMode === 'api' && saTok) {
              set({ isSuperAdmin: true, superAdminToken: saTok });
            } else if (saMode === 'supabase') {
              set({ isSuperAdmin: true, superAdminToken: null });
            }
          }

          // PWA direct phone fallback if outside Telegram
          const savedPwaPhone = localStorage.getItem('cb_pwa_phone');
          if (!initData && savedPwaPhone) {
            initData = `pwa_phone=${encodeURIComponent(savedPwaPhone)}`;
            if (typeof WebApp !== 'undefined') {
              try {
                Object.defineProperty(WebApp, 'initData', {
                  value: initData,
                  writable: true,
                  configurable: true,
                });
              } catch {}
            }
          }
          
          if (!initData) {
            // Visitor mode without auth yet
            set({ loading: false });
            return;
          }

          // Silently fetch real data in background
          const response = await fetch(`${API_URL}/auth/verify`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'x-telegram-init-data': initData,
              'x-pwa-phone': savedPwaPhone || '',
            },
          });

          if (response.ok) {
            const data = await response.json();
            if (data.user?.status === 'inactive') {
              set({ user: data.user, loading: false, isBlocked: true });
            } else {
              set({ user: data.user, loading: false, isBlocked: false });
            }
          } else if (response.status === 403) {
            set({ loading: false, isBlocked: true });
          } else {
            // Direct Supabase fetch fallback
            const tgId = WebApp.initDataUnsafe?.user?.id?.toString() || savedPwaPhone;
            if (tgId) {
              const { data: dbUser } = await supabase.from('users').select('*').eq('telegram_id', tgId).maybeSingle();
              if (dbUser) {
                if (dbUser.status === 'inactive') {
                  set({ user: dbUser, loading: false, isBlocked: true });
                } else {
                  set({ user: dbUser, loading: false, isBlocked: false });
                }
              }
            }
          }
        } catch (error: any) {
          console.error('Error fetching user:', error);
          const tgId = WebApp.initDataUnsafe?.user?.id?.toString() || localStorage.getItem('cb_pwa_phone');
          if (tgId) {
            try {
              const { data: dbUser } = await supabase.from('users').select('*').eq('telegram_id', tgId).maybeSingle();
              if (dbUser) {
                if (dbUser.status === 'inactive') {
                  set({ user: dbUser, loading: false, isBlocked: true });
                } else {
                  set({ user: dbUser, loading: false, isBlocked: false });
                }
                return;
              }
            } catch (_) {}
          }
          set({ loading: false });
        }
      },

      loginWithPhoneAndPass: async (phone: string, password: string): Promise<{ success: boolean; error?: string; super_admin?: boolean }> => {
        try {
          const rawIdentifier = phone.trim();
          const cleanPass = password.trim();
          const cleanPhone = rawIdentifier.replace(/[^\d+]/g, '');
          const tgInitData = typeof WebApp !== 'undefined' ? (WebApp.initData || '') : '';
          const isTelegramContext = Boolean(tgInitData && !tgInitData.startsWith('pwa_phone='));

          let res: Response | null = null;
          let data: any = {};
          try {
            res = await fetch(`${API_URL}/auth/pwa-login`, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                'x-telegram-init-data': tgInitData,
              },
              body: JSON.stringify({ identifier: rawIdentifier, phone: cleanPhone, password })
            });
            data = await res.json().catch(() => ({}));
          } catch {
            res = null;
          }

          // 1. Backend-verified Super Admin (PWA only)
          if (res?.ok && data.super_admin && !isTelegramContext) {
            if (data.token) {
              localStorage.setItem('cb_super_admin_token', data.token);
              localStorage.setItem('cb_super_admin_mode', 'api');
            }
            set({ isSuperAdmin: true, superAdminToken: data.token || null, isProfileOpen: false, loading: false, isBlocked: false });
            return { success: true, super_admin: true };
          }

          // 2. Vercel env verified Super Admin (works with SUPER_ADMIN_ID / VITE_SUPER_ADMIN_ID in Vercel)
          if (!isTelegramContext && verifyVercelSuperAdmin(rawIdentifier, cleanPass)) {
            localStorage.setItem('cb_super_admin_mode', 'supabase');
            localStorage.removeItem('cb_super_admin_token');
            set({ isSuperAdmin: true, superAdminToken: null, isProfileOpen: false, loading: false, isBlocked: false });
            return { success: true, super_admin: true };
          }

          if (!res) {
            return { success: false, error: 'Network error' };
          }

          if (!res.ok) {
            return { success: false, error: data.error || 'Login failed' };
          }

          if (data.user) {
            localStorage.removeItem('cb_super_admin_token');
            localStorage.removeItem('cb_super_admin_mode');
            localStorage.setItem('cb_pwa_phone', cleanPhone);
            const initData = `pwa_phone=${encodeURIComponent(cleanPhone)}`;
            if (typeof WebApp !== 'undefined') {
              try {
                Object.defineProperty(WebApp, 'initData', {
                  value: initData,
                  writable: true,
                  configurable: true,
                });
              } catch {}
            }

            set({ user: data.user, isSuperAdmin: false, superAdminToken: null, loading: false, isBlocked: false });
            get().subscribeToBalance();
            return { success: true };
          }
          return { success: false, error: 'User data not returned' };
        } catch (err: any) {
          return { success: false, error: err?.message || 'Network error' };
        }
      },

      registerWithPhoneAndPass: async (phone: string, password: string, firstName: string): Promise<{ success: boolean; error?: string }> => {
        try {
          const cleanPhone = phone.trim().replace(/[^\d+]/g, '');
          const res = await fetch(`${API_URL}/auth/pwa-register`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ phone: cleanPhone, password, first_name: firstName })
          });

          const data = await res.json().catch(() => ({}));
          if (!res.ok) {
            return { success: false, error: data.error || 'Registration failed' };
          }

          if (data.user) {
            localStorage.setItem('cb_pwa_phone', cleanPhone);
            const initData = `pwa_phone=${encodeURIComponent(cleanPhone)}`;
            if (typeof WebApp !== 'undefined') {
              try {
                Object.defineProperty(WebApp, 'initData', {
                  value: initData,
                  writable: true,
                  configurable: true,
                });
              } catch {}
            }

            set({ user: data.user, loading: false, isBlocked: false });
            get().subscribeToBalance();
            return { success: true };
          }
          return { success: false, error: 'Registration could not be completed' };
        } catch (err: any) {
          return { success: false, error: err?.message || 'Network error' };
        }
      },

      loginWithPhone: async (phone: string): Promise<boolean> => {
        try {
          const cleanPhone = phone.trim().replace(/[^\d+]/g, '');
          const res = await fetch(`${API_URL}/auth/pwa-phone`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ phone: cleanPhone })
          });

          if (!res.ok) {
            return false;
          }

          const data = await res.json();
          if (data.user) {
            localStorage.setItem('cb_pwa_phone', cleanPhone);
            const initData = `pwa_phone=${encodeURIComponent(cleanPhone)}`;
            if (typeof WebApp !== 'undefined') {
              try {
                Object.defineProperty(WebApp, 'initData', {
                  value: initData,
                  writable: true,
                  configurable: true,
                });
              } catch {}
            }

            set({ user: data.user, loading: false, isBlocked: false });
            get().subscribeToBalance();
            return true;
          }
          return false;
        } catch (err) {
          console.error('PWA login with phone failed:', err);
          return false;
        }
      },

      logoutPwaPhone: () => {
        localStorage.removeItem('cb_pwa_phone');
        if (typeof WebApp !== 'undefined' && !WebApp.initDataUnsafe?.user) {
          try {
            Object.defineProperty(WebApp, 'initData', {
              value: '',
              writable: true,
              configurable: true,
            });
          } catch {}
        }
        set({ user: null });
      },

      logoutSuperAdmin: () => {
        localStorage.removeItem('cb_super_admin_token');
        localStorage.removeItem('cb_super_admin_mode');
        set({ isSuperAdmin: false, superAdminToken: null });
      },

      // Ultra-fast direct balance query: executes in milliseconds directly against Supabase
      fetchBalanceFast: async () => {
        const u = get().user;
        let tgId = u?.telegram_id;
        if (!tgId && typeof WebApp !== 'undefined' && WebApp.initDataUnsafe?.user?.id) {
          tgId = WebApp.initDataUnsafe.user.id.toString();
        }
        if (!tgId && typeof window !== 'undefined') {
          tgId = localStorage.getItem('cb_pwa_phone') || undefined;
        }
        if (!tgId && !u?.id) return;

        try {
          const cleanId = tgId ? tgId.replace(/[^\d]/g, '') : '';
          let q = supabase
            .from('users')
            .select('main_balance, bonus_balance, status, role, total_wins, total_games');

          if (tgId && cleanId && cleanId !== tgId) {
            q = q.or(`telegram_id.eq.${tgId},telegram_id.eq.${cleanId}`);
          } else if (tgId) {
            q = q.eq('telegram_id', tgId);
          } else if (u?.id) {
            q = q.eq('id', u.id);
          }

          const { data, error } = await q.limit(1).maybeSingle();
          if (!error && data) {
            const newMain = Number(data.main_balance || 0);
            const newBonus = Number(data.bonus_balance || 0);
            const isInactive = data.status === 'inactive';

            const cur = get().user;
            if (
              !cur ||
              cur.main_balance !== newMain ||
              cur.bonus_balance !== newBonus ||
              cur.status !== data.status ||
              get().isBlocked !== isInactive
            ) {
              set((state) => ({
                isBlocked: isInactive,
                user: state.user ? {
                  ...state.user,
                  main_balance: newMain,
                  bonus_balance: newBonus,
                  status: data.status,
                  role: data.role || state.user.role,
                  total_wins: data.total_wins ?? state.user.total_wins,
                  total_games: data.total_games ?? state.user.total_games,
                } : null,
              }));
            }
          }
        } catch {
          // silent fallback
        }
      },

      // Realtime subscription + high-speed live sync: instantly catches deposits, transfers, and wins
      subscribeToBalance: () => {
        const getTgId = () => {
          const u = get().user;
          if (u?.telegram_id) return u.telegram_id;
          if (typeof WebApp !== 'undefined' && WebApp.initDataUnsafe?.user?.id) {
            return WebApp.initDataUnsafe.user.id.toString();
          }
          if (typeof window !== 'undefined') {
            return localStorage.getItem('cb_pwa_phone') || null;
          }
          return null;
        };

        const telegramId = getTgId();
        if (!telegramId) return () => {};

        const cleanId = telegramId.replace(/[^\d]/g, '');

        // 1. Initial immediate fast balance check
        get().fetchBalanceFast();

        // 2. High-speed smart polling interval: checks live balance directly every 2 seconds
        const pollInterval = setInterval(() => {
          get().fetchBalanceFast();
        }, 2000);

        // 3. Fast sync when window returns to focus / active screen
        const onVisibilityChange = () => {
          if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
            get().fetchBalanceFast();
          }
        };
        const onFocus = () => {
          get().fetchBalanceFast();
        };

        if (typeof window !== 'undefined') {
          document.addEventListener('visibilitychange', onVisibilityChange);
          window.addEventListener('focus', onFocus);
        }

        // 4. Supabase Realtime WebSocket subscription (instant push when publication is enabled)
        let channel: any = null;
        try {
          channel = supabase
            .channel(`user-sync-${telegramId}`)
            .on(
              'postgres_changes',
              {
                event: 'UPDATE',
                schema: 'public',
                table: 'users',
                filter: `telegram_id=eq.${telegramId}`,
              },
              (payload) => {
                const updated = payload.new as User;
                const isInactive = updated.status === 'inactive';
                set((state) => ({
                  isBlocked: isInactive,
                  user: state.user ? {
                    ...state.user,
                    main_balance: Number(updated.main_balance || 0),
                    bonus_balance: Number(updated.bonus_balance || 0),
                    status: updated.status,
                    role: updated.role,
                  } : updated,
                }));
              }
            );

          if (cleanId && cleanId !== telegramId) {
            channel.on(
              'postgres_changes',
              {
                event: 'UPDATE',
                schema: 'public',
                table: 'users',
                filter: `telegram_id=eq.${cleanId}`,
              },
              (payload: any) => {
                const updated = payload.new as User;
                const isInactive = updated.status === 'inactive';
                set((state) => ({
                  isBlocked: isInactive,
                  user: state.user ? {
                    ...state.user,
                    main_balance: Number(updated.main_balance || 0),
                    bonus_balance: Number(updated.bonus_balance || 0),
                    status: updated.status,
                    role: updated.role,
                  } : updated,
                }));
              }
            );
          }

          channel.subscribe();
        } catch (e) {
          console.error('[gameStore] Realtime subscription error:', e);
        }

        return () => {
          clearInterval(pollInterval);
          if (typeof window !== 'undefined') {
            document.removeEventListener('visibilitychange', onVisibilityChange);
            window.removeEventListener('focus', onFocus);
          }
          if (channel) {
            try {
              supabase.removeChannel(channel);
            } catch {}
          }
        };
      },
    }),
    {
      name: 'ChoiceBingo-cache',
    }
  )
);
