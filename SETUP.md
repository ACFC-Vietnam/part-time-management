# ACFC Part-time Request 2.0 – setup and go-live runbook

_Prepared 15/12/2026 · Owner: Luan Le · Target go-live 01/01/2027 (requests, approval, TA, dashboard) · Attendance + payroll early Feb 2027_

## What is in this package
| Folder | What it is |
|---|---|
| `site/` | The website. It keeps the approved Phase 1.0 screens and adds the 2.0 workflow. Hosted on GitHub Pages. |
| `supabase/migrations/` | Database: tables, access rules, all server logic (`0001`–`0017`; apply `0016` on its own before `0017`). |
| `supabase/functions/admin-users/` | Edge Function: create accounts, reset passwords, bulk store PINs (Admin only). |
| `apps-script/` | Google-side sync: stores, part-timers and open full-time requests hourly, nightly mirror/backup, one-off RRT import, "Đồng bộ ngay" endpoint. |
| `test/` | Local test kit: 149 database scenarios, 12 import/mirror checks, and a 70-step browser walkthrough per device. |

## Where data lives
- **Supabase (Singapore, free plan):** stores, part-timers (MSNV, name, city, phone, **last 4 of CCCD only**), accounts, tickets, slots, assignments, inbox.
- **Google:** full CCCD, bank info and addresses (PT DB), plus the **Mirror** spreadsheet, which is rebuilt every night. The mirror is the backup and the Vertical-style export for Pivot/Looker/Finance and the Timesheet Calculator. Share it with HR / C&B only.
- **Website:** holds no secrets. The publishable key is public by design. Every action is checked inside the database (role, team, ownership).

---

## Step 1 — Supabase account (Luan, ~10 min)
1. Sign up at supabase.com with **hrcommunication@acfc.com.vn** and create a free organization named "ACFC".
2. In Claude, reconnect the Supabase connector to that account.
3. Tell Claude when this is done. Claude then:
   - creates the project `acfc-parttime` in **ap-southeast-1 (Singapore)**
   - applies migrations `0001`–`0005` (and `0003` for the daily expiry job)
   - deploys `admin-users`
   - runs the security advisor and fills `site/config.js`
4. In the Supabase dashboard, open **Authentication ▸ Sign In / Providers** and turn **off** "Allow new users to sign up". Accounts are created only from the Admin page.
5. Create the first Admin:
   - Open **Authentication ▸ Users ▸ Add user ▸ Create new user**.
   - Email `luan.le@pt.acfc.internal`, a strong password, tick **Auto confirm**.
   - Claude then adds the Admin profile with one SQL line.
   - From then on, all accounts are made in the site (Admin ▸ Tài khoản).

> **Free-plan notes:**
> - The project pauses after 7 days with no use. Daily use and the hourly sync keep it awake.
> - The free plan has no automatic backups, so the nightly mirror is the backup.
> - Usage is well under the 500 MB database limit (estimate: < 100 MB per year).

## Step 2 — Apps Script sync (Luan, ~15 min)
1. Go to script.google.com ▸ **New project** as the account that can open RRT, Master File Setup and the PT DB. Name it "PTR 2.0 Sync".
2. Paste `apps-script/PtrSync.gs`. Under Project Settings, tick "Show appsscript.json" and paste `apps-script/appsscript.json`.
3. Under **Project Settings ▸ Script properties**, add:
   - `SUPABASE_URL` = `https://<ref>.supabase.co`
   - `SUPABASE_SECRET` = the **secret** key (Settings ▸ API Keys). Never put it in the website.
4. Run `ptrSetup` once and authorize. It creates the Mirror spreadsheet and the hourly + nightly triggers.
5. Run `syncHourly` once. Check that Admin ▸ Đồng bộ shows two ✓ lines with store and people counts.
   - People should be about 1,000+ verified, as in Phase 1.0.
   - If the verified count looks wrong, adjust `PTR.VERIFIED` at the top of the script.
6. **Deploy ▸ New deployment ▸ Web app**: Execute as **Me**, access **Anyone**. Paste the `/exec` URL into Admin ▸ Cài đặt ▸ `sync_url`. This enables the Đồng bộ ngay buttons.

## Step 3 — accounts and responsibilities (Luan / Admin, ~30 min)
> **Login names:** personal accounts (Admin, Manager, HRBP, TA Lead, TA, Finance/Audit, **Sale Project · Project Team**) use their **company email** (`@acfc.com.vn`; more domains can be added in Cài đặt ▸ `login_domains`). Shared PIN accounts keep short names: stores `st-0001`…, Marketing `dept-mkt`.
1. Admin ▸ Tài khoản ▸ **+ Thêm tài khoản** for:
   - HRBP, Manager, TA Leads
   - TAs, with their TA Lead set
   - Finance/Audit accounts
   - **Sale Project · Project Team** members (Operations): role "Người yêu cầu", type "Sale Project · Project Team", company email. Bulk import accepts the role "Project Team".
   - **`dept-mkt`** (Marketing, PIN)
   - Each gets a temporary password and must change it at first login.
