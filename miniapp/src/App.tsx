import { useEffect, useRef, useState } from 'react';
import { MemoryRouter, Routes, Route, Link, useLocation, Navigate, useNavigate } from 'react-router-dom';
import { Gamepad2, Wallet, Trophy, User, Headphones, Gift } from 'lucide-react';
import WebApp from '@twa-dev/sdk';
import { useGameStore } from './store/gameStore';
import { t } from './lib/translations';

import Home from './pages/Home';
import Deposit from './pages/Deposit';
import Withdraw from './pages/Withdraw';
import Profile from './pages/Profile';
import Admin from './pages/Admin';
import Worker from './pages/Worker';
import BingoGame from './pages/BingoGame';
import AdminBingoGames from './pages/AdminBingoGames';
import AdminSystemPlayers from './pages/AdminSystemPlayers';
import Leaderboard from './pages/Leaderboard';
import Rewards from './pages/Rewards';
import Rules from './pages/Rules';
import { ErrorBoundary } from './components/ErrorBoundary';

// Show/hide Telegram's native Back button based on route depth
// Uses a stable ref so we NEVER register multiple onClick handlers
function TelegramBackButton() {
  const location = useLocation();
  const navigate = useNavigate();
  const navigateRef = useRef(navigate);
  navigateRef.current = navigate;

  const isRoot = location.pathname === '/' || location.pathname === '/admin' || location.pathname === '/worker' || location.pathname === '/super-admin' || location.pathname === '/inviter';

  useEffect(() => {
    if (!WebApp?.BackButton) return;

    // Single stable handler — registered once, never duplicated
    const handler = () => { navigateRef.current(-1); };

    if (isRoot) {
      WebApp.BackButton.hide();
      WebApp.BackButton.offClick(handler);
    } else {
      // Clear previous, then set fresh — prevents stacking
      WebApp.BackButton.offClick(handler);
      WebApp.BackButton.onClick(handler);
      WebApp.BackButton.show();
    }

    return () => { WebApp.BackButton.offClick(handler); };
  }, [isRoot]);

  return null;
}

function isInviterAccount(user: any): boolean {
  return user?.role === 'inviter' || (user?.role === 'user' && Boolean(user?.permissions?.is_inviter));
}

function Navigation() {
  const location = useLocation();
  const { user, isProfileOpen, setProfileOpen, language, isSuperAdmin } = useGameStore();

  // Hide the player bottom navigation if the user is an Admin, Worker, Inviter, Super Admin, or on Install page
  if (
    user?.role === 'admin' ||
    user?.role === 'worker' ||
    isInviterAccount(user) ||
    isSuperAdmin ||
    location.pathname === '/install' ||
    location.pathname === '/super-admin' ||
    location.pathname === '/inviter'
  ) {
    return null;
  }

  const navItems = [
    { path: '/', label: t[language].nav.games, icon: Gamepad2 },
    { path: '/deposit', label: t[language].nav.deposit, icon: Wallet },
    { path: '/leaderboard', label: t[language].nav.leaderboard, icon: Trophy },
    { path: '/rewards', label: t[language].nav.bonus, icon: Gift },
    { path: '#', label: t[language].nav.profile, icon: User },
  ];

  return (
    <div className="fixed bottom-0 left-0 right-0 bg-white dark:bg-slate-900 border-t border-slate-200 dark:border-slate-800 pb-safe z-40 transition-colors shadow-[0_-2px_10px_rgba(0,0,0,0.04)] dark:shadow-[0_-4px_20px_rgba(0,0,0,0.6)] select-none">
      <div className="flex justify-around items-center h-16">
        {navItems.map((item) => {
          const Icon = item.icon;
          const isProfileTab = item.icon === User;
          const isActive = isProfileTab ? isProfileOpen : (!isProfileOpen && location.pathname === item.path);
          
          return (
            <Link
              key={item.label}
              to={isProfileTab ? location.pathname : item.path}
              onClick={(e) => {
                if (isProfileTab) {
                  e.preventDefault();
                  setProfileOpen(true);
                } else {
                  setProfileOpen(false);
                }
              }}
              className={`flex flex-col items-center justify-center w-full h-full space-y-1 transition-all ${
                isActive
                  ? 'text-yellow-600 dark:text-yellow-400 font-bold scale-105'
                  : 'text-slate-400 dark:text-slate-500 hover:text-slate-600 dark:hover:text-slate-300'
              }`}
            >
              <Icon size={24} strokeWidth={isActive ? 2.5 : 2} />
              <span className="text-[10px] font-medium">{item.label}</span>
            </Link>
          );
        })}
      </div>
    </div>
  );
}

