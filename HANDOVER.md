# Handover: move the database to Supabase, then deploy to SiteGround

Written 15 December 2026.

**The goal:** Strata Vote running on SiteGround from this GitHub repository, with its data in Supabase Postgres.

**Where it stands:** the app works locally on SQLite. The Postgres schema is written and tested, but the app does not use it yet. No Supabase project or SiteGround project exists.

**Do not deploy the SQLite version to SiteGround.** Every deploy there makes a new build folder, so `strata.db` and every vote in it would be lost on the next push.

## Order of work

1. Create the Supabase project and load the schema.
2. Prove SiteGround can reach it (a small test, before the main work).
3. Port `app.js` from SQLite to Postgres.
4. Set the manager password.
5. Deploy, then run the checks at the end.

## 1. Create the Supabase project

- **Organization:** the owner decides this. Free plans allow two active projects. In a paid organization, each extra project costs about US$10 a month for compute.
- **Region:** Sydney (`ap-southeast-2`), close to the users. Pick a SiteGround data centre near it too.
- **Password:** set a strong database password and store it in a password manager. Do not put it in this repository or in chat.
- **Schema:** load [`supabase/migrations/20261215000000_initial_schema.sql`](supabase/migrations/20261215000000_initial_schema.sql), either with `supabase link` and `supabase db push`, or by pasting it into the SQL editor. If you paste it, the CLI will not know it has been applied.

Things to know:

- **Free projects pause** after about a week of low activity, and someone has to resume them by hand. AGMs are occasional, so use a paid plan before real meetings, or check the project is awake well before each one.
- **Transferring it later** works if the person doing it owns the source organization and is a member of the target one, using the same login. Disconnect any Supabase GitHub integration first. The project URL and keys stay the same. See [Transfer a project](https://supabase.com/docs/guides/platform/project-transfer).
- **Row level security is on with no policies, on purpose.** The browser never talks to Supabase. Only this server does, as the table owner. Do not add policies or put a Supabase key in `public/`.

## 2. Connect

Use the **session pooler** string from the dashboard's **Connect** button (port 5432). Put it in `DATABASE_URL`, in `.env` locally and in SiteGround's environment variables when live.

- The direct connection is IPv6 only without a paid add-on.
- SiteGround [lists 5432 as open](https://www.siteground.com/kb/which_ports_are_open_on_siteground_shared_servers) for outgoing connections on shared servers. Port 6543, the transaction pooler, is not on that list.
- That page predates SiteGround's Node.js hosting, so **test it first**: deploy a tiny app that runs `select 1`. If it fails, SiteGround's own PostgreSQL works with the same port and schema.

## 3. Port the app

All SQL is in `app.js`. Use [`pg`](https://node-postgres.com) and replace SQLite completely; do not keep both. Then delete `schema.sql`, the `strata.db` path in `server.js`, and the `node:sqlite` import.

### Mechanical changes

| Now | Postgres |
| --- | --- |
| `get`, `all`, `run` are synchronous | All return promises, so every helper and route that uses them becomes `async`. Express 5 passes rejected promises to the error handler. |
| `?` placeholders | `$1`, `$2`, … |
| `lastInsertRowid` | `RETURNING id` |
| `changes` | `rowCount` |
| `0` and `1` for `present`, `joined`, `declared`, `no_vote` | `boolean`. Fix `present = 1`, `joined = 1`, `declared = 1`, the `Number(...)` conversions, and `COALESCE(proxy.review = 'invalid', 0)`. |
| Times stored as ISO text | `timestamptz`. `pg` returns `Date` objects, and `Date.parse(date)` drops milliseconds. Set a type parser that returns ISO strings, and the rest of the code stays as it is. |
| `req.params.id` passed straight to SQL | A non-number is an error in Postgres. Validate it and return 404. |

`options` stays as JSON text because the code compares it as a string.

### Two people at once

This is the part most likely to go wrong. Today each request runs start to finish without interruption, because SQLite calls are synchronous. With `await`, two requests can interleave: two people could claim the same lot, or a vote could land just after voting closed.

- For every request that changes a meeting, open a transaction, lock the meeting with `SELECT … FROM meeting WHERE id = $1 FOR UPDATE`, then do the checks and the writes inside it.
- A transaction must use one client from `pool.connect()` for all its queries, and release it in `finally`. Calling `pool.query` inside a transaction runs outside it.
- The checks currently sit before `transaction(...)` in most routes. They need to move inside.
- Creating a meeting has no row to lock. If two pick the same code, the `meeting_active_code` index rejects one. Retry with a new code.

### Connection settings

- Create one `Pool` for the app, with `max` around 10.
- Handle `pool.on('error')`. Without it, a dropped idle connection stops the whole process.
- Verify the server: download the certificate from Supabase's database settings and pass it as `ssl: { ca }`. Leave `sslmode` out of the URL, because `pg` lets it override the `ssl` option. Do not use `rejectUnauthorized: false`.

### Load

Each open page asks for updates every 1.5 seconds, and each attendee update runs 6 queries. Fifty attendees is about 200 queries a second, each now crossing the network. Share one loaded copy of a meeting between requests, dropping it on every write and after about a second. This works because the app runs as one process. Test with 50 simulated attendees before a real meeting.

### Tests

`npm test` covers the meeting rules through the API and should pass with the same expectations. Only `createApp(':memory:')` and its setup need to change. Run them against a real Postgres, with a clean database for each test, and add two:

- two people claiming the same lot at the same moment: one succeeds
- a vote sent at the same moment voting closes: either counted or refused, never saved after the close

## 4. Set the manager password

Creating a meeting and reading a PDF need a shared password, checked on the server. Set it as `MANAGER_PASSWORD`. Get the value from the owner; it is not in this repository. Without it, nobody can create a meeting.

- Ten wrong tries from one address block that address for 15 minutes. That slows guessing but does not stop someone using many addresses, so a longer password is safer on the public internet. Any text works.
- Entering it lasts 12 hours. Sign-ins are kept in memory, so a deploy asks managers for it again. Meetings already created are not affected.
- It does not protect existing meetings. Anyone with a manager link can run that meeting.

## 5. Deploy to SiteGround

Every plan supports Node.js. Create the project in **Client Area > Websites > Node.js Projects > New Project > Import Git repository**, and give SiteGround's GitHub app access to `strata-vote` only.

| Setting | Value |
| --- | --- |
| Framework preset | Express |
| Branch | `main` |
| Node version | 22 (22.13 or later) or newer |
| Package manager | npm |
| Build command | None. There is no build step. |
| Start | `npm start`, which runs `server.js` |
| Environment variables | `DATABASE_URL`, `MANAGER_PASSWORD`, `ANTHROPIC_API_KEY` |

- Do not set `PORT`. SiteGround handles it.
- **Use a new Anthropic key.** The development one was shared in a chat and should be revoked.
- The first build runs before you can add variables, so expect it to fail. Add them, then deploy again.
- Every push to `main` goes live and restarts the app. Pause auto-deploy on meeting days.

Already handled in the code:

- **Caching:** SiteGround's proxy stores API replies that have no `Cache-Control` header, which would freeze live votes. Everything under `/api` now sends `no-store`.
- **Startup:** `server.js` starts whichever way the host runs it, including through a symlink.
- **Visitor addresses:** the limit on wrong meeting codes uses the visitor's address, not the proxy's. This assumes the proxy is on a private address. If everyone gets blocked together, adjust `trust proxy` in `app.js`.

### Check before a real meeting

- [ ] Open `/new` in a private window, and confirm it asks for the password.
- [ ] Create a meeting, redeploy, and confirm it is still there.
- [ ] Vote on two phones using mobile data, and confirm counts change within a few seconds.
- [ ] Upload a real PDF notice. Reading takes 30 to 40 seconds, so confirm the proxy does not time out.
- [ ] Enter 10 wrong codes on one phone, and confirm another phone on a different network can still join.
- [ ] Run the 50-attendee load test against the live site. SiteGround may also limit many phones sharing one venue's wifi.
- [ ] Open the Supabase security advisor. "RLS enabled, no policy" is expected. Nothing else should be.
- [ ] Confirm backups are running and that someone knows how to restore one.

## Not included

Meetings in the owner's local `strata.db` are test data and are not in this repository. Start Supabase empty unless the owner asks for them.

## Sources

- SiteGround: [creating a Node.js project](https://www.siteground.com/kb/create-node-js-project), [files lost on redeploy](https://www.siteground.com/blog/hosting-node-js-projects-with-siteground) (see the comments), [proxy caching](https://www.siteground.com/academy/deploy-nextjs-without-vercel)
- Supabase: [connecting](https://supabase.com/docs/guides/database/connecting-to-postgres), [project pausing](https://supabase.com/docs/guides/platform/free-project-pausing), [compute cost](https://supabase.com/docs/guides/platform/manage-your-usage/compute)
