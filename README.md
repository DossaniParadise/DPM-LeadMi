# DPM LeadMi

One place to see how each store is staffed, how its labor is running, who the high-potential people are, and whether everyone's certifications are current. LeadMi is built on TrainMi and shares its database, so it covers everything TrainMi does.

It's plain static files with no build step: `index.html`, `labor.js`, `staffing.js`. Host it with GitHub Pages (Settings → Pages → Deploy from a branch → `main` / root) or any static host.

## Sign in

**Email code:** enter your username (the part of your work email before `@dossaniparadise.com`, which is already filled in); if that email is in FindMi, LeadMi emails you a 6-digit code (good for 10 minutes, 5 tries, at most 5 codes an hour). Enter it and you're signed in to Firebase on that device until you sign out. A GM's login (Burger King and C-store) is also signed out after 15 minutes without a tap, click, key or scroll, or with LeadMi closed (`checkIdle` in `index.html`). There are no passwords. The code is sent and checked by [`api/leadmi-login.js`](api/leadmi-login.js), which runs on Vercel in the **dpm-leadmi** project (it deploys this repository on every push to `main`; the page itself stays on GitHub Pages) and hands back a Firebase custom token for `dpm-trainmi`. Tests: `node --test tests/leadmi-login.test.js`.

**What the token says:** the server looks the person up in FindMi and signs their role and store numbers into the token (`lmRole`, `lmStores`). [`firestore.rules`](firestore.rules) reads those, so the database itself limits each person to their stores. Access lapses after 24 hours (`lmExp`) unless the page renews it, which it does on opening and every 6 hours. Each renewal checks FindMi again, so a store change shows up at the next renewal and someone removed from FindMi loses access within a day.

One-time setup:
1. Firebase console → **dpm-trainmi** → **Authentication** → **Get started** (no sign-in provider needs to be turned on; custom tokens just need Authentication enabled).
2. Firebase console → **dpm-trainmi** → Project settings → **Service accounts** → **Generate new private key**. It downloads a JSON file.
3. Vercel → **dpm-leadmi** → Settings → Environment Variables → add `LEADMI_SERVICE_ACCOUNT` (Production) with the whole contents of that JSON file, and `POSTMARK_TOKEN` (Production) with the Postmark server API token. Then redeploy. Delete the downloaded key file afterwards.

**Older sign-in:** `CODE_SIGNIN_ON` near the sign-in code in `index.html` still switches back to email + role password, but that sign-in only works while the database rules are open. Publish open rules first if you ever need it.

**Who can edit:** everyone is view only except Overwatch admins. An admin ticks individual people as editors in Settings → **People & access** (saved in `config/app` as `editors`). An editor can change certificates, talent notes and bench plans for the stores they can see. Comments don't need the tick: GMs, District Managers and Directors read and add them at their own stores, only on people below their own level (`comments.js`).

| Who | Sees | Can change |
|---|---|---|
| Admin for all stores (itsupport@, or anyone set to it in Settings → **People & access** → Admins) | every store | everything: FindMi sync, settings, labor imports, the admin list |
| Admin for the Burger Kings (claudia@) or the c-stores (rahim@) | those stores | certificates, talent, bench plans and staffing guide there, with pay (unless switched off) and home ZIPs; no uploads, sync or settings |
| Support / Viewer (FindMi Support Staff, or a `support`/`viewer` tier admin) | every store | nothing |
| Director | their stores | nothing, unless ticked as an editor |
| District Manager | their stores | nothing, unless ticked as an editor |
| General Manager (store email) | their store. At a C-store, one short page (`gmview.js`) | nothing, unless ticked as an editor (a C-store's page has nothing to edit) |

Talent and notes are only shown for people below your own level.

**Admins list:** ticks are saved at once in `config/admins` as `{ on: { email: true | false }, scope: { email: "all" | "bk" | "cstore" } }`. `scope` is which stores someone is admin for, by FindMi's store type: the server signs it into the token (`lmScope`) with the store numbers (`lmStores`), and a token whose scope no longer matches the list is refused. C-stores and car washes go by a code (`PQS05`, `STS`, `PCW01`), because both are numbered from 1; `cstore` covers both. The sign-in server gives the role, `firestore.rules` refuses an unticked admin right away even if their token still says admin, and their open page reloads into their FindMi role. FindMi's own `admins` list doesn't make anyone a LeadMi admin. A tick only counts while FindMi still lists the person (itsupport@, rahim@ and claudia@ don't depend on FindMi). itsupport@ can't be unticked, and nobody can untick themselves.

**Salaries:** admins, Directors and District Managers see what someone earns, each for their own stores, and GMs never do. Burger King and C-store cards show it the same way: an hourly rate, or "salary" with the yearly amount on hover. Settings → **People & access** → **Salaries** switches it off for everyone except itsupport@, who is also the only one who can change it. It's saved at once in `config/pay` as `{ admins: true | false }` (no document means on), and other admins' open pages reload. While it's off, a Director, a District Manager or an admin for some stores doesn't download pay at all, and because home ZIPs come in the same record, they get the saved closer-to-home list instead of miles on each person. An admin for every store has it hidden on screen only: their browser still needs pay rates to work out labor cost and save each store's copies.

**Company addresses only:** the server sends codes to, and renews access for, `@dossaniparadise.com` addresses and no others, whatever FindMi lists.

