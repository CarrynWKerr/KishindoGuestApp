# Kishindo Conservation Reserve — Administrator User Guide

**Portal URL:** `https://kishindo-guests.pages.dev/admin` (or `/administrator`)  
**Access Level:** `Admin Role` (Full Operations, Team & Reservation Governance)

---

## 1. Overview of the Admin Role
The **Admin Role** is designed for General Managers, Operations Directors, and Head of Reservations. Users with the Admin Role have full operational authority over the Kishindo Guest App, including:
- **Team Governance:** Creating team user accounts and assigning `Admin Role` or `Anchor Role`.
- **Full Booking Management:** Creating reservations, assigning suites, updating dates, and performing **permanent deletions**.
- **NightsBridge Import:** Importing batch booking sheets with automatic multi-room assignment and deduplication.
- **Reporting & Data Export:** Downloading complete multi-sheet operational Excel workbooks and JSON backup archives.

---

## 2. Accessing the Portal
1. Navigate to: **`https://kishindo-guests.pages.dev/admin`**
2. Enter your unique email address and password.
3. Click **Access Lodge Operations →**.
4. Upon signing in, your role indicator in the top header will display:  
   `[Your Name] · Admin Role` (highlighted with an amber badge).

> [!NOTE]
> Guests use `https://kishindo-guests.pages.dev/` with their Suite PIN in `####-###` format: the first 4 booking-ID digits, a hyphen, and a 3-digit code. Staff and Admins always access through `/admin` or `/administrator`.

---

## 3. Team Management & User Roles (Admin Only)

Only users authenticated with the **`Admin Role`** can access the **Manage Team** panel.

### Opening Team Management
In the top dashboard action bar, click **👥 Manage Team**.

### Active Team Members
The table displays all registered staff members with their full name, email, and assigned role badge:
- **`Admin Role`**: Full operational permissions + user management + permanent booking deletion.
- **`Anchor Role`**: Day-to-day operations (viewing, editing, NightsBridge importing, Excel export, and booking cancellation) without deletion or team administration privileges.

### Adding a New Team Member
1. Under **+ Add New Team Member**, enter:
   - **Full Name:** The team member's actual human name (e.g. `Sarah Jenkins`).
   - **Email Address:** Their unique login email (e.g. `sarah@kishindo.com`). Emails must be unique.
   - **Password:** Minimum 6 characters.
   - **Assigned Role:** Select either `Anchor Role` or `Admin Role`.
2. Click **Create Team User**.
3. If an account with that email already exists, the system prompts you to confirm before updating their details.

### Removing a Team Member
Click **Remove** next to the user row. You cannot remove your own active account.

---

## 4. Reservation Governance & Permanent Deletion

### Creating a New Booking Manually
1. Click **+ New Booking** in the dashboard.
2. Complete the booking details:
   - **NBID:** The NightsBridge Booking ID (or unique numeric reference).
   - **Booking Type:** Select `Direct` or `Agent`. If `Agent`, enter the Agent Name and Agent Email.
   - **Lead Guest Contact:** Full Name and Email Address.
   - **Dates:** Check-in and Check-out dates.
   - **Guests (Pax):** Total guest count (adults + children).
3. **Assign Suites & Bed Configurations:**
   - Suite 1: **Tibo** (Max 2 guests)
   - Suite 2: **Ussuri** (Max 3 guests)
   - Suite 3: **Zaria** (Max 2 guests)
   - Suite 4: **Guide's Room** (Max 2 guests — photographic tour guides)
   - Choose bed setup: `King Bed` or `Two Twin Single Beds`.
   - Each suite is automatically allocated a PIN with the first 4 booking-ID digits, a hyphen, and 3 random digits (or you may specify a custom PIN in the same format).
4. Click **Create Reservation**.

### Editing an Existing Reservation (Admin & Anchor)
1. From the dashboard list, click any reservation card to open the detail view.
2. Click **✏️ Edit Booking**.
3. Update any field: **NBID**, **Customer / Client Number**, dates, guest count, agent details, suite allocations/bed configs, PINs, extras, deposit/balance due dates, or notes.
4. Click **Save Changes**. (If NBID changes, all existing guest responses automatically migrate to the new NBID.)

### Cancelling vs. Permanent Deletion
- **Cancelling (`🚫 Cancel Booking`):** Available to both Admins and Anchors. Changes the booking stage to `Cancelled`. The booking remains in the registry for audit and rooming history.
- **Permanent Deletion (`🗑️ Delete Booking Permanently`):** **Admin Role only.**
  - Completely purges the booking document and all associated suite pre-arrival responses from the database.
  - An explicit confirmation dialogue displays the NBID and Guest Name before executing.
  - **Important:** Once deleted, this action cannot be undone.

---

## 5. NightsBridge Bulk Import (Direct `.xlsx` & `.csv`)

The importer natively processes **raw `.xlsx` / `.xls` workbooks exported directly from NightsBridge PMS** (no CSV conversion required), as well as comma-, semicolon-, or tab-delimited CSV data.

