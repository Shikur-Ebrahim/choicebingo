import { useState, useEffect } from 'react';
import {
  ArrowLeft,
  Users,
  Gift,
  CheckCircle2,
  Clock,
  UserPlus,
  ChevronDown,
  ChevronUp,
  Sparkles,
  Gamepad2,
  XCircle,
  Wallet,
} from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { useGameStore } from '../store/gameStore';
import WebApp from '@twa-dev/sdk';
import { t } from '../lib/translations';

const API_URL = import.meta.env.VITE_API_URL || '/api';

interface InvitedUserDeposit {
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

interface InvitedUser {
  telegram_id: string;
  first_name: string;
  username?: string;
  joined_at: string;
  total_games?: number;
  total_stake?: number;
  has_deposited: boolean;
  deposit_count?: number;
  total_deposited?: number;
  first_deposit_amount: number;
  first_deposit_date: string | null;
  reward_earned: number;
  pending_reward?: number;
  voided_reward?: number;
  deposits?: InvitedUserDeposit[];
}

export default function InvitedPeople() {
  const [invited, setInvited] = useState<InvitedUser[]>([]);
  const [isInviter, setIsInviter] = useState(false);
  const [totalEarned, setTotalEarned] = useState(0);
  const [totalPending, setTotalPending] = useState(0);
  const [totalVoided, setTotalVoided] = useState(0);
  const [totalDeposited, setTotalDeposited] = useState(0);
  const [expandedIds, setExpandedIds] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(true);
  const navigate = useNavigate();
  const { setProfileOpen, language } = useGameStore();
  const isAm = language === 'am';

  useEffect(() => {
    const fetchInvited = async () => {
      try {
        const initData = typeof WebApp !== 'undefined' ? WebApp.initData : '';
        const res = await fetch(`${API_URL}/player/invited`, {
          headers: {
            'Content-Type': 'application/json',
            'x-telegram-init-data': initData,
          },
        });
        if (res.ok) {
          const data = await res.json();
          setInvited(data.invited || []);
          setIsInviter(Boolean(data.is_inviter));
          setTotalEarned(Number(data.total_earned || 0));
          setTotalPending(Number(data.total_pending || 0));
          setTotalVoided(Number(data.total_voided || 0));
          setTotalDeposited(Number(data.total_deposited || 0));
        }
      } catch (err) {
        console.error(err);
      } finally {
        setLoading(false);
      }
    };
    fetchInvited();
  }, []);

  const handleBack = () => {
    navigate(-1);
    setTimeout(() => setProfileOpen(true), 50);
  };

  const toggleExpand = (telegramId: string) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(telegramId)) next.delete(telegramId);
      else next.add(telegramId);
      return next;
    });
  };

  const formatDate = (dateString: string) => {
    const d = new Date(dateString);
    return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  };

  const formatMoney = (n: number) =>
    Number(n || 0).toLocaleString('en-US', { maximumFractionDigits: 2 });

  const getInitial = (name: string) => name?.charAt(0)?.toUpperCase() || '?';

  const avatarColors = [
    'bg-violet-500', 'bg-blue-500', 'bg-emerald-500', 'bg-rose-500',
    'bg-amber-500', 'bg-cyan-500', 'bg-pink-500', 'bg-indigo-500',
  ];
  const getColor = (id: string) => avatarColors[Math.abs(parseInt(id.slice(-1)) || 0) % avatarColors.length];

  const depositedCount = invited.filter(u => u.has_deposited).length;

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-900 flex flex-col pb-24 select-none">

      {/* HEADER */}
      <div className="bg-white dark:bg-slate-900 px-4 pt-6 pb-4 shadow-sm border-b border-gray-100 dark:border-slate-800 flex items-center sticky top-0 z-10">
        <button
          onClick={handleBack}
          className="w-10 h-10 rounded-full bg-slate-100 dark:bg-slate-800 flex items-center justify-center text-slate-700 dark:text-slate-200 active:bg-slate-200 transition-colors"
        >
          <ArrowLeft size={20} />
        </button>
        <div className="ml-4 flex-1">
          <div className="flex items-center gap-2">
            <h1 className="text-xl font-black text-slate-800 dark:text-slate-100 tracking-tight">
              {t[language].invitedPeople.title}
            </h1>
            {isInviter && (
              <span className="text-[9.5px] font-black uppercase tracking-wider px-2 py-0.5 rounded-full bg-indigo-100 text-indigo-700 border border-indigo-200 flex items-center gap-1">
                <Sparkles size={10} />
                Inviter 10%
              </span>
            )}
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400 font-medium">{t[language].invitedPeople.subtitle}</p>
        </div>
      </div>

      <div className="px-4 py-4 flex flex-col space-y-3.5">

        {/* STATS ROW */}
        <div className="grid grid-cols-3 gap-2.5">
          <div className="bg-white dark:bg-slate-900 rounded-2xl p-3 shadow-sm border border-gray-100 dark:border-slate-800 text-center">
            <div className="w-8 h-8 bg-violet-50 rounded-full flex items-center justify-center mx-auto mb-1.5">
              <Users size={16} className="text-violet-500" />
            </div>
            <p className="text-2xl font-black text-slate-800 dark:text-slate-100">{invited.length}</p>
            <p className="text-[10px] font-semibold text-slate-400 mt-0.5">{t[language].invitedPeople.totalInvited}</p>
          </div>
          <div className="bg-white dark:bg-slate-900 rounded-2xl p-3 shadow-sm border border-gray-100 dark:border-slate-800 text-center">
            <div className="w-8 h-8 bg-emerald-50 rounded-full flex items-center justify-center mx-auto mb-1.5">
              <CheckCircle2 size={16} className="text-emerald-500" />
            </div>
            <p className="text-2xl font-black text-slate-800 dark:text-slate-100">{depositedCount}</p>
            <p className="text-[10px] font-semibold text-slate-400 mt-0.5">{t[language].invitedPeople.deposited}</p>
          </div>
          <div className="bg-gradient-to-br from-amber-400 to-orange-500 rounded-2xl p-3 shadow-sm text-center">
            <div className="w-8 h-8 bg-white/20 rounded-full flex items-center justify-center mx-auto mb-1.5">
              <Gift size={16} className="text-white" />
            </div>
            <p className="text-xl font-black text-white leading-tight">{formatMoney(totalEarned)}</p>
            <p className="text-[10px] font-semibold text-white/90 mt-0.5">{t[language].invitedPeople.etbEarned}</p>
          </div>
        </div>

        {/* INVITER COMMISSION RULE & SUMMARY BANNER */}
        {(isInviter || totalPending > 0 || totalVoided > 0) && (
          <div className="bg-gradient-to-br from-indigo-600 via-violet-600 to-purple-700 rounded-2xl p-3.5 text-white shadow-md space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <div className="w-7 h-7 rounded-xl bg-white/15 flex items-center justify-center">
                  <Sparkles size={15} className="text-amber-300" />
                </div>
                <div>
                  <p className="text-xs font-black tracking-tight">
                    {isAm ? 'የጋባዥ 10% ኮሚሽን መርሃ-ግብር' : 'Inviter 10% Commission Program'}
                  </p>
                  <p className="text-[10px] text-white/80 font-medium">
                    {isAm
                      ? 'የጋበዙት ሰው ከሚያስገባው እያንዳንዱ ተቀማጭ 70%+ ሲጫወት 10% ኮሚሽን ያገኛሉ!'
                      : 'Earn 10% on every deposit once your invited friend plays 70%+'}
                  </p>
                </div>
              </div>
            </div>

            <div className="grid grid-cols-3 gap-2 pt-1 border-t border-white/15 text-center">
              <div className="bg-black/15 rounded-xl py-1.5 px-2">
                <p className="text-[9px] text-white/75 font-bold uppercase">
                  {isAm ? 'ጠቅላላ ተቀማጭ' : 'Total Deposits'}
                </p>
                <p className="text-xs font-black text-white">{formatMoney(totalDeposited)} ETB</p>
              </div>
              <div className="bg-black/15 rounded-xl py-1.5 px-2">
                <p className="text-[9px] text-amber-200 font-bold uppercase">
                  {isAm ? 'በመጠባበቅ (70%)' : 'Pending Play'}
                </p>
                <p className="text-xs font-black text-amber-300">{formatMoney(totalPending)} ETB</p>
              </div>
              <div className="bg-black/15 rounded-xl py-1.5 px-2">
                <p className="text-[9px] text-rose-200 font-bold uppercase">
                  {isAm ? 'የተሰረዘ (ወጪ)' : 'Voided'}
                </p>
                <p className="text-xs font-black text-rose-200">{formatMoney(totalVoided)} ETB</p>
              </div>
            </div>
          </div>
        )}

        {/* LIST */}
        {loading ? (
          <div className="flex flex-col items-center justify-center h-40 space-y-3">
            <div className="w-7 h-7 border-4 border-violet-400 border-t-transparent rounded-full animate-spin" />
            <p className="text-xs font-bold text-slate-400">{t[language].invitedPeople.loading}</p>
          </div>
        ) : invited.length === 0 ? (
          <div className="flex flex-col items-center justify-center h-52 text-center">
            <div className="w-16 h-16 bg-slate-100 dark:bg-slate-800 rounded-full flex items-center justify-center mb-3">
              <UserPlus size={28} className="text-slate-300" />
            </div>
            <h3 className="text-base font-black text-slate-700 dark:text-slate-200 mb-1">{t[language].invitedPeople.noInvites}</h3>
            <p className="text-xs text-slate-500 dark:text-slate-400 mb-4 max-w-[200px]">{t[language].invitedPeople.shareLinkText}</p>
            <button
              onClick={() => navigate('/invite')}
              className="bg-violet-500 text-white px-5 py-2.5 rounded-xl font-black text-sm active:scale-95 transition-transform"
            >
              Invite Friends
            </button>
          </div>
        ) : (
          <div className="space-y-2.5">
            <div className="flex items-center justify-between px-1">
              <p className="text-xs font-bold text-slate-500 dark:text-slate-400">
                {t[language].invitedPeople.friendsList.replace('{count}', invited.length.toString())}
              </p>
              <span className="text-[10px] font-semibold text-slate-400">
                {isAm ? 'ዝርዝር ለማየት ይጫኑ' : 'Tap user to expand deposits'}
              </span>
            </div>

            {invited.map((user) => {
              const isExpanded = expandedIds.has(user.telegram_id);
              const depositsList = user.deposits || [];
              const depositCount = user.deposit_count ?? depositsList.length;

              return (
                <div
                  key={user.telegram_id}
                  className="bg-white dark:bg-slate-900 rounded-2xl shadow-sm border border-gray-100 dark:border-slate-800 overflow-hidden transition-all"
                >
                  {/* COLLAPSED HEADER ROW (CLICK TO EXPAND) */}
                  <button
                    type="button"
                    onClick={() => toggleExpand(user.telegram_id)}
                    className="w-full p-3.5 flex items-center text-left active:bg-slate-50 dark:active:bg-slate-800/50 transition-colors"
                  >
                    {/* AVATAR */}
                    <div className={`w-10 h-10 rounded-full ${getColor(user.telegram_id)} flex items-center justify-center text-white font-black text-base shrink-0 mr-3`}>
                      {getInitial(user.first_name)}
                    </div>

                    {/* INFO */}
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-1.5">
                        <p className="font-black text-sm text-slate-800 dark:text-slate-100 truncate">
                          {user.first_name}
                        </p>
                        {depositCount > 0 && (
                          <span className="text-[9px] font-black px-1.5 py-0.5 rounded-full bg-indigo-50 text-indigo-700 border border-indigo-200 shrink-0">
                            {depositCount} {depositCount === 1 ? 'Deposit' : 'Deposits'}
                          </span>
                        )}
                      </div>

                      <div className="flex items-center flex-wrap gap-1.5 mt-0.5">
                        {user.has_deposited ? (
                          <span className="flex items-center space-x-0.5 text-[9px] font-black text-emerald-600 bg-emerald-50 px-1.5 py-0.5 rounded-full">
                            <CheckCircle2 size={9} />
                            <span>{t[language].invitedPeople.statusDeposited}</span>
                          </span>
                        ) : (
                          <span className="flex items-center space-x-0.5 text-[9px] font-black text-amber-600 bg-amber-50 px-1.5 py-0.5 rounded-full">
                            <Clock size={9} />
                            <span>{t[language].invitedPeople.notYet}</span>
                          </span>
                        )}
                        <span className="text-[10px] text-slate-400 font-medium">
                          {t[language].invitedPeople.joined.replace('{date}', formatDate(user.joined_at))}
                        </span>
                      </div>
                    </div>

                    {/* REWARD + EXPAND ICON */}
                    <div className="flex items-center gap-2 pl-2 shrink-0">
                      <div className="text-right">
                        {user.has_deposited ? (
                          <>
                            <p className="text-sm font-black text-emerald-600">+{formatMoney(user.reward_earned)}</p>
                            {(user.pending_reward || 0) > 0 ? (
                              <p className="text-[9px] font-bold text-amber-600">
                                +{formatMoney(user.pending_reward || 0)} pending
                              </p>
                            ) : (
                              <p className="text-[9px] font-bold text-slate-400">{t[language].invitedPeople.etbBonus}</p>
                            )}
                          </>
                        ) : (
                          <>
                            <p className="text-sm font-black text-slate-300">—</p>
                            <p className="text-[9px] font-bold text-slate-400">{t[language].invitedPeople.pending}</p>
                          </>
                        )}
                      </div>

                      <div className="w-6 h-6 rounded-full bg-slate-100 dark:bg-slate-800 flex items-center justify-center text-slate-500">
                        {isExpanded ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                      </div>
                    </div>
                  </button>

                  {/* COLLAPSIBLE MULTI-DEPOSIT DETAILS */}
                  {isExpanded && (
                    <div className="px-3.5 pb-3.5 pt-2 bg-slate-50/80 dark:bg-slate-800/40 border-t border-slate-100 dark:border-slate-800 space-y-2">
                      {/* User Totals Bar */}
                      <div className="grid grid-cols-3 gap-1.5 text-center bg-white dark:bg-slate-900 rounded-xl p-2 border border-slate-200/70 dark:border-slate-700">
                        <div>
                          <p className="text-[8.5px] font-bold text-slate-400 uppercase">
                            {isAm ? 'ጠቅላላ ተቀማጭ' : 'Total Deposited'}
                          </p>
                          <p className="text-[11px] font-black text-slate-800 dark:text-slate-100">
                            {formatMoney(user.total_deposited || 0)} ETB
                          </p>
                        </div>
                        <div>
                          <p className="text-[8.5px] font-bold text-slate-400 uppercase">
                            {isAm ? 'የተጫወተው' : 'Total Stake'}
                          </p>
                          <p className="text-[11px] font-black text-indigo-600">
                            {formatMoney(user.total_stake || 0)} ETB
                          </p>
                        </div>
                        <div>
                          <p className="text-[8.5px] font-bold text-slate-400 uppercase">
                            {isAm ? 'ኮሚሽን (10%)' : '10% Earned'}
                          </p>
                          <p className="text-[11px] font-black text-emerald-600">
                            +{formatMoney(user.reward_earned)} ETB
                          </p>
                        </div>
                      </div>

                      {depositsList.length === 0 ? (
                        <div className="text-center py-3 text-[11px] font-semibold text-slate-400">
                          {isAm ? 'እስካሁን ተቀማጭ አላደረጉም' : 'No approved deposits from this user yet.'}
                        </div>
                      ) : (
                        <div className="space-y-1.5">
                          {depositsList.map((dep, idx) => {
                            const depNum = depositsList.length - idx;
                            const isCredited = dep.status === 'credited' || dep.status === 'legacy_credited';
                            const isPending = dep.status === 'pending_play' || dep.status === 'frozen_withdrawal';
                            const isVoid = dep.status === 'void_withdrawn';

                            return (
                              <div
                                key={dep.deposit_id}
                                className="bg-white dark:bg-slate-900 rounded-xl p-2.5 border border-slate-200/80 dark:border-slate-700/80 space-y-1.5"
                              >
                                <div className="flex items-center justify-between gap-2">
                                  <div className="flex items-center gap-2 min-w-0">
                                    <div
                                      className={`w-6 h-6 rounded-lg flex items-center justify-center shrink-0 ${
                                        isCredited
                                          ? 'bg-emerald-50 text-emerald-600'
                                          : isPending
                                          ? 'bg-amber-50 text-amber-600'
                                          : isVoid
                                          ? 'bg-rose-50 text-rose-600'
                                          : 'bg-slate-100 text-slate-500'
                                      }`}
                                    >
                                      {isCredited ? (
                                        <CheckCircle2 size={13} />
                                      ) : isPending ? (
                                        <Gamepad2 size={13} />
                                      ) : isVoid ? (
                                        <XCircle size={13} />
                                      ) : (
                                        <Wallet size={13} />
                                      )}
                                    </div>
                                    <div className="min-w-0">
                                      <p className="text-[11px] font-black text-slate-800 dark:text-slate-100">
                                        {isAm ? `ተቀማጭ #${depNum}` : `Deposit #${depNum}`}: {formatMoney(dep.amount)} ETB
                                      </p>
                                      <p className="text-[9.5px] text-slate-400 font-medium">
                                        {formatDate(dep.created_at)}
                                      </p>
                                    </div>
                                  </div>

                                  <div className="text-right shrink-0">
                                    <p
                                      className={`text-xs font-black ${
                                        isCredited
                                          ? 'text-emerald-600'
                                          : isPending
                                          ? 'text-amber-600'
                                          : isVoid
                                          ? 'text-rose-500 line-through'
                                          : 'text-slate-400'
                                      }`}
                                    >
                                      {dep.commission_amount > 0 ? `+${formatMoney(dep.commission_amount)} ETB` : '—'}
                                    </p>
                                    <span
                                      className={`text-[8.5px] font-black px-1.5 py-0.5 rounded-full inline-block ${
                                        isCredited
                                          ? 'bg-emerald-50 text-emerald-700'
                                          : dep.status === 'frozen_withdrawal'
                                          ? 'bg-orange-50 text-orange-700'
                                          : isPending
                                          ? 'bg-amber-50 text-amber-700'
                                          : isVoid
                                          ? 'bg-rose-50 text-rose-700'
                                          : 'bg-slate-100 text-slate-500'
                                      }`}
                                    >
                                      {isCredited
                                        ? isAm
                                          ? '10% ተሰጥቷል'
                                          : '10% Credited'
                                        : dep.status === 'frozen_withdrawal'
                                        ? isAm
                                          ? 'ወጪ በመጠባበቅ ላይ'
                                          : 'Withdrawal Pending'
                                        : isPending
                                        ? isAm
                                          ? '70% እየተጫወተ'
                                          : 'Needs 70% Play'
                                        : isVoid
                                        ? isAm
                                          ? 'ሳይጫወት ወጪ አድርጓል'
                                          : 'Withdrawn < 70%'
                                        : '1st Deposit Only'}
                                    </span>
                                  </div>
                                </div>

                                {/* 70% Play Requirement Progress Bar */}
                                {dep.status !== 'legacy_uncredited' && (
                                  <div className="space-y-1">
                                    <div className="flex justify-between text-[9px] font-bold text-slate-500">
                                      <span>
                                        {isAm ? 'የ70% ጨዋታ ግዴታ:' : '70% Play Progress:'}{' '}
                                        {formatMoney(dep.played_amount)} / {formatMoney(dep.required_play_amount)} ETB
                                      </span>
                                      <span className={dep.play_percent >= 100 ? 'text-emerald-600 font-black' : 'text-amber-600'}>
                                        {dep.play_percent}%
                                      </span>
                                    </div>
                                    <div className="w-full h-1.5 bg-slate-100 dark:bg-slate-800 rounded-full overflow-hidden">
                                      <div
                                        className={`h-full transition-all duration-300 ${
                                          isVoid
                                            ? 'bg-rose-400'
                                            : dep.play_percent >= 100 || isCredited
                                            ? 'bg-emerald-500'
                                            : 'bg-amber-400'
                                        }`}
                                        style={{ width: `${Math.min(100, dep.play_percent)}%` }}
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
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