function RoleRouter() {
  const { user, loading, isSuperAdmin } = useGameStore();
  const isInsideTelegram = typeof window !== 'undefined' && Boolean(WebApp?.initData && WebApp.initData.length > 0 && !WebApp.initData.startsWith('pwa_phone='));

  if (isSuperAdmin && !isInsideTelegram) {
    return <Navigate to="/super-admin" replace />;
  }
  
  // Show spinner while user is loading (prevents blank flash)
  if (!user && loading) {
    return (
      <div className="h-screen flex flex-col items-center justify-center bg-white">
        <img src="/choicebingo-logo.png" alt="Choice Bingo" className="h-12 mb-4 object-contain animate-pulse" />
        <div className="w-8 h-8 border-3 border-amber-400 border-t-transparent rounded-full animate-spin"></div>
      </div>
    );
  }
  
  if (user?.role === 'admin') {
    return <Navigate to="/admin" replace />;
  }
  
  if (user?.role === 'worker') {
    return <Navigate to="/worker" replace />;
  }

  if (isInviterAccount(user)) {
    return <Navigate to="/inviter" replace />;
  }
  
  // Default user role sees the normal bingo home page
  return <Home />;
}

import AdminDepositMethods from './pages/AdminDepositMethods';
import AdminWithdrawalMethods from './pages/AdminWithdrawalMethods';
import AdminDeposits from './pages/AdminDeposits';
import AdminWithdrawals from './pages/AdminWithdrawals';
import AdminSettings from './pages/AdminSettings';
import AdminUsers from './pages/AdminUsers';
import AdminWorkers from './pages/AdminWorkers';
import AdminBroadcast from './pages/AdminBroadcast';
import AdminRewards from './pages/AdminRewards';
import AdminLoyaltyRewards from './pages/AdminLoyaltyRewards';
import AdminSupportVideos from './pages/AdminSupportVideos';
import AdminQrCode from './pages/AdminQrCode';
import InstallApp from './pages/InstallApp';
import SuperAdmin from './pages/SuperAdmin';
import InviterDashboard from './pages/InviterDashboard';

import DepositHistory from './pages/DepositHistory';
import WithdrawHistory from './pages/WithdrawHistory';
import Transfer from './pages/Transfer';
import Invite from './pages/Invite';
import InvitedPeople from './pages/InvitedPeople';
import BlockedScreen from './components/BlockedScreen';
import PwaPhoneModal from './components/PwaPhoneModal';

function SuperAdminNavigator() {
  const { isSuperAdmin, isPhoneModalOpen } = useGameStore();
  const location = useLocation();
  const navigate = useNavigate();
  const isInsideTelegram = typeof window !== 'undefined' && Boolean(WebApp?.initData && WebApp.initData.length > 0 && !WebApp.initData.startsWith('pwa_phone='));

  useEffect(() => {
    if (isSuperAdmin && !isInsideTelegram && !isPhoneModalOpen && location.pathname !== '/super-admin') {
      navigate('/super-admin', { replace: true });
    }
  }, [isSuperAdmin, isInsideTelegram, isPhoneModalOpen, location.pathname, navigate]);

  return null;
}

