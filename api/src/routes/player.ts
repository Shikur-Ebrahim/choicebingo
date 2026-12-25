import { Router } from 'express';
import crypto from 'crypto';
import { AuthRequest, validateTelegramAuth } from '../middleware/auth';
import { supabase } from '../services/supabase';
import { recordUserEvent } from '../services/eventNotifications';
import { getInviterSummary, onUserWithdrawalRequested } from '../services/inviterCommissions';

const router = Router();

function hashPinBuffer(pin: string): Buffer {
  return crypto.createHash('sha256').update(String(pin || '').trim()).digest();
}

function hashPinHex(pin: string): string {
  return hashPinBuffer(pin).toString('hex');
}

function verifyPinHash(pin: string, storedHex: string): boolean {
  try {
    if (!pin || !storedHex) return false;
    const expected = Buffer.from(storedHex, 'hex');
    const actual = hashPinBuffer(pin);
    if (expected.length !== actual.length) return false;
    return crypto.timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

router.get('/profile', validateTelegramAuth, async (req: AuthRequest, res) => {
  const { data } = await supabase.from('users').select('*').eq('telegram_id', req.telegramUser!.id.toString()).single();
  if (!data) { res.status(404).json({ error: 'Player not found' }); return; }
  if (data.status === 'inactive') {
    res.status(403).json({ error: 'Your account has been deactivated.' });
    return;
  }
  res.json({ player: data });
});

// GET /api/player/invited — returns all users invited by the current user with per-deposit 10% commission breakdown
router.get('/invited', validateTelegramAuth, async (req: AuthRequest, res) => {
  try {
    const telegramId = req.telegramUser!.id.toString();
    const summary = await getInviterSummary(telegramId);
    res.json(summary);
  } catch (err: any) {
    res.status(500).json({ error: err?.message || 'Failed to load invited users' });
  }
});

// GET /api/player/inviter/dashboard — complete Inviter role dashboard payload
router.get('/inviter/dashboard', validateTelegramAuth, async (req: AuthRequest, res) => {
  try {
    const telegramId = req.telegramUser!.id.toString();

    const [userRes, summary, methodsRes, withdrawalsRes, supportRes] = await Promise.all([
      supabase
        .from('users')
        .select('telegram_id, first_name, username, role, main_balance, bonus_balance, invited_reward, permissions')
        .eq('telegram_id', telegramId)
        .single(),
      getInviterSummary(telegramId),
      supabase
        .from('withdrawal_methods')
        .select('id, type, logo_url, min_withdrawal')
        .eq('is_active', true)
        .order('created_at', { ascending: true }),
      supabase
        .from('withdrawals')
        .select('id, amount, account_name, account_number, status, created_at, withdrawal_methods(type, logo_url)')
        .eq('telegram_id', telegramId)
        .order('created_at', { ascending: false })
        .limit(30),
      supabase
        .from('settings')
        .select('key, value')
        .in('key', ['support_username', 'group_link', 'channel_link']),
    ]);

    if (userRes.error || !userRes.data) {
      res.status(404).json({ error: 'User not found' });
      return;
    }

    const u = userRes.data;
    const perms = (u.permissions && typeof u.permissions === 'object') ? u.permissions : {};
    const supportRow = (supportRes.data || []).find((s: any) => s.key === 'support_username');

    res.json({
      user: {
        telegram_id: u.telegram_id,
        first_name: u.first_name,
        username: u.username,
        role: u.role,
        main_balance: Number(u.main_balance || 0),
        bonus_balance: Number(u.bonus_balance || 0),
        invited_reward: Number(u.invited_reward || 0),
      },
      summary,
      bank: perms.inviter_bank || null,
      has_pin: Boolean(perms.inviter_pin_hash),
      methods: methodsRes.data || [],
      withdrawals: withdrawalsRes.data || [],
      support_username: supportRow?.value || 'Choicebingosupport',
    });
  } catch (err: any) {
    res.status(500).json({ error: err?.message || 'Failed to load inviter dashboard' });
  }
});

// POST /api/player/inviter/bank-setup — save bank withdrawal method, account details, and PIN
router.post('/inviter/bank-setup', validateTelegramAuth, async (req: AuthRequest, res) => {
  try {
    const telegramId = req.telegramUser!.id.toString();
    const { method_id, account_name, account_number, pin, current_pin } = req.body;

    const cleanName = String(account_name || '').trim();
    const cleanNum = String(account_number || '').replace(/\D/g, '').trim();
    const cleanPin = String(pin || '').trim();
    const cleanCurrentPin = String(current_pin || '').trim();

    if (!method_id || !cleanName || !cleanNum) {
      res.status(400).json({ error: 'Bank method, account holder name, and account number are required.' });
      return;
    }

    const [{ data: user, error: uErr }, { data: method }] = await Promise.all([
      supabase.from('users').select('permissions').eq('telegram_id', telegramId).single(),
      supabase.from('withdrawal_methods').select('id, type, min_withdrawal').eq('id', method_id).eq('is_active', true).maybeSingle(),
    ]);

    if (uErr || !user) {
      res.status(404).json({ error: 'User not found' });
      return;
    }
    if (!method) {
      res.status(400).json({ error: 'Selected bank/wallet method is not active.' });
      return;
    }

    const prevPerms = (user.permissions && typeof user.permissions === 'object') ? user.permissions : {};
    const existingPinHash = prevPerms.inviter_pin_hash;

    if (existingPinHash) {
      if (!cleanCurrentPin || !verifyPinHash(cleanCurrentPin, existingPinHash)) {
        res.status(401).json({ error: 'Incorrect current PIN. Please enter your existing PIN to update bank details.' });
        return;
      }
      if (cleanPin && (cleanPin.length < 4 || cleanPin.length > 8)) {
        res.status(400).json({ error: 'New PIN must be 4 to 8 characters.' });
        return;
      }
    } else {
      if (!cleanPin || cleanPin.length < 4 || cleanPin.length > 8) {
        res.status(400).json({ error: 'Please set a 4 to 8 digit Withdrawal PIN.' });
        return;
      }
    }

    const inviterBank = {
      method_id: method.id,
      method_type: method.type,
      min_withdrawal: Number(method.min_withdrawal || 0),
      account_name: cleanName,
      account_number: cleanNum,
      updated_at: new Date().toISOString(),
    };

    const nextPerms = {
      ...prevPerms,
      inviter_bank: inviterBank,
      inviter_pin_hash: cleanPin ? hashPinHex(cleanPin) : existingPinHash,
    };

    const { error: updErr } = await supabase
      .from('users')
      .update({ permissions: nextPerms })
      .eq('telegram_id', telegramId);

    if (updErr) {
      res.status(500).json({ error: updErr.message });
      return;
    }

    res.json({ success: true, bank: inviterBank, has_pin: true });
  } catch (err: any) {
    res.status(500).json({ error: err?.message || 'Failed to save bank setup' });
  }
});

// POST /api/player/inviter/withdraw — direct PIN-verified withdrawal using saved bank account
router.post('/inviter/withdraw', validateTelegramAuth, async (req: AuthRequest, res) => {
  try {
    const telegramId = req.telegramUser!.id.toString();
    const { amount, pin } = req.body;
    const withdrawAmt = Number(amount || 0);
    const cleanPin = String(pin || '').trim();

    if (!withdrawAmt || isNaN(withdrawAmt) || withdrawAmt <= 0) {
      res.status(400).json({ error: 'Please enter a valid withdrawal amount.' });
      return;
    }

    const { data: user, error: uErr } = await supabase
      .from('users')
      .select('main_balance, first_name, username, permissions')
      .eq('telegram_id', telegramId)
      .single();

    if (uErr || !user) {
      res.status(404).json({ error: 'User not found' });
      return;
    }

    const perms = (user.permissions && typeof user.permissions === 'object') ? user.permissions : {};
    const bank = perms.inviter_bank;
    const pinHash = perms.inviter_pin_hash;

    if (!bank?.method_id || !bank?.account_number || !pinHash) {
      res.status(400).json({ error: 'Please set up your Bank Account & Withdrawal PIN first.' });
      return;
    }

    if (!cleanPin || !verifyPinHash(cleanPin, pinHash)) {
      res.status(401).json({ error: 'Incorrect PIN. Please check your Withdrawal PIN and try again.' });
      return;
    }

    // Check existing pending withdrawal
    const { data: pending } = await supabase
      .from('withdrawals')
      .select('id')
      .eq('telegram_id', telegramId)
      .eq('status', 'pending')
      .maybeSingle();

    if (pending) {
      res.status(400).json({ error: 'You already have a pending withdrawal request.' });
      return;
    }

    // Validate active method & min_withdrawal
    const { data: method } = await supabase
      .from('withdrawal_methods')
      .select('id, min_withdrawal, type')
      .eq('id', bank.method_id)
      .eq('is_active', true)
      .maybeSingle();

    if (!method) {
      res.status(400).json({ error: 'Saved withdrawal method is currently unavailable. Please update Bank settings.' });
      return;
    }

    if (withdrawAmt < Number(method.min_withdrawal || 0)) {
      res.status(400).json({ error: `Minimum withdrawal is ${method.min_withdrawal} ETB.` });
      return;
    }

    const currentBal = Number(user.main_balance || 0);
    if (currentBal < withdrawAmt) {
      res.status(400).json({ error: `Insufficient Main Balance (${currentBal} ETB available).` });
      return;
    }

    // Atomic deduction
    const newBalance = Number((currentBal - withdrawAmt).toFixed(2));
    const { data: updatedUser, error: dedErr } = await supabase
      .from('users')
      .update({ main_balance: newBalance })
      .eq('telegram_id', telegramId)
      .gte('main_balance', withdrawAmt)
      .select('main_balance')
      .single();

    if (dedErr || !updatedUser) {
      res.status(400).json({ error: 'Balance deduction failed. Please try again.' });
      return;
    }

    // Create withdrawal row
    const { data: withdrawal, error: insErr } = await supabase
      .from('withdrawals')
      .insert([{
        telegram_id: telegramId,
        method_id: method.id,
        amount: withdrawAmt,
        account_name: bank.account_name,
        account_number: bank.account_number,
        status: 'pending',
      }])
      .select('*, withdrawal_methods(type, logo_url)')
      .single();

    if (insErr) {
      await supabase.from('users').update({ main_balance: currentBal }).eq('telegram_id', telegramId);
      res.status(500).json({ error: insErr.message });
      return;
    }

    if (withdrawal?.id) {
      await onUserWithdrawalRequested(telegramId, withdrawal.id);
    }

    // Notify workers
    try {
      const { data: workers } = await supabase.from('users').select('telegram_id').eq('role', 'worker');
      const botToken = process.env.BOT_TOKEN;
      if (botToken && workers && workers.length > 0) {
        const safeUsername = (user.username || user.first_name || 'Inviter').replace(/[_*[\]]/g, '\\$&');
        const safeType = String(method.type || '').toUpperCase().replace(/[_*[\]]/g, '\\$&');
        const safeAccName = String(bank.account_name || '').replace(/[_*[\]]/g, '\\$&');
        const safeAccNum = String(bank.account_number || '').replace(/[_*[\]]/g, '\\$&');

        const message =
          `💸 *New Inviter Withdrawal Request!*\n\n` +
          `🌟 Inviter: @${safeUsername}\n` +
          `💰 Amount: *${withdrawAmt.toLocaleString('en-US')} ETB*\n` +
          `🏦 Method: *${safeType}*\n` +
          `📝 Name: *${safeAccName}*\n` +
          `🔢 Account: \`${safeAccNum}\`\n\n` +
          `👇 Please check the Admin Dashboard.`;

        for (const w of workers) {
          if (!w.telegram_id) continue;
          fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ chat_id: w.telegram_id, text: message, parse_mode: 'Markdown' }),
            signal: AbortSignal.timeout(3000),
          }).catch(() => {});
        }
      }
    } catch {}

    res.json({ success: true, withdrawal, main_balance: Number(updatedUser.main_balance || 0) });
  } catch (err: any) {
    res.status(500).json({ error: err?.message || 'Withdrawal failed' });
  }
});
// Fetch support contact and channel link from settings
router.get('/support-contact', validateTelegramAuth, async (req: AuthRequest, res) => {
  const { data: allSettings } = await supabase.from('settings').select('key, value');
  const getSetting = (k: string, def: string) => {
    const row = allSettings?.find(s => s.key === k);
    return row ? row.value : def;
  };

  res.json({
    username: getSetting('support_username', 'Choicebingosupport'),
    channel: getSetting('group_link', getSetting('channel_link', 'https://t.me/choicebingo')),
    group: getSetting('group_link', getSetting('channel_link', 'https://t.me/choicebingo')),
    announcement_message: getSetting('announcement_message', ''),
    announcement_max_views: parseInt(getSetting('announcement_max_views', '2'), 10)
  });
});