**No passwords are in this repository.** On first run the sign-in card shows *First-time setup*: an Overwatch admin enters each role password and the store-password prefix/suffix. Only a SHA-256 of each role password is saved (Firestore `config/auth`), and the browser remembers only that hash. Change them later in Settings → Sign-in passwords.

**Emailing someone their login:** Settings → *Email someone their login*. Pick a person or store from FindMi and LeadMi writes the email with the app link and how to sign in (with codes on, there's no password to send; before that, their password), then opens it in your email app or copies it. Store passwords are filled in automatically. Role passwords are only saved as a hash, so you type the role's password once; LeadMi checks it against the hash and doesn't save it. While a role password isn't set, the email says to sign in with the email alone.

The database enforces the store limits (see Database rules). It also enforces two finer limits: talent and notes about someone can't be read by people at or below that person's level, pay rates and salaries can't be read by a GM or the office roles, and employees' phone numbers and emails can't be read by anyone but admins.

## Tabs

**People**: the TrainMi hierarchy (VP → Directors → District Managers → stores → people), live from FindMi. Each card shows certification compliance, labor for the selected period (hours, OT %, cost, people on the clock) and high-potential counts. Click a person for their certificates and the **Talent & notes** panel: potential (High potential / Promotable / Develop), readiness, next role, and dated notes. Talent and notes are management-only and never appear in the employee self-service view.

**Labor**: hours, overtime, estimated labor cost and headcount by role (Crew, Hourly mgmt, Manager, Salaried mgmt) per store, grouped by District Manager. It includes hours by day, a per-store people list, and **Hires & departures**.

**C-stores** (`cstore.js`): C-stores and car washes, in the same tree as the Burger Kings, under the Director and District Manager FindMi gives them. The Nashville store is in FindMi but never in LeadMi (`GONE` in `cstore.js` and `api/leadmi-login.js`), and uploads that include it skip it. Their people and jobs come from the HR report, since they have no RTI punches; goals and hours say "No data yet" until C-store formulas are set. Their sales come from the C-store daily file and show on the Sales tab only (`cstore-sales.js`: transactions, money orders sold and inside sales for the last full week, the same week last year, eight weeks per store; lottery has no count in CStorePro, so it shows in dollars). Settings → Sales history takes that file too, and stops a file whose stores belong to the other business. Every week after that takes one report, CStorePro's Sales and Services Activity (Day report - Summary, by date, all stores), dropped just as it downloads: its Grocery column is TXBL + NonTXBL. The lottery and money order reports are optional, and leaving them out keeps what's saved. Several files can go in one drop with one Apply. One workbook can hold daily sales on one sheet and traffic by hour on another. An opened C-store uses Bench Plan's own boxes, cards and drawer (`csModel` and `csSheet` in `staffing.js`), without goals or open seats. Click someone for their code, mentor, comments and hire date, or drag them into High Potential, a small tag in the top right corner so it doesn't read like a job to fill (it stays in view during a drag). That's saved in `bench/cs_{code}_{name}`, by name because the copies Directors and District Managers read have no employee number; when someone changes C-store, an all-stores admin's browser moves it to the new store. "Consider Promoting?" uses C-stores' own cutoffs in `config/promo_cutoff` (`cstore`), and a job needs 10 people for one. They stay out of `storeIndex` and `LM.stores`, so no BK goal, average, forecast or total counts them. An all-stores admin's browser saves each C-store's people to `labor_hr_store/{code}` (names, jobs and dates; no pay or home ZIPs) for its Director and District Manager. C-store store logins can't sign in yet. Anyone with both kinds of stores gets an **All / Fast food / C-store** toggle on the tree (`org.js`): fast food is Burger King and Subway. It narrows what every tab's tree shows and adds up, never how a store is worked out.

**A C-store GM's page** (`gmview.js`): one page and no tabs: the next 7 days' transactions, punches to fix in Paycom, turnover, the store's traffic as a District Manager sees it (the newest full week, called last week only when it is, the transactions chart, 8 weeks), and the team. No suggested hours. Admins can see it with View as. Clock-in badges, auto-filled times, shifts without a manager, Coverage, are for District Managers and up, and `firestore.rules` keeps the punches and `_turnover` records from store logins. The list to fix and the turnover numbers are saved apart, in `sales_daily/{code}_fix`. Burger King GMs keep the tabs; `KINDS` in the file is the switch.
- Tests: `node --test tests/gmview.test.js`.

**Staffing**: GM / AGM / shift manager seats against Bench Planning targets, plus on-clock coverage (`staffing.js`). AGMs also count as team members toward the team member goal.

**C-store forecast** (`cstore-forecast.js`): the next 7 days on an opened C-store's Traffic tab, in transactions. It suggests no hours: C-stores have no staffing rule yet. The formula and how it was tested are at the top of the file.
- Needs daily transaction counts from the last 28 days (Sales → Import).
- Weather comes from `api/weather.js` on the Vercel project `dpm-leadmi`, which reads NOAA's public forecast. It is asked for a date only, never a store. Without it, the forecast uses counts alone and says so.
- Ice and snow only show a warning; they don't change the numbers.

**How much data an alert needs**: people, hours and labor alerts go by the latest 6 full weeks (Monday to Sunday) and need at least 4 of them, so one odd day or week doesn't alert. With less, LeadMi says there's too little to judge. A new problem therefore takes a few weeks to show. For clock-ins and shifts with no manager, one clean week still clears the badge. Short on purpose: this week's overtime watch, upcoming busy days, and the list of C-store punches with a missing time (30 days).

**Turnover** (`turnover.js`): a badge on each store in Bench Plan, from punches alone. Someone with no punches at any store for 6 weeks left on their last punch, so the period ends 6 weeks before the newest punches and goes back a year, or to where that kind of store's punches start (the badge says how long). A store whose own punches start later is scaled up to the same period, so every card shows the same average. The number is people who left ÷ the store's usual headcount. Salaried managers, moves between our stores, people who came back and people marked "still employed" aren't counted. Its color goes by the average of its own kind, Burger Kings or C-stores: green is up to 5 points over it, or anything under, yellow up to 8, red more. Stores with fewer than 4 people, under 4 weeks of punches, or no recent punches get no badge.
- Burger Kings use `labor_people`, already loaded, so no extra reads per store. An all-stores admin's browser saves the averages in `config/turnover_avg` (no names, no store numbers) for people who see only some stores.
- C-stores: after a punch upload, an all-stores admin's browser reads the period's `_punches` records once (about 40, and as many for time off) and saves each store's result in `sales_daily/{code}_turnover`, which everyone else reads for their own stores.
- Labor's "Left" (4 weeks) and "Check with GM" (2 weeks) come sooner than the badge's 6 weeks. Someone in between isn't in the badge's period yet.
- A District Manager's card adds their stores together, Burger Kings or C-stores: turnover, clock-ins, and how many stores have experience mostly on one shift. "No data yet" shows on a C-store card only when there are none of these.
- Tests: `node --test tests/turnover.test.js`.

**Auto-filled clock times** (`autofill.js`): HR can have Paycom fill in the same shift every day for certain people. An "Auto-filled?" tag on a person's card, with the reason on hover, marks someone with 8 or more shifts in the latest 6 weeks when at least 9 in 10 start at the same exact minute with both ends on a quarter hour, or (C-stores) have hours but no clock times. The store gets a tag when half its hours or more come from flagged people. District Managers, Directors and admins see it.
- `csteam.js` uses that same run for three more things Burger King has: each hourly person's usual shift, floaters, and salaried managers not clocking in. They're saved as `team` in the same record (names, stores, hours and days, never pay). Weekdays with no manager hours in Settings, and time off, don't count against a manager; Settings apply when the page is drawn.
- C-stores: found during the turnover run and saved in the same `sales_daily/{code}_turnover` record (names and the pattern), so there are no extra reads. Burger Kings: from the punches already loaded.
- Tests: `node --test tests/autofill.test.js`.

**District Manager, Director and company cards** (`dmcard.js`): every card has the same lines in the same order, and every line says good, medium or poor. Burger King has Hire, Open seats, Manager punches, Team punches, Turnover, Shifts and Hours; C-stores have Team punches, Turnover and Shifts, plus Manager punches on Bench Plan (`csteam.js`). The stores behind a line are on hover: by name on a District Manager's card, and by number under each District Manager or Director above that. A hover starts with the word, how many stores and what's wrong there, then lists them. It leaves out the cutoffs below. A line with nothing to judge yet says "No data yet".
- Open seats, Manager punches, Team punches, Shifts: good is no store, medium is some, poor is 2 or more stores that are at least a quarter of them. Team punches are also medium when some stores are fair, and Burger King shifts when experience is mostly on one shift.
- What a count means is on the line ("2 of 8 no manager", "5 of 28 miss a lot"), and the hover says it in full. Shifts: "no manager" is a shift with none on a quarter of its days or more, "short hours" is a store under its set manager hours, "uneven crews" is experience mostly on one shift.
- Hire: medium is anyone, poor is 3 or more people a store on average.
- Turnover: against the average for the same kind of store over the same period. Good is up to 5 points over it, or anything under; medium is up to 8; poor is more (`LIMIT` in `turnover.js`, the same for store badges).
- Hours: good is the green range (10% under to 3% over BK Ideal), medium is up to 5 points past it.
- At risk, ready to move up, consider promoting and closer to home are one quiet line at the bottom, on District Manager cards only.
- Shift managers (Burger King, on Bench Plan) is the last line: how many against the goal, with no word.
- Each line is a badge. On a card in the row, clicking it sorts that row; on the big card on top, it sorts the cards under it. Worst is first: by the word, then by the number behind it. Shift managers starts with the fewest against the goal. See Sorting stores.
- Tests: `node --test tests/dmcard.test.js`.

**Store cards** (`dmcard.js`, `lines`): one badge to a line, the same lines in the same order on every card, both divisions. Burger King: Hire, Manager punches, Team punches, Turnover, Shifts, Hours, Promote. C-stores: the same without Hire; Manager punches and Promote only on Bench Plan. Traffic: Transactions, Money orders and Lottery, each with a vs last year line under it. A line with nothing to say stays ("Good", "None", "No data yet"). Manager punches is poor when a GM isn't clocking in, fair when only an AGM isn't, and good when every salaried GM and AGM is; who it is shows on hover. Names and managers take the room of the tallest card in the row (`level` in `org.js`), so each line is at the same height on all of them. Ready and at risk go under the lines.

**Sorting stores** (`cardsort.js`): with a District Manager open, click any number on a store card, on any tab, and the stores shuffle into that order. First click is highest first, second is lowest first, third is the usual order. An arrow marks the number in use, and stores without it go last. The rest of the card still opens the store. Numbers are read off the cards, so new lines sort by themselves; where the words change with the number ("2 short", "✓ Staffed") the card carries `data-rank` (see the top of the file).
- C-store traffic (`cstore-sales.js`): transactions, money orders, lottery and each one against last year are badges. A day missing an hour or more of register data still counts: `csFill` in `sales.js` puts in the store's usual count for those hours, saves how much as `e`, and the week says "About". A day with too much gone is left out, and the card adds an average day for it. Days slow at every store, like Christmas, are judged against that slower pace. A line that can't fill in says why ("Not open then", "No counts then"). One store's money orders against last year are a count, not a percent, since a few either way would swing it wildly.
- Tests: `node --test tests/cardsort.test.js`.

**Clock-in badge** (`habits.js`): "Team punches: good", "fair" or "poor" on each store in Bench Plan, from the latest 6 full weeks (Monday to Sunday). It needs 4 weeks and 20 shifts. One good latest week (10 shifts or more, under 5% bad) brings it back to good. Each week's share is on hover. Everyone's shifts at the store count, managers' too; Manager punches (`clockin.js`, `csteam.js`) is only whether each salaried GM and AGM punches at all. A shift counts against the store when someone missed a clock-in or clock-out, a manager typed the time in, the hours have no clock times, or the times look auto-filled. RTI's "Import Failed" doesn't count. Poor is 15% of shifts or more, fair is 5% or more. A District Manager's card shows how many of their stores are poor; an opened store lists who and why. District Managers, Directors and admins see it.
- Burger Kings: from the punches already loaded. C-stores: worked out in the turnover run and saved in `sales_daily/{code}_turnover` (`clock`, with names), so there are no extra reads. Paycom's report doesn't mark punches that were already fixed, so C-stores show only the ones still open.
- Tests: `node --test tests/habits.test.js`.

**Hours and shifts without a manager** (`shiftlead.js`): one count for Coverage, the store's "No manager" flag and the District Manager's card. An hour has no manager when crew worked 30 minutes or more in it and GMs, AGMs and shift managers under 30. A shift has no manager when that's so for half its hours or more.
- The flag goes by full weeks, Monday to Sunday: no manager on a quarter of the days or more over the latest 6, with at least 4 weeks to go by. One clean week clears it. Coverage shows an average week of the same 6, red when the hours with no manager are 5% or more of the hours the store has people on; other dates can be picked for Burger Kings. The hour grid outlines an hour in red when it had no manager on 2 or more of that weekday and at least a quarter of them.
- Burger King shifts (`BK` in the file): breakfast 5 to 11 AM, lunch to 2 PM, snack to 5 PM, dinner to 9 PM, late night to 5 AM. C-stores: day, afternoon and night, from when each store's people clock in and out.
- It says "can't tell" when a manager's hours have no clock times, a clock-in or clock-out is missing, the times look auto-filled, or a manager in FindMi has no punches. A week with one of those isn't clean.
- C-stores: minutes by hour for the latest 49 days are worked out in the turnover run and saved in `sales_daily/{code}_turnover` (`lead`, no names). Burger Kings: from the punches already loaded.
- **Set manager hours** (Settings → Stores → Manager hours at C-stores, saved as `cstoreMgrHours` in `config/app`): per Director over C-stores, or per District Manager with no Director, either "Around the clock" (the rule above) or set hours for Monday to Friday, Saturday and Sunday. Any one store can have its own under "Stores that differ". With set hours, the flag, the District Manager's and Director's cards and Coverage only look at those hours: a day is short when managers were on for under 80% of its hours, and a day set to 0 never counts. The same quarter of the days, 6 weeks and clean week apply. Anyone not in the list gets `USUAL` in `cstore.js`: 10 hours Monday to Friday, 5 on Saturday, Sunday off, how every C-store runs. Coverage plans follow the same hours: a salaried seat keeps only that day's manager hours (the first ones of its shift), so Sunday has none and Saturday has 5, as plans load and as they save.
- When a GM usually starts comes from their own punches (the middle first clock-in, weekdays and Saturday). It's shown in Coverage and Settings and doesn't change the alert.
- Tests: `node --test tests/shiftlead.test.js`.

**Days and nights** (`shifts.js`): Bench Plan splits each Burger King hire count by shift ("Hire 5 team members: 4 for nights, 1 for days"), warns when the total is full but one shift is short by about 2 or more, and warns when our longest-serving people mostly work one shift. Person tiles say "Usually days", "Usually nights" or "Days and nights" (8 or more shifts; three quarters of their hours on one side of 4 PM). It comes from the latest 6 weeks of punches, so it's when people have worked, not when they're available.
- The split always adds up to Bench Plan's gap. Need by shift comes from the average week's labor hours by clock hour, less the manager hours the company runs on each shift. Someone who works both counts part in each. One person too close to call is "for either".
- The company's averages by shift are saved by an all-stores admin's browser in `config/hours_avg` (`sh`: averages only, no names), so everyone sees the same split.
- Experience is lopsided when one shift's share of hours by longest-serving people is at least 25 points below the other's and no more than half of it. GMs, AGMs and auto-filled clock times aren't counted.
- Longest-serving is a percentile, not a number of months: the top 25% (`EXP_PCT`) by time with us among our people in the same job in the same business, so Burger King team members, Burger King shift managers, C-store team members and C-store shift managers are four groups. It needs 5 people in a group. The Burger King cutoffs are worked out by an all-stores admin's browser and saved in `config/promo_cutoff` (`exp`, months only); the C-store ones go with each store's note.
- C-stores have no hiring goals yet, so they get only the experience note. Shift times come from when each store's people clock in and out. It's worked out in the turnover run and saved in `sales_daily/{code}_turnover` (`shift`, no names), so there are no extra reads. Time with us there counts from someone's first punch.
- No split or note for a store with under 28 days of punches, or where most people's usual shift isn't known.
- Tests: `node --test tests/shifts.test.js`.

**Not clocking in** (`clockin.js`): Bench Plan's first card counts salaried managers with no punches in 3 or more of the latest 6 full weeks (Mon–Sun), the latest one included, at the level you're on. It needs 4 weeks of punches. District Managers, Directors and admins see it; store logins and view-only office logins don't. Click it for the names. The badge on the cards goes up one level only: it's on the store and its District Manager's card, naming the managers, and not on a Director's or the company's. An all-stores admin also gets a notice under the header when LeadMi opens or new punches are uploaded; Hide lasts until the week or the names change.
- Salaried means every GM in FindMi, plus an AGM whose punches are `Mgmt Salary`. Nobody's pay is read, so no extra database rule is needed.
- An AGM who has never punched, someone with fewer than 3 full weeks since they were hired, someone who missed only 1 or 2 weeks, someone marked as left, and someone who has clocked in since are listed under "Check these" and not counted. A store with no punches that week is listed as having no data.
- Names that differ between FindMi and RTI (married name, second surname) are matched to an unclaimed salaried person at the same store who shares part of the name. The list says which name they clock in under.
- `LMClock.store(num)` gives each GM's and AGM's hours in an average week they worked. With no punches it gives 50 with `assumed: true`.
- Tests: `node --test tests/clockin.test.js`.

## Every pay period

Unlock editing, then go to Labor → **Import labor CSVs** and drop the new `TimePunches.csv` (plus `Payroll.csv` when you have it). The preview shows:
- the dates in the file; dates already saved are **replaced**, never doubled
- **new hires**: people punching for the first time
- **departures**: people who were active, have no punches since before this file starts, and aren't on this payroll
- **rehires** and **transfers** (home store = the store with the most hours)

Nothing is written until **Apply to database**. The first import is the baseline roster.

Either import screen takes any file LeadMi loads. A file dropped on the wrong one opens in the right one, right away if it came alone, or after **Apply** if the screen has files of its own.

## Sales, week by week

At C-stores the Sales tab is called **Traffic** (`tabName` in `org.js`) and shows transactions and money orders sold, as counts. The cards and an opened store also show lottery, online and instant together, in dollars, because CStorePro has no ticket counts; a GM's page leaves it out. On an opened store the week buttons sit under the next 7 days, right above the numbers they change. Inside sales and money order dollars are never shown but stay saved: they only help spot missing days and size holidays in the forecast. A week with no counts says so.

The Sales tab opens on this week (C-stores: the last full week with counts). Sales and traffic weeks run Sunday to Saturday (`weekOf` in `saleswhen.js`). Overtime, pay periods, clock-ins, turnover, BK Ideal and every people count, with the average week behind it, still go by Monday to Sunday. `saleswhen.js` holds the back and forward buttons: a week or a year at a time, back to the oldest sales loaded and up to a year ahead. The week stays picked as you move between Directors, District Managers and stores, and covers Burger Kings (`drawWeek` in `home.js`) and C-stores (`weekHtml` in `cstore-sales.js`). C-stores can also switch to whole calendar months against the same month last year, on every card and an opened store, whose table then has a row per month. Counts before June 2026 came by the week, so a week that crosses two months is split by each day's inside sales (`byDay` in `cstore-sales.js`) and the month says About.
- Another week shows its sales beside the same week last year and two years ago (364 and 728 days back, Sunday to Sunday), day by day. A week still to come has blank sales with the past years filled in. At one Burger King, weeks up to about 6 weeks ahead also get LeadMi's forecast and suggested labor in columns of their own, and past weeks get hours worked and BK Ideal hours where the Labor Variance report covers them.
- A Burger King's plan has a Daily / Weekly switch: the day by hour, or the week by day beside last year. The browser remembers the pick.
- Burger King's change counts only stores and days with sales in both years, and leaves out holidays. A total from fewer stores says so ("3 of 4 stores").
- C-stores compare only stores with every day in both weeks. A week still going is compared over the days loaded so far.
- Days that aren't loaded, closed days and sales that couldn't be read each say so.
- Tests: `node --test tests/saleswhen.test.js`.

## Sales history

Settings → **Sales history** → **Import sales data** loads the sales that LeadMi learns from to suggest labor. Drop either file; it's recognized by its columns:

- **Hourly sales** (RTI `Hourlysales.csv`: store × date × quarter-hour × channel). Plain `.csv` or gzip-compressed `.csv.gz`. The file is read in pieces, so the full two-year file (about 2 GB, or about 100 MB compressed) works in Chrome or Edge in under a minute.
- **Daily sales** (the RTI cash sheet `.xlsx`: one row per store per day).

The preview shows stores, dates, total sales and what will be replaced. It also flags problems:
- **Repeated rows:** skipped, so only one copy is kept.
- **Days with no real hourly detail:** the whole day sits in the 12:00 PM block, as with acquired stores before their POS cut over. These days are saved, but only their daily totals are used.
- **$0 or blank days:** left out, because they're closures or missing data, not slow days.
- **Days with exactly the same sales as the day before:** flagged as possible re-polled days.

Spreadsheets and Paycom reports are opened in a background worker (`LMReader` in `sales.js`), so a big one doesn't freeze the page. If the worker can't start, the page reads the file itself.

Load the full history once, then add the latest week whenever you like. Days already saved are replaced, never doubled. Writes go out in small batches, about 1,300 records for the full hourly history, which is well inside Firestore's free daily write limit. If the upload stops partway, **Resume** continues where it left off.

## Consider promoting and Could work closer to home (Bench Plan)

Two tiles at the top of **Bench Plan** count the people at the level you're looking at, and each opens the list of names. A name opens that person in their store.

- Promotions are for District Managers and up. A GM doesn't see Consider promoting, who's ready to move up, the readiness codes (R, R1, R2), or Promotable, readiness and next role on Certifications (`seesPromo`). High potential stays.
- **Consider promoting**: with the company longer than 90% of their peers, and their own store has an open seat above them (team member to shift manager, shift manager to AGM). "No Promotion now" takes someone off.
- **Could work closer to home** (`closer.js`; admins, District Managers and Directors): someone lives at least 15 miles closer to another store of the same brand that's short in their job, and their own store has more than it needs in that job (so a GM or AGM never shows, and nobody's store goes short). If a store can spare fewer people than have a suggestion, the tip says so. Someone past the 90% cutoff with no seat above them at their store, but one at a closer store, is listed as able to move up there. Their tile shows "📍 BK #26924 Corinth might want them", and the store's open seat shows who lives closer.

