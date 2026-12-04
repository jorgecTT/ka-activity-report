# KA Activity Report

One-click Salesforce KA activity pull for Support Ops (Nichole Jensen). Separate from content-index-tools.

| Piece | Where | What it does |
|---|---|---|
| `tampermonkey/kaActivityPull.user.js` | Tampermonkey in Chrome | Button **KA Activity: pull all 3** in Salesforce. Opens the 3 reports, reads every row (Lightning grid, by cell position), sends them to KA Activity Builder. If Google fails, downloads a JSON backup. Auto-updates from this repo. |
| `apps-script/ka-activity-builder/` | Apps Script project "KA Activity Builder" (Jorge's Drive), web app | Cleans the data and creates `KA_activity (MM-DD-YYYY)` in the shared folder: Read me, Article stats \| Support Ops, KA Search Activity \| Terms by Date, Archived KAs. Adds the link to the index Doc. |
| `.github/workflows/deploy-apps-script.yml` | GitHub Actions | On push to main, `clasp push` + updates the web app deployment in `DEPLOYMENT_ID`. Needs the `CLASPRC_JSON` secret. |

Reports: Article stats | Support Ops (00O3q0000076UWFEA2), KA Search Activity | Terms by Date (00O3q000007AiQYEA0), Archived KAs: Support (00OVx000006E5ScMAK).

Test mode: run `useTestFolder()` in the editor (sheets go to "KA activity (test)" in My Drive, index Doc untouched). `useSharedFolder()` goes back to live.

Install the button: open https://raw.githubusercontent.com/jorgecTT/ka-activity-report/main/tampermonkey/kaActivityPull.user.js in Chrome and click Install.