// GET /api/player/transfer/lookup â€” verify recipient before showing confirmation
router.get('/transfer/lookup', validateTelegramAuth, async (req: AuthRequest, res) => {
  const senderTelegramId = req.telegramUser!.id.toString();
  const recipient_id = (req.query.recipient_id as string || '').trim();
  if (!recipient_id) {
    res.status(400).json({ error: 'Recipient Telegram ID is required.' });
    return;
  }
  if (recipient_id === senderTelegramId) {
    res.status(400).json({ error: 'You cannot transfer to yourself.' });
    return;
  }
  const { data: recipient, error } = await supabase
    .from('users')
    .select('telegram_id, first_name, username')
    .eq('telegram_id', recipient_id)
    .maybeSingle();

  if (error || !recipient) {
    res.status(404).json({ error: 'Recipient not found. Please check the Telegram ID.' });
    return;
  }

  res.json({
    recipient_telegram_id: recipient.telegram_id,
    first_name: recipient.first_name || 'User',
    username: recipient.username || '',
  });
});

// POST /api/player/transfer â€” transfer main_balance between users
router.post('/transfer', validateTelegramAuth, async (req: AuthRequest, res) => {
  const senderTelegramId = req.telegramUser!.id.toString();
  const { recipient_telegram_id, amount } = req.body;

  if (!recipient_telegram_id || !amount || Number(amount) <= 0) {
    res.status(400).json({ error: 'Recipient Telegram ID and a valid amount are required.' });
    return;
  }

  if (recipient_telegram_id === senderTelegramId) {
    res.status(400).json({ error: 'You cannot transfer to yourself.' });
    return;
  }

  const transferAmount = Number(amount);

  // Fetch sender balance
  const { data: sender } = await supabase
    .from('users')
    .select('main_balance, first_name, username')
    .eq('telegram_id', senderTelegramId)
    .single();

  if (!sender) { res.status(404).json({ error: 'Sender not found.' }); return; }
  if (sender.main_balance < transferAmount) {
    res.status(400).json({ error: `Insufficient main balance. You have ${sender.main_balance} ETB.` });
    return;
  }

  // Fetch recipient
  const { data: recipient } = await supabase
    .from('users')
    .select('main_balance, first_name, username')
    .eq('telegram_id', recipient_telegram_id)
    .single();

  if (!recipient) {
    res.status(404).json({ error: 'Recipient not found. Make sure the Telegram ID is correct.' });
    return;
  }

  // Deduct from sender
  const { error: senderErr } = await supabase
    .from('users')
    .update({ main_balance: sender.main_balance - transferAmount })
    .eq('telegram_id', senderTelegramId)
    .gte('main_balance', transferAmount);

  if (senderErr) { res.status(500).json({ error: 'Failed to deduct balance. Please try again.' }); return; }

  // Add to recipient
  const { error: recipientErr } = await supabase
    .from('users')
    .update({ main_balance: recipient.main_balance + transferAmount })
    .eq('telegram_id', recipient_telegram_id);

  if (recipientErr) {
    // Rollback sender
    await supabase.from('users').update({ main_balance: sender.main_balance }).eq('telegram_id', senderTelegramId);
    res.status(500).json({ error: 'Failed to credit recipient. Transfer rolled back.' }); return;
  }

  // Notify recipient and sender via Telegram bot
  try {
    const botToken = process.env.BOT_TOKEN;
    const senderDisplay = sender.username
      ? `@${sender.username.replace(/[_*[\]()~`>#+\-=|{}.!\\]/g, '\\$&')}`
      : (sender.first_name || 'Someone').replace(/[_*[\]()~`>#+\-=|{}.!\\]/g, '\\$&');
    const recipientDisplay = recipient.username
      ? `@${recipient.username.replace(/[_*[\]()~`>#+\-=|{}.!\\]/g, '\\$&')}`
      : (recipient.first_name || 'User').replace(/[_*[\]()~`>#+\-=|{}.!\\]/g, '\\$&');
    
    if (botToken) {
      // Notify Recipient
      await fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chat_id: recipient_telegram_id,
          text: `💸 *You received a transfer!*\n\n👤 From: ${senderDisplay}\n💰 Amount: *${transferAmount.toLocaleString('en-US')} ETB*\n\n✅ Added to your Main Balance.`,
          parse_mode: 'Markdown'
        })
      });

      // Notify Sender
      await fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chat_id: senderTelegramId,
          text: `📤 *Transfer Sent Successfully!*\n\n👤 To: ${recipientDisplay}\n💰 Amount: *${transferAmount.toLocaleString('en-US')} ETB*\n\n✅ Deducted from your Main Balance.`,
          parse_mode: 'Markdown'
        })
      });
    }

    // In-app notification for Recipient
    recordUserEvent(recipient_telegram_id, {
      id: `transfer_rcv_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
      type: 'transfer',
      title: `Transfer Received (+${transferAmount.toLocaleString('en-US')} ETB)`,
      title_am: `ገንዘብ ደርሶዎታል (+${transferAmount.toLocaleString('en-US')} ብር)`,
      message: `You received a transfer of ${transferAmount.toLocaleString('en-US')} ETB from ${sender.username ? '@' + sender.username : (sender.first_name || senderTelegramId)}. Added to your Main Balance.`,
      message_am: `ከ ${sender.username ? '@' + sender.username : (sender.first_name || senderTelegramId)} የ ${transferAmount.toLocaleString('en-US')} ብር ተላልፎልዎታል። ወደ ዋና ሂሳብዎ ገብቷል።`,
      amount: transferAmount,
      status: 'success',
      created_at: new Date().toISOString(),
    }).catch(console.error);

    // In-app notification for Sender
    recordUserEvent(senderTelegramId, {
      id: `transfer_sent_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
      type: 'transfer',
      title: `Transfer Sent (-${transferAmount.toLocaleString('en-US')} ETB)`,
      title_am: `ገንዘብ ተላልፏል (-${transferAmount.toLocaleString('en-US')} ብር)`,
      message: `You transferred ${transferAmount.toLocaleString('en-US')} ETB to ${recipient.username ? '@' + recipient.username : (recipient.first_name || recipient_telegram_id)}. Deducted from your Main Balance.`,
      message_am: `የ ${transferAmount.toLocaleString('en-US')} ብር ለ ${recipient.username ? '@' + recipient.username : (recipient.first_name || recipient_telegram_id)} አስተላልፈዋል። ከዋና ሂሳብዎ ተቀንሷል።`,
      amount: transferAmount,
      status: 'warning',
      created_at: new Date().toISOString(),
    }).catch(console.error);
  } catch (e) { console.error('Notify error:', e); }

  res.json({
    success: true,
    recipient_name: recipient.first_name || recipient.username || 'User',
    amount: transferAmount
  });
});



// Helper to check if a date matches allowed weekend bonus days (0=Sunday, 6=Saturday, etc.) in Ethiopian time
export function isWeekendBonusDay(dateInput?: string | Date, allowedDaysJson?: string): boolean {
  if (!allowedDaysJson) return false;
  try {
    const days = typeof allowedDaysJson === 'string' ? JSON.parse(allowedDaysJson) : allowedDaysJson;
    if (!Array.isArray(days) || days.length === 0) return false;
    const d = dateInput ? new Date(dateInput) : new Date();
    const formatter = new Intl.DateTimeFormat('en-US', { timeZone: 'Africa/Addis_Ababa', weekday: 'short' });
    const dayStr = formatter.format(d);
    const map: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
    const dayNum = map[dayStr] !== undefined ? map[dayStr] : d.getDay();
    return days.includes(dayNum);
  } catch {
    return false;
  }
}

// Helper to get Ethiopian date string YYYY-MM-DD
export function getEthiopianDateStr(dateInput?: string | Date): string {
  const d = dateInput ? new Date(dateInput) : new Date();
  const formatter = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Addis_Ababa', year: 'numeric', month: '2-digit', day: '2-digit' });
  return formatter.format(d);
}

export default router;
