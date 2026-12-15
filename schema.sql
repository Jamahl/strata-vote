-- The whole database. The server runs this file on start, so a new install creates strata.db by itself.
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS meeting (
  id INTEGER PRIMARY KEY, token TEXT UNIQUE NOT NULL, code TEXT NOT NULL, name TEXT NOT NULL,
  basis TEXT NOT NULL CHECK (basis IN ('lot', 'entitlement')),
  status TEXT NOT NULL DEFAULT 'before' CHECK (status IN ('before', 'live', 'ended')),
  started_at TEXT, ended_at TEXT,
  timer_ms INTEGER NOT NULL DEFAULT 0, timer_since TEXT, -- time banked, plus when it last started if running
  current_item_id INTEGER REFERENCES item); -- the item the room is on, once live

CREATE TABLE IF NOT EXISTS person (
  id INTEGER PRIMARY KEY, meeting_id INTEGER NOT NULL REFERENCES meeting,
  token TEXT UNIQUE NOT NULL, name TEXT NOT NULL, present INTEGER NOT NULL DEFAULT 0,
  joined INTEGER NOT NULL DEFAULT 0,
  typed_name TEXT); -- what they typed when joining; name is the owner on the roll

CREATE TABLE IF NOT EXISTS lot (
  id INTEGER PRIMARY KEY, meeting_id INTEGER NOT NULL REFERENCES meeting,
  number TEXT NOT NULL, owner_id INTEGER NOT NULL REFERENCES person,
  entitlement REAL CHECK (entitlement > 0), -- only set when the meeting counts by entitlement
  UNIQUE (meeting_id, number));

CREATE TABLE IF NOT EXISTS item (
  id INTEGER PRIMARY KEY, meeting_id INTEGER NOT NULL REFERENCES meeting,
  title TEXT NOT NULL, details TEXT NOT NULL DEFAULT '',
  summary TEXT NOT NULL DEFAULT '', -- one sentence written by AI when the agenda came from a PDF
  options TEXT NOT NULL DEFAULT '[]', -- custom answers as JSON; empty means yes, no or abstain
  no_vote INTEGER NOT NULL DEFAULT 0, -- nothing to vote on, such as the close
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'open', 'closed')));

-- A proxy only exists once someone accepts the owner's link (holder_id set).
CREATE TABLE IF NOT EXISTS proxy (
  id INTEGER PRIMARY KEY, lot_id INTEGER UNIQUE NOT NULL REFERENCES lot,
  token TEXT UNIQUE NOT NULL, holder_id INTEGER REFERENCES person, accepted_at TEXT,
  declared INTEGER NOT NULL DEFAULT 0, -- 1 when the holder typed it, 0 when they used the owner's link
  review TEXT NOT NULL DEFAULT 'unchecked' CHECK (review IN ('unchecked', 'valid', 'invalid')));

CREATE TABLE IF NOT EXISTS vote (
  item_id INTEGER NOT NULL REFERENCES item, lot_id INTEGER NOT NULL REFERENCES lot,
  choice TEXT NOT NULL, -- yes, no, abstain, or the text of a custom answer
  person_id INTEGER NOT NULL REFERENCES person, proxy_id INTEGER REFERENCES proxy,
  PRIMARY KEY (item_id, lot_id));

-- Who moved and who seconded each item, and when. The name is kept as it was at the time.
CREATE TABLE IF NOT EXISTS motion (
  item_id INTEGER NOT NULL REFERENCES item, role TEXT NOT NULL CHECK (role IN ('mover', 'seconder')),
  name TEXT NOT NULL, at TEXT NOT NULL,
  person_id INTEGER REFERENCES person, -- empty when the manager typed the name
  PRIMARY KEY (item_id, role));
