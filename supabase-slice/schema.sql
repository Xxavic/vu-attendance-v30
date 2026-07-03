-- ============================================================
-- VUSAP — Narrow-Slice Live Backend (Gate 3)
-- ------------------------------------------------------------
-- Two tables ONLY: live sessions and check-in records, for
-- presentation-purposes cross-device check-in. This is NOT the
-- full 16-table schema (that's Gate 4) — do not extend this file
-- to cover other app features. Run this whole file once in the
-- Supabase SQL editor (Dashboard -> SQL Editor -> New Query).
-- ============================================================

-- ------------------------------------------------------------
-- 1. TABLES
-- ------------------------------------------------------------

create table if not exists attendance_sessions (
  id                    uuid primary key default gen_random_uuid(),
  course_code           text not null,
  course_name           text not null,
  room                  text,
  lecturer_name         text not null,
  lecturer_auth_id      uuid not null references auth.users(id),
  started_at            timestamptz not null default now(),
  window_seconds        integer not null default 600,
  pin                   text not null,
  token                 text not null,
  token_rotate_seconds  integer not null default 30,
  active                boolean not null default true,
  created_at            timestamptz not null default now()
);

create table if not exists attendance_records (
  id                uuid primary key default gen_random_uuid(),
  session_id        uuid not null references attendance_sessions(id) on delete cascade,
  student_auth_id   uuid not null references auth.users(id),
  reg               text not null,
  name              text not null,
  programme         text,
  status            text not null check (status in ('present', 'late')),
  checked_in_at     timestamptz not null default now(),
  unique (session_id, student_auth_id) -- one check-in per student per session
);

-- Helpful indexes for the two access patterns the app actually uses:
-- "give me records for this session" and "has this student already checked in".
create index if not exists idx_records_session on attendance_records(session_id);
create index if not exists idx_sessions_active on attendance_sessions(active) where active = true;

-- ------------------------------------------------------------
-- 2. ENABLE ROW LEVEL SECURITY
-- ------------------------------------------------------------
-- RLS is on by default in Supabase for new tables via the dashboard,
-- but since this is a raw SQL script, enable it explicitly — an
-- RLS-less table is an open table, even for a demo slice.

alter table attendance_sessions enable row level security;
alter table attendance_records  enable row level security;

-- ------------------------------------------------------------
-- 3. POLICIES — attendance_sessions
-- ------------------------------------------------------------

-- Anyone authenticated can VIEW sessions. For this narrow slice there's
-- only ever 1-2 demo accounts, so "any authenticated user can see any
-- session" is an acceptable simplification — the real per-enrollment
-- scoping belongs in Gate 4/5, not here.
create policy "authenticated users can view sessions"
  on attendance_sessions for select
  to authenticated
  using (true);

-- Only the Lecturer who started a session can create it.
create policy "lecturer can create their own session"
  on attendance_sessions for insert
  to authenticated
  with check (lecturer_auth_id = auth.uid());

-- Only the Lecturer who owns a session can update it (end it, rotate the token).
create policy "lecturer can update their own session"
  on attendance_sessions for update
  to authenticated
  using (lecturer_auth_id = auth.uid())
  with check (lecturer_auth_id = auth.uid());

-- ------------------------------------------------------------
-- 4. POLICIES — attendance_records
-- ------------------------------------------------------------

-- A student can only ever insert a check-in record as themselves —
-- this is the core anti-spoofing rule for this slice: nobody can
-- check in on behalf of another student, even if they know their reg
-- number, because student_auth_id must match the authenticated user.
create policy "student can check in as themselves"
  on attendance_records for insert
  to authenticated
  with check (student_auth_id = auth.uid());

-- A student can view their own check-in records...
create policy "student can view their own records"
  on attendance_records for select
  to authenticated
  using (student_auth_id = auth.uid());

-- ...and a Lecturer can view all check-in records for a session they own
-- (this is what powers the live roster).
create policy "lecturer can view records for their own sessions"
  on attendance_records for select
  to authenticated
  using (
    exists (
      select 1 from attendance_sessions s
      where s.id = attendance_records.session_id
      and s.lecturer_auth_id = auth.uid()
    )
  );

-- ------------------------------------------------------------
-- 5. REALTIME
-- ------------------------------------------------------------
-- Enable Realtime replication on both tables so the app's Realtime
-- subscriptions (see supabase-slice/client.js) actually receive
-- change events. In the Supabase dashboard this is also toggleable
-- under Database -> Replication, but doing it here keeps it versioned.

alter publication supabase_realtime add table attendance_sessions;
alter publication supabase_realtime add table attendance_records;

-- ------------------------------------------------------------
-- 6. DEMO ACCOUNTS (create these via Supabase Auth, not SQL)
-- ------------------------------------------------------------
-- Do NOT create auth.users rows directly via SQL. Instead, in the
-- Supabase dashboard: Authentication -> Users -> Add User, create:
--   - one Lecturer demo account (e.g. lecturer.demo@vusap.test)
--   - one Student demo account (e.g. student.demo@vusap.test)
-- Copy their generated UUIDs — the app will need to know which UUID
-- is "the demo Lecturer" and which is "the demo Student" (see
-- supabase-slice/client.js CONFIG section).
