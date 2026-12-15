# Strata Vote

A small web app for running strata AGMs. The AGM manager runs the meeting from one screen, and owners vote on their own phones.

## What it does

- **Set up:** type the agenda or read it from a PDF notice, paste the lot roll, and count by lot or by unit entitlement.
- **Join:** people enter a 4-digit meeting code, their name and lot. No accounts.
- **Proxies:** an owner can send a proxy link, or a holder can enter the lots they hold. Proxies count only if given before the meeting starts, and the manager can mark them invalid.
- **Vote:** one vote per lot, with Yes, No and Abstain or 2 to 10 custom answers. People see live counts once they have voted and can change their vote until it closes.
- **Run:** the manager is walked through each item, with a live vote board, mover and seconder, and a meeting timer.
- **Finish:** a summary with times, attendance and results.

## Run it

Needs Node.js 22.13 or later.

```bash
npm install
cp .env.example .env
npm start
```

Set `MANAGER_PASSWORD` in `.env` before starting. Creating a meeting asks for it.

Open http://localhost:4321. The terminal also prints the address for phones on the same wifi.

To read agendas from PDFs, add an Anthropic API key to `.env`. The PDF is sent to Anthropic's API to be read. Everything else works without a key.

```bash
npm test
```

## Database

SQLite, through Node's built-in `node:sqlite`. The server runs [`schema.sql`](schema.sql) on start, which creates `strata.db` beside it if needed. To start fresh, stop the server and delete `strata.db`.

| Table | Holds |
| --- | --- |
| `meeting` | Name, code, counting basis, status, timer and current item |
| `person` | Owners on the roll, proxy holders and guests |
| `lot` | Lot number, owner and unit entitlement |
| `item` | Agenda items, AI summary, custom answers and status |
| `proxy` | Who votes for a lot, and the manager's check |
| `vote` | One answer per lot per item |
| `motion` | Who moved and seconded each item, and when |

The schema only creates missing tables. If you change a column, existing databases need an `ALTER TABLE` by hand.

## Files

| File | Purpose |
| --- | --- |
| `server.js` | Starts the app |
| `app.js` | API, meeting rules and vote counting |
| `agendaPdf.js` | Reads a PDF notice into agenda items |
| `schema.sql` | Database schema in use today (SQLite) |
| `supabase/migrations/` | The same schema for Postgres, not in use yet |
| `HANDOVER.md` | Moving to Supabase and deploying to SiteGround |
| `public/` | The web pages, plain JavaScript with no build step |
| `*.test.js` | Tests |

## Deploying

Do not deploy this version to SiteGround yet: each deploy there would erase the SQLite database. [HANDOVER.md](HANDOVER.md) covers moving to Supabase first.

## Before using it for a real meeting

This is a prototype, built to run on one computer on a trusted network.

- One shared password protects creating meetings and reading PDFs. There are no personal logins: anyone with a manager or voter link can use it, and anyone with the code can join as a lot that has not joined yet.
- It serves plain HTTP. Put it behind HTTPS before putting it on the internet.
- `strata.db` holds names and votes. Back it up and keep it private. It is not in this repository.
