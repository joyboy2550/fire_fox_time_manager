// WebTime Tracker & Blocker - Background (MV2-compatible)
// Responsibilities:
// - Track engaged time per domain (Active vs Passive)
// - Maintain usage storage with daily rollover at local midnight
// - Enforce per-domain and per-category daily time limits (hard or soft) with optional grace period
// - Instant blocking via tab updates and content notifications
// - Milestone notifications based on continuous time on current site
// - Focus mode (Pomodoro-style): temporary blocking of all sites
// - Messaging API for options/dashboard/blocked/soft pages and content script

const DEFAULT_SETTINGS = {
  idleTimeoutSec: 60,
  trackPassive: true,
  includeBackgroundMedia: true,

  // Blocking options
  blockMode: 'hard', // 'hard' | 'soft'
  gracePeriodSec: 0, // seconds before blocking; 0 = no grace
  extendStepMin: 5, // minutes to add on Extend Time
  customBlockMessage: '',

  // Focus mode
  focusEnabled: false,
  focusEndAt: 0, // epoch ms when focus ends

  // Categories
  // categoryLimits: stored separately in storage
};

// In-memory state
let settings = null; // object
let limits = null;   // { [baseDomain]: { minutesPerDay: number } }
let categoryLimits = null; // { [category]: { minutesPerDay: number } }
let usage = null;    // { date: 'YYYY-MM-DD', domains: { [host]: { activeMs, passiveMs } }, totals: { activeMs, passiveMs } }
let history = null;  // { [date]: usageSnapshot }
let dailyExtensions = null; // { date: 'YYYY-MM-DD', perBase: { [base]: extendedMs }, perCategory: { [category]: extendedMs } }

// Per-tab transient session state
// tabId -> { host, lastSeenTs, lastActiveTs, visible, focused, hasMedia, continuousMs, lastMilestoneBucket }
const sessions = new Map();

// Grace timers per tab+base
// key `${tabId}|${base}` -> timeout id
const graceTimers = new Map();

function todayLocalStr(d = new Date()) {
  const yr = d.getFullYear();
  const mo = String(d.getMonth() + 1).padStart(2, '0');
  const da = String(d.getDate()).padStart(2, '0');
  return `${yr}-${mo}-${da}`;
}

function defaultUsageForToday() {
  return { date: todayLocalStr(), domains: {}, totals: { activeMs: 0, passiveMs: 0 } };
}

function normalizeHost(host) {
  return (host || '').toLowerCase();
}

function getHostFromUrl(url) {
  try {
    const u = new URL(url);
    return normalizeHost(u.hostname);
  } catch (e) {
    return '';
  }
}

function isDomainOrSubdomain(host, base) {
  if (!host || !base) return false;
  host = normalizeHost(host);
  base = normalizeHost(base);
  return host === base || host.endsWith('.' + base);
}

// Simple auto-categorization
function categorizeHost(host) {
  host = normalizeHost(host);
  const patterns = [
    { cat: 'Social Media', re: /(facebook|twitter|x\.com|instagram|tiktok|snapchat|pinterest|linkedin|reddit)\./ },
    { cat: 'Entertainment', re: /(youtube|netflix|hulu|spotify|twitch|primevideo|hotstar|disney)\./ },
    { cat: 'News', re: /(cnn|bbc|nytimes|theguardian|wsj|bloomberg|reuters|foxnews)\./ },
    { cat: 'Education', re: /(coursera|udemy|edx|khanacademy|wikipedia|duolingo)\./ },
    { cat: 'Work', re: /(slack|teams\.microsoft|zoom|notion|asana|jira|github|gitlab|bitbucket|figma)\./ },
  ];
  for (const p of patterns) {
    if (p.re.test(host)) return p.cat;
  }
  return 'Other';
}

async function ensureLoaded() {
  if (settings && limits && usage && history && dailyExtensions && categoryLimits) return;
  const resp = await browser.storage.local.get({ settings: null, limits: null, usage: null, history: null, dailyExtensions: null, categoryLimits: null });
  settings = resp.settings || { ...DEFAULT_SETTINGS };
  limits = resp.limits || {};
  categoryLimits = resp.categoryLimits || {};
  history = resp.history || {};
  // daily extensions
  if (!resp.dailyExtensions || resp.dailyExtensions.date !== todayLocalStr()) {
    dailyExtensions = { date: todayLocalStr(), perBase: {}, perCategory: {} };
  } else {
    dailyExtensions = resp.dailyExtensions;
  }
  // Handle usage
  if (!resp.usage) {
    usage = defaultUsageForToday();
  } else if (resp.usage.date !== todayLocalStr()) {
    if (resp.usage.date) history[resp.usage.date] = resp.usage;
    usage = defaultUsageForToday();
    await browser.storage.local.set({ usage, history });
  } else {
    usage = resp.usage;
  }
  scheduleMidnightAlarm();
}