2. Admin ▸ Tài khoản ▸ **Tạo tài khoản + PIN cho cửa hàng chưa có**. Download `store-pins.csv` (it is shown once) and send each store its PIN privately.
3. Admin ▸ **Ai phụ trách gì**:
   - Add rows request type × brand × region → TA. The Master V:X table is the starting point; Claude can pre-fill it once the TA accounts exist.
   - The page warns about any brand × region with no owner.
4. Admin ▸ **Sale Project**: add "Super Sale …" events when needed (off by default).

## Step 4 — website on GitHub Pages (Claude, once Luan says go)
1. Repo **`ACFC-Vietnam/parttime-request`** (public). Contents: the `site/` folder at the root, with `config.js` filled.
2. Settings ▸ Pages ▸ Deploy from branch `main`, folder `/` (root). The site URL becomes `https://acfc-vietnam.github.io/parttime-request/`.
3. Claude needs push access to the repo in this chat. Claude pushes only after Luan says go.

## Step 5 — cut-over (31/12 → 01/01)
| When | What |
|---|---|
| 16–20/12 | Steps 1–4, then a test with real accounts (HRBP + 1 TA + 2 stores). |
| 21–27/12 | UAT with HRBP / TA. Fix list. Role guide PDF from the live screens. |
| 28–30/12 | Training, then store PINs go out with the guide. |
| **31/12 evening** | RRT Request Form frozen for dates ≥ 01/01. In Apps Script: run `importDryRun`, check the counts, then run `importFromRRT`. December stays on RRT and the old scripts. |
| **01/01** | Go-live. The RRT sheet is read-only history for January onward. |
| 01–07/01 | Soft launch: the RRT December flow stays as a safety net. |

**Timesheet Calculator fallback:** in `RosterSync.gs`, point the source ID to the **Mirror** spreadsheet. It uses the same tab name `[Master] Request Part-time - Vertical`, header row 4 and the same A–V columns, so January can still be built the old way if the February phase slips.

---

