-- Add 'inviter' (and preserve 'system_player') to public.users role check constraint
ALTER TABLE public.users DROP CONSTRAINT IF EXISTS users_role_check;

ALTER TABLE public.users ADD CONSTRAINT users_role_check CHECK (
  role = ANY (
    ARRAY['admin'::text, 'worker'::text, 'inviter'::text, 'user'::text, 'system_player'::text]
  )
);
