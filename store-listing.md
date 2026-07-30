# Chrome Web Store listing — Recipe Reheater

Everything below is ready to paste into the Developer Dashboard. Not shipped
in the extension zip.

## Basics

- **Name:** Recipe Reheater
- **Developer / contact email:** Ben Dilts, bendilts@hey.com (use this, not a
  work address — this is a personal project)
- **Category:** Lifestyle
- **Language:** English
- **Summary (132 chars max):**
  > Turns any recipe page into a clear ingredient/step timeline table — 100% on-device with Chrome's built-in AI. No accounts, no cloud.

## Detailed description

> Ever scrolled through 1,400 words of someone's summer in Tuscany just to
> find out when the garlic goes in? Recipe Reheater reads the recipe page you're
> on and rebuilds it as a timeline table: ingredients down the left, steps
> flowing left to right, so you can see at a glance which ingredients feed into
> which step — and what can be prepped while the oven heats.
>
> ▸ One click: open the side panel, hit "Reheat recipe!"
> ▸ Every cell links back to the exact spot on the page — click to jump there,
>   highlighted
> ▸ Handles multiple recipes per page, "divided" ingredients, and prep steps
> ▸ Scanned recipes are remembered, so revisiting a page shows its table
>   instantly
> ▸ Print-friendly view for the kitchen counter
>
> PRIVATE BY DESIGN
> Recipe Reheater runs entirely on your device using Gemini Nano, the AI model
> built into Chrome. It makes zero network requests: the pages you scan are
> never uploaded anywhere, there are no accounts, no analytics, and no
> tracking. It can't even see your other tabs — it only reads the one page
> you open it on, and only when you click the button. Your recipes — and
> everything else you browse — stay on your machine.
>
> REQUIREMENTS
> • Chrome 138 or newer, on desktop (Windows / macOS / Linux)
> • Gemini Nano downloads on first use (a few GB; needs ~22 GB free disk and
>   a reasonably recent GPU or 16 GB+ RAM). The panel walks you through it.
> • Not available on mobile or older Chrome versions.
>
> Scans only run when you click the button — the extension never reads pages
> on its own.

## Privacy tab

- **Single purpose description:**
  > Extracts the recipe from the web page the user chooses to scan and
  > displays it as a structured ingredient/step timeline table in the side
  > panel.
- **Privacy policy URL:** https://github.com/bendilts/recipe-reheater/blob/main/PRIVACY.md
  (adjust to wherever the repo/Pages actually lives)
- **Data usage disclosures:** check **"Website content"** only, with usage
  "App functionality". Certify: not sold, not shared, not used for purposes
  unrelated to the single purpose, not used for creditworthiness/lending.

## Permission justifications

- **activeTab:** the extension's only host access — grants reading of the one
  tab the user invoked the extension on via its toolbar icon. Used solely to
  read that page's text for on-device recipe extraction and to highlight
  source text when the user clicks a table cell. No standing access to any
  site; the extension makes no network requests.
- **scripting:** injects the reader/highlighter content script into the tab
  being scanned, only on user action.
- **storage:** caches the 20 most recent finished scans locally so revisiting
  a page shows its table instantly; auto-pruned, never transmitted.
- **sidePanel:** the extension's entire UI lives in the side panel.
- **Remote code:** none. All code ships in the package; the only model used
  is Chrome's built-in Gemini Nano via the Prompt API.

## Assets still needed (manual)

- **Screenshots (required, 1280×800 or 640×400, up to 5):** first one is done —
  `store-assets/screenshot-1-1280x800.png` (recipe table beside the lemon
  meringue demo page). For more, stage with the demo-sites pages. Suggested
  additional shots:
  1. Recipe table beside a long blog-style recipe page
  2. Click-to-highlight: a cell selected, source text highlighted orange
  3. Scan in progress (progress bar + live page highlight)
  4. Print view
- **Small promo tile (strongly recommended, 440×280):** microwave icon on a
  warm background + "Any recipe → one clear table. 100% on-device."
- **Dashboard account items:** verified contact email, EU DSA trader
  declaration (non-trader for a hobby release).