## Step 2b — full-time requests on part-time tickets (added 17/12)
Shows HRBP / Manager / Admin / TA Lead / TA how many full-time requests the store is still recruiting (`RRT Tracking – ACFC 2026` ▸ **NEW MASTER**, Hiring's Status = **Processing**).
1. Apply migration `0010_ft_open.sql`. If `0002_logic.sql` is ever re-run, re-run `0010` afterwards, because it replaces `ticket_json` and `pt_dash`.
2. In the **PTR 2.0 Sync** project, replace `PtrSync.gs` with the repo version. Do **not** add anything to the full-time file; its own `Code.gs` and `ExportWatchlist.gs` stay as they are.
3. Run `syncFullTime` once and approve the authorization prompt if asked. Then **Deploy ▸ Manage deployments ▸ Edit ▸ New version** so the Đồng bộ ngay button knows the new `fulltime` kind.
4. Check Admin ▸ Đồng bộ for a ✓ `fulltime` line, e.g. "147 FT đang tuyển · 145 khớp cửa hàng · không khớp: …".

**Rules:**
- 1 NEW MASTER row = 1 headcount; Req ID is not unique, so rows are counted.
- Rows link to stores by Store Name (case and spacing ignored). Unmatched names are kept in the total and listed in the sync message.
- Columns are found by **header name on row 3**. Renaming "Hiring's Status", "Store Name" or "Position Title" stops the sync with a clear error; the other columns are optional.
- Only store, position, level, type of hiring, dates, SLA and PIC are copied. Remark, Candidate Name and Staff Code stay in Google.
- **Late** = SLA Status "Late", or Std Close Date already passed. Days open are counted from Open Date (blank = "Chưa có Open Date").
- Each new ticket saves the count at submission (`ft_at_submit`; audit pools add up their stores). Imported RRT tickets have none. The Mirror shows it as "FT đang tuyển (lúc gửi)".

## Rules built in (decided 15/12)
- **Requests:**
  - Requests start from **tomorrow**.
  - **Urgent** = D+1 or D+2: orange warning, urgent reason required, "GẤP" badge sorted first, and a "% gấp" figure on the Dashboard.
  - Earlier dates: HRBP enters them in **Nhập bù** with an email reference, and they go straight to TA.
- **Approval:**
  - Any HRBP accepts or rejects the whole ticket. A reject needs a reason.
  - Pending days expire when their date passes.
  - The ticket expires when no future days are left. The daily job runs at 00:05.
- **Caps (17/12, Admin ▸ Cài đặt):**
  - `max_days_per_ticket` = **15** days per request, for requesters and HRBP Nhập bù. At 15 the other days and the quick-add buttons are disabled and the only message is “Cửa hàng chỉ được chọn tối đa 15 ngày cho mỗi yêu cầu.” (no suggestion to split; server says the same, `0015`).
  - `max_hours_month` = **94** hours per part-timer per calendar month, counted over every assignment on every ticket (shift length, overnight included). TA sees hours left per month on each candidate and on the chosen person; days that would go over are locked, and the server refuses them day by day.
- **Forgot PIN / password (17/12):** a "Quên…" link under every sign-in form sends a request to Admin (inbox alert + list in Admin ▸ Tài khoản with Đặt lại / Bỏ qua). The answer is the same whether or not the account exists; one request per login every 15 minutes.
- **Store usage on the ticket (18/12, `0014`):** HRBP, Manager and Admin see, for each month the ticket's days fall in, the part-time shifts the store has requested that month (people × days on its pending + approved tickets, this one included, after reductions) and what TA has assigned (active shifts and distinct part-timers). Shown on the request card and as a table in Chi tiết. An audit pool counts the audit pools sharing a store. TA and requesters do not get it. If `0002` or `0010` is re-run, re-run `0014` after.
- **Sale Project (18/12, `0016` + `0017`):** HRBP, Manager and Admin create Sale Projects in the HR tab **Sale Project** (name, dates, Tỉnh / Thành → region, địa điểm, on/off) and keep the shared position list (starts Cashier, Project Team). The **Project Team** (Operations, personal company email, login card "Sale Project · Project Team") requests part-timers for an open project and picks a position; dates must fall inside the project. These tickets have no store (label "project · location", brand `SP`, region from the city), go to HRBP for approval and to the TA who has a "Sale Project" row in Ai phụ trách gì. Stores and Marketing no longer see Sale Project. The month line on HR cards counts the project's own tickets. Re-run `0017` after re-running `0002`, `0009`, `0010`, `0011`, `0012` or `0014`.
- **Changes:** more headcount = a new ticket.
  - Requesters can reduce or cancel with a reason, but **not below the filled count**.
  - HRBP, Manager and Admin can reduce or cancel with a reason. This **releases** the people already assigned.
  - HRBP and the responsible TAs get an inbox alert.
- **Audit:** a **pool** of N people per day across up to 30 stores, **one region per ticket**, labelled "AUDIT POOL <city>".
- **Marketing:** Event Staff, one store per ticket (brand + city filter). Two **brand groups** (Admin ▸ Nhóm Marketing): users pick their group at login (default PIN 123456, changed at first login); each group only sees and requests its own brands (empty list = all brands).
- **Sale Project:** only during an enabled event, with dates inside the event.
- **Roles:**

  | Role | Sees | Can do |
  |---|---|---|
  | Admin | everything | everything, plus Admin |
  | Manager | everything | assigns |
  | HRBP | everything | approves/rejects, enters backdates, reduces/cancels — no assigning |
  | Manager (16/12) | everything | also approves/rejects like HRBP |
  | TA Lead | their team's scope | assigns for the team |
  | TA | the team's scope | assigns own rows only |
  | Requester | own tickets | creates, reduces, cancels |

- **TA assignment, two ways (17/12):** in “Ca cần xếp”, **Theo ca** lets a TA tick open days on any cards in their scope (several stores and shifts), then pick one part-timer, check each slot (✓, time clash or over the monthly hours) and save them in one go. **Theo người** starts from the part-timer and lists only open slots in scope with no time clash and within the hours cap (the rest can be shown, with the reason). “Chi tiết / sửa người” on a card still opens the per-request screen for changes and removals.
- **Assignment checks:** a person can't overlap another shift (overnight shifts included), can't be added twice, and can't take a slot that is already full.
- **Passwords:** self-serve **Đổi mật khẩu / PIN**; forgotten ones go to Admin through "Quên…" on the sign-in screen. A change is forced at first login and after an Admin reset. PINs are 6 digits; HR passwords are at least 8 characters.
- **Notifications:** in-site only (bell + Việc cần làm), refreshed every 60 s. No email yet.

## Known limits / next
- The Edge Function and Apps Script were checked for syntax and tested through a local stand-in, not yet on live Supabase/Google. They are verified at Step 1–2.
- Brute-force protection on 6-digit PINs relies on Supabase Auth rate limits. Store PINs should be changed if they leak.
- February phase: scan upload + attendance per slot (store machine first, then same-mall fallback; audit pool = any listed store), Ops verify, payroll export built on the Google side (bank info stays in Google).
