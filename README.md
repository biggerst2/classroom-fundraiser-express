# Classroom fundraiser (Express + SQLite)

## What it is

A small server-rendered web app I built in September 2025 for a shop that sells products through school classes and sports teams. A class leader sets up a fundraiser in three steps (organisation, class or team, leader email), gets an invite link for the pupils and an admin login by email. Pupils join with a name and password and register each sale (buyer, product, size, quantity). The leader's admin page lists pupils and sales, shows the total and the class's 33 percent share, and can remove pupils or sales. Every sale is also appended to a Google Sheet that the app creates per class. The app ran behind an e-commerce platform's app proxy, so all routes live under `/proxy/...`.

The user interface is in Swedish. Brand names are replaced by the placeholder "Example Shop".

## Architecture

- Node.js 20, Express 4 (`server.js`, about 650 lines), `express-session` for admin login, `cookie-parser` for the pupil cookie, `body-parser` for form posts.
- SQLite through `better-sqlite3` (`db.js`): tables `organizations`, `classes`, `students`, `sales`, created on start, plus in-place column migrations for fields added later (pupil password, admin password, spreadsheet id, buyer, size).
- Templating: a single `views/layout.html` and per-page views with `{{KEY}}` placeholders, filled by a ten-line `render()` function; no template engine.
- Email: Nodemailer over SMTP, configured from environment variables; if sending fails, the admin password is shown on the done page instead.
- Google Drive and Sheets: `googleapis` with a service account. One spreadsheet per class; header row on creation; one appended row per sale.
- Clean-up: if a new class has no sale within 14 days, an in-memory timer deletes its spreadsheet. A later sale recreates it.
- Ids: `nanoid` with an unambiguous alphabet, 22 characters for invite tokens, 8 for admin passwords.

Routes: `/health`; setup steps `GET /proxy/setup`, `POST /proxy/setup/org`, `POST /proxy/setup/class`, `POST /proxy/organizations`; pupil `GET|POST /proxy/join`, `GET|POST /proxy/sales`; admin `GET|POST /proxy/admin`, `POST /proxy/admin/remove_student`, `POST /proxy/admin/remove_sale`; development helpers `GET /proxy/debug/sales`, `GET /proxy/debug/students`; and a 301 redirect from old `/apps/klass/*` links.

## What I ran and what happened

The app worked as a prototype for the shop over a few days of development. I have no record of how much it was used in production and no automated tests, so beyond the prototype stage it is unvalidated.

While preparing this repository I found that the last committed `db.js` had its `CREATE TABLE` block replaced by a placeholder comment, which would fail on a fresh database. I restored the schema from the project's own earlier version of the file; the existing migrations then add the newer columns.

## Repository layout

```
server.js      routes, email, Google Sheets, inactivity timers
db.js          SQLite schema, migrations and queries
views/         layout and page templates (Swedish UI)
package.json   dependencies; package-lock.json pinned versions
```

## How to run

Node.js 20 or newer.

```
npm install
npm start          # http://localhost:3000/proxy/setup?shop=example
```

Environment variables (none are included):

- `SESSION_SECRET`: session signing secret.
- `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM`: outgoing mail.
- `GOOGLE_APPLICATION_CREDENTIALS`: path to your own Google service-account key with Drive and Sheets access. Without it, spreadsheet creation fails and is logged; the rest of the app still works.
- `DB_PATH`: SQLite file, default `data.sqlite` (created on first start).
- `LOGO_URL`: optional logo; the original assets are not included.
- `PORT`: default 3000.

## Limitations

- Passwords for pupils and admins are stored and compared in plain text; the code marks this as a prototype shortcut.
- The two `/proxy/debug/...` routes have no access control and list all sales or pupils; they must be removed or protected before any real use.
- Product names and prices are hard-coded in `server.js`.
- Values are inserted into HTML without escaping.
- The 14-day deletion timers live in memory and are lost on restart.
