# DPM LeadMi

Labor and staffing dashboard for Dossani Paradise stores, built like TrainMi: one static page (`index.html`), no build step.

## What it shows

**Labor tab**
- Per store: headcount by role (Crew, Hourly mgmt, Manager, Salaried mgmt), hours worked, overtime hours and %, estimated labor cost, average $/hr, hours per head.
- Stores are grouped under their **District Manager**, taken live from FindMi (`alignment-api-khaki.vercel.app/api/dpm-alignment`). Stores FindMi doesn't list fall into "Not in FindMi".
- Hours by day (stacked by role) for all stores or one store, and a per-store people list with rate, hours, OT, this week's hours (flags anyone at or past 40) and punch adjustments.
- Date range filter. For the whole file, OT comes from the payroll export; for a partial range OT is estimated from punches (hours past 40 in a Mon–Sun week).

**Staffing tab** — `staffing.js` (GM / AGM / shift manager seats vs. Bench Planning targets, on-clock coverage).

## Data

Use **Import CSVs** and drop `Payroll.csv` and `TimePunches.csv` (detected by their columns). Data is parsed in the browser and kept in that browser's IndexedDB. To share imports across devices, paste a Firebase web config into `FIREBASE_CONFIG` in `index.html`; imports are then written to Firestore (`labor_stores/{store}`, `config/labor_meta`).

Cost = pay rate × regular hours + 1.5 × pay rate × OT hours. Salaried managers have no rate in the payroll file, so their hours are counted but not costed.

## Shared data contract (`window.LM`)

- `LM.payroll`: `{store, empId, timecard, name, role, rate, reg, ot, prem, total}`
- `LM.punches`: `{store, date, empId, first, last, timecard, role, inAt, outAt, hours, adj, group}`
- `LM.range`: `{from, to}` of the punch file
- `LM.findmi`: raw FindMi payload; `LM.stores[num]`: `{num, name, fullName, dmId, dmName, doName}`
- Event `leadmi-data` fires on `window` after an import or FindMi load.

## Access

The page opens behind a view code (`VIEW_CODE` in `index.html`). It is a client-side gate only, like TrainMi's.
