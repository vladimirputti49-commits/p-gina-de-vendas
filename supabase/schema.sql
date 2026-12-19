-- Schema do aplicativo de calistenia e nutrição (Supabase / Postgres).
-- Rode no SQL Editor do projeto Supabase (ou como migration).
-- Princípio: o cliente (anon/authenticated) nunca altera status de acesso.
-- Quem libera/revoga é a Edge Function do webhook da Cakto (service role).

create extension if not exists pgcrypto;

-- ---------------------------------------------------------------- profiles
create table if not exists public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  email text not null,
  height_cm numeric(5,1),
  weight_kg numeric(6,2),
  goal text not null default 'manter' check (goal in ('emagrecer','manter','ganhar_massa')),
  level text not null default 'iniciante' check (level in ('iniciante','intermediario','avancado')),
  activity text not null default 'leve' check (activity in ('sedentario','leve','moderado','alto')),
  access_status text not null default 'trial' check (access_status in ('trial','paid','revoked')),
  trial_started_at timestamptz not null default now(),
  paid_at timestamptz,
  cakto_order_id text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists profiles_email_idx on public.profiles (lower(email));

-- ------------------------------------------------- entitlements (por e-mail)
-- Compra aprovada antes do cadastro (ou com e-mail ainda sem conta) fica aqui.
-- Quando a conta é criada com esse e-mail, o trigger já nasce 'paid'.
create table if not exists public.entitlements (
  email text primary key,               -- sempre minúsculas
  status text not null check (status in ('paid','revoked')),
  cakto_order_id text,
  cakto_product_id text,
  updated_at timestamptz not null default now()
);

-- ------------------------------------------------------- eventos do webhook
-- Idempotência: mesmo pedido + evento + instante do fato só processa uma vez.
-- (chargeback revertido gera novo purchase_approved com paidAt novo, por isso
--  o instante faz parte da chave.)
create table if not exists public.webhook_events (
  id uuid primary key default gen_random_uuid(),
  cakto_order_id text not null,
  event text not null,
  occurred_at timestamptz not null,
  email text,
  product_id text,
  offer_type text,
  raw jsonb not null,
  processed_at timestamptz not null default now(),
  unique (cakto_order_id, event, occurred_at)
);

-- ------------------------------------------------------------------- logs
create table if not exists public.meal_logs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  log_date date not null default current_date,
  food_name text not null,
  grams numeric(8,2) not null check (grams > 0),
  kcal numeric(10,2) not null default 0,
  protein_g numeric(10,2) not null default 0,
  carbs_g numeric(10,2) not null default 0,
  fat_g numeric(10,2) not null default 0,
  created_at timestamptz not null default now()
);
create index if not exists meal_logs_user_date_idx on public.meal_logs (user_id, log_date);

create table if not exists public.workout_logs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  routine_name text not null,
  log_date date not null default current_date,
  created_at timestamptz not null default now()
);
create index if not exists workout_logs_user_date_idx on public.workout_logs (user_id, log_date);

create table if not exists public.weight_logs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  weight_kg numeric(6,2) not null check (weight_kg > 0),
  log_date date not null default current_date,
  created_at timestamptz not null default now()
);
create index if not exists weight_logs_user_date_idx on public.weight_logs (user_id, log_date);

-- ------------------------------------------------------------ acesso ativo?
-- Pago = vitalício. Trial = 3 dias a partir do cadastro. Revogado/expirado = sem escrita.
create or replace function public.has_active_access(p_user uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.profiles p
    where p.id = p_user
      and (
        p.access_status = 'paid'
        or (p.access_status = 'trial' and p.trial_started_at + interval '3 days' > now())
      )
  );
$$;
revoke all on function public.has_active_access(uuid) from public, anon;
grant execute on function public.has_active_access(uuid) to authenticated;

-- ------------------------------------------------------- trigger de cadastro
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_status text := 'trial';
  v_order text := null;
begin
  select e.status, e.cakto_order_id into v_status, v_order
  from public.entitlements e
  where e.email = lower(new.email);

  insert into public.profiles (id, email, access_status, trial_started_at, paid_at, cakto_order_id)
  values (
    new.id,
    lower(new.email),
    coalesce(v_status, 'trial'),
    now(),
    case when v_status = 'paid' then now() else null end,
    v_order
  )
  on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- --------------------------------------------------------------- updated_at
create or replace function public.touch_updated_at()
returns trigger language plpgsql as $$
begin
  new.updated_at = now();
  return new;
end;
$$;
drop trigger if exists profiles_touch on public.profiles;
create trigger profiles_touch before update on public.profiles
  for each row execute function public.touch_updated_at();

-- --------------------------------------------------------------------- RLS
alter table public.profiles enable row level security;
alter table public.entitlements enable row level security;
alter table public.webhook_events enable row level security;
alter table public.meal_logs enable row level security;
alter table public.workout_logs enable row level security;
alter table public.weight_logs enable row level security;

-- profiles: lê o próprio; atualiza só colunas de perfil (grant por coluna abaixo).
drop policy if exists "profiles_select_own" on public.profiles;
create policy "profiles_select_own" on public.profiles
  for select to authenticated using ((select auth.uid()) = id);

drop policy if exists "profiles_update_own" on public.profiles;
create policy "profiles_update_own" on public.profiles
  for update to authenticated
  using ((select auth.uid()) = id)
  with check ((select auth.uid()) = id);

revoke insert, update, delete on public.profiles from anon, authenticated;
grant select on public.profiles to authenticated;
grant update (height_cm, weight_kg, goal, level, activity) on public.profiles to authenticated;

-- entitlements e webhook_events: nenhum acesso do cliente.
-- (RLS ligado e nenhuma policy = só service role, que ignora RLS.)
revoke all on public.entitlements from anon, authenticated;
revoke all on public.webhook_events from anon, authenticated;

-- logs: dono lê sempre (dados preservados após o trial);
-- escreve/apaga só com acesso ativo (trial válido ou pago).
do $$
declare t text;
begin
  foreach t in array array['meal_logs','workout_logs','weight_logs'] loop
    execute format('drop policy if exists "%s_select_own" on public.%s', t, t);
    execute format('create policy "%s_select_own" on public.%s for select to authenticated using ((select auth.uid()) = user_id)', t, t);
    execute format('drop policy if exists "%s_insert_own_active" on public.%s', t, t);
    execute format('create policy "%s_insert_own_active" on public.%s for insert to authenticated with check ((select auth.uid()) = user_id and public.has_active_access((select auth.uid())))', t, t);
    execute format('drop policy if exists "%s_delete_own_active" on public.%s', t, t);
    execute format('create policy "%s_delete_own_active" on public.%s for delete to authenticated using ((select auth.uid()) = user_id and public.has_active_access((select auth.uid())))', t, t);
    execute format('revoke all on public.%s from anon', t);
    execute format('grant select, insert, delete on public.%s to authenticated', t);
  end loop;
end $$;