async function saveSettings() { await browser.storage.local.set({ settings }); }
async function saveLimits() { await browser.storage.local.set({ limits }); }
async function saveCategoryLimits() { await browser.storage.local.set({ categoryLimits }); }
async function saveUsage() { await browser.storage.local.set({ usage }); }
async function saveHistory() { await browser.storage.local.set({ history }); }
async function saveDailyExtensions() { await browser.storage.local.set({ dailyExtensions }); }

function getEffectiveLimitMs(base) {
  const limitMin = Number(limits[base]?.minutesPerDay || 0);
  const ext = Number(dailyExtensions?.perBase?.[normalizeHost(base)] || 0);
  return (limitMin * 60_000) + ext;
}

function getEffectiveCategoryLimitMs(cat) {
  const limitMin = Number(categoryLimits?.[cat]?.minutesPerDay || 0);
  const ext = Number(dailyExtensions?.perCategory?.[cat] || 0);
  return (limitMin * 60_000) + ext;
}

function getUsedMsForBaseDomain(base) {
  if (!usage) return 0;
  let sum = 0;
  for (const host of Object.keys(usage.domains)) {
    if (isDomainOrSubdomain(host, base)) {
      const d = usage.domains[host];
      sum += (d.activeMs || 0) + (d.passiveMs || 0);
    }
  }
  return sum;
}

function getUsedMsForCategory(cat) {
  if (!usage) return 0;
  let sum = 0;
  for (const host of Object.keys(usage.domains)) {
    if (categorizeHost(host) === cat) {
      const d = usage.domains[host];
      sum += (d.activeMs || 0) + (d.passiveMs || 0);
    }
  }
  return sum;
}

function addUsage(host, { activeMs = 0, passiveMs = 0 }) {
  if (!host) return;
  if (!usage.domains[host]) usage.domains[host] = { activeMs: 0, passiveMs: 0 };
  usage.domains[host].activeMs += activeMs;
  usage.domains[host].passiveMs += passiveMs;
  usage.totals.activeMs += activeMs;
  usage.totals.passiveMs += passiveMs;
}

function scheduleMidnightAlarm() {
  const now = new Date();
  const next = new Date(now);
  next.setHours(24, 0, 0, 0);
  browser.alarms.clear('midnight-rollover').catch(() => {});
  browser.alarms.create('midnight-rollover', { when: next.getTime() });
}

async function performDailyRollover() {
  await ensureLoaded();
  if (usage && usage.date) history[usage.date] = usage;
  usage = defaultUsageForToday();
  dailyExtensions = { date: todayLocalStr(), perBase: {}, perCategory: {} };
  await browser.storage.local.set({ usage, history, dailyExtensions });
}

function computeDeltaBuckets(session, nowMs) {
  const { lastSeenTs = nowMs, lastActiveTs = 0, visible = false, focused = false, hasMedia = false } = session || {};
  const dt = Math.max(0, nowMs - lastSeenTs);
  if (dt <= 0) return { activeMs: 0, passiveMs: 0 };
  if (!visible || !focused) return { activeMs: 0, passiveMs: 0 };
  const idleThreshold = (settings?.idleTimeoutSec ?? DEFAULT_SETTINGS.idleTimeoutSec) * 1000;
  const notIdle = (nowMs - (lastActiveTs || 0)) < idleThreshold;
  const includeMedia = settings?.includeBackgroundMedia ?? DEFAULT_SETTINGS.includeBackgroundMedia;
  const active = notIdle || (includeMedia && hasMedia);
  if (active) return { activeMs: dt, passiveMs: 0 };
  if (settings?.trackPassive ?? DEFAULT_SETTINGS.trackPassive) return { activeMs: 0, passiveMs: dt };
  return { activeMs: 0, passiveMs: 0 };
}

