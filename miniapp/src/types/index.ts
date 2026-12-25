export interface User {
  id: string;
  telegram_id: string;
  username: string;
  first_name: string;
  main_balance: number;
  bonus_balance: number;
  role: 'admin' | 'worker' | 'inviter' | 'user';
  status?: 'active' | 'inactive' | string;
  permissions?: Record<string, boolean>;
  total_games?: number;
  total_wins: number;
  total_stake?: number;
  invited_reward?: number;
}
