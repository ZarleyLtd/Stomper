-- Songs waiting for the analyzer. A connected user queues a song from the app; every run of
-- analyzer\analyze.bat works through the queue, and saving the analysed song removes its entry.
-- Read and written only through the stomper-api Edge Function.

create table if not exists stomper.requests (
  song_id       text primary key check (song_id ~ '^[A-Za-z0-9_-]{11}$'),
  title         text not null default '',
  artist        text not null default '',
  requested_by  uuid references stomper.accounts (id) on delete set null,
  requested_at  timestamptz not null default now(),
  status        text not null default 'queued' check (status in ('queued', 'failed')),
  error         text,
  attempts      integer not null default 0
);

create index if not exists requests_requested_at_idx on stomper.requests (requested_at);

alter table stomper.requests enable row level security;
revoke all on all tables in schema stomper from anon, authenticated;