async function handleLimitEnforcement(host, url, tabId, now) {
  try {
    // Focus mode blocks everything during session
    if (settings?.focusEnabled && (settings?.focusEndAt || 0) > now) {
      await doRedirect('focus', url, tabId, settings?.blockMode === 'soft');
      return;
    }
    // Per-domain enforcement
    for (const base of Object.keys(limits)) {
      if (!limits[base]?.minutesPerDay) continue;
      if (!isDomainOrSubdomain(host, base)) continue;
      const usedMs = getUsedMsForBaseDomain(base);
      if (usedMs >= getEffectiveLimitMs(base)) {
        await doRedirect(base, url, tabId, settings?.blockMode === 'soft');
        return;
      }
    }
    // Per-category enforcement
    for (const cat of Object.keys(categoryLimits || {})) {
      const lim = categoryLimits[cat];
      if (!lim || !lim.minutesPerDay) continue;
      if (categorizeHost(host) !== cat) continue;
      const usedMs = getUsedMsForCategory(cat);
      if (usedMs >= getEffectiveCategoryLimitMs(cat)) {
        await doRedirect(cat, url, tabId, settings?.blockMode === 'soft', true);
        return;
      }
    }
  } catch (e) {}
}

async function doRedirect(baseOrCat, url, tabId, soft = false, isCategory = false) {
  try {
    if (soft) {
      const redirectUrl = browser.runtime.getURL(`pages/blocked/soft.html?d=${encodeURIComponent(baseOrCat)}&url=${encodeURIComponent(url)}${isCategory ? '&type=cat' : ''}`);
      await browser.tabs.update(tabId, { url: redirectUrl });
    } else {
      const redirectUrl = browser.runtime.getURL(`pages/blocked/index.html?d=${encodeURIComponent(baseOrCat)}&url=${encodeURIComponent(url)}${isCategory ? '&type=cat' : ''}`);
      await browser.tabs.update(tabId, { url: redirectUrl });
    }
  } catch (_) {}
}

