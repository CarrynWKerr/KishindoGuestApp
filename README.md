# Kishindo Conservation Reserve — Guest Concierge App

Custom guest information and pre-arrival concierge web app built specifically for **Kishindo Conservation Reserve** (Free State, South Africa).

Faithfully styled after the official **Kishindo 2026–2027 Rack Rate Card** and **kishindowild.com**:
- **Palette**: Clean gallery white (`#FAF9F6`), Rate Card table header sand/taupe (`#E6E1D8`), sunset ochre sun disc (`#D37233`), African slate text (`#1F2421`), and Karoo sage (`#6E7860`).
- **Typography**: Refined Cormorant Garamond editorial serif italics paired with modern geometric Montserrat.
- **Suites**:
  - **Tibo (Suite 1)** — Wrap-around sun deck, daybed & private lounge.
  - **Ussuri (Suite 2)** — Canyon overhanging balcony, outdoor & indoor shower, daybed lounge.
  - **Zaria (Suite 3)** — Most secluded suite, private rockery, canyon overhang, outdoor & indoor shower.
- **Database**: Supabase Postgres and Supabase Auth with staff-only row-level security. Guest PIN verification and form saves run through Cloudflare Pages Functions; browser storage is only used for localhost development.
- **Exports & Downloads**:
  - **Download CSV**: Instant Excel/CSV export of all bookings and guest submissions.
  - **Download JSON**: Full data backup.
  - **Print / Save as PDF**: Beautiful print media stylesheet matching the Rate Card.
  - **1-Click Copy Operations Summary**: Formatted exactly for WhatsApp and lodge handover.
  - **1-Click Copy Outlook Email**: Pre-deposit & Post-deposit templates (auto-adjusts between Agent and Direct).

---

## Deployment and Supabase Setup

The new empty Supabase version is live at [https://kishindo-guests-1kc.pages.dev](https://kishindo-guests-1kc.pages.dev). The original URL, [https://kishindo-guests.pages.dev](https://kishindo-guests.pages.dev), still serves the older Firebase-backed build because the configured Cloudflare credentials deploy to a different account. Existing Firebase bookings and guest responses were intentionally not imported, and the Firebase project is left untouched. To move the new version to the original URL, use Cloudflare credentials for the account that owns that Pages project.

### Configured Supabase project

A separate Supabase project named `kishindo-guests` is configured in `eu-west-1` at `https://umhymzzbmwodqmthmego.supabase.co`. It is separate from `safari-guest`, which was not modified. The initial schema and RLS migration has been applied and recorded in the migration history.

Email/password authentication is enabled. The Supabase **Site URL** is `https://kishindo-guests.pages.dev`; the allowed redirects include `https://kishindo-guests.pages.dev/staff.html` and `http://localhost:8000/staff.html`.

Create the first staff user under **Authentication → Users**, then add their admin profile in the SQL Editor:

   ```sql
   insert into public.staff_users (id, email, name, role)
   select id, lower(email), 'Reservations Admin', 'admin'
   from auth.users
   where lower(email) = lower('your-staff-email@example.com');
   ```

### Optional import of legacy data

The initial deployment is empty. If historical Firebase bookings and guest responses are needed later, export and verify them first. With `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` set in a trusted local shell, import a JSON backup using:

```bash
npm run import:supabase-backup -- /path/to/backup.json
```

The importer upserts records and does not clear existing Supabase data. Never commit or share the service-role key. The Firebase project and its data are left untouched.

### GitHub Actions deployment

Every push to `main` publishes the frontend and Pages Functions to the configured Cloudflare Pages project. The Supabase URL, publishable key, service-role key, and database password are configured as repository Actions secrets. The current Cloudflare token and account-ID secrets publish to `kishindo-guests-1kc.pages.dev`; replace them with credentials for the original Pages project account to move the app to `kishindo-guests.pages.dev`.

The deployment workflow syncs both the Supabase URL and service-role key to the Cloudflare Pages server environment. It verifies the live guest PIN endpoint after deployment. Do not expose it in browser code or commit it. The deployment fails explicitly if required secrets are missing. Email notifications remain optional and paused; to enable them later, add `RESEND_API_KEY` as a Cloudflare Pages secret and `RESEND_FROM_EMAIL` as a production variable.

If configuring a different project, add these repository secrets under **GitHub → KishindoGuestApp → Settings → Secrets and variables → Actions**:

- `SUPABASE_URL`: the Supabase project URL (`https://<project-ref>.supabase.co`).
- `SUPABASE_ANON_KEY`: the Supabase publishable/anon key; this is embedded in the browser config.
- `SUPABASE_SERVICE_ROLE_KEY`: the Supabase server secret.
- `CLOUDFLARE_API_TOKEN`: a token authorized to deploy the original Pages project.
- `CLOUDFLARE_ACCOUNT_ID`: the account ID that owns `kishindo-guests.pages.dev`.

Run the local automated tests with `npm test`. The app uses local demo storage on `localhost` when no Supabase client configuration is present.

---

## 🔑 Access Details

- **Guest Access**:
  - Enter the suite PIN supplied by Reservations in `####-###` format (first 4 booking-ID digits, hyphen, and 3 random digits).
- **Lodge Staff Access**:
  - Sign in with a Supabase Auth account that has an `admin` or `anchor` row in `staff_users`.
  - No shared production password or staff PIN is configured. Local demo sign-in is restricted to localhost.
  - The first staff account and role row must be created by a Supabase project administrator.
