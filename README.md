# WebTime Tracker & Blocker (Firefox Extension)

A privacy-friendly extension that tracks Active vs Passive time on websites, shows stats, and lets you set daily per-site time limits with automatic blocking.

Features
- Accurate engaged-time tracking (Active/Passive)
- Daily totals and per-domain breakdown
- Per-domain daily time limits with blocking and a custom blocked page
- Idle detection, background media option, and Passive-mode toggle
- Export/Import JSON; daily rollover at midnight; 100% offline

Installation (Temporary, for development)
1. Open Firefox.
2. Navigate to about:debugging#/runtime/this-firefox.
3. Click "Load Temporary Add-on" and select manifest.json from this folder.

Usage
- The toolbar popup opens the Dashboard with today’s totals, per-domain times, and History.
- Use Options to configure idle timeout, Passive tracking, and media behavior.
- Set a time limit for a domain from the Dashboard table (Set). Remove it with Remove.
- When the limit is reached for a domain (including subdomains), navigation to that domain is redirected to the Blocked page.

Tracking model
- Active time: tab is visible, focused, and user activity within idle timeout or media is playing (if enabled).
- Passive time: tab is visible and focused, user idle beyond timeout, and Passive tracking enabled.
- Time is only counted while visible and focused. Hidden/minimized or background tabs do not accrue time.

Data & Privacy
- Data is stored in browser.storage.local only. No network requests.
- Midnight rollover moves today’s usage into History and resets today’s counters.
- Export/Import: use the Dashboard to export a JSON file and import it later.

Development notes
- Manifest V3 service worker (background.js) implements storage, rollover, request blocking, and messaging.
- content/content.js sends periodic pings with visibility, focus, last activity, and media state.
- pages/* contains dashboard, options, and the blocked page.
- webRequest/webRequestBlocking permissions are used to intercept navigations and redirect to the block page. tabs is used to correlate tab sessions.

Limit matching
- Limits are defined on base domains and apply to that domain and all its subdomains. The dashboard tries to show the matching limit next to each domain.

Known caveats
- Service worker is ephemeral; state is reloaded as needed.
- Very short visits between pings may be under-counted slightly due to 5s ping interval.
- Some sites with unusual media playback might not be detected perfectly.

License
MIT
