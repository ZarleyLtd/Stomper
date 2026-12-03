-- Tap hints: a signed-in user taps along to a song in the app (the beat, each bar's "1", and the
-- time signature from a point on) to correct the analyser's beat grid. Sending one also queues the
-- song for re-analysis; the analyser uses the song's latest hint every time it analyses it.
-- Read and written only through the stomper-api Edge Function.

create table if not exists stomper.hints (
  id          bigint generated always as identity primary key,
  song_id     text not null references stomper.songs (id) on delete cascade,
  account_id  uuid references stomper.accounts (id) on delete set null,
  hint        jsonb not null,   -- { taps: [s], ones: [s], sigs: [[s, "6/8"]] } in the video's seconds
  created_at  timestamptz not null default now()
);

create index if not exists hints_song_idx on stomper.hints (song_id, created_at desc);

alter table stomper.hints enable row level security;
revoke all on all tables in schema stomper from anon, authenticated;
