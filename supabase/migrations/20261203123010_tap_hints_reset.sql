-- A song's tap hints are combined (newer taps win where they overlap). A hint sent after the user
-- pressed Clear in the tap panel starts over: hints before it are no longer used.
alter table stomper.hints add column if not exists reset boolean not null default false;
