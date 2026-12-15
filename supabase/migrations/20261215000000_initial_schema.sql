-- Strata Vote on Postgres. Matches schema.sql (SQLite), with Postgres types, indexes and row level security.

-- Ids are integer, not bigint, because node-postgres returns bigint as a string.
create table meeting (
  id integer generated always as identity primary key,
  token text unique not null,
  code text not null,
  name text not null,
  basis text not null check (basis in ('lot', 'entitlement')),
  status text not null default 'before' check (status in ('before', 'live', 'ended')),
  started_at timestamptz,
  ended_at timestamptz,
  timer_ms double precision not null default 0, -- time banked so far
  timer_since timestamptz, -- when the timer last started, if it is running
  current_item_id integer -- the item the room is on, once live
);
-- Codes are unique among meetings that have not ended, so four digits never run out.
create unique index meeting_active_code on meeting (code) where status <> 'ended';

create table person (
  id integer generated always as identity primary key,
  meeting_id integer not null references meeting,
  token text unique not null,
  name text not null, -- the owner on the roll
  typed_name text, -- what they typed when joining
  present boolean not null default false,
  joined boolean not null default false
);
create index on person (meeting_id);

create table lot (
  id integer generated always as identity primary key,
  meeting_id integer not null references meeting,
  number text not null,
  owner_id integer not null references person,
  entitlement double precision check (entitlement > 0), -- only set when the meeting counts by entitlement
  unique (meeting_id, number)
);
create index on lot (owner_id);

create table item (
  id integer generated always as identity primary key,
  meeting_id integer not null references meeting,
  title text not null,
  details text not null default '',
  summary text not null default '', -- one sentence written by AI when the agenda came from a PDF
  options text not null default '[]', -- custom answers as JSON; empty means yes, no or abstain
  no_vote boolean not null default false, -- nothing to vote on, such as the close
  status text not null default 'pending' check (status in ('pending', 'open', 'closed'))
);
create index on item (meeting_id);
alter table meeting add foreign key (current_item_id) references item;
create index on meeting (current_item_id);

-- A proxy only exists once someone accepts the owner's link (holder_id set).
create table proxy (
  id integer generated always as identity primary key,
  lot_id integer unique not null references lot,
  token text unique not null,
  holder_id integer references person,
  accepted_at timestamptz,
  declared boolean not null default false, -- true when the holder typed it, false when they used the owner's link
  review text not null default 'unchecked' check (review in ('unchecked', 'valid', 'invalid'))
);
create index on proxy (holder_id);

create table vote (
  item_id integer not null references item,
  lot_id integer not null references lot,
  choice text not null, -- yes, no, abstain, or the text of a custom answer
  person_id integer not null references person,
  proxy_id integer references proxy,
  primary key (item_id, lot_id)
);
create index on vote (lot_id);
create index on vote (person_id);
create index on vote (proxy_id);

-- Who moved and who seconded each item, and when. The name is kept as it was at the time.
create table motion (
  item_id integer not null references item,
  role text not null check (role in ('mover', 'seconder')),
  name text not null,
  at timestamptz not null,
  person_id integer references person, -- empty when the manager typed the name
  primary key (item_id, role)
);
create index on motion (person_id);

-- Supabase also serves the public schema over its own web API. With row level security on and no
-- policies, that API can read nothing. The app connects as the table owner, which is not affected.
alter table meeting enable row level security;
alter table person enable row level security;
alter table lot enable row level security;
alter table item enable row level security;
alter table proxy enable row level security;
alter table vote enable row level security;
alter table motion enable row level security;
