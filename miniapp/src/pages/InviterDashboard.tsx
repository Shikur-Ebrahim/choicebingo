import { useState, useEffect, useCallback } from 'react';
import {
  Landmark,
  History,
  ArrowUpFromLine,
  RefreshCw,
  Headphones,
  Globe,
  Users,
  TrendingUp,
  Coins,
  Clock,
  ShieldCheck,
  Copy,
  Check,
  Share2,
  ChevronDown,
  ChevronUp,
  X,
  Lock,
  CheckCircle2,
  AlertCircle,
  Sparkles,
  KeyRound,
  Link2,
  Gamepad2,
  XCircle,
} from 'lucide-react';
import WebApp from '@twa-dev/sdk';
import { useGameStore } from '../store/gameStore';

const API_URL = import.meta.env.VITE_API_URL || '/api';

const BANK_LABELS: Record<string, string> = {
  cbe: 'Commercial Bank of Ethiopia (CBE)',
  boa: 'Bank of Abyssinia (BOA)',
  telebirr: 'Telebirr',
  mpesa: 'M-Pesa',
  cbebirr: 'CBE Birr',
  ebirr: 'E-Birr',
  awash: 'Awash Bank',
  dashen: 'Dashen Bank',
  amhara: 'Amhara Bank',
  coop: 'Cooperative Bank of Oromia',
  amole: 'Amole Wallet',
  hello_cash: 'HelloCash',
  nib: 'Nib Bank',
  wegagen: 'Wegagen Bank',
  zemen: 'Zemen Bank',
  oromia: 'Oromia Bank',
  hibret: 'Hibret Bank',
};

interface WithdrawalMethod {
  id: string;
  type: string;
  logo_url?: string;
  min_withdrawal: number;
}

interface InviterBank {
  method_id: string;
  method_type: string;
  min_withdrawal?: number;
  account_name: string;
  account_number: string;
  updated_at?: string;
}

interface DepositCommission {
  deposit_id: string;
  amount: number;
  commission_amount: number;
  required_play_amount: number;
  played_amount: number;
  play_percent: number;
  status: 'pending_play' | 'frozen_withdrawal' | 'credited' | 'void_withdrawn' | 'legacy_credited' | 'legacy_uncredited';
  created_at: string;
  qualified_at?: string | null;
  voided_at?: string | null;
}

interface InvitedFriend {
  telegram_id: string;
  first_name: string;
  username?: string;
  joined_at: string;
  total_games: number;
  total_stake: number;
  has_deposited: boolean;
  deposit_count: number;
  total_deposited: number;
  reward_earned: number;
  pending_reward: number;
  voided_reward: number;
  deposits: DepositCommission[];
}

interface InviterSummary {
  is_inviter: boolean;
  inviter_wallet: 'bonus_balance' | 'main_balance';
  total_invited: number;
  deposited_count: number;
  total_deposited: number;
  total_earned: number;
  total_pending: number;
  total_voided: number;
  invited: InvitedFriend[];
}

interface WithdrawalRecord {
  id: string;
  amount: number;
  account_name: string;
  account_number: string;
  status: 'pending' | 'approved' | 'rejected';
  created_at: string;
  withdrawal_methods?: { type: string; logo_url?: string } | null;
}

type MainTab = 'commissions' | 'invited' | 'link';
type CommissionFilter = 'all' | 'unlocked' | 'pending' | 'voided';