// Content script pings and UI/API
browser.runtime.onMessage.addListener(async (msg, sender) => {
  try {
    await ensureLoaded();

    if (msg && msg.type === 'wt_ping') {
      const tabId = sender?.tab?.id;
      const url = msg.url || sender?.tab?.url || '';
      const host = getHostFromUrl(url);
      if (!tabId || !host) return;
      const now = Date.now();

      const prev = sessions.get(tabId) || {};
      const session = {
        host,
        lastSeenTs: prev.lastSeenTs || now,
        lastActiveTs: prev.lastActiveTs || 0,
        visible: Boolean(msg.visible),
        focused: Boolean(msg.focused),
        hasMedia: Boolean(msg.hasMedia),
        continuousMs: prev.continuousMs || 0,
        lastMilestoneBucket: prev.lastMilestoneBucket || 0
      };

      if (typeof msg.lastActivityTs === 'number' && msg.lastActivityTs > 0) {
        session.lastActiveTs = Math.max(session.lastActiveTs || 0, msg.lastActivityTs);
      }

      // Attribute engaged time
      const delta = computeDeltaBuckets({
        lastSeenTs: session.lastSeenTs,
        lastActiveTs: session.lastActiveTs,
        visible: session.visible,
        focused: session.focused,
        hasMedia: session.hasMedia
      }, now);
      if (delta.activeMs || delta.passiveMs) {
        addUsage(host, delta);
        await saveUsage();
      }

      // Continuous session and milestone notifications
      const contDt = (session.visible && session.focused) ? Math.max(0, now - (prev.lastSeenTs || now)) : 0;
      session.continuousMs = (session.visible && session.focused) ? (session.continuousMs + contDt) : 0;
      const BUCKET_MS = 5 * 60 * 1000;
      const bucket = Math.floor(session.continuousMs / BUCKET_MS);
      if (bucket > (prev.lastMilestoneBucket || 0) && bucket > 0) {
        const mins = bucket * 5;
        try { await browser.tabs.sendMessage(tabId, { type: 'wt_notice', text: `You've spent ${mins} minutes continuously on ${host}` }); } catch (_) {}
        session.lastMilestoneBucket = bucket;
      }

      // Enforce
      await handleLimitEnforcement(host, url, tabId, now);

      // Update session
      session.lastSeenTs = now;
      sessions.set(tabId, session);
      return;
    }

    // UI/API handlers
    if (msg && msg.type === 'wt_get_settings') return settings;
    if (msg && msg.type === 'wt_set_settings') {
      settings = { ...settings, ...(msg.payload || {}) };
      await saveSettings();
      return { ok: true };
    }
    if (msg && msg.type === 'wt_get_limits') return limits;
    if (msg && msg.type === 'wt_set_limit') {
      const { domain, minutesPerDay } = msg.payload || {};
      if (!domain || !minutesPerDay || minutesPerDay <= 0) return { ok: false, error: 'Invalid limit' };
      limits[normalizeHost(domain)] = { minutesPerDay: Number(minutesPerDay) };
      await saveLimits();
      return { ok: true };
    }
    if (msg && msg.type === 'wt_remove_limit') {
      const { domain } = msg.payload || {};
      if (domain && limits[normalizeHost(domain)]) delete limits[normalizeHost(domain)];
      await saveLimits();
      return { ok: true };
    }

    if (msg && msg.type === 'wt_get_category_limits') return categoryLimits;
    if (msg && msg.type === 'wt_set_category_limit') {
      const { category, minutesPerDay } = msg.payload || {};
      if (!category || !minutesPerDay || minutesPerDay <= 0) return { ok: false, error: 'Invalid limit' };
      categoryLimits[category] = { minutesPerDay: Number(minutesPerDay) };
      await saveCategoryLimits();
      return { ok: true };
    }
    if (msg && msg.type === 'wt_remove_category_limit') {
      const { category } = msg.payload || {};
      if (category && categoryLimits[category]) delete categoryLimits[category];
      await saveCategoryLimits();
      return { ok: true };
    }

    if (msg && msg.type === 'wt_get_usage_today') return usage;
    if (msg && msg.type === 'wt_get_history') {
      const limitCount = Number(msg.limit || 30);
      const dates = Object.keys(history).sort().slice(-limitCount);
      const out = {}; for (const d of dates) out[d] = history[d];
      return out;
    }

    if (msg && msg.type === 'wt_export_data') return { settings, limits, categoryLimits, usage, history, dailyExtensions, exportedAt: new Date().toISOString() };
    if (msg && msg.type === 'wt_import_data') {
      const data = msg.payload;
      if (!data || typeof data !== 'object') return { ok: false, error: 'Invalid data' };
      settings = { ...DEFAULT_SETTINGS, ...(data.settings || {}) };
      limits = { ...(data.limits || {}) };
      categoryLimits = { ...(data.categoryLimits || {}) };
      history = { ...(data.history || {}) };
      dailyExtensions = { ...(data.dailyExtensions || { date: todayLocalStr(), perBase: {}, perCategory: {} }) };
      let incomingUsage = data.usage;
      if (!incomingUsage || incomingUsage.date !== todayLocalStr()) incomingUsage = defaultUsageForToday();
      usage = incomingUsage;
      await browser.storage.local.set({ settings, limits, categoryLimits, history, usage, dailyExtensions });
      return { ok: true };
    }

    if (msg && msg.type === 'wt_clear_data') {
      history = {};
      usage = defaultUsageForToday();
      limits = {};
      categoryLimits = {};
      dailyExtensions = { date: todayLocalStr(), perBase: {}, perCategory: {} };
      await browser.storage.local.set({ history, usage, limits, categoryLimits, dailyExtensions });
      return { ok: true };
    }

    if (msg && msg.type === 'wt_get_blocked_domains') {
      const out = {};
      for (const base of Object.keys(limits)) {
        const usedMs = getUsedMsForBaseDomain(base);
        const limitMs = getEffectiveLimitMs(base);
        out[base] = { usedMs, limitMs, blocked: usedMs >= limitMs };
      }
      return out;
    }

    if (msg && msg.type === 'wt_extend_limit_today') {
      const { base, minutes, category } = msg.payload || {};
      if ((!base && !category) || !minutes || minutes <= 0) return { ok: false, error: 'Invalid' };
      if (!dailyExtensions) dailyExtensions = { date: todayLocalStr(), perBase: {}, perCategory: {} };
      if (base) {
        const b = normalizeHost(base);
        dailyExtensions.perBase[b] = (dailyExtensions.perBase[b] || 0) + Number(minutes) * 60_000;
      }
      if (category) {
        dailyExtensions.perCategory[category] = (dailyExtensions.perCategory[category] || 0) + Number(minutes) * 60_000;
      }
      await saveDailyExtensions();
      return { ok: true };
    }

    if (msg && msg.type === 'wt_start_focus') {
      const { durationMin } = msg.payload || {};
      const durMs = Math.max(1, Number(durationMin || 25)) * 60_000;
      settings.focusEnabled = true;
      settings.focusEndAt = Date.now() + durMs;
      await saveSettings();
      return { ok: true, focusEndAt: settings.focusEndAt };
    }
    if (msg && msg.type === 'wt_stop_focus') {
      settings.focusEnabled = false;
      settings.focusEndAt = 0;
      await saveSettings();
      return { ok: true };
    }

  } catch (e) {
    console.error('Background message error:', e);
    return undefined;
  }
});