### How to Import
1. In the dashboard top bar, click **📥 Import NightsBridge (.xlsx / .csv)**.
2. Click the dropzone to select your **NightsBridge `.xlsx` report** directly (or upload/paste CSV).
3. Review the **Detected Spreadsheet Columns** preview showing which exact columns mapped to Booking ID (NBID), Customer/Client Number, Guest Name, Dates, Room, and Pax.
4. Click **Import Bookings**.

### Intelligent Parser Rules & Safeguards
- **Banner & Title Row Scanning:** Automatically scans past NightsBridge title/date banner rows to locate the true column header row, and skips summary/total footer rows cleanly.
- **Booking ID Priority (No Random IDs):** Prioritizes actual `Booking Number` / `Booking No` / `Booking ID` / `NBID` columns and ignores `Agent Ref`, `Property Ref`, or `Invoice No`. Rows without a real booking ID are never assigned fake random numbers.
- **Guest Name Extraction:** Captures full guest name columns (`Guest Name`, `Client`, `Customer`, `Booked By`) as well as split **`Title` + `First Name` + `Surname`** columns.
- **Customer / Client Number:** Recognizes `Customer Number`, `Client Number`, `Customer No`, `Client No`, `Customer ID`, `Client ID`, and `Guest Number` — captured alongside NBID, shown on booking cards & details, and exported in Excel/CSV.
- **Accurate Excel & Date Detection:** Converts native Excel date cells directly and excludes monetary columns (`Deposit`, `Total Amount`, `Paid to Date`) so payment figures are never parsed as checkout dates.
- **Children Included in Pax:** Sums `Adults + Children` automatically to capture the true total party size.
- **Multi-Room Deduplication:**
  - Multi-room bookings with the same NBID across multiple rows (e.g. Row 1: Ussuri, Row 2: Tibo) merge into a single reservation with multiple suites.
  - Exact duplicate rows (same NBID and same room) are skipped safely.

### Resetting Test Bookings Before Live Go-Live
- **Clear All Bookings (Admin Only):** Use the red **🗑️ Clear All Bookings** button in the top action bar to clear test/staging reservations and guest responses before importing live NightsBridge data (preserves team user accounts).

### Exact Importable NightsBridge CSV Columns
- **Booking ID (NBID):** `Booking Number`, `Booking No`, `Booking ID`, `NB Booking ID`, `NightsBridge Booking ID`, `NBID`, `BBID`, `Reservation No`, `Ref`
- **Customer / Client Number:** `Customer Number`, `Client Number`, `Customer No`, `Client No`, `Customer ID`, `Client ID`, `Guest Number`
- **Lead Guest Name:** `Guest Name`, `Client Name`, `Customer Name`, `Lead Guest`, `Contact Name`, `Full Name`, `Guest`, `Name`
- **Lead Guest Email:** `Guest Email`, `Client Email`, `Customer Email`, `Email`, `Mail`
- **Check-In Date:** `Check-in Date`, `Check-in`, `Arrival Date`, `Arrival`, `Start Date`, `From Date`, `From`, `Arr`
- **Check-Out Date:** `Check-out Date`, `Check-out`, `Departure Date`, `Departure`, `End Date`, `Depart Date`, `To Date`, `To`
- **Room / Suite:** `Room Name`, `Unit Name`, `Suite Type`, `Room Type`, `Room`, `Unit`, `Accommodation`, `Suite`
- **Adults & Children:** `Adults`, `Adult`, `Pax Adults` + `Children`, `Child`, `Kids`, `Infants`, `Pax Children` (or `Total Pax`, `Total Guests`, `Pax`)
- **Status:** `Booking Status`, `Status`, `State`
- **Agent Details:** `Agent Name`, `Agency Name`, `Agency`, `Agent`, `Source`, `Channel`, `Tour Operator`, `DMC`, `Agent Email`, `Agent Ref`

---

## 6. Email-Based Audit Trail & Operational Exports
- **Accountability & Audit Trail:** Every reservation creation (`createdBy`), NightsBridge import (`importedBy`), modification (`updatedBy`), and cancellation (`cancelledBy`) automatically stamps the operating user's login email address and timestamp, visible directly in each Booking Detail view and Excel exports.
- **Forgot Password:** On the `/admin` sign-in screen, click **Forgot password?** to trigger a reset email or guided admin password recovery.
- **Guest Login Portal in New Tab:** Clicking **Guest Login ↗** or **🔑 Go to Guest Suite Login ↗** opens in a separate browser tab so staff remain logged into Operations.

Admins can generate three real-time export formats from the dashboard:
1. **📊 Download Excel (`.xlsx`):** A comprehensive multi-sheet workbook including:
   - *Master Guest Registry:* All bookings, NBIDs, Customer Numbers, dates, contacts, audit emails, and statuses.
   - *Dietary & Medical Summary:* Crucial kitchen/chef requirements per suite.
   - *Arrivals & Logistics:* Arrival times, flight numbers, and road transfer details.
2. **⬇ Backup JSON:** Full machine-readable database backup containing all booking records and guest responses.
3. **🖨 Print This PDF:** Located inside any booking detail card, formatted cleanly for printing guest welcome packs.

---

## 7. Zero Data Deletion Policy & Live Maintenance
- **Data Integrity:** Never run scripts that delete records from the live database.
- **Clean State:** If you clear out test bookings, the app recognizes the clean state and will never re-inject demo bookings.