function getInitialEntries(): string[] {
  if (typeof window !== 'undefined') {
    const path = window.location.pathname || '';
    const search = window.location.search || '';
    if (path === '/install' || search.includes('install') || search.includes('pwa=1') || search.includes('qr=')) {
      return ['/install'];
    }
    if (path.startsWith('/admin')) {
      return [path];
    }
  }
  return ['/'];
}

function App() {
  const { user, fetchUser, subscribeToBalance, isDarkMode, isBlocked, setProfileOpen, isPhoneModalOpen, setIsPhoneModalOpen } = useGameStore();

  useEffect(() => {
    WebApp.ready();
    WebApp.expand();
    // Always start with profile closed (prevent persisted open state)
    setProfileOpen(false);

    // Apply dark mode on initial load
    if (isDarkMode) {
      document.documentElement.classList.add('dark');
    } else {
      document.documentElement.classList.remove('dark');
    }

    fetchUser();
  }, [fetchUser, isDarkMode, setProfileOpen]);

  // Real-time live balance synchronization: catches verified deposits & transfers instantly
  useEffect(() => {
    const unsub = subscribeToBalance();
    return () => {
      if (unsub) unsub();
    };
  }, [subscribeToBalance, user?.telegram_id]);

  if (isBlocked) {
    return <BlockedScreen />;
  }

  return (
    <MemoryRouter initialEntries={getInitialEntries()} initialIndex={0}>
      <TelegramBackButton />
      <SuperAdminNavigator />
      <div className="min-h-screen bg-slate-50 pb-20 font-sans text-slate-800">
        <ErrorBoundary><Routes>
          <Route path="/" element={<RoleRouter />} />
          <Route path="/install" element={<InstallApp />} />
          <Route path="/deposit" element={<Deposit />} />
          <Route path="/deposit-history" element={<DepositHistory />} />
          <Route path="/withdraw-history" element={<WithdrawHistory />} />
          <Route path="/transfer" element={<Transfer />} />
          <Route path="/bingo/live" element={<BingoGame />} />
          <Route path="/invite" element={<Invite />} />
          <Route path="/invited" element={<InvitedPeople />} />
          <Route path="/withdraw" element={<Withdraw />} />
          <Route path="/leaderboard" element={<Leaderboard />} />
          <Route path="/rewards" element={<Rewards />} />
          <Route path="/rules" element={<Rules />} />
          <Route path="/admin" element={<Admin />} />
          <Route path="/admin/bingo-games" element={<AdminBingoGames />} />
          <Route path="/admin/deposit-methods" element={<AdminDepositMethods />} />
          <Route path="/admin/withdrawal-methods" element={<AdminWithdrawalMethods />} />
          <Route path="/admin/deposits" element={<AdminDeposits />} />
          <Route path="/admin/withdrawals" element={<AdminWithdrawals />} />
          <Route path="/admin/settings" element={<AdminSettings />} />
          <Route path="/admin/rewards" element={<AdminRewards />} />
          <Route path="/admin/loyalty-rewards" element={<AdminLoyaltyRewards />} />
          <Route path="/admin/support-videos" element={<AdminSupportVideos />} />
          <Route path="/admin/users" element={<AdminUsers />} />
          <Route path="/admin/workers" element={<AdminWorkers />} />
          <Route path="/admin/broadcast" element={<AdminBroadcast />} />
          <Route path="/admin/qr-code" element={<AdminQrCode />} />
          <Route path="/admin/system-players" element={<AdminSystemPlayers />} />
          <Route path="/worker" element={<Worker />} />
          <Route path="/inviter" element={<InviterDashboard />} />
          <Route path="/super-admin" element={<SuperAdmin />} />
        </Routes></ErrorBoundary>
        <Profile />
        <Navigation />
        <PwaPhoneModal isOpen={isPhoneModalOpen} onClose={() => setIsPhoneModalOpen(false)} />
      </div>
    </MemoryRouter>
  );
}

export default App;

