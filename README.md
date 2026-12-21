# Kishindo Conservation Reserve — Guest Concierge App

Custom guest information and pre-arrival concierge web app built specifically for **Kishindo Conservation Reserve** (Free State, South Africa).

Faithfully styled after the official **Kishindo 2026–2027 Rack Rate Card** and **kishindowild.com**:
- **Palette**: Clean gallery white (`#FAF9F6`), Rate Card table header sand/taupe (`#E6E1D8`), sunset ochre sun disc (`#D37233`), African slate text (`#1F2421`), and Karoo sage (`#6E7860`).
- **Typography**: Refined Cormorant Garamond editorial serif italics paired with modern geometric Montserrat.
- **Suites**:
  - **Tibo (Suite 1)** — Wrap-around sun deck, daybed & private lounge.
  - **Ussuri (Suite 2)** — Canyon overhanging balcony, outdoor & indoor shower, daybed lounge.
  - **Zaria (Suite 3)** — Most secluded suite, private rockery, canyon overhang, outdoor & indoor shower.
- **Database**: Firebase Firestore with staff-only client access. Guest PIN verification and form saves run through Cloudflare Pages Functions; browser storage is only used for localhost development.
- **Exports & Downloads**:
  - **Download CSV**: Instant Excel/CSV export of all bookings and guest submissions.
  - **Download JSON**: Full data backup.
  - **Print / Save as PDF**: Beautiful print media stylesheet matching the Rate Card.
  - **1-Click Copy Operations Summary**: Formatted exactly for WhatsApp and lodge handover.
  - **1-Click Copy Outlook Email**: Pre-deposit & Post-deposit templates (auto-adjusts between Agent and Direct).

---

## 🚀 Deployment Guide

### Cloudflare Pages

Cloudflare Pages hosts the frontend and the guest API. Production deployment must use the GitHub Actions workflow so the `functions/` routes are published along with the site; a static drag-and-drop upload does not provide the guest API.

1. Sign up / Log in to [Cloudflare](https://pages.cloudflare.com) (free account).
2. Ensure the Pages project named `kishindo-guests` exists under **Workers & Pages**.
3. Add the GitHub Actions secrets listed below, then push to `main`. The workflow syncs the Firebase runtime credential to Cloudflare Pages before publishing.
4. **Done!** Cloudflare provides a free, instant SSL link:
   👉 `https://kishindo-guests-1kc.pages.dev`

The workflow sets the Cloudflare Pages runtime secret `FIREBASE_WORKER_SERVICE_ACCOUNT` from the matching GitHub Actions secret. Its value must be a service-account JSON for `kishindo-reserve` with only the Firestore data access role needed by the guest API (Cloud Datastore User). Do not use the Firebase deployment service account for this runtime secret.

Email notifications are optional and currently paused. Guest form saves continue normally when Resend is not configured, and the API response reports `notificationSent: false`. To enable notifications later, verify a domain you control in Resend, create an API key, then add `RESEND_API_KEY` as a Cloudflare Pages secret and set `RESEND_FROM_EMAIL` as a production variable. If configured email delivery fails, the response is retained and the guest is told that Reservations could not be notified.

---

### Firebase project setup

The Firebase project `kishindo-reserve` is already created. Its Firestore database is in the `eur3` Europe multi-region, starts with production-deny rules, and Email/Password Authentication is enabled. The registered web app is **Kishindo Guest Portal**. The project remains on the free Spark plan; the guest API does not use Firebase Functions.

Guest sessions are opaque random tokens; only their hashes are stored in Firestore. PIN attempts are rate-limited by hashed client IP, and guest data access is restricted to the booking suite associated with the validated PIN. Firestore client rules remain staff-only. Do not deploy with test-mode Firestore rules; deploy the checked-in rules with the Firebase CLI.

### GitHub live deployment

Every push to `main` deploys Firebase Hosting, Firestore rules/indexes, and publishes the frontend and Pages Functions to Cloudflare Pages. Add repository Actions secrets at **GitHub → KishindoGuestApp → Settings → Secrets and variables → Actions → New repository secret**:

- `FIREBASE_WEB_CONFIG_JSON`: the web app configuration object from **Firebase Console → Project settings → General → Your apps → Kishindo Guest Portal → SDK setup**.
- `FIREBASE_SERVICE_ACCOUNT`: a service-account JSON for project `kishindo-reserve` with Firebase deployment permissions. Do not paste this JSON into chat or commit it.
- `FIREBASE_WORKER_SERVICE_ACCOUNT`: a service-account JSON for project `kishindo-reserve` with the Cloud Datastore User role. The workflow syncs it to the Cloudflare Pages project; do not paste it into chat or commit it.
- `CLOUDFLARE_API_TOKEN`: a Cloudflare API token with permission to deploy Pages projects.
- `CLOUDFLARE_ACCOUNT_ID`: the account ID shown in the Cloudflare dashboard for the account that owns `kishindo-guests`.

The workflow stops with an error if required secrets are missing. Before testing sign-in, add `kishindo-guests-1kc.pages.dev` to **Firebase Console → Authentication → Settings → Authorized domains**. Email notifications are optional; add `RESEND_API_KEY` and `RESEND_FROM_EMAIL` in Cloudflare Pages only when email is enabled.

---

## 🔑 Access Details

- **Guest Access**:
  - Enter the suite PIN supplied by Reservations in `####-###` format (first 4 booking-ID digits, hyphen, and 3 random digits).
- **Lodge Staff Access**:
  - Sign in with an account created in Firebase Authentication and assigned an `admin` or `anchor` role.
  - No shared production password or staff PIN is configured. Local demo sign-in is restricted to localhost.
  - The first staff account and its `staff_users/{email}` role document must be created by an authorized Firebase project administrator.
