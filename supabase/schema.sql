-- Run this in the Supabase SQL Editor after replacing both email placeholders.
-- These policies make the diary readable/writable only by the two listed parents.

create table if not exists public.daily_records (
  day date primary key,
  payload jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

create table if not exists public.family_settings (
  id text primary key check (id = 'shared'),
  payload jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

alter table public.daily_records enable row level security;
alter table public.family_settings enable row level security;

grant select, insert, update, delete on public.daily_records to authenticated;
grant select, insert, update, delete on public.family_settings to authenticated;

drop policy if exists "Parents can access family diary days" on public.daily_records;
create policy "Parents can access family diary days"
  on public.daily_records
  for all
  to authenticated
  using (
    lower(coalesce(auth.jwt() ->> 'email', '')) in (
      lower('PARENT_EMAIL_1'),
      lower('PARENT_EMAIL_2')
    )
  )
  with check (
    lower(coalesce(auth.jwt() ->> 'email', '')) in (
      lower('PARENT_EMAIL_1'),
      lower('PARENT_EMAIL_2')
    )
  );

drop policy if exists "Parents can access family settings" on public.family_settings;
create policy "Parents can access family settings"
  on public.family_settings
  for all
  to authenticated
  using (
    lower(coalesce(auth.jwt() ->> 'email', '')) in (
      lower('PARENT_EMAIL_1'),
      lower('PARENT_EMAIL_2')
    )
  )
  with check (
    lower(coalesce(auth.jwt() ->> 'email', '')) in (
      lower('PARENT_EMAIL_1'),
      lower('PARENT_EMAIL_2')
    )
  );