Home is the center of the ZIP code in the HR report and stores use their FindMi map position, so distances are rough straight lines, worked out in an admin's browser from `zips.js`; no ZIP or name is sent to an outside service. An all-stores admin's browser saves the result in `labor_home_store/{store}` (home ZIPs included, as the owner OK'd), which only that store's admins, District Manager and Director can read; GMs can't. Someone living 45+ miles from their store gets no suggestion until an all-stores admin presses **Yes, confirmed** (saved in `labor_hr/addr_ok` with who and when; it lapses if their ZIP or store changes). Those homes, and people with no home ZIP, are listed for admins in **Settings → Home ZIPs**, and names spelled differently in RTI and the HR report (Paycom) in **Settings → Name spelling**. Both are grouped by Director, with one card per District Manager to screenshot into an email.

## Data (Firestore, project `dpm-trainmi`)

| Collection | What |
|---|---|
| `employees` | roster, certificates (shared with TrainMi), no talent, notes, phones, emails or Paycom codes |
| `employee_contacts/{employees id}` | phone, work email and personal email, admins only. Settings → People & access → **Delete phones, emails and Paycom codes** empties it, gives records named after a Paycom code (`ee_…`) a new id, and sets `config/privacy.contactsOff`, after which nothing saves them again |
| `talent_manager`, `talent_coach`, `talent_director`, `talent_admin` | potential, readiness and notes, keyed by the person's `employees` id. Each is named for the lowest role that may read it: about crew and AGMs, about GMs, about District Managers, about Directors and the VP. An admin's browser moves a record when the person changes store or position (`moveTalent` in `index.html`) |
| `comments`, `comments_gm`, `comments_dm`, `comments_do` | one comment on a person per document, both divisions: about a store's team, a GM, a District Manager, a Director. Each can be read only by the levels above and the office. `{ eid, store, name, text, by, byName, at, updatedAt }`. `eid` is their Bench Plan id, `by` is the writer's sign-in email. A deleted one stays as an empty `{ gone: true }`. An all-stores admin's browser moves the old `comments` field on `bench` here, and moves comments when someone changes store or is promoted |
| `labor_days/{store}_{YYYY-MM}` | that store's punches for that month |
| `labor_payroll/{from}_{to}` | one pay period's hours and pay rates (admins only). `m: 1` = under 18 and `b` = break time are kept for later; no page uses them yet |
| `labor_pay_store/{from}_{to}_{store}`, `labor_hr_store/{store}`, `labor_cost_store/{store}` | what everyone who isn't an admin reads, one store per document: payroll hours without rates, start dates without salaries or home ZIPs, and the store's blended cost per hour for each pay period (`labor_cost_store`, which a GM's login can't read). An admin's browser writes them when it opens LeadMi and something changed (`syncStoreCopies` in `labor.js`) |
| `labor_people/{eid}` | everyone seen in punches: store, role, first/last seen, active/inactive, events |
| `labor_imports/{timestamp}` | import log |
| `labor_home_store/{store}` | who could work closer to home, one store per document (see above): its admins, District Manager and Director only |
| `labor_admin_store/{store}` | one store's pay rates, salaries and home ZIPs, for an admin limited to some stores (a C-store's has `cs: true`, salaries and hourly rates, no ZIPs), unless Settings hides salaries; written by an all-stores admin's browser with the copies above |
| `labor_lead_store/{store}` | the same pay for the store's Director and District Manager: no home ZIPs, and no pay for anyone the HR report lists above store level. Written with the copies above |
| `labor_hr/roster` | one-time HR report: name, store, department, hire and seniority dates, annual salary for salaried staff and 5-digit home ZIP (shown to admins only; `r` is the hourly rate, shown only on C-store cards; BK's comes from RTI payroll). `rh` = rehire date and `co` = payroll company are kept for later |
| `labor_hr/cs_extra_{code}_{YYYY}` | from Paycom's Time Detail Report, kept for later, admins of all stores only: `rows["MM-DD"]` is `key,in,employee approved,supervisor approved,home store` joined by `;`. Approvals are days after the shift, blank when not approved. The home store is only there when it isn't the store worked at. Same person keys as the punches; no approver names or Paycom codes |
| `labor_hr/addr_ok` | home addresses 45+ miles from the store that an admin confirmed: ZIP, store, who and when |
| `sales_hourly/{store}_{YYYY-MM}` | one store's month of quarter-hour sales and customer counts, plus an hourly drive-thru / counter / delivery split |
| `labor_variance/{store}_{YYYY-MM}` | BK Labor Variance report: each day's projected and actual sales and standard, scheduled, ideal and actual labor hours and dollars (store totals, no people) |
| `sales_daily/{store}_{YYYY}` | one store's year of daily net sales, transactions, delivery, drive-thru count, discounts |
| `sales_daily/{code}_{YYYY}` | one C-store's year (`cs: true`), by code (`PQS05`). `days["MM-DD"]`: `t` transactions (only when the file has a count; what C-store labor will go by), `e` how much of `t` fills in hours CStorePro is missing (0 for none), `i` inside sales (TXBL + NonTXBL), `lo`/`li` lottery online/instant, `mc`/`ma`/`mf` money order count/amount/fees, `s` flag: `""` normal, `z` no inside sales, `n` not entered, `c` catch-up (far above normal right after a missed day). Only `""` days should feed an average. What's loaded is in `config/sales_index.cstore`, apart from BK's stamps |
| `sales_daily/{code}_traffic` | one C-store's transactions by hour of the day, added up over whole periods: `traffic["2026-06-23_2026-12-22"] = { from, to, h: [24 totals] }`. Totals, not daily counts (those are `t` above). Periods may overlap and are never added together; the Traffic tab shows an average day from the newest, longest one, and a period that is exactly one week, Sunday to Saturday, is what a week is compared with when last year's days aren't loaded. Stamped in `config/sales_index.cstoreTraffic` |
| `sales_daily/{code}_{YYYY}_hours` | one C-store's transactions for each hour of each day: `hours["MM-DD"]` is 24 counts from midnight on, joined by commas, blank for none. Only days with all 24 hours in the file and no hole in the middle of normally busy hours (missing register data). The day's total is `t` in the daily record above. Stamped in `config/sales_index.cstoreHours` |
| `config/cstore_labor` | C-store labor setting, one for all C-stores: `min` people every open hour, `per` transactions per extra person each hour, `well`/`poor` the store codes an admin picked to tune from, `at`, `by`, `byName`. Hours a week = 7 × Σ over hours with an average of 1+ transactions of (min + transactions ÷ per). Only an all-stores admin saves it (Settings → Tune C-store labor) |
| `cs_plans/{code}` | one C-store's coverage plan, from each store's labor module (Load Labor Module in Settings → C-store coverage plans, or a drop on the store's plan box, reads it in the browser; one workbook per store, or one workbook with a tab per store): `pos` [{ `n` name, `s` salaried }], `days` { "0".."6" (Sunday first): one 24-digit string per position, people on in each hour from midnight }, `cap` { `h` hourly hours a week, `at`, `by`, `byName` } set by an admin for C-stores or someone ticked in Settings → People & access (`config/cs_limits` { `setters` { email: true } }), `file`, `at`, `by`, `byName`. The store's Director, District Manager and GM arrange people but can't change `cap`. No pay |
| `cs_plan_pay/{code}` | that plan's labor dollars: `rate` average hourly pay, `salary` and `benefits` a month. Admins of the store with pay access only |
| `sales_daily/{code}_{YYYY}_punches` | one C-store's punches for a year, from Paycom's Time Detail Report, by the store where each shift was worked. `punches["MM-DD"]` is one string, `key,in,out,hours,role,pay` joined by `;` (minutes after that day's midnight, blank for hours typed in without clock times; role `G`/`A`/`S`/`T`/`M`/`U`; pay `s`/`h`), and `people` maps each key to a name. No Paycom codes, badge numbers or pay. A day that's `""` was loaded and nobody worked. BK reads `labor_days` and never this. Stamped in `config/sales_index.cstorePunches`. `open["MM-DD"]` is `key,in,out,role` for punches with no clock-in or no clock-out |
| `sales_daily/timeoff_{code}_{YYYY}` | the same report's time off and unpaid time, apart from hours worked: `off["MM-DD"]` is `key,hours,earn code,role,pay` joined by `;`. HR hasn't confirmed what each code means. Only people who see every store can read it |
| `sales_daily/{code}_turnover` | one C-store's turnover result: `turnover = { from, to, days, left, quick, avg, rate }`, or null when there's too little to go by. Counts only, no names |
| `sales_imports/{timestamp}` | sales import log (`config/sales_index` summarizes what's loaded) |

**Read budget.** The free plan allows 50,000 document reads a day. `fsync.js` keeps a copy of `employees`, `bench`, `labor_people` and `labor_days` in each browser (IndexedDB) and asks Firestore only for documents whose `updatedAt` is newer than that browser's last visit. A repeat visit costs a handful of reads instead of thousands. Every write to those collections must set `updatedAt: Date.now()`, and code that deletes documents must call `FSync.markDeleted(collection, ids)`, which lists them in `config/sync` so other browsers drop just those (without ids, other browsers reload that collection once). After a bulk change, a refresh asks for one total instead of reading every changed document again. Each browser also reloads everything in full after 7 days.

**Each person downloads only their own stores.** Admins, support and viewers read every store. A GM, DM or DO reads only `employees` (by `storeNum`, plus records with no store), `labor_people` and `labor_days` (by `store`) for their own stores, including any Settings store aliases that point at them. Nothing is read before sign-in. A scoped copy asks for changes with "store in … and updatedAt >", which needs the composite indexes in `firestore.indexes.json` (Firebase console → Firestore → Indexes → Composite → Add index, or `firebase deploy --only firestore:indexes`). Without them LeadMi still works but reads the person's stores in full on each visit, and logs a console warning. Code that moves documents to another store must call `FSync.markMoved(collection)` so scoped copies reload. `labor_payroll` and `labor_imports` are cached the same way and new docs carry `updatedAt`. The store list comes from the signed token, so it always matches what the rules allow. Bench plans are scoped the same way by `fmStore`.

The Today tab (`home.js`) keeps the `sales_hourly` months it reads in a separate IndexedDB store (`leadmi-sales`), stamped with the import that last changed that month (`config/sales_index.monthAt`). Opening Today again costs no sales reads until someone imports new sales history. The first view in a browser reads about 13 month docs per store. `labor_variance` months are cached the same way, with stamps of their own, so a weekly Labor Variance import doesn't make browsers re-read sales.

Employee IDs from the punch and payroll files are stored only as a one-way hash (`eid`). No payroll or punch data is in this repository.

Cost = pay rate × regular hours + 1.5 × pay rate × OT hours. When the selected dates exactly match a payroll period, OT comes from payroll; otherwise it's estimated (hours past 40 in a Mon–Sun week). Salaried managers cost their salary from the HR report, spread over the days. That is what an admin sees. Everyone else's cost is hours × the store's blended cost per hour for the pay period (`labor_cost_store`), so whole pay periods match the admin's total and shorter ranges are close.

## Version slideshow

itsupport@ can click the version badge for a slideshow of how LeadMi changed (`versions.js`, downloaded only on that click). It keeps itself up to date: after each merge to `main`, `.github/workflows/versions.yml` pictures every version that isn't saved yet with a made-up company (`tools/versions/`) and sends it to `api/versions.js`, which checks GitHub's own signature that it came from that workflow. The first run does every version since the first; a missed one is caught up by the next. The pictures are kept in the Firestore collection `versions`, which no database rule opens: `api/versions.js` hands them to itsupport@'s sign-in only. No keys to set up. The words are the pull request's `Problem:` and `Fix:` lines, or `tools/versions/words.json` for versions from before pull requests had them.

## Database rules

Paste [`firestore.rules`](firestore.rules) into Firebase console → **dpm-trainmi** → Firestore Database → **Rules**, then **Publish**. Nothing in this repository publishes them.

| Who | Can read |
|---|---|
| Not signed in | nothing |
| GM, District Manager, Director | their own stores' people, certificates, punches, payroll hours, start dates, sales and bench plans, talent and notes about people below their level, plus shared settings |
| Support, Viewer | every store, except pay rates, the HR report and employees' phones and emails |
| Admin for all stores | everything except sign-in codes |
| Admin for some stores | everything for those stores, except phones and emails; no company-wide files, uploads or settings |

Only ticked editors (in their own stores) and admins can change people or bench plans; only admins can import or change settings. The TrainMi page has no sign-in, so it can't read the database under these rules.

**Order matters:** publish the rules before (or together with) the app version that needs them, because an unlisted collection is refused.

A new collection needs its own rule, and anything covering several stores in one document can't be shared with a GM. Tests, against the Firestore emulator with made-up data: see the top of [`tests/firestore.rules.test.js`](tests/firestore.rules.test.js).

## Shared data contract (`window.LM`)

- `LM.punches`: `{store, date, empId, first, last, timecard, role, inAt, outAt, hours, adj, group}` for every loaded month (the latest 2 months at start; earlier months load when the date filter reaches them)
- `LM.payroll`: newest pay period's rows `{store, empId, timecard, name, role, rate, reg, ot, prem, total}`; `LM.payrollPeriods`: `[{from, to, rows}]`
- `LM.people`: `{eid: {name, store, role, rate, firstSeen, lastSeen, status, events}}`; `LM.imports`: import log, newest first
- `LM.range`: loaded punch span; `LM.available`: everything saved
- `LM.findmi`: raw FindMi payload; `LM.stores[num]`: `{num, name, fullName, dmId, dmName, doName, managers}`
- Event `leadmi-data` fires on `window` after an import, a date change or a FindMi load.

## Logo and favicon

`logo.js` defines `<leadmi-logo>` (add `on="dark"` on navy). It shows the house badge by default; clicking the red figure swaps to the ducks, and clicking the red duck swaps back. The choice is kept in that browser (`localStorage` key `leadmi_logo`).

The favicon files (`favicon.svg`, `favicon.ico`, `favicon-96x96.png`, `apple-touch-icon.png`, `web-app-manifest-*.png`, `site.webmanifest`) are the same set FixMi and FindMi use, drawn from the house badge.