// Clean up sessions when a tab is closed
browser.tabs.onRemoved.addListener((tabId) => { sessions.delete(tabId); });

// Reset per-tab session when URL changes
browser.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.status === 'loading' && changeInfo.url) {
    const host = getHostFromUrl(changeInfo.url);
    const prev = sessions.get(tabId) || {};
    sessions.set(tabId, { ...prev, host, lastSeenTs: Date.now(), lastActiveTs: 0, continuousMs: 0, lastMilestoneBucket: 0 });
  }
  if (changeInfo.status === 'complete' && tab?.url) {
    // Enforce after load
    enforceBlockForUrl(tab.url, tabId);
  }
});

// On tab activation, enforce immediately if over limit (or focus mode)
browser.tabs.onActivated.addListener(async (activeInfo) => {
  try {
    const tab = await browser.tabs.get(activeInfo.tabId);
    if (tab && tab.url) await enforceBlockForUrl(tab.url, activeInfo.tabId);
  } catch (e) {}
});

// Midnight rollover alarm
browser.alarms.onAlarm.addListener((alarm) => {
  if (alarm && alarm.name === 'midnight-rollover') performDailyRollover().catch((e) => console.error('Rollover error', e));
});

// Request blocking: redirect navigations to blocked or soft page
browser.webRequest.onBeforeRequest.addListener(
  async (details) => {
    try {
      await ensureLoaded();
      const url = details.url || '';
      const host = getHostFromUrl(url);
      if (!host) return {};
      // Focus mode block
      if (settings?.focusEnabled && (settings?.focusEndAt || 0) > Date.now()) {
        const redirectUrl = browser.runtime.getURL(`pages/blocked/index.html?d=${encodeURIComponent('focus')}&url=${encodeURIComponent(url)}&type=focus`);
        return { redirectUrl };
      }
      // Domain limits
      for (const base of Object.keys(limits)) {
        if (!limits[base]?.minutesPerDay) continue;
        if (isDomainOrSubdomain(host, base)) {
          const usedMs = getUsedMsForBaseDomain(base);
          if (usedMs >= getEffectiveLimitMs(base)) {
            const soft = settings?.blockMode === 'soft';
            const redirectUrl = browser.runtime.getURL(`${soft ? 'pages/blocked/soft.html' : 'pages/blocked/index.html'}?d=${encodeURIComponent(base)}&url=${encodeURIComponent(url)}`);
            return { redirectUrl };
          }
        }
      }
      // Category limits
      for (const cat of Object.keys(categoryLimits || {})) {
        const lim = categoryLimits[cat];
        if (!lim || !lim.minutesPerDay) continue;
        if (categorizeHost(host) === cat) {
          const usedMs = getUsedMsForCategory(cat);
          if (usedMs >= getEffectiveCategoryLimitMs(cat)) {
            const soft = settings?.blockMode === 'soft';
            const redirectUrl = browser.runtime.getURL(`${soft ? 'pages/blocked/soft.html' : 'pages/blocked/index.html'}?d=${encodeURIComponent(cat)}&url=${encodeURIComponent(url)}&type=cat`);
            return { redirectUrl };
          }
        }
      }
      return {};
    } catch (e) {
      console.error('onBeforeRequest error', e);
      return {};
    }
  },
  { urls: ["<all_urls>"], types: ["main_frame"] },
  ["blocking"]
);

// On installed: initialize defaults and schedule alarm
browser.runtime.onInstalled.addListener(async () => {
  await ensureLoaded();
  await browser.storage.local.set({ settings, limits, categoryLimits, usage, history, dailyExtensions });
  scheduleMidnightAlarm();
});
