# Recipe Reheater — Privacy Policy

_Effective date: July 29, 2026_

Recipe Reheater is a Chrome extension that finds recipes on the web page you
are viewing and displays them as an ingredient/step timeline table. It is
designed so that **no data ever leaves your computer**.

## What the extension reads

When you click **"Reheat recipe!"** in the side panel, the extension reads the
visible text of the web page in the tab you are scanning. It does not read
pages in other tabs, and it does not read anything until you ask it to scan.

## How that data is processed

All processing happens **on your device**, using Gemini Nano — the language
model built into Chrome itself. The extension makes **no network requests of
any kind**: page content is never transmitted to the developer, to Google
services beyond Chrome's own built-in model, or to any third party.

## What is stored

Finished scan results (the extracted recipe and links back to their location
on the page) are cached locally in Chrome's extension storage on your device,
so reopening a scanned page shows its table instantly. Only the most recent
20 scans are kept; older entries are deleted automatically. This cache never
leaves your device.

You can clear all stored data at any time by removing the extension at
`chrome://extensions`.

## What is NOT collected

- No personal information
- No browsing history
- No analytics, telemetry, or usage statistics
- No cookies or identifiers
- Nothing is sold or shared with anyone — there is nothing to sell or share

## Permissions

- **activeTab / scripting** — the extension has no standing access to any
  website. It can only read the one tab you invoked it on (by clicking its
  toolbar icon), and only injects its reader script there when you click
  "Reheat recipe!". Access to a tab ends when you navigate away or close it.
- **Storage** — holds the local cache of recent scan results described above.
- **Side panel** — displays the recipe table.

## Changes

If this policy changes, the updated version will be published at this same
location with a new effective date. Since the extension makes no network
requests, any future change that transmits data would require a new version
with materially different permissions and disclosures.

## Contact

Questions about this policy: **Ben Dilts, bendilts@hey.com**