export default function InviterDashboard() {
  const { user, language, setLanguage, fetchUser } = useGameStore();
  const isAm = language === 'am';

  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [dashUser, setDashUser] = useState<{
    telegram_id: string;
    first_name: string;
    username: string;
    main_balance: number;
  } | null>(null);
  const [summary, setSummary] = useState<InviterSummary>({
    is_inviter: true,
    inviter_wallet: 'main_balance',
    total_invited: 0,
    deposited_count: 0,
    total_deposited: 0,
    total_earned: 0,
    total_pending: 0,
    total_voided: 0,
    invited: [],
  });
  const [bank, setBank] = useState<InviterBank | null>(null);
  const [hasPin, setHasPin] = useState(false);
  const [methods, setMethods] = useState<WithdrawalMethod[]>([]);
  const [withdrawals, setWithdrawals] = useState<WithdrawalRecord[]>([]);
  const [supportUsername, setSupportUsername] = useState('Choicebingosupport');

  const [activeTab, setActiveTab] = useState<MainTab>('commissions');
  const [commFilter, setCommFilter] = useState<CommissionFilter>('all');
  const [expandedInvitedIds, setExpandedInvitedIds] = useState<Set<string>>(new Set());
  const [copiedLink, setCopiedLink] = useState(false);

  // Toast
  const [toast, setToast] = useState<{ text: string; type: 'success' | 'error' } | null>(null);
  const showToast = (text: string, type: 'success' | 'error' = 'success') => {
    setToast({ text, type });
    setTimeout(() => setToast(null), 3500);
  };

  // Bank + PIN Setup Modal
  const [showBankModal, setShowBankModal] = useState(false);
  const [bankMethodId, setBankMethodId] = useState('');
  const [bankAccName, setBankAccName] = useState('');
  const [bankAccNum, setBankAccNum] = useState('');
  const [bankPin, setBankPin] = useState('');
  const [bankCurrentPin, setBankCurrentPin] = useState('');
  const [bankSaving, setBankSaving] = useState(false);
  const [bankError, setBankError] = useState('');

  // Direct PIN-Verified Withdraw Modal
  const [showWithdrawModal, setShowWithdrawModal] = useState(false);
  const [withdrawStep, setWithdrawStep] = useState<'amount' | 'pin' | 'done'>('amount');
  const [withdrawAmount, setWithdrawAmount] = useState('');
  const [withdrawPin, setWithdrawPin] = useState('');
  const [withdrawLoading, setWithdrawLoading] = useState(false);
  const [withdrawError, setWithdrawError] = useState('');

  // History Modal
  const [showHistoryModal, setShowHistoryModal] = useState(false);

  const getHeaders = () => ({
    'Content-Type': 'application/json',
    'x-telegram-init-data': typeof WebApp !== 'undefined' ? WebApp.initData : '',
  });

  const loadDashboard = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    else setRefreshing(true);

    try {
      const res = await fetch(`${API_URL}/player/inviter/dashboard`, { headers: getHeaders() });
      if (res.ok) {
        const data = await res.json();
        if (data.user) setDashUser(data.user);
        if (data.summary) setSummary(data.summary);
        setBank(data.bank || null);
        setHasPin(Boolean(data.has_pin));
        setMethods(data.methods || []);
        setWithdrawals(data.withdrawals || []);
        if (data.support_username) setSupportUsername(data.support_username);
      }
    } catch (err) {
      console.error('Failed to load inviter dashboard:', err);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    loadDashboard(false);
    const interval = setInterval(() => {
      if (document.visibilityState !== 'hidden') {
        loadDashboard(true);
      }
    }, 8000);
    return () => clearInterval(interval);
  }, [loadDashboard]);

  const fmt = (n: number) => Number(n || 0).toLocaleString('en-US', { maximumFractionDigits: 2 });
  const fmtDate = (iso: string) =>
    new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });

  const mainBalance = Number(dashUser?.main_balance ?? user?.main_balance ?? 0);
  const displayName = dashUser?.first_name || user?.first_name || 'Inviter';
  const telegramId = dashUser?.telegram_id || user?.telegram_id || '';
  const botUsername = import.meta.env.VITE_BOT_USERNAME || 'ChoiceBingo_bot';
  const inviteLink = `https://t.me/${botUsername}?start=ref_${telegramId || 'player'}`;

  // Flatten all commissions across invited users
  const allCommissions = summary.invited
    .flatMap((inv) =>
      (inv.deposits || []).map((dep, idx) => ({
        ...dep,
        player_name: inv.first_name,
        player_id: inv.telegram_id,
        deposit_number: (inv.deposits || []).length - idx,
      }))
    )
    .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());

  const unlockedCommissions = allCommissions.filter(
    (c) => c.status === 'credited' || c.status === 'legacy_credited'
  );
  const pendingCommissions = allCommissions.filter(
    (c) => c.status === 'pending_play' || c.status === 'frozen_withdrawal'
  );
  const voidedCommissions = allCommissions.filter((c) => c.status === 'void_withdrawn');

  const filteredCommissions =
    commFilter === 'unlocked'
      ? unlockedCommissions
      : commFilter === 'pending'
      ? pendingCommissions
      : commFilter === 'voided'
      ? voidedCommissions
      : allCommissions;

  const openBankModal = () => {
    setBankMethodId(bank?.method_id || methods[0]?.id || '');
    setBankAccName(bank?.account_name || '');
    setBankAccNum(bank?.account_number || '');
    setBankPin('');
    setBankCurrentPin('');
    setBankError('');
    setShowBankModal(true);
  };

  const handleSaveBankSetup = async (e: React.FormEvent) => {
    e.preventDefault();
    setBankError('');
    if (!bankMethodId || !bankAccName.trim() || !bankAccNum.trim()) {
      setBankError(isAm ? 'እባክዎ ሁሉንም የባንክ መረጃዎች ይሙሉ::' : 'Please fill all bank details.');
      return;
    }
    if (!hasPin && (!bankPin.trim() || bankPin.trim().length < 4)) {
      setBankError(isAm ? 'ቢያንስ 4 አሃዝ የወጪ PIN ያዘጋጁ::' : 'Please set a 4–8 digit Withdrawal PIN.');
      return;
    }
    if (hasPin && !bankCurrentPin.trim()) {
      setBankError(isAm ? 'ለመቀየር የአሁኑን PIN ያስገቡ::' : 'Enter your current PIN to update bank settings.');
      return;
    }

    setBankSaving(true);
    try {
      const res = await fetch(`${API_URL}/player/inviter/bank-setup`, {
        method: 'POST',
        headers: getHeaders(),
        body: JSON.stringify({
          method_id: bankMethodId,
          account_name: bankAccName.trim(),
          account_number: bankAccNum.replace(/\D/g, '').trim(),
          pin: bankPin.trim(),
          current_pin: bankCurrentPin.trim(),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setBankError(data.error || 'Failed to save bank setup');
        return;
      }
      setBank(data.bank);
      setHasPin(true);
      setShowBankModal(false);
      showToast(isAm ? 'የባንክ መረጃ እና PIN በተሳካ ሁኔታ ተቀምጧል!' : 'Bank account & Withdrawal PIN saved!');
    } catch (err: any) {
      setBankError(err?.message || 'Network error');
    } finally {
      setBankSaving(false);
    }
  };

  const openWithdrawModal = () => {
    setWithdrawError('');
    setWithdrawAmount('');
    setWithdrawPin('');
    setWithdrawStep('amount');
    setShowWithdrawModal(true);
  };

  const handleContinueToPin = (e: React.FormEvent) => {
    e.preventDefault();
    setWithdrawError('');

    if (!bank || !hasPin) {
      setShowWithdrawModal(false);
      openBankModal();
      showToast(isAm ? 'በመጀመሪያ የባንክ መረጃ እና PIN ያዘጋጁ' : 'Set up your Bank & Withdrawal PIN first', 'error');
      return;
    }

    const amt = Number(withdrawAmount || 0);
    const minW = Number(bank.min_withdrawal || methods.find((m) => m.id === bank.method_id)?.min_withdrawal || 50);
    if (!amt || isNaN(amt) || amt <= 0) {
      setWithdrawError(isAm ? 'ትክክለኛ መጠን ያስገቡ' : 'Enter a valid amount');
      return;
    }
    if (amt < minW) {
      setWithdrawError(isAm ? `ዝቅተኛው የወጪ መጠን ${minW} ETB ነው` : `Minimum withdrawal is ${minW} ETB`);
      return;
    }
    if (amt > mainBalance) {
      setWithdrawError(isAm ? 'በዋና ሂሳብዎ ውስጥ በቂ ገንዘብ የለም' : 'Insufficient withdrawable balance');
      return;
    }

    setWithdrawPin('');
    setWithdrawStep('pin');
  };

  const handleConfirmWithdrawWithPin = async (e: React.FormEvent) => {
    e.preventDefault();
    setWithdrawError('');
    if (!withdrawPin.trim()) {
      setWithdrawError(isAm ? 'እባክዎ የወጪ PIN ያስገቡ' : 'Please enter your Withdrawal PIN');
      return;
    }

    setWithdrawLoading(true);
    try {
      const res = await fetch(`${API_URL}/player/inviter/withdraw`, {
        method: 'POST',
        headers: getHeaders(),
        body: JSON.stringify({
          amount: Number(withdrawAmount),
          pin: withdrawPin.trim(),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setWithdrawError(data.error || 'Withdrawal failed');
        return;
      }

      setWithdrawStep('done');
      setDashUser((prev) => (prev ? { ...prev, main_balance: Number(data.main_balance ?? prev.main_balance) } : prev));
      fetchUser();
      loadDashboard(true);
    } catch (err: any) {
      setWithdrawError(err?.message || 'Network error');
    } finally {
      setWithdrawLoading(false);
    }
  };

  const handleSupport = () => {
    const url = `https://t.me/${supportUsername.replace('@', '')}`;
    if (typeof WebApp !== 'undefined' && WebApp.openTelegramLink) WebApp.openTelegramLink(url);
    else window.open(url, '_blank');
  };

  const handleCopyLink = () => {
    navigator.clipboard.writeText(inviteLink).then(() => {
      setCopiedLink(true);
      if (typeof WebApp !== 'undefined') WebApp.HapticFeedback?.impactOccurred('light');
      setTimeout(() => setCopiedLink(false), 2000);
    });
  };

  const handleShareLink = () => {
    const shareText = `🎮 Join Choice Bingo using my invite link and start playing!`;
    if (typeof WebApp !== 'undefined' && WebApp.openTelegramLink) {
      WebApp.openTelegramLink(`https://t.me/share/url?url=${encodeURIComponent(inviteLink)}&text=${encodeURIComponent(shareText)}`);
    } else if (navigator.share) {
      navigator.share({ title: 'Choice Bingo', text: shareText, url: inviteLink }).catch(() => {});
    } else {
      handleCopyLink();
    }
  };

  const toggleExpandInvited = (tid: string) => {
    setExpandedInvitedIds((prev) => {
      const next = new Set(prev);
      if (next.has(tid)) next.delete(tid);
      else next.add(tid);
      return next;
    });
  };

  const savedBankLabel = bank ? BANK_LABELS[bank.method_type] || bank.method_type.toUpperCase() : '';

  return (
    <div className="min-h-screen bg-slate-100/80 text-slate-900 pb-10 select-none">
      {/* Toast Notification */}
      {toast && (
        <div className="fixed top-4 left-1/2 -translate-x-1/2 z-50 w-[92%] max-w-md">
          <div
            className={`px-4 py-3 rounded-2xl shadow-xl text-xs font-black flex items-center gap-2 border ${
              toast.type === 'success'
                ? 'bg-orange-600 text-white border-orange-400'
                : 'bg-rose-600 text-white border-rose-400'
            }`}
          >
            {toast.type === 'success' ? <CheckCircle2 size={16} /> : <AlertCircle size={16} />}
            <span>{toast.text}</span>
          </div>
        </div>
      )}

      {/* ── DARK ORANGE / AMBER HERO HEADER ── */}
      <div
        className="rounded-b-[28px] px-4 pt-4 pb-5 text-white shadow-xl relative overflow-hidden"
        style={{
          background: 'linear-gradient(155deg, #271003 0%, #5c2206 45%, #b4460b 100%)',
        }}
      >
        <div className="absolute -top-12 -right-10 w-44 h-44 bg-amber-400/20 rounded-full blur-2xl pointer-events-none" />
        <div className="absolute -bottom-12 -left-10 w-36 h-36 bg-orange-500/20 rounded-full blur-2xl pointer-events-none" />

        <div className="max-w-md mx-auto space-y-3.5 relative z-10">
          {/* Row 1: Avatar, Name, INVITER Badge, Controls */}
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="relative shrink-0">
                <div className="w-11 h-11 rounded-2xl bg-gradient-to-br from-amber-400 to-orange-500 text-slate-950 flex items-center justify-center font-black text-lg shadow-md border border-amber-200/60">
                  {displayName.charAt(0).toUpperCase()}
                </div>
                <div className="absolute -bottom-1 -right-1 w-4.5 h-4.5 rounded-full bg-slate-900 border border-amber-400/60 flex items-center justify-center text-amber-400 p-0.5">
                  <KeyRound size={9} />
                </div>
              </div>
              <div className="min-w-0">
                <div className="flex items-center gap-1.5">
                  <span className="font-black text-sm text-white truncate">{displayName}</span>
                  <span className="text-[9px] font-black uppercase tracking-wider px-2 py-0.5 rounded-full bg-amber-400/20 text-amber-300 border border-amber-400/40 shrink-0">
                    INVITER
                  </span>
                </div>
                <p className="text-[11px] font-bold text-amber-300/95 flex items-center gap-1 mt-0.5">
                  <Sparkles size={11} />
                  <span>{isAm ? 'በእያንዳንዱ ተቀማጭ 10%' : '10% Per Deposit'}</span>
                </p>
              </div>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() => setLanguage(language === 'en' ? 'am' : 'en')}
                className="px-2.5 py-1.5 rounded-full bg-white/10 hover:bg-white/20 border border-white/15 text-[10.5px] font-black text-white flex items-center gap-1 active:scale-95 transition-all"
              >
                <Globe size={12} className="text-amber-300" />
                <span>{language === 'en' ? 'EN' : 'አማ'}</span>
              </button>
              <button
                type="button"
                onClick={() => loadDashboard(true)}
                className="w-8 h-8 rounded-full bg-white/10 hover:bg-white/20 border border-white/15 flex items-center justify-center text-white active:scale-95 transition-all"
                title="Refresh"
              >
                <RefreshCw size={14} className={refreshing ? 'animate-spin text-amber-300' : ''} />
              </button>
              <button
                type="button"
                onClick={handleSupport}
                className="w-8 h-8 rounded-full bg-white/10 hover:bg-white/20 border border-white/15 flex items-center justify-center text-white active:scale-95 transition-all"
                title="Support"
              >
                <Headphones size={14} />
              </button>
            </div>
          </div>

          {/* Row 2: Bank, History, Withdraw Action Card Container */}
          <div className="bg-black/25 backdrop-blur-md rounded-2xl p-3 border border-white/10 space-y-2.5">
            <div className="grid grid-cols-3 gap-2">
              <button
                type="button"
                onClick={openBankModal}
                className="py-2 px-2 rounded-xl bg-white/10 hover:bg-white/15 border border-white/15 text-xs font-bold text-white flex items-center justify-center gap-1.5 active:scale-95 transition-all relative"
              >
                <Landmark size={13} className="text-amber-300 shrink-0" />
                <span>{isAm ? 'ባንክ' : 'Bank'}</span>
                {(!bank || !hasPin) && (
                  <span className="w-2 h-2 rounded-full bg-amber-400 animate-ping absolute top-1.5 right-1.5" />
                )}
              </button>

              <button
                type="button"
                onClick={() => setShowHistoryModal(true)}
                className="py-2 px-2 rounded-xl bg-white/10 hover:bg-white/15 border border-white/15 text-xs font-bold text-white flex items-center justify-center gap-1.5 active:scale-95 transition-all"
              >
                <History size={13} className="text-amber-300 shrink-0" />
                <span>{isAm ? 'ታሪክ' : 'History'}</span>
              </button>

              <button
                type="button"
                onClick={openWithdrawModal}
                className="py-2 px-2 rounded-xl bg-gradient-to-r from-amber-400 via-orange-400 to-orange-500 text-slate-950 font-black text-xs flex items-center justify-center gap-1.5 shadow-md shadow-orange-950/40 active:scale-95 transition-all"
              >
                <ArrowUpFromLine size={13} strokeWidth={2.5} className="shrink-0" />
                <span>{isAm ? 'ወጪ' : 'Withdraw'}</span>
              </button>
            </div>

            {/* Withdrawable Main Balance Card */}
            <div className="bg-black/20 rounded-xl p-3 border border-white/10 flex items-center justify-between">
              <div>
                <p className="text-[9.5px] font-bold uppercase tracking-wider text-orange-100/75 flex items-center gap-1">
                  <span>💳</span>
                  <span>{isAm ? 'ለወጪ ዝግጁ ዋና ሂሳብ' : 'Withdrawable Main Balance'}</span>
                </p>
                <p className="text-2xl font-black text-white mt-0.5 tracking-tight">
                  {fmt(mainBalance)} <span className="text-xs font-bold text-amber-300">ETB</span>
                </p>
              </div>
              <div className="w-10 h-10 rounded-full bg-orange-500/25 border border-amber-400/35 flex items-center justify-center text-amber-300">
                <Coins size={19} />
              </div>
            </div>

            {/* 2 Mini Sub-Metric Pills */}
            <div className="grid grid-cols-2 gap-2">
              <div className="bg-black/20 rounded-xl px-3 py-2 border border-white/10">
                <p className="text-[9px] font-bold uppercase tracking-wider text-orange-100/70">
                  {isAm ? 'በመጠባበቅ (70%)' : 'PENDING (70% PLAY)'}
                </p>
                <p className="text-xs font-black text-amber-300 mt-0.5">{fmt(summary.total_pending)} ETB</p>
              </div>
              <div className="bg-black/20 rounded-xl px-3 py-2 border border-white/10">
                <p className="text-[9px] font-bold uppercase tracking-wider text-orange-100/70">
                  {isAm ? 'ጠቅላላ የተከፈተ' : 'TOTAL UNLOCKED'}
                </p>
                <p className="text-xs font-black text-orange-300 mt-0.5">{fmt(summary.total_earned)} ETB</p>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* ── BODY SECTION ── */}
      <div className="max-w-md mx-auto px-3.5 pt-3.5 space-y-3">
        {/* Bank Setup Alert if not configured yet */}
        {!loading && (!bank || !hasPin) && (
          <button
            type="button"
            onClick={openBankModal}
            className="w-full bg-gradient-to-r from-amber-500 to-orange-500 text-slate-950 rounded-2xl p-3 shadow-sm flex items-center justify-between gap-2 text-left active:scale-[0.99] transition-all"
          >
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="w-8 h-8 rounded-xl bg-white/30 flex items-center justify-center shrink-0">
                <Lock size={15} />
              </div>
              <div className="min-w-0">
                <p className="text-xs font-black leading-tight">
                  {isAm ? 'የባንክ አካውንት እና PIN ያዘጋጁ' : 'Set Up Your Bank Account & Withdrawal PIN'}
                </p>
                <p className="text-[10px] font-bold opacity-85 truncate">
                  {isAm ? 'በPIN በቀጥታ ወጪ ለማድረግ እዚህ ይጫኑ' : 'Required once for instant PIN-protected withdrawals'}
                </p>
              </div>
            </div>
            <span className="px-2.5 py-1 rounded-lg bg-slate-950 text-white text-[10px] font-black shrink-0">
              {isAm ? 'አዘጋጅ' : 'Setup'}
            </span>
          </button>
        )}

        {/* 2×2 Stats Grid */}
        <div className="grid grid-cols-2 gap-2.5">
          <div className="bg-white rounded-2xl p-3.5 border border-slate-200/80 shadow-xs space-y-1">
            <div className="flex items-center justify-between">
              <span className="text-[9.5px] font-bold uppercase tracking-wider text-slate-400">
                {isAm ? 'ጠቅላላ የተጋበዙ' : 'TOTAL INVITED'}
              </span>
              <div className="w-7 h-7 rounded-lg bg-indigo-50 text-indigo-600 flex items-center justify-center">
                <Users size={14} />
              </div>
            </div>
            <p className="text-xl font-black text-slate-900">{summary.total_invited}</p>
            <p className="text-[10px] text-slate-400 font-semibold">
              {summary.deposited_count} {isAm ? 'ተቀማጭ ያደረጉ' : 'depositors'}
            </p>
          </div>

          <div className="bg-white rounded-2xl p-3.5 border border-slate-200/80 shadow-xs space-y-1">
            <div className="flex items-center justify-between">
              <span className="text-[9.5px] font-bold uppercase tracking-wider text-slate-400">
                {isAm ? 'ጠቅላላ ተቀማጭ' : 'TOTAL DEPOSITS'}
              </span>
              <div className="w-7 h-7 rounded-lg bg-blue-50 text-blue-600 flex items-center justify-center">
                <TrendingUp size={14} />
              </div>
            </div>
            <p className="text-xl font-black text-slate-900">
              {fmt(summary.total_deposited)} <span className="text-xs font-bold text-slate-400">ETB</span>
            </p>
            <p className="text-[10px] text-slate-400 font-semibold">
              {isAm ? 'የተጋባዦች ተቀማጭ' : 'Invitee deposits'}
            </p>
          </div>

          <div className="bg-white rounded-2xl p-3.5 border border-orange-200/70 shadow-xs space-y-1">
            <div className="flex items-center justify-between">
              <span className="text-[9.5px] font-bold uppercase tracking-wider text-orange-600">
                {isAm ? 'የተከፈተ (10%)' : 'UNLOCKED (10%)'}
              </span>
              <div className="w-7 h-7 rounded-lg bg-orange-50 text-orange-600 flex items-center justify-center">
                <Coins size={14} />
              </div>
            </div>
            <p className="text-xl font-black text-orange-600">
              {fmt(summary.total_earned)} <span className="text-xs font-bold text-slate-400">ETB</span>
            </p>
            <p className="text-[10px] text-slate-400 font-semibold">
              {unlockedCommissions.length} {isAm ? 'ወደ ዋና ሂሳብ ገብቷል' : 'paid to Main'}
            </p>
          </div>

          <div className="bg-white rounded-2xl p-3.5 border border-amber-200/80 shadow-xs space-y-1">
            <div className="flex items-center justify-between">
              <span className="text-[9.5px] font-bold uppercase tracking-wider text-amber-600">
                {isAm ? 'በመጠባበቅ ላይ' : 'PENDING UNLOCK'}
              </span>
              <div className="w-7 h-7 rounded-lg bg-amber-50 text-amber-600 flex items-center justify-center">
                <Clock size={14} />
              </div>
            </div>
            <p className="text-xl font-black text-amber-600">
              {fmt(summary.total_pending)} <span className="text-xs font-bold text-slate-400">ETB</span>
            </p>
            <p className="text-[10px] text-slate-400 font-semibold">
              {pendingCommissions.length} {isAm ? '70% ጨዋታ የሚጠብቁ' : 'awaiting 70% play'}
            </p>
          </div>
        </div>

        {/* Rule Card */}
        <div className="bg-orange-50/70 border border-orange-200/90 rounded-2xl p-3 flex items-start gap-2.5">
          <div className="w-6 h-6 rounded-lg bg-orange-100 text-orange-600 flex items-center justify-center shrink-0 mt-0.5">
            <ShieldCheck size={14} />
          </div>
          <p className="text-[11px] text-slate-700 leading-relaxed font-medium">
            <b className="text-orange-800">{isAm ? 'የ 10% ኮሚሽን ደንብ፡' : '10% Per Deposit Rule:'}</b>{' '}
            {isAm
              ? 'በእርስዎ ሊንክ የተጋበዙ ተጫዋቾች ከሚያስገቡት እያንዳንዱ ተቀማጭ ቢያንስ 70% ካርቴላ ሲጫወቱ 10% በቀጥታ ወደ ዋና ሂሳብዎ ይገባል። 70% ሳይጫወቱ በቀጥታ ወጪ ካደረጉ ለዛ ተቀማጭ ኮሚሽን አይከፈልም።'
              : "Every deposit from players invited with your link earns 10% into your Main Balance once they play at least 70% of that deposit in cartelas. Direct withdrawal before 70% play forfeits that deposit's reward."}
          </p>
        </div>

        {/* Segmented 3-Tab Switcher */}
        <div className="bg-white border border-slate-200/90 rounded-2xl p-1 grid grid-cols-3 gap-1 shadow-xs">
          {[
            { id: 'commissions' as MainTab, label: isAm ? '💰 ኮሚሽን' : '💰 Commissions' },
            { id: 'invited' as MainTab, label: isAm ? `👥 የተጋበዙ (${summary.total_invited})` : `👥 Invited (${summary.total_invited})` },
            { id: 'link' as MainTab, label: isAm ? '🔗 ሊንክ' : '🔗 Invite Link' },
          ].map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={`py-2 px-1.5 rounded-xl text-[11px] font-black transition-all ${
                activeTab === tab.id
                  ? 'bg-slate-900 text-white shadow-sm'
                  : 'text-slate-600 hover:bg-slate-50'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {/* ── TAB 1: COMMISSIONS ── */}
        {activeTab === 'commissions' && (
          <div className="space-y-2.5">
            <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-0.5">
              {[
                { id: 'all' as CommissionFilter, label: `${isAm ? 'ሁሉም' : 'All'} (${allCommissions.length})` },
                { id: 'unlocked' as CommissionFilter, label: `${isAm ? 'የተከፈተ ✓' : 'Unlocked ✓'} (${unlockedCommissions.length})` },
                { id: 'pending' as CommissionFilter, label: `${isAm ? 'በመጠባበቅ ⏳' : 'Pending ⏳'} (${pendingCommissions.length})` },
                ...(voidedCommissions.length > 0
                  ? [{ id: 'voided' as CommissionFilter, label: `${isAm ? 'የተሰረዘ' : 'Voided'} (${voidedCommissions.length})` }]
                  : []),
              ].map((pill) => (
                <button
                  key={pill.id}
                  type="button"
                  onClick={() => setCommFilter(pill.id)}
                  className={`px-3 py-1.5 rounded-full text-[10.5px] font-black border shrink-0 transition-all ${
                    commFilter === pill.id
                      ? 'bg-orange-500 text-white border-orange-500 shadow-xs'
                      : 'bg-white text-slate-600 border-slate-200'
                  }`}
                >
                  {pill.label}
                </button>
              ))}
            </div>

            {loading ? (
              <div className="bg-white rounded-2xl p-8 border border-slate-200/80 flex flex-col items-center justify-center">
                <div className="w-6 h-6 border-2 border-orange-500 border-t-transparent rounded-full animate-spin mb-2" />
                <span className="text-xs font-bold text-slate-400">Loading commissions...</span>
              </div>
            ) : filteredCommissions.length === 0 ? (
              <div className="bg-white rounded-2xl p-8 border border-slate-200/80 text-center space-y-1.5">
                <div className="w-10 h-10 rounded-full bg-orange-50 text-orange-400 flex items-center justify-center mx-auto">
                  <Coins size={20} />
                </div>
                <p className="text-xs font-black text-slate-700">
                  {isAm ? 'እስካሁን ኮሚሽን የለም' : 'No commission entries here yet'}
                </p>
                <p className="text-[10.5px] text-slate-400">
                  {isAm
                    ? 'የጋበዟቸው ተጫዋቾች ተቀማጭ ሲያደርጉ እዚህ ይታያል'
                    : 'Share your Invite Link — every deposit appears here with live 70% play progress.'}
                </p>
              </div>
            ) : (
              <div className="space-y-2">
                {filteredCommissions.map((item) => {
                  const isCredited = item.status === 'credited' || item.status === 'legacy_credited';
                  const isPending = item.status === 'pending_play' || item.status === 'frozen_withdrawal';
                  const isVoid = item.status === 'void_withdrawn';
                  return (
                    <div
                      key={item.deposit_id}
                      className="bg-white rounded-2xl p-3 border border-slate-200/80 shadow-xs space-y-2"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2.5 min-w-0">
                          <div
                            className={`w-8 h-8 rounded-xl flex items-center justify-center shrink-0 ${
                              isCredited
                                ? 'bg-orange-50 text-orange-600'
                                : isPending
                                ? 'bg-amber-50 text-amber-600'
                                : 'bg-rose-50 text-rose-600'
                            }`}
                          >
                            {isCredited ? <CheckCircle2 size={15} /> : isPending ? <Gamepad2 size={15} /> : <XCircle size={15} />}
                          </div>
                          <div className="min-w-0">
                            <p className="text-xs font-black text-slate-800 truncate">
                              {item.player_name} · {isAm ? `ተቀማጭ #${item.deposit_number}` : `Dep #${item.deposit_number}`}
                            </p>
                            <p className="text-[10px] text-slate-400 font-medium">
                              {fmt(item.amount)} ETB · {fmtDate(item.created_at)}
                            </p>
                          </div>
                        </div>

                        <div className="text-right shrink-0">
                          <p
                            className={`text-sm font-black ${
                              isCredited
                                ? 'text-orange-600'
                                : isPending
                                ? 'text-amber-600'
                                : 'text-rose-500 line-through'
                            }`}
                          >
                            {item.commission_amount > 0 ? `+${fmt(item.commission_amount)} ETB` : '—'}
                          </p>
                          <span
                            className={`text-[9px] font-black px-2 py-0.5 rounded-full inline-block ${
                              isCredited
                                ? 'bg-orange-50 text-orange-700 border border-orange-200'
                                : isPending
                                ? 'bg-amber-50 text-amber-700 border border-amber-200'
                                : 'bg-rose-50 text-rose-700 border border-rose-200'
                            }`}
                          >
                            {isCredited
                              ? 'Unlocked'
                              : item.status === 'frozen_withdrawal'
                              ? 'Withdrawal Pending'
                              : isPending
                              ? `${item.play_percent}% / 70%`
                              : 'Withdrawn <70%'}
                          </span>
                        </div>
                      </div>

                      {item.status !== 'legacy_uncredited' && (
                        <div className="space-y-1">
                          <div className="flex justify-between text-[9px] font-bold text-slate-500">
                            <span>
                              {isAm ? '70% ጨዋታ:' : '70% Play:'} {fmt(item.played_amount)} / {fmt(item.required_play_amount)} ETB
                            </span>
                            <span>{item.play_percent}%</span>
                          </div>
                          <div className="w-full h-1.5 bg-slate-100 rounded-full overflow-hidden">
                            <div
                              className={`h-full transition-all ${
                                isVoid ? 'bg-rose-400' : isCredited ? 'bg-orange-500' : 'bg-amber-400'
                              }`}
                              style={{ width: `${Math.min(100, item.play_percent)}%` }}
                            />
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* ── TAB 2: INVITED USERS (COLLAPSIBLE MULTI-DEPOSIT LIST) ── */}
        {activeTab === 'invited' && (
          <div className="space-y-2">
            {summary.invited.length === 0 ? (
              <div className="bg-white rounded-2xl p-8 border border-slate-200/80 text-center space-y-2">
                <Users size={28} className="text-slate-300 mx-auto" />
                <p className="text-xs font-black text-slate-700">
                  {isAm ? 'እስካሁን የጋበዙት ሰው የለም' : 'No invited users yet'}
                </p>
                <button
                  type="button"
                  onClick={() => setActiveTab('link')}
                  className="px-4 py-2 rounded-xl bg-orange-500 text-white text-xs font-black"
                >
                  {isAm ? 'ሊንክ ይውሰዱ' : 'Get Invite Link'}
                </button>
              </div>
            ) : (
              summary.invited.map((friend) => {
                const isExp = expandedInvitedIds.has(friend.telegram_id);
                return (
                  <div
                    key={friend.telegram_id}
                    className="bg-white rounded-2xl border border-slate-200/80 shadow-xs overflow-hidden"
                  >
                    <button
                      type="button"
                      onClick={() => toggleExpandInvited(friend.telegram_id)}
                      className="w-full p-3 flex items-center justify-between text-left hover:bg-slate-50/70"
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <div className="w-9 h-9 rounded-full bg-gradient-to-br from-orange-500 to-amber-500 text-white font-black text-sm flex items-center justify-center shrink-0">
                          {friend.first_name.charAt(0).toUpperCase()}
                        </div>
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span className="text-xs font-black text-slate-800 truncate">{friend.first_name}</span>
                            <span className="text-[9px] font-black px-1.5 py-0.5 rounded-full bg-orange-50 text-orange-700 border border-orange-200">
                              {friend.deposit_count} {friend.deposit_count === 1 ? 'Deposit' : 'Deposits'}
                            </span>
                          </div>
                          <p className="text-[10px] text-slate-400 font-medium">
                            {isAm ? 'ጠቅላላ ተቀማጭ:' : 'Deposited:'} {fmt(friend.total_deposited)} ETB
                          </p>
                        </div>
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        <div className="text-right">
                          <p className="text-xs font-black text-orange-600">+{fmt(friend.reward_earned)} ETB</p>
                          {friend.pending_reward > 0 && (
                            <p className="text-[9px] font-bold text-amber-600">+{fmt(friend.pending_reward)} pend</p>
                          )}
                        </div>
                        {isExp ? <ChevronUp size={15} className="text-slate-400" /> : <ChevronDown size={15} className="text-slate-400" />}
                      </div>
                    </button>

                    {isExp && (
                      <div className="p-2.5 bg-slate-50 border-t border-slate-100 space-y-1.5">
                        {friend.deposits.length === 0 ? (
                          <p className="text-[10.5px] text-slate-400 text-center py-2">
                            {isAm ? 'እስካሁን ተቀማጭ የለም' : 'No approved deposits from this user yet.'}
                          </p>
                        ) : (
                          friend.deposits.map((dep, idx) => {
                            const depNum = friend.deposits.length - idx;
                            const isCred = dep.status === 'credited' || dep.status === 'legacy_credited';
                            const isVoid = dep.status === 'void_withdrawn';
                            return (
                              <div key={dep.deposit_id} className="bg-white rounded-xl p-2.5 border border-slate-200/80 space-y-1">
                                <div className="flex items-center justify-between text-[11px]">
                                  <span className="font-black text-slate-800">
                                    Dep #{depNum}: {fmt(dep.amount)} ETB
                                  </span>
                                  <span className={`font-black ${isCred ? 'text-orange-600' : isVoid ? 'text-rose-500 line-through' : 'text-amber-600'}`}>
                                    +{fmt(dep.commission_amount)} ETB ({isCred ? 'Unlocked' : isVoid ? 'Void <70%' : `Play ${dep.play_percent}%`})
                                  </span>
                                </div>
                                <div className="w-full h-1.5 bg-slate-100 rounded-full overflow-hidden">
                                  <div
                                    className={`h-full ${isVoid ? 'bg-rose-400' : isCred ? 'bg-orange-500' : 'bg-amber-400'}`}
                                    style={{ width: `${Math.min(100, dep.play_percent)}%` }}
                                  />
                                </div>
                              </div>
                            );
                          })
                        )}
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        )}

        {/* ── TAB 3: INVITE LINK ── */}
        {activeTab === 'link' && (
          <div className="bg-white rounded-2xl p-4 border border-slate-200/80 shadow-xs space-y-3">
            <div className="flex items-center gap-2">
              <div className="w-8 h-8 rounded-xl bg-orange-50 text-orange-600 flex items-center justify-center">
                <Link2 size={16} />
              </div>
              <div>
                <h3 className="text-xs font-black text-slate-900">
                  {isAm ? 'የእርስዎ መጋበዣ ሊንክ' : 'Your Official Inviter Link'}
                </h3>
                <p className="text-[10px] text-slate-400 font-medium">
                  {isAm ? 'ጓደኞችዎ ሲቀላቀሉ 10% ኮሚሽን ያግኙ' : 'Share to earn 10% commission on every qualified deposit'}
                </p>
              </div>
            </div>

            <div className="flex items-center bg-slate-50 border border-slate-200 rounded-xl p-1.5 gap-1.5">
              <span className="flex-1 text-[11px] font-mono font-bold text-slate-700 truncate px-2">
                {inviteLink}
              </span>
              <button
                type="button"
                onClick={handleCopyLink}
                className={`px-3 py-2 rounded-lg text-xs font-black flex items-center gap-1 transition-all ${
                  copiedLink ? 'bg-orange-500 text-white' : 'bg-white border border-slate-200 text-slate-700'
                }`}
              >
                {copiedLink ? <Check size={13} /> : <Copy size={13} />}
                <span>{copiedLink ? 'Copied' : 'Copy'}</span>
              </button>
            </div>

            <button
              type="button"
              onClick={handleShareLink}
              className="w-full py-3 rounded-xl bg-gradient-to-r from-amber-500 to-orange-500 text-slate-950 font-black text-xs flex items-center justify-center gap-2 shadow-sm active:scale-[0.99] transition-all"
            >
              <Share2 size={15} />
              <span>{isAm ? 'ሊንክ አጋራ' : 'Share Invite Link'}</span>
            </button>
          </div>
        )}
      </div>

      {/* ── MODAL 1: BANK & WITHDRAWAL PIN SETUP ── */}
      {showBankModal && (
        <div
          className="fixed inset-0 z-50 bg-black/65 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4"
          onClick={(e) => { if (e.target === e.currentTarget) setShowBankModal(false); }}
        >
          <div className="bg-white w-full sm:max-w-md rounded-t-[28px] sm:rounded-3xl p-5 shadow-2xl space-y-4 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <div className="w-9 h-9 rounded-xl bg-orange-50 text-orange-600 flex items-center justify-center">
                  <Landmark size={18} />
                </div>
                <div>
                  <h3 className="text-sm font-black text-slate-900">
                    {isAm ? 'የባንክ እና PIN ማስተካከያ' : 'Bank & Withdrawal PIN Setup'}
                  </h3>
                  <p className="text-[10px] text-slate-400 font-medium">
                    {hasPin
                      ? isAm ? 'መረጃዎን ለመቀየር የአሁኑን PIN ያስገቡ' : 'Enter current PIN to update saved bank'
                      : isAm ? 'ለፈጣን ወጪ ባንክዎን እና PIN ያዘጋጁ' : 'Select bank method & create a Withdrawal PIN'}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowBankModal(false)}
                className="w-8 h-8 rounded-full bg-slate-100 flex items-center justify-center text-slate-500"
              >
                <X size={16} />
              </button>
            </div>

            <form onSubmit={handleSaveBankSetup} className="space-y-3">
              {/* Select Withdrawal Bank Method */}
              <div>
                <label className="block text-[10px] font-black uppercase tracking-wider text-slate-500 mb-1.5">
                  {isAm ? 'የባንክ / ዋሌት አይነት ይምረጡ' : 'Select Bank / Wallet Method'}
                </label>
                <div className="grid grid-cols-2 gap-2">
                  {methods.map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => setBankMethodId(m.id)}
                      className={`p-2.5 rounded-xl border text-left transition-all ${
                        bankMethodId === m.id
                          ? 'bg-orange-50 border-orange-500 text-orange-950 shadow-xs'
                          : 'bg-slate-50 border-slate-200 text-slate-700'
                      }`}
                    >
                      <p className="text-xs font-black truncate">{BANK_LABELS[m.type] || m.type.toUpperCase()}</p>
                      <p className="text-[9.5px] text-slate-400 font-semibold">Min: {m.min_withdrawal} ETB</p>
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <label className="block text-[10px] font-black uppercase tracking-wider text-slate-500 mb-1">
                  {isAm ? 'የአካውንት ባለቤት ስም' : 'Account Holder Name'}
                </label>
                <input
                  type="text"
                  placeholder="e.g. Shikur Ebrahim"
                  value={bankAccName}
                  onChange={(e) => setBankAccName(e.target.value)}
                  className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2.5 text-xs font-bold text-slate-900 outline-none focus:border-orange-500"
                  required
                />
              </div>

              <div>
                <label className="block text-[10px] font-black uppercase tracking-wider text-slate-500 mb-1">
                  {isAm ? 'የአካውንት / ስልክ ቁጥር' : 'Account / Phone Number'}
                </label>
                <input
                  type="text"
                  inputMode="numeric"
                  placeholder="e.g. 1000123456789 or 09XXXXXXXX"
                  value={bankAccNum}
                  onChange={(e) => setBankAccNum(e.target.value.replace(/\D/g, ''))}
                  className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2.5 text-xs font-mono font-bold text-slate-900 outline-none focus:border-orange-500"
                  required
                />
              </div>

              {hasPin && (
                <div>
                  <label className="block text-[10px] font-black uppercase tracking-wider text-slate-500 mb-1">
                    {isAm ? 'የአሁኑ PIN (ለማረጋገጫ)' : 'Current Withdrawal PIN (Required)'}
                  </label>
                  <input
                    type="password"
                    inputMode="numeric"
                    placeholder="••••"
                    value={bankCurrentPin}
                    onChange={(e) => setBankCurrentPin(e.target.value)}
                    className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2.5 text-xs font-mono font-bold text-slate-900 outline-none focus:border-orange-500"
                    required
                  />
                </div>
              )}

              <div>
                <label className="block text-[10px] font-black uppercase tracking-wider text-slate-500 mb-1">
                  {hasPin
                    ? isAm ? 'አዲስ PIN (ካልፈለጉ ባዶ ይተው)' : 'New Withdrawal PIN (Optional)'
                    : isAm ? 'የወጪ PIN ይፍጠሩ (4–8 አሃዝ)' : 'Create Withdrawal PIN (4–8 digits)'}
                </label>
                <input
                  type="password"
                  inputMode="numeric"
                  placeholder="Enter 4–8 digit PIN"
                  value={bankPin}
                  onChange={(e) => setBankPin(e.target.value)}
                  className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2.5 text-xs font-mono font-bold text-slate-900 outline-none focus:border-orange-500"
                  required={!hasPin}
                />
              </div>

              {bankError && (
                <div className="p-2.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs font-bold">
                  {bankError}
                </div>
              )}

              <button
                type="submit"
                disabled={bankSaving}
                className="w-full py-3 rounded-xl bg-gradient-to-r from-amber-500 to-orange-600 text-white font-black text-xs shadow-md disabled:opacity-50"
              >
                {bankSaving ? 'Saving...' : isAm ? 'ባንክ እና PIN አስቀምጥ' : 'Save Bank & PIN'}
              </button>
            </form>
          </div>
        </div>
      )}

      {/* ── MODAL 2: DIRECT PIN-VERIFIED WITHDRAW ── */}
      {showWithdrawModal && (
        <div
          className="fixed inset-0 z-50 bg-black/65 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4"
          onClick={(e) => { if (e.target === e.currentTarget) setShowWithdrawModal(false); }}
        >
          <div className="bg-white w-full sm:max-w-md rounded-t-[28px] sm:rounded-3xl p-5 shadow-2xl space-y-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <div className="w-9 h-9 rounded-xl bg-orange-50 text-orange-600 flex items-center justify-center">
                  <ArrowUpFromLine size={18} />
                </div>
                <div>
                  <h3 className="text-sm font-black text-slate-900">
                    {withdrawStep === 'pin'
                      ? isAm ? 'የወጪ PIN ያስገቡ' : 'Enter Withdrawal PIN'
                      : withdrawStep === 'done'
                      ? isAm ? 'የወጪ ጥያቄ ተልኳል!' : 'Withdrawal Submitted!'
                      : isAm ? 'ገንዘብ ወጪ ያድርጉ' : 'Withdraw Commission'}
                  </h3>
                  <p className="text-[10px] text-slate-400 font-medium">
                    {isAm ? 'ዋና ሂሳብ:' : 'Available:'} {fmt(mainBalance)} ETB
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowWithdrawModal(false)}
                className="w-8 h-8 rounded-full bg-slate-100 flex items-center justify-center text-slate-500"
              >
                <X size={16} />
              </button>
            </div>

            {!bank || !hasPin ? (
              <div className="bg-amber-50 border border-amber-200 rounded-2xl p-4 text-center space-y-3">
                <Lock size={28} className="text-amber-600 mx-auto" />
                <p className="text-xs font-black text-slate-800">
                  {isAm ? 'በመጀመሪያ የባንክ አካውንት እና PIN ያዘጋጁ' : 'Set up your Bank Account & Withdrawal PIN first'}
                </p>
                <button
                  type="button"
                  onClick={() => {
                    setShowWithdrawModal(false);
                    openBankModal();
                  }}
                  className="w-full py-2.5 rounded-xl bg-gradient-to-r from-amber-500 to-orange-500 text-slate-950 font-black text-xs"
                >
                  {isAm ? 'አሁን አዘጋጅ' : 'Go to Bank Setup'}
                </button>
              </div>
            ) : withdrawStep === 'done' ? (
              <div className="py-4 text-center space-y-3">
                <div className="w-12 h-12 rounded-full bg-orange-100 text-orange-600 flex items-center justify-center mx-auto">
                  <CheckCircle2 size={28} />
                </div>
                <p className="text-base font-black text-slate-900">
                  {fmt(Number(withdrawAmount))} ETB {isAm ? 'ወጪ ቀርቧል!' : 'Requested!'}
                </p>
                <p className="text-xs text-slate-500">
                  {savedBankLabel} · {bank.account_number}
                </p>
                <button
                  type="button"
                  onClick={() => setShowWithdrawModal(false)}
                  className="w-full py-3 rounded-xl bg-slate-900 text-white font-black text-xs"
                >
                  {isAm ? 'ተመለስ' : 'Done'}
                </button>
              </div>
            ) : withdrawStep === 'amount' ? (
              <form onSubmit={handleContinueToPin} className="space-y-3">
                {/* Saved Bank Summary */}
                <div className="bg-slate-50 border border-slate-200 rounded-xl p-3 flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-[10px] font-bold text-slate-400 uppercase">{savedBankLabel}</p>
                    <p className="text-xs font-black text-slate-800 truncate">{bank.account_name}</p>
                    <p className="text-[11px] font-mono font-bold text-orange-600">{bank.account_number}</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setShowWithdrawModal(false);
                      openBankModal();
                    }}
                    className="px-2.5 py-1.5 rounded-lg bg-white border border-slate-200 text-[10px] font-black text-slate-700 shrink-0"
                  >
                    Edit
                  </button>
                </div>

                <div>
                  <label className="block text-[10px] font-black uppercase tracking-wider text-slate-500 mb-1">
                    {isAm ? 'የወጪ መጠን (ETB)' : 'Withdrawal Amount (ETB)'}
                  </label>
                  <input
                    type="number"
                    placeholder="Enter amount..."
                    value={withdrawAmount}
                    onChange={(e) => setWithdrawAmount(e.target.value)}
                    className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-3 text-base font-black text-slate-900 outline-none focus:border-orange-500 text-center"
                    required
                  />
                  <div className="grid grid-cols-4 gap-1.5 mt-2">
                    {[100, 500, 1000].map((v) => (
                      <button
                        key={v}
                        type="button"
                        onClick={() => setWithdrawAmount(String(v))}
                        className="py-1.5 rounded-lg bg-slate-100 hover:bg-orange-50 text-xs font-black text-slate-700"
                      >
                        {v}
                      </button>
                    ))}
                    <button
                      type="button"
                      onClick={() => setWithdrawAmount(String(Math.floor(mainBalance)))}
                      className="py-1.5 rounded-lg bg-orange-50 text-orange-700 border border-orange-200 text-xs font-black"
                    >
                      MAX
                    </button>
                  </div>
                </div>

                {withdrawError && (
                  <div className="p-2.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs font-bold">
                    {withdrawError}
                  </div>
                )}

                <button
                  type="submit"
                  className="w-full py-3 rounded-xl bg-gradient-to-r from-amber-500 to-orange-600 text-white font-black text-xs shadow-md"
                >
                  {isAm ? 'ወደ PIN ይቀጥሉ ➔' : 'Withdraw Now ➔'}
                </button>
              </form>
            ) : (
              <form onSubmit={handleConfirmWithdrawWithPin} className="space-y-3">
                <div className="bg-orange-50 border border-orange-200 rounded-xl p-3 text-center">
                  <p className="text-[10px] font-bold text-orange-700 uppercase">
                    {isAm ? 'የሚወጣው መጠን' : 'Withdrawing'}
                  </p>
                  <p className="text-xl font-black text-slate-900">{fmt(Number(withdrawAmount))} ETB</p>
                  <p className="text-[10.5px] font-semibold text-slate-600">
                    {savedBankLabel} · {bank.account_number}
                  </p>
                </div>

                <div>
                  <label className="block text-[10px] font-black uppercase tracking-wider text-slate-500 mb-1">
                    {isAm ? 'የወጪ PINዎን ያስገቡ' : 'Enter Your Withdrawal PIN'}
                  </label>
                  <input
                    type="password"
                    inputMode="numeric"
                    autoFocus
                    placeholder="••••"
                    value={withdrawPin}
                    onChange={(e) => setWithdrawPin(e.target.value)}
                    className="w-full bg-slate-50 border border-slate-300 rounded-xl px-3 py-3 text-lg font-mono font-black text-slate-900 outline-none focus:border-orange-500 text-center tracking-[0.4em]"
                    required
                  />
                </div>

                {withdrawError && (
                  <div className="p-2.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs font-bold">
                    {withdrawError}
                  </div>
                )}

                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => { setWithdrawStep('amount'); setWithdrawError(''); }}
                    className="px-4 py-3 rounded-xl bg-slate-100 text-slate-700 font-black text-xs"
                  >
                    Back
                  </button>
                  <button
                    type="submit"
                    disabled={withdrawLoading}
                    className="flex-1 py-3 rounded-xl bg-gradient-to-r from-amber-500 to-orange-600 text-white font-black text-xs shadow-md disabled:opacity-50"
                  >
                    {withdrawLoading ? 'Processing...' : isAm ? 'አረጋግጥ እና አውጣ' : 'Confirm & Withdraw'}
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      )}

      {/* ── MODAL 3: WITHDRAWAL HISTORY ── */}
      {showHistoryModal && (
        <div
          className="fixed inset-0 z-50 bg-black/65 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4"
          onClick={(e) => { if (e.target === e.currentTarget) setShowHistoryModal(false); }}
        >
          <div className="bg-white w-full sm:max-w-md rounded-t-[28px] sm:rounded-3xl p-5 shadow-2xl space-y-3 max-h-[85vh] flex flex-col">
            <div className="flex items-center justify-between shrink-0">
              <div className="flex items-center gap-2">
                <div className="w-9 h-9 rounded-xl bg-orange-50 text-orange-600 flex items-center justify-center">
                  <History size={18} />
                </div>
                <h3 className="text-sm font-black text-slate-900">
                  {isAm ? 'የወጪ ታሪክ' : 'Withdrawal History'}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setShowHistoryModal(false)}
                className="w-8 h-8 rounded-full bg-slate-100 flex items-center justify-center text-slate-500"
              >
                <X size={16} />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto space-y-2 pr-0.5">
              {withdrawals.length === 0 ? (
                <p className="text-center py-8 text-xs font-bold text-slate-400">
                  {isAm ? 'እስካሁን የወጪ ታሪክ የለም' : 'No withdrawals yet.'}
                </p>
              ) : (
                withdrawals.map((w) => (
                  <div key={w.id} className="bg-slate-50 border border-slate-200/80 rounded-xl p-3 flex items-center justify-between">
                    <div>
                      <p className="text-xs font-black text-slate-900">
                        {fmt(w.amount)} ETB · {(w.withdrawal_methods?.type || 'Bank').toUpperCase()}
                      </p>
                      <p className="text-[10px] text-slate-500 font-mono">
                        {w.account_number} · {fmtDate(w.created_at)}
                      </p>
                    </div>
                    <span
                      className={`text-[9.5px] font-black px-2 py-0.5 rounded-full uppercase ${
                        w.status === 'approved'
                          ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                          : w.status === 'rejected'
                          ? 'bg-rose-50 text-rose-700 border border-rose-200'
                          : 'bg-amber-50 text-amber-700 border border-amber-200'
                      }`}
                    >
                      {w.status}
                    </span>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
