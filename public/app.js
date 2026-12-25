/* Mivzakon client application */

const THEME_STORAGE_KEY = 'mivzakon-theme';
const BOOKMARKS_STORAGE_KEY = 'mivzakon-bookmarks';
const VALID_COLOR_KEYS = ['crimson', 'sky', 'indigo', 'amber', 'emerald', 'violet', 'slate'];
const FRESH_WINDOW_MS = 10 * 60 * 1000;

const state = {
  events: [],
  topics: [],
  sources: [],
  bookmarks: new Set(),
  isLoadingEvents: true,
  eventsError: null,
  soundEnabled: true,
  filterTopic: 'all',
  sortOrder: 'desc',
  searchQuery: '',
  editingTopicId: null,
  editingKeywords: [],
  currentMobileUrl: '',
  sseState: 'connecting',
  isScanning: false,
  lastPollTime: null,
  pendingNewCount: 0
};

let confirmResolver = null;
let eventSource = null;
let reconnectTimer = null;

// --- Security & Formatting Helpers ---

function escapeHtml(value) {
  if (value === null || value === undefined) return '';
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function safeUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return '';
  try {
    const parsed = new URL(rawUrl, window.location.origin);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.href;
    }
  } catch (e) {
    return '';
  }
  return '';
}

function formatExactTime(dateStr) {
  if (!dateStr) return '';
  const date = new Date(dateStr);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleTimeString('he-IL', { hour: '2-digit', minute: '2-digit' });
}

function formatRelativeTime(dateStr) {
  if (!dateStr) return '';
  const date = new Date(dateStr);
  if (Number.isNaN(date.getTime())) return '';
  const diffSec = Math.floor((Date.now() - date.getTime()) / 1000);

  if (diffSec < 60) return 'עכשיו';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `לפני ${diffMin} דק'`;
  const diffHours = Math.floor(diffMin / 60);
  if (diffHours < 24) return `לפני ${diffHours} שע'`;
  return date.toLocaleDateString('he-IL', { day: '2-digit', month: '2-digit' });
}

function isFreshEvent(dateStr) {
  if (!dateStr) return false;
  const ts = new Date(dateStr).getTime();
  if (Number.isNaN(ts)) return false;
  const age = Date.now() - ts;
  return age >= -60000 && age < FRESH_WINDOW_MS;
}

function getCalendarDayKey(dateStr) {
  const date = new Date(dateStr || 0);
  if (Number.isNaN(date.getTime())) return 'unknown';
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function formatDayLabel(dateStr) {
  const date = new Date(dateStr || 0);
  if (Number.isNaN(date.getTime())) return 'מבזקים';

  const now = new Date();
  const todayKey = getCalendarDayKey(now.toISOString());
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  const yesterdayKey = getCalendarDayKey(yesterday.toISOString());
  const itemKey = getCalendarDayKey(date.toISOString());

  if (itemKey === todayKey) return 'היום';
  if (itemKey === yesterdayKey) return 'אתמול';

  const sameYear = date.getFullYear() === now.getFullYear();
  return date.toLocaleDateString('he-IL', sameYear
    ? { day: 'numeric', month: 'long' }
    : { day: 'numeric', month: 'long', year: 'numeric' }
  );
}

function resolveTopicColorKey(topic) {
  if (topic && VALID_COLOR_KEYS.includes(topic.colorKey)) {
    return topic.colorKey;
  }
  const id = topic && topic.id ? String(topic.id) : '';
  const badge = topic && topic.badgeColor ? String(topic.badgeColor) : '';

  if (id === 'yemen' || badge.includes('red') || badge.includes('rose')) return 'crimson';
  if (id === 'ukraine' || badge.includes('blue') || badge.includes('cyan') || badge.includes('sky')) return 'sky';
  if (id === 'us_politics' || badge.includes('indigo')) return 'indigo';
  if (id === 'security_attacks' || id === 'hostages' || badge.includes('amber') || badge.includes('yellow') || badge.includes('orange')) return 'amber';
  if (id === 'lebanon' || badge.includes('emerald') || badge.includes('green')) return 'emerald';
  if (badge.includes('purple') || badge.includes('violet')) return 'violet';
  return 'slate';
}

function getTopicColorKeyById(topicId) {
  const topic = state.topics.find((t) => t.id === topicId);
  return resolveTopicColorKey(topic);
}

// --- Bookmarks Persistence ---

function loadBookmarks() {
  try {
    const raw = localStorage.getItem(BOOKMARKS_STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      state.bookmarks = new Set(parsed.filter((id) => typeof id === 'string'));
    }
  } catch (e) {
    state.bookmarks = new Set();
  }
}

function saveBookmarks() {
  try {
    localStorage.setItem(BOOKMARKS_STORAGE_KEY, JSON.stringify(Array.from(state.bookmarks)));
  } catch (e) {
    // Storage unavailable; bookmarks remain in memory
  }
}

function getActiveBookmarkCount() {
  if (state.bookmarks.size === 0 || state.events.length === 0) return 0;
  let count = 0;
  for (const evt of state.events) {
    if (state.bookmarks.has(evt.id)) count += 1;
  }
  return count;
}

function toggleBookmark(eventId) {
  if (!eventId) return;
  if (state.bookmarks.has(eventId)) {
    state.bookmarks.delete(eventId);
    showToast('הוסר מהשמורים.');
  } else {
    state.bookmarks.add(eventId);
    showToast('המבזק נשמר לקריאה מאוחרת.');
  }
  saveBookmarks();
  renderTopicRail();
  renderEvents();
}

// --- Toast Notifications ---

function showToast(message, isError = false) {
  const region = document.getElementById('toastRegion');
  if (!region) return;

  const toast = document.createElement('div');
  toast.className = isError ? 'toast toast-error' : 'toast';
  toast.textContent = message;
  region.appendChild(toast);

  window.setTimeout(() => {
    toast.remove();
  }, 3400);
}

// --- Theme Management (Dark Default + Warm Paper Light Mode + Cross-Tab Sync) ---

function getCurrentTheme() {
  return document.documentElement.dataset.theme === 'light' ? 'light' : 'dark';
}

function applyTheme(theme, persist = false) {
  const next = theme === 'light' ? 'light' : 'dark';
  document.documentElement.dataset.theme = next;

  const cs = document.querySelector('meta[name="color-scheme"]');
  if (cs) cs.content = next;

  const tc = document.querySelector('meta[name="theme-color"]');
  if (tc) tc.content = next === 'light' ? '#f8f7f4' : '#0f141c';

  const btn = document.getElementById('themeToggleBtn');
  const label = document.getElementById('themeToggleLabel');
  if (btn && label) {
    const isDark = next === 'dark';
    label.textContent = isDark ? 'בהיר' : 'כהה';
    btn.setAttribute('aria-label', isDark ? 'החלף למצב בהיר' : 'החלף למצב כהה');
  }

  const sidebarThemeLabel = document.getElementById('sidebarThemeLabel');
  if (sidebarThemeLabel) {
    sidebarThemeLabel.textContent = next === 'dark' ? 'כהה' : 'בהיר';
  }

  if (persist) {
    try {
      localStorage.setItem(THEME_STORAGE_KEY, next);
    } catch (e) {
      // Storage unavailable; theme still applied in memory
    }
  }
}

function toggleTheme() {
  const next = getCurrentTheme() === 'dark' ? 'light' : 'dark';
  applyTheme(next, true);
}

window.addEventListener('storage', (e) => {
  if (e.key === THEME_STORAGE_KEY) {
    applyTheme(e.newValue === 'light' ? 'light' : 'dark', false);
  } else if (e.key === BOOKMARKS_STORAGE_KEY) {
    loadBookmarks();
    renderTopicRail();
    renderEvents();
  }
});

// --- Native <dialog> Helpers & Safari Light-Dismiss Fallback ---

function initDialogFallbacks() {
  document.querySelectorAll('[data-close-dialog]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.getAttribute('data-close-dialog');
      const dlg = id ? document.getElementById(id) : null;
      if (dlg && dlg.open) dlg.close();
    });
  });

  if (!('closedBy' in HTMLDialogElement.prototype)) {
    const isOutside = (e, dialog) => {
      const r = dialog.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };

    document.querySelectorAll('dialog[closedby="any"]').forEach((dialog) => {
      let pressedOutside = false;
      dialog.addEventListener('pointerdown', (e) => {
        pressedOutside = isOutside(e, dialog);
      });
      dialog.addEventListener('pointerup', (e) => {
        if (pressedOutside && isOutside(e, dialog)) {
          dialog.close();
        }
        pressedOutside = false;
      });
    });
  }

  const confirmDialog = document.getElementById('confirmDialog');
  if (confirmDialog) {
    confirmDialog.addEventListener('close', () => {
      const confirmed = confirmDialog.returnValue === 'confirm';
      confirmDialog.returnValue = '';
      if (confirmResolver) {
        const resolve = confirmResolver;
        confirmResolver = null;
        resolve(confirmed);
      }
    });
  }
}

function openConfirmDialog({ title, message, confirmLabel = 'אישור' }) {
  const dialog = document.getElementById('confirmDialog');
  if (!dialog) return Promise.resolve(false);

  document.getElementById('confirmDialogTitle').textContent = title;
  document.getElementById('confirmDialogMessage').textContent = message;
  document.getElementById('confirmDialogSubmit').textContent = confirmLabel;
  dialog.returnValue = '';

  return new Promise((resolve) => {
    confirmResolver = resolve;
    dialog.showModal();
  });
}

// --- Live Status Pill ---

function renderLiveStatus() {
  const pill = document.getElementById('liveStatusPill');
  const text = document.getElementById('liveStatusText');
  if (!pill || !text) return;

  if (state.sseState === 'reconnecting') {
    pill.dataset.state = 'reconnecting';
    text.textContent = 'מתחבר מחדש...';
    return;
  }

  if (state.isScanning) {
    pill.dataset.state = 'scanning';
    text.textContent = 'סורק...';
    return;
  }

  if (state.sseState === 'live') {
    pill.dataset.state = 'live';
    const updated = state.lastPollTime ? formatExactTime(state.lastPollTime) : '';
    text.textContent = updated ? `מעודכן ${updated}` : 'מחובר';
    const sidebarStatus = document.getElementById('sidebarStatusText');
    if (sidebarStatus) {
      sidebarStatus.textContent = updated ? `מעודכן ${updated}` : 'סנכרון פעיל בזמן אמת';
    }
    return;
  }

  pill.dataset.state = 'connecting';
  text.textContent = 'מתחבר...';
}

// --- New Arrivals Floating Pill ---

function renderNewArrivalsPill() {
  const btn = document.getElementById('newArrivalsBtn');
  const text = document.getElementById('newArrivalsText');
  if (!btn || !text) return;

  if (state.pendingNewCount <= 0) {
    btn.classList.add('hidden');
    return;
  }

  text.textContent =
    state.pendingNewCount === 1
      ? 'מבזק חדש הגיע · לראש הפיד'
      : `${state.pendingNewCount} מבזקים חדשים · לראש הפיד`;
  btn.classList.remove('hidden');
}

function dismissNewArrivalsPill() {
  if (state.pendingNewCount > 0) {
    state.pendingNewCount = 0;
    renderNewArrivalsPill();
  }
}

// --- Audio & Notifications ---

function playChime() {
  if (!state.soundEnabled) return;
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const now = ctx.currentTime;

    const osc1 = ctx.createOscillator();
    const gain1 = ctx.createGain();
    osc1.type = 'sine';
    osc1.frequency.setValueAtTime(587.33, now);
    gain1.gain.setValueAtTime(0.1, now);
    gain1.gain.exponentialRampToValueAtTime(0.001, now + 0.3);
    osc1.connect(gain1);
    gain1.connect(ctx.destination);
    osc1.start(now);
    osc1.stop(now + 0.3);

    const osc2 = ctx.createOscillator();
    const gain2 = ctx.createGain();
    osc2.type = 'sine';
    osc2.frequency.setValueAtTime(880.0, now + 0.11);
    gain2.gain.setValueAtTime(0.12, now + 0.11);
    gain2.gain.exponentialRampToValueAtTime(0.001, now + 0.45);
    osc2.connect(gain2);
    gain2.connect(ctx.destination);
    osc2.start(now + 0.11);
    osc2.stop(now + 0.45);
  } catch (e) {
    // AudioContext blocked prior to user interaction
  }
}

function toggleSound() {
  state.soundEnabled = !state.soundEnabled;
  const btn = document.getElementById('soundToggleBtn');
  const onIcon = document.getElementById('soundOnIcon');
  const offIcon = document.getElementById('soundOffIcon');
  const text = document.getElementById('soundText');

  if (btn) {
    btn.setAttribute('aria-pressed', String(state.soundEnabled));
    btn.setAttribute('aria-label', state.soundEnabled ? 'השתק צליל התראה' : 'הפעל צליל התראה');
  }
  if (onIcon) onIcon.classList.toggle('hidden', !state.soundEnabled);
  if (offIcon) offIcon.classList.toggle('hidden', state.soundEnabled);
  if (text) text.textContent = state.soundEnabled ? 'צליל פעיל' : 'צליל מושתק';

  const sidebarSound = document.getElementById('sidebarSoundLabel');
  if (sidebarSound) sidebarSound.textContent = state.soundEnabled ? 'פעיל' : 'מושתק';

  if (state.soundEnabled) playChime();
}

function urlBase64ToUint8Array(base64String) {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

async function registerPushSubscription() {
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) return;
  try {
    const reg = await navigator.serviceWorker.ready;
    const res = await fetch('/api/push/public-key');
    if (!res.ok) return;
    const { publicKey } = await res.json();
    if (!publicKey) return;

    let sub = await reg.pushManager.getSubscription();
    if (!sub) {
      sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(publicKey)
      });
    }

    await fetch('/api/push/subscribe', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ subscription: sub })
    });
  } catch (err) {
    console.warn('[WebPush] Registration skipped:', err);
  }
}

function updateNotifyButtonUI(permission) {
  const btn = document.getElementById('notifyBtn');
  const text = document.getElementById('notifyText');
  const onIcon = document.getElementById('notifyOnIcon');
  const offIcon = document.getElementById('notifyOffIcon');
  if (!btn || !text) return;

  btn.classList.remove('action-btn-accent', 'action-btn-active', 'action-btn-blocked');
  if (permission === 'granted') {
    btn.classList.add('action-btn-active');
    text.textContent = 'התראות פעילות';
    btn.setAttribute('aria-label', 'התראות פעילות, לחץ לבדיקה');
    if (onIcon) onIcon.classList.remove('hidden');
    if (offIcon) offIcon.classList.add('hidden');
  } else if (permission === 'denied') {
    btn.classList.add('action-btn-blocked');
    text.textContent = 'התראות חסומות';
    btn.setAttribute('aria-label', 'התראות חסומות בהגדרות הדפדפן');
    if (onIcon) onIcon.classList.add('hidden');
    if (offIcon) offIcon.classList.remove('hidden');
  } else {
    btn.classList.add('action-btn-accent');
    text.textContent = 'התראות';
    btn.setAttribute('aria-label', 'הפעל התראות בזמן אמת');
    if (onIcon) onIcon.classList.remove('hidden');
    if (offIcon) offIcon.classList.add('hidden');
  }

  const sidebarNotify = document.getElementById('sidebarNotifyLabel');
  if (sidebarNotify) {
    sidebarNotify.textContent = permission === 'granted' ? 'פעיל' : (permission === 'denied' ? 'חסום' : 'הפעל');
  }
}

function toggleNotifications() {
  if (!('Notification' in window)) {
    showToast('הדפדפן אינו תומך בהתראות שולחן עבודה.', true);
    return;
  }

  if (Notification.permission === 'denied') {
    showToast('התראות חסומות בדפדפן. ניתן לאפשר אותן בהגדרות האתר.', true);
    updateNotifyButtonUI('denied');
    return;
  }

  if (Notification.permission === 'granted') {
    registerPushSubscription();
    new Notification('מבזקון פעיל', {
      body: 'התראות בזמן אמת מופעלות עבור מכשיר זה.',
      icon: '/icons/icon-192.png'
    });
    showToast('התראות בזמן אמת פעילות.');
    updateNotifyButtonUI('granted');
    return;
  }

  Notification.requestPermission().then((permission) => {
    updateNotifyButtonUI(permission);
    if (permission === 'granted') {
      registerPushSubscription();
      new Notification('התראות מבזקון הופעלו', {
        body: 'תקבל עדכון ברגע שמתפרסם מבזק בתחומי העניין שלך.',
        icon: '/icons/icon-192.png'
      });
      playChime();
      showToast('התראות הופעלו בהצלחה.');
    }
  });
}

// --- Unified Topic Filter Rail ---

function renderTopicRail() {
  const rail = document.getElementById('topicFilterRail');
  if (!rail) return;

  const allTopics = state.topics;

  if (
    state.filterTopic !== 'all' &&
    state.filterTopic !== 'saved' &&
    !allTopics.some((t) => t.id === state.filterTopic)
  ) {
    state.filterTopic = 'all';
  }

  const allActive = state.filterTopic === 'all';
  const savedActive = state.filterTopic === 'saved';
  const savedCount = getActiveBookmarkCount();
  const savedLabel = savedCount > 0 ? `שמורים (${savedCount})` : 'שמורים';

  const pills = [];

  pills.push(`
    <div class="rail-pill${allActive ? ' is-active' : ''}">
      <button type="button" class="rail-pill-btn" data-filter-topic="all" aria-pressed="${allActive}">
        <span>הכל</span>
      </button>
    </div>
  `);

  for (const topic of allTopics) {
    const colorKey = resolveTopicColorKey(topic);
    const safeId = escapeHtml(topic.id);
    const safeTitle = escapeHtml(topic.title);
    const isActive = state.filterTopic === topic.id;
    const isDisabled = !topic.enabled;

    pills.push(`
      <div class="rail-pill has-topic-color topic-color-${colorKey}${isActive ? ' is-active' : ''}${isDisabled ? ' is-disabled' : ''}">
        <button type="button" class="rail-pill-btn" data-filter-topic="${safeId}" aria-pressed="${isActive}" title="${safeTitle}${isDisabled ? ' (מושבת - לחץ על החץ להפעלה)' : ''}">
          <span class="rail-pill-dot" aria-hidden="true"></span>
          <span class="rail-pill-title">${safeTitle}</span>
        </button>
        <button type="button" class="topic-chevron-btn" data-topic-menu-id="${safeId}" aria-label="אפשרויות עבור ${safeTitle}" aria-haspopup="true" aria-expanded="false" title="אפשרויות תחום">
          <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <polyline points="6 9 12 15 18 9"/>
          </svg>
        </button>
      </div>
    `);
  }

  pills.push(`
    <div class="rail-pill${savedActive ? ' is-active' : ''}">
      <button type="button" class="rail-pill-btn" data-filter-topic="saved" aria-pressed="${savedActive}">
        <svg width="13" height="13" viewBox="0 0 24 24" fill="${savedActive ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"/>
        </svg>
        <span>${escapeHtml(savedLabel)}</span>
      </button>
    </div>
  `);

  rail.innerHTML = pills.join('');
  renderSidebarTopics();
}

function renderSidebarTopics() {
  const list = document.getElementById('sidebarTopicsList');
  if (!list) return;

  const allActive = state.filterTopic === 'all';
  const savedActive = state.filterTopic === 'saved';
  const savedCount = getActiveBookmarkCount();

  const items = [];

  items.push(`
    <div class="sidebar-topic-item${allActive ? ' is-active' : ''}" role="listitem">
      <button type="button" class="sidebar-topic-btn" data-filter-topic="all" aria-pressed="${allActive}">
        <span class="sidebar-topic-dot" style="background-color: var(--text-meta)" aria-hidden="true"></span>
        <span class="sidebar-topic-label">כל המבזקים</span>
      </button>
    </div>
  `);

  items.push(`
    <div class="sidebar-topic-item${savedActive ? ' is-active' : ''}" role="listitem">
      <button type="button" class="sidebar-topic-btn" data-filter-topic="saved" aria-pressed="${savedActive}">
        <span class="sidebar-topic-dot" style="background-color: var(--accent)" aria-hidden="true"></span>
        <span class="sidebar-topic-label">שמורים</span>
        ${savedCount > 0 ? `<span class="sidebar-topic-count">(${savedCount})</span>` : ''}
      </button>
    </div>
  `);

  for (const topic of state.topics) {
    const colorKey = resolveTopicColorKey(topic);
    const safeId = escapeHtml(topic.id);
    const safeTitle = escapeHtml(topic.title);
    const isActive = state.filterTopic === topic.id;
    const isDisabled = !topic.enabled;
    const kwCount = Array.isArray(topic.keywords) ? topic.keywords.length : 0;

    items.push(`
      <div class="sidebar-topic-item topic-color-${colorKey}${isActive ? ' is-active' : ''}${isDisabled ? ' is-disabled' : ''}" role="listitem">
        <button type="button" class="sidebar-topic-btn" data-filter-topic="${safeId}" aria-pressed="${isActive}" title="${safeTitle}${isDisabled ? ' (מושבת)' : ''}">
          <span class="sidebar-topic-dot" aria-hidden="true"></span>
          <span class="sidebar-topic-label">${safeTitle}</span>
          ${isDisabled ? '<span class="sidebar-topic-muted-tag">מושבת</span>' : `<span class="sidebar-topic-count">${kwCount}</span>`}
        </button>
        <button type="button" class="topic-chevron-btn" data-topic-menu-id="${safeId}" aria-label="אפשרויות עבור ${safeTitle}" aria-haspopup="true" aria-expanded="false" title="אפשרויות תחום">
          <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <polyline points="6 9 12 15 18 9"/>
          </svg>
        </button>
      </div>
    `);
  }

  list.innerHTML = items.join('');
}

function updateSortButtonUI() {
  const text = state.sortOrder === 'desc' ? 'חדש לישן' : 'ישן לחדש';
  const label = document.getElementById('sortToggleLabel');
  if (label) {
    label.textContent = text;
  }
  const sidebarSort = document.getElementById('sidebarSortLabel');
  if (sidebarSort) {
    sidebarSort.textContent = text;
  }
}

// --- Topics Manager Dialog ---

function openTopicsDialog() {
  const dialog = document.getElementById('topicsDialog');
  if (!dialog) return;
  const errEl = document.getElementById('addTopicError');
  if (errEl) {
    errEl.textContent = '';
    errEl.classList.add('hidden');
  }
  renderTopicsManagerList();
  dialog.showModal();
}

function renderTopicsManagerList() {
  const list = document.getElementById('topicsManagerList');
  if (!list) return;

  if (state.topics.length === 0) {
    list.innerHTML = '<p class="section-hint">אין תחומים מוגדרים. הוסף תחום למטה כדי להתחיל לעקוב.</p>';
    return;
  }

  list.innerHTML = state.topics
    .map((topic) => {
      const colorKey = resolveTopicColorKey(topic);
      const safeId = escapeHtml(topic.id);
      const safeTitle = escapeHtml(topic.title);
      const kwCount = Array.isArray(topic.keywords) ? topic.keywords.length : 0;
      const isEnabled = Boolean(topic.enabled);

      return `
        <div class="manager-row${isEnabled ? '' : ' is-disabled'}" role="listitem">
          <div class="manager-row-start">
            <input type="checkbox" data-topic-toggle="${safeId}" aria-label="הפעל או השבת את ${safeTitle}" ${isEnabled ? 'checked' : ''}>
            <span class="topic-dot topic-color-${colorKey}" aria-hidden="true"></span>
            <div class="manager-row-info">
              <span class="manager-row-title">${safeTitle}</span>
              <span class="manager-row-meta">${kwCount} מילים</span>
            </div>
          </div>
          <div class="manager-row-actions">
            <button type="button" class="manager-action-btn" data-action="edit-topic" data-id="${safeId}">ערוך</button>
            <button type="button" class="manager-action-btn manager-action-delete" data-action="delete-topic" data-id="${safeId}">מחק</button>
          </div>
        </div>
      `;
    })
    .join('');
}

async function handleCreateTopic(e) {
  e.preventDefault();
  const titleInput = document.getElementById('newTopicTitle');
  const keywordsInput = document.getElementById('newTopicKeywords');
  const colorRadio = document.querySelector('input[name="newTopicColor"]:checked');
  const errEl = document.getElementById('addTopicError');

  const title = titleInput.value.trim();
  const keywords = keywordsInput.value.trim();
  const colorKey = colorRadio && VALID_COLOR_KEYS.includes(colorRadio.value) ? colorRadio.value : 'crimson';

  if (!title || !keywords) {
    if (errEl) {
      errEl.textContent = 'נא להזין שם תחום ומילות מפתח.';
      errEl.classList.remove('hidden');
    }
    return;
  }

  if (errEl) errEl.classList.add('hidden');

  try {
    const res = await fetch('/api/topics', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title, keywords, colorKey })
    });
    if (!res.ok) throw new Error('Request failed');
    const created = await res.json();
    state.topics.push(created);
    renderTopicRail();
    renderTopicsManagerList();
    titleInput.value = '';
    keywordsInput.value = '';
    showToast(`התחום "${created.title}" נוסף למעקב.`);
  } catch (err) {
    console.error('Failed to create topic:', err);
    if (errEl) {
      errEl.textContent = 'שגיאה ביצירת התחום. נסה שוב.';
      errEl.classList.remove('hidden');
    }
  }
}

async function setTopicEnabled(id, enabled, checkbox) {
  const topic = state.topics.find((t) => t.id === id);
  if (!topic) return;

  try {
    const res = await fetch(`/api/topics/${encodeURIComponent(id)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled })
    });
    if (!res.ok) throw new Error('Request failed');
    topic.enabled = enabled;
    renderTopicRail();
    renderTopicsManagerList();
    renderEvents();
  } catch (err) {
    console.error('Failed to toggle topic:', err);
    if (checkbox) checkbox.checked = !enabled;
    showToast('שגיאה בעדכון סטטוס התחום.', true);
  }
}

async function deleteTopic(id) {
  const topic = state.topics.find((t) => t.id === id);
  if (!topic) return;

  const confirmed = await openConfirmDialog({
    title: 'מחיקת תחום עניין',
    message: `להסיר את התחום "${topic.title}" מרשימת המעקב?`,
    confirmLabel: 'מחק תחום'
  });
  if (!confirmed) return;

  try {
    const res = await fetch(`/api/topics/${encodeURIComponent(id)}`, { method: 'DELETE' });
    if (!res.ok) throw new Error('Request failed');
    state.topics = state.topics.filter((t) => t.id !== id);
    if (state.filterTopic === id) {
      state.filterTopic = 'all';
    }
    renderTopicRail();
    renderTopicsManagerList();
    renderEvents();
    showToast('התחום הוסר.');
  } catch (err) {
    console.error('Failed to delete topic:', err);
    showToast('שגיאה במחיקת התחום.', true);
  }
}

// --- Edit Topic Dialog ---

function openEditTopicDialog(id) {
  const topic = state.topics.find((t) => t.id === id);
  const dialog = document.getElementById('editTopicDialog');
  if (!topic || !dialog) return;

  state.editingTopicId = id;
  state.editingKeywords = Array.isArray(topic.keywords) ? [...topic.keywords] : [];

  document.getElementById('editTopicTitle').value = topic.title || '';
  document.getElementById('newKeywordInput').value = '';
  const errEl = document.getElementById('editTopicError');
  errEl.textContent = '';
  errEl.classList.add('hidden');

  renderEditDialogKeywords();
  dialog.showModal();
}

function renderEditDialogKeywords() {
  const container = document.getElementById('editKeywordsBadges');
  const countEl = document.getElementById('keywordCountBadge');
  if (!container || !countEl) return;

  countEl.textContent = `${state.editingKeywords.length} מילים`;

  if (state.editingKeywords.length === 0) {
    container.innerHTML = '<span class="section-hint">אין מילות מפתח. הוסף לפחות מילה אחת.</span>';
    return;
  }

  container.innerHTML = state.editingKeywords
    .map((kw, idx) => {
      const safeKw = escapeHtml(kw);
      return `
        <span class="keyword-pill" role="listitem">
          <span>${safeKw}</span>
          <button type="button" class="keyword-remove-btn" data-remove-kw="${idx}" aria-label="הסר מילת מפתח ${safeKw}">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <line x1="18" y1="6" x2="6" y2="18"/>
              <line x1="6" y1="6" x2="18" y2="18"/>
            </svg>
          </button>
        </span>
      `;
    })
    .join('');
}

function addKeywordToEditDialog() {
  const input = document.getElementById('newKeywordInput');
  const raw = input.value.trim();
  if (!raw) return;

  const added = raw
    .split(',')
    .map((w) => w.trim())
    .filter((w) => w.length > 0 && !state.editingKeywords.includes(w));

  if (added.length > 0) {
    state.editingKeywords.push(...added);
    renderEditDialogKeywords();
  }
  input.value = '';
  input.focus();
}

async function saveEditedTopic() {
  if (!state.editingTopicId) return;
  const errEl = document.getElementById('editTopicError');
  const newTitle = document.getElementById('editTopicTitle').value.trim();

  if (!newTitle) {
    errEl.textContent = 'נא להזין שם תחום.';
    errEl.classList.remove('hidden');
    return;
  }
  if (state.editingKeywords.length === 0) {
    errEl.textContent = 'נא להגדיר לפחות מילת מפתח אחת.';
    errEl.classList.remove('hidden');
    return;
  }

  errEl.classList.add('hidden');

  try {
    const res = await fetch(`/api/topics/${encodeURIComponent(state.editingTopicId)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: newTitle,
        keywords: state.editingKeywords
      })
    });
    if (!res.ok) throw new Error('Request failed');
    const updated = await res.json();
    const idx = state.topics.findIndex((t) => t.id === state.editingTopicId);
    if (idx !== -1) state.topics[idx] = updated;

    renderTopicRail();
    renderTopicsManagerList();
    renderEvents();
    document.getElementById('editTopicDialog').close();
    showToast('התחום עודכן.');
  } catch (err) {
    console.error('Failed to save topic:', err);
    errEl.textContent = 'שגיאה בשמירת השינויים. נסה שוב.';
    errEl.classList.remove('hidden');
  }
}

// --- Sources Dialog ---

async function refreshSourcesList() {
  const res = await fetch('/api/sources');
  if (!res.ok) throw new Error('Failed to load sources');
  state.sources = await res.json();
  renderSourcesDialog();
  updateFooterSourceCount();
}

async function openSourcesDialog() {
  const dialog = document.getElementById('sourcesDialog');
  const body = document.getElementById('sourcesDialogBody');
  if (!dialog || !body) return;

  body.innerHTML = '<div class="sources-loading">טוען רשימת מקורות...</div>';
  dialog.showModal();

  try {
    await refreshSourcesList();
  } catch (err) {
    console.error('Failed to load sources:', err);
    body.innerHTML = '<div class="sources-loading">לא ניתן לטעון את רשימת המקורות כרגע.</div>';
  }
}

function renderSourcesDialog() {
  const body = document.getElementById('sourcesDialogBody');
  if (!body) return;

  if (!Array.isArray(state.sources) || state.sources.length === 0) {
    body.innerHTML = '<div class="sources-loading">לא נמצאו מקורות מוגדרים.</div>';
    return;
  }

  const rssSources = state.sources.filter((s) => (s.type || 'rss') !== 'telegram');
  const telegramSources = state.sources.filter((s) => s.type === 'telegram');

  const renderGroup = (title, items) => {
    if (items.length === 0) return '';
    return `
      <div class="sources-group">
        <h3 class="sources-group-title">${escapeHtml(title)}</h3>
        ${items
          .map((src) => {
            const safeId = escapeHtml(src.id);
            const safeName = escapeHtml(src.name);
            const isEnabled = src.enabled !== false;
            const health = src.health || null;
            let statusClass = 'source-status-ok';
            let statusLabel = 'פעיל';

            if (!isEnabled) {
              statusClass = 'source-status-off';
              statusLabel = 'מושבת';
            } else if (health && (health.ok === false || health.status === 'error')) {
              statusClass = 'source-status-err';
              statusLabel = 'שגיאה';
            }

            const errText = health ? health.error || health.lastError : '';
            const errTitle = errText ? ` title="${escapeHtml(errText)}"` : '';
            const typeLabel = src.type === 'telegram' ? 'Telegram' : 'RSS';

            return `
              <div class="source-row">
                <div class="source-info">
                  <span class="source-name">${safeName}</span>
                  <span class="source-meta">
                    <span>${typeLabel}</span>
                    <span class="source-status ${statusClass}"${errTitle}>${statusLabel}</span>
                  </span>
                </div>
                <label class="source-switch">
                  <input type="checkbox" data-source-id="${safeId}" aria-label="הפעל או השבת את ${safeName}" ${isEnabled ? 'checked' : ''}>
                </label>
              </div>
            `;
          })
          .join('')}
      </div>
    `;
  };

  body.innerHTML =
    renderGroup('ערוצי RSS', rssSources) +
    renderGroup('ערוצי טלגרם', telegramSources);
}

async function handleToggleSource(id, enabled, checkbox) {
  try {
    const res = await fetch(`/api/sources/${encodeURIComponent(id)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled })
    });
    if (!res.ok) throw new Error('Failed to update source');

    const src = state.sources.find((s) => s.id === id);
    if (src) src.enabled = enabled;
    renderSourcesDialog();
    updateFooterSourceCount();
    showToast(enabled ? 'המקור הופעל.' : 'המקור הושבת.');
  } catch (err) {
    console.error('Failed to toggle source:', err);
    if (checkbox) checkbox.checked = !enabled;
    showToast('לא ניתן לעדכן את המקור כרגע.', true);
  }
}

async function handleSourcesPollNow() {
  const btn = document.getElementById('sourcesPollNowBtn');
  if (btn) btn.disabled = true;
  try {
    const res = await fetch('/api/poll-now', { method: 'POST' });
    if (!res.ok) throw new Error('Poll failed');
    showToast('סריקת מקורות הופעלה.');
    window.setTimeout(async () => {
      try {
        await refreshSourcesList();
      } catch (e) {
        // Ignore refresh error if dialog was closed or offline
      } finally {
        if (btn) btn.disabled = false;
      }
    }, 1500);
  } catch (err) {
    showToast('שגיאה בהפעלת הסריקה.', true);
    if (btn) btn.disabled = false;
  }
}

function updateFooterSourceCount() {
  const el = document.getElementById('footerSourceCount');
  if (!el) return;
  if (Array.isArray(state.sources) && state.sources.length > 0) {
    const activeCount = state.sources.filter((s) => s.enabled !== false).length;
    el.textContent = `מנטר ${activeCount} מקורות חדשות בזמן אמת`;
    const badge = document.getElementById('sidebarSourceBadge');
    if (badge) badge.textContent = String(activeCount);
    const meta = document.getElementById('sidebarMetaDetails');
    if (meta) meta.textContent = `${activeCount} מקורות RSS וטלגרם`;
  }
}

// --- Mobile Dialog ---

async function openMobileDialog() {
  const dialog = document.getElementById('mobileDialog');
  if (!dialog) return;

  dialog.showModal();

  try {
    const res = await fetch('/api/network-info');
    if (!res.ok) throw new Error('Network info failed');
    const info = await res.json();
    state.currentMobileUrl = info.mobileUrl || window.location.origin;
  } catch (err) {
    state.currentMobileUrl = window.location.origin;
  }

  const urlEl = document.getElementById('mobileDirectUrl');
  const qrImg = document.getElementById('mobileQrCode');
  if (urlEl) urlEl.textContent = state.currentMobileUrl;
  if (qrImg) {
    qrImg.src = `https://api.qrserver.com/v1/create-qr-code/?size=160x160&data=${encodeURIComponent(state.currentMobileUrl)}`;
  }
}

async function copyMobileUrl() {
  if (!state.currentMobileUrl) return;
  try {
    await navigator.clipboard.writeText(state.currentMobileUrl);
    showToast('הכתובת הועתקה ללוח.');
  } catch (err) {
    showToast('לא ניתן להעתיק אוטומטית. סמן והעתק את הכתובת ידנית.', true);
  }
}

async function sendTestPushNotification() {
  try {
    const res = await fetch('/api/push/test', { method: 'POST' });
    if (!res.ok) throw new Error('Push test failed');
    showToast('התראת בדיקה נשלחה למכשירים הרשומים.');
  } catch (err) {
    showToast('שגיאה בשליחת התראת הבדיקה.', true);
  }
}

// --- Share Helper ---

async function shareEvent(eventId) {
  const evt = state.events.find((e) => e.id === eventId);
  if (!evt) return;

  const sources = Array.isArray(evt.sources) ? evt.sources : [];
  const primaryUrl = sources[0] ? safeUrl(sources[0].url) : '';
  const title = (evt.title || '').trim();
  const shareUrl = primaryUrl || window.location.href;

  if (typeof navigator.share === 'function') {
    try {
      await navigator.share({ title, url: shareUrl });
      return;
    } catch (err) {
      if (err && err.name === 'AbortError') return;
    }
  }

  const copyPayload = primaryUrl ? `${title}\n${primaryUrl}` : title;
  try {
    await navigator.clipboard.writeText(copyPayload);
    showToast('הקישור הועתק לשיתוף.');
  } catch (err) {
    showToast('לא ניתן להעתיק את הקישור.', true);
  }
}

// --- News Stream Rendering (Editorial Wire Timeline) ---

function renderNewsItemMarkup(evt) {
  const colorKey = getTopicColorKeyById(evt.topicId);
  const sources = Array.isArray(evt.sources) ? evt.sources : [];
  const primarySource = sources[0] || null;
  const otherSources = sources.slice(1);
  const primaryUrl = primarySource ? safeUrl(primarySource.url) : '';
  const exactTime = formatExactTime(evt.firstReportedAt);
  const relTime = formatRelativeTime(evt.firstReportedAt);
  const fresh = isFreshEvent(evt.firstReportedAt);
  const isSaved = state.bookmarks.has(evt.id);

  const safeId = escapeHtml(evt.id);
  const safeTitle = escapeHtml(evt.title);
  const safeTopicTitle = escapeHtml(evt.topicTitle || 'מבזק');

  let rawSummary = (evt.summary || '').trim();
  const rawTitle = (evt.title || '').trim();
  if (rawSummary && rawTitle) {
    if (rawSummary === rawTitle) {
      rawSummary = '';
    } else if (rawSummary.startsWith(rawTitle)) {
      const remainder = rawSummary.slice(rawTitle.length).replace(/^[\s.:\-,]+/, '').trim();
      rawSummary = remainder.length >= 15 ? remainder : '';
    }
  }
  const safeSummary = rawSummary ? escapeHtml(rawSummary) : '';

  const headlineMarkup = primaryUrl
    ? `<a href="${escapeHtml(primaryUrl)}" target="_blank" rel="noopener noreferrer">${safeTitle}</a>`
    : safeTitle;

  const firstReportedMarkup = primarySource
    ? `<span class="first-source">פורסם לראשונה ב-${escapeHtml(primarySource.source)}</span>`
    : '';

  const otherSourcesMarkup =
    otherSources.length > 0
      ? `<div class="also-reported">
           <span class="also-label">דווח גם ב:</span>
           ${otherSources
             .map((s) => {
               const url = safeUrl(s.url);
               const name = escapeHtml(s.source);
               return url
                 ? `<a class="source-chip" href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${name}</a>`
                 : `<span class="source-chip">${name}</span>`;
             })
             .join('')}
         </div>`
      : '';

  const sourcesRowMarkup = primarySource
    ? `<div class="news-sources-row">
         ${
           primaryUrl
             ? `<a class="primary-source-link" href="${escapeHtml(primaryUrl)}" target="_blank" rel="noopener noreferrer">
                  <span>קרא ב-${escapeHtml(primarySource.source)}</span>
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>
                    <polyline points="15 3 21 3 21 9"/>
                    <line x1="10" y1="14" x2="21" y2="3"/>
                  </svg>
                </a>`
             : `<span class="primary-source-link">${escapeHtml(primarySource.source)}</span>`
         }
         ${otherSourcesMarkup}
       </div>`
    : '';

  return `
    <article class="news-item" data-event-id="${safeId}">
      <div class="wire-time-col">
        <time class="wire-time-exact" datetime="${escapeHtml(evt.firstReportedAt || '')}">${escapeHtml(exactTime || '--:--')}</time>
        ${relTime ? `<span class="wire-time-rel">${escapeHtml(relTime)}</span>` : ''}
        ${fresh ? '<span class="fresh-tag">חדש</span>' : ''}
      </div>

      <div class="wire-content">
        <div class="wire-meta">
          <div class="wire-meta-start">
            <span class="topic-badge topic-color-${colorKey}">${safeTopicTitle}</span>
            ${firstReportedMarkup}
          </div>

          <div class="wire-actions">
            <button type="button" class="wire-action-btn${isSaved ? ' is-saved' : ''}" data-action="toggle-bookmark" data-id="${safeId}" aria-pressed="${isSaved}" aria-label="${isSaved ? 'הסר מהשמורים' : 'שמור מבזק'}" title="${isSaved ? 'הסר מהשמורים' : 'שמור לקריאה מאוחרת'}">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="${isSaved ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"/>
              </svg>
            </button>
            <button type="button" class="wire-action-btn" data-action="share-event" data-id="${safeId}" aria-label="שתף או העתק קישור" title="שתף או העתק">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <circle cx="18" cy="5" r="3"/>
                <circle cx="6" cy="12" r="3"/>
                <circle cx="18" cy="19" r="3"/>
                <line x1="8.59" y1="13.51" x2="15.42" y2="17.49"/>
                <line x1="15.41" y1="6.51" x2="8.59" y2="10.49"/>
              </svg>
            </button>
            <button type="button" class="wire-action-btn wire-action-dismiss" data-action="delete-event" data-id="${safeId}" aria-label="הסר מבזק מהפיד" title="הסר מהפיד">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <line x1="18" y1="6" x2="6" y2="18"/>
                <line x1="6" y1="6" x2="18" y2="18"/>
              </svg>
            </button>
          </div>
        </div>

        <h3 class="news-headline">${headlineMarkup}</h3>
        ${safeSummary ? `<p class="news-summary">${safeSummary}</p>` : ''}
        ${sourcesRowMarkup}
      </div>
    </article>
  `;
}

function renderEvents() {
  const container = document.getElementById('eventsContainer');
  if (!container) return;

  container.setAttribute('aria-busy', String(state.isLoadingEvents));

  if (state.isLoadingEvents) {
    container.innerHTML = `
      <div class="skeleton-list" aria-label="טוען מבזקים">
        <div class="skeleton-row-item">
          <div class="skeleton-time-col"><span class="skeleton-line skeleton-time"></span><span class="skeleton-line skeleton-rel"></span></div>
          <div class="skeleton-content-col"><span class="skeleton-pill"></span><div class="skeleton-line skeleton-title"></div><div class="skeleton-line skeleton-body"></div></div>
        </div>
        <div class="skeleton-row-item">
          <div class="skeleton-time-col"><span class="skeleton-line skeleton-time"></span><span class="skeleton-line skeleton-rel"></span></div>
          <div class="skeleton-content-col"><span class="skeleton-pill"></span><div class="skeleton-line skeleton-title"></div><div class="skeleton-line skeleton-body"></div></div>
        </div>
      </div>
    `;
    return;
  }

  if (state.eventsError) {
    container.innerHTML = `
      <div class="state-card" role="alert">
        <h2 class="state-title">לא ניתן לטעון את המבזקים</h2>
        <p class="state-desc">${escapeHtml(state.eventsError)}</p>
        <button type="button" class="btn-primary" data-action="retry-events">נסה שוב</button>
      </div>
    `;
    return;
  }

  let filtered = state.events.slice();
  const isSavedView = state.filterTopic === 'saved';
  const hasActiveFilter = state.filterTopic !== 'all' || state.searchQuery.length > 0;
  const disabledTopicIds = new Set(state.topics.filter((t) => !t.enabled).map((t) => t.id));
  const isSelectedTopicDisabled = state.filterTopic !== 'all' && disabledTopicIds.has(state.filterTopic);

  if (isSavedView) {
    filtered = filtered.filter((e) => state.bookmarks.has(e.id));
  } else if (state.filterTopic !== 'all') {
    filtered = filtered.filter((e) => e.topicId === state.filterTopic);
  } else {
    // In 'all' view, hide events belonging to disabled topics
    filtered = filtered.filter((e) => !disabledTopicIds.has(e.topicId));
  }

  if (state.searchQuery) {
    const q = state.searchQuery.toLowerCase();
    filtered = filtered.filter(
      (e) =>
        (e.title && e.title.toLowerCase().includes(q)) ||
        (e.summary && e.summary.toLowerCase().includes(q))
    );
  }

  filtered.sort((a, b) => {
    const timeA = new Date(a.firstReportedAt || a.lastUpdatedAt || 0).getTime();
    const timeB = new Date(b.firstReportedAt || b.lastUpdatedAt || 0).getTime();
    return state.sortOrder === 'asc' ? timeA - timeB : timeB - timeA;
  });

  const disabledBannerMarkup = isSelectedTopicDisabled
    ? `
      <div class="topic-disabled-notice" role="status">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><line x1="4.93" y1="4.93" x2="19.07" y2="19.07"/></svg>
        <span>תחום זה מושבת כעת והתראותיו מושתקות.</span>
        <button type="button" class="btn-enable-topic" data-action="enable-topic" data-id="${escapeHtml(state.filterTopic)}">הפעל מחדש</button>
      </div>
    `
    : '';

  if (filtered.length === 0) {
    if (isSavedView && !state.searchQuery) {
      container.innerHTML = `
        <div class="state-card">
          <h2 class="state-title">אין עדיין מבזקים שמורים</h2>
          <p class="state-desc">לחץ על סמל הסימנייה בכל מבזק כדי לשמור אותו לקריאה מאוחרת.</p>
          <button type="button" class="btn-secondary" data-action="reset-filters">הצג את כל המבזקים</button>
        </div>
      `;
    } else if (hasActiveFilter) {
      container.innerHTML = `
        ${disabledBannerMarkup}
        <div class="state-card">
          <h2 class="state-title">לא נמצאו מבזקים התואמים לסינון</h2>
          <p class="state-desc">נסה להרחיב את החיפוש או לבטל את הסינון לפי תחום.</p>
          <button type="button" class="btn-secondary" data-action="reset-filters">נקה סינון</button>
        </div>
      `;
    } else {
      container.innerHTML = `
        <div class="state-card">
          <h2 class="state-title">עדיין אין מבזקים. המערכת מנטרת ברקע</h2>
          <p class="state-desc">ברגע שיפורסם מבזק באחד מתחומי העניין שלך הוא יופיע כאן מיידית.</p>
          <button type="button" class="btn-primary" data-action="poll-now">סרוק כעת</button>
        </div>
      `;
    }
    return;
  }

  // Group events by calendar day in current sort order
  const groups = [];
  const groupMap = new Map();

  for (const evt of filtered) {
    const ts = evt.firstReportedAt || evt.lastUpdatedAt || '';
    const key = getCalendarDayKey(ts);
    if (!groupMap.has(key)) {
      const group = { key, label: formatDayLabel(ts), items: [] };
      groupMap.set(key, group);
      groups.push(group);
    }
    groupMap.get(key).items.push(evt);
  }

  const groupsMarkup = groups
    .map(
      (group) => `
        <section class="day-group" aria-label="${escapeHtml(group.label)}">
          <h2 class="day-divider"><span>${escapeHtml(group.label)}</span></h2>
          <div class="day-items">
            ${group.items.map(renderNewsItemMarkup).join('')}
          </div>
        </section>
      `
    )
    .join('');

  container.innerHTML = disabledBannerMarkup + groupsMarkup;
}

// --- Event Actions ---

async function deleteEvent(id) {
  try {
    const res = await fetch(`/api/events/${encodeURIComponent(id)}`, { method: 'DELETE' });
    if (!res.ok) throw new Error('Delete failed');
    state.events = state.events.filter((e) => e.id !== id);
    if (state.bookmarks.delete(id)) {
      saveBookmarks();
    }
    renderTopicRail();
    renderEvents();
  } catch (err) {
    console.error('Failed to delete event:', err);
    showToast('שגיאה בהסרת המבזק.', true);
  }
}

async function clearAllEvents() {
  if (state.events.length === 0) {
    showToast('הפיד כבר ריק.');
    return;
  }

  const confirmed = await openConfirmDialog({
    title: 'ניקוי היסטוריית מבזקים',
    message: 'למחוק את כל המבזקים המוצגים בפיד? מבזקים חדשים ימשיכו להגיע בזמן אמת.',
    confirmLabel: 'נקה פיד'
  });
  if (!confirmed) return;

  try {
    const res = await fetch('/api/events', { method: 'DELETE' });
    if (!res.ok) throw new Error('Clear failed');
    state.events = [];
    renderTopicRail();
    renderEvents();
    showToast('הפיד נוקה.');
  } catch (err) {
    console.error('Failed to clear events:', err);
    showToast('שגיאה בניקוי הפיד.', true);
  }
}

async function triggerManualPoll() {
  const icon = document.getElementById('pollIcon');
  if (icon) icon.classList.add('is-spinning');
  try {
    const res = await fetch('/api/poll-now', { method: 'POST' });
    if (!res.ok) throw new Error('Poll failed');
    showToast('סריקת מקורות הופעלה.');
  } catch (err) {
    showToast('שגיאה בהפעלת הסריקה.', true);
  } finally {
    window.setTimeout(() => {
      if (icon) icon.classList.remove('is-spinning');
    }, 1200);
  }
}

// --- Initial Data Loading ---

async function loadTopics() {
  try {
    const res = await fetch('/api/topics');
    if (!res.ok) throw new Error('Topics fetch failed');
    state.topics = await res.json();
    renderTopicRail();
    renderTopicsManagerList();
  } catch (err) {
    console.error('Failed to load topics:', err);
  }
}

async function loadEvents() {
  state.isLoadingEvents = true;
  state.eventsError = null;
  renderEvents();

  try {
    const res = await fetch(`/api/events?sort=${encodeURIComponent(state.sortOrder)}`);
    if (!res.ok) throw new Error('שרת החדשות החזיר שגיאה.');
    state.events = await res.json();
    state.isLoadingEvents = false;
    renderTopicRail();
    renderEvents();
  } catch (err) {
    console.error('Failed to load events:', err);
    state.isLoadingEvents = false;
    state.eventsError = 'אירעה שגיאה בטעינת המבזקים מהשרת. בדוק את החיבור ונסה שוב.';
    renderEvents();
  }
}

async function loadInitialMeta() {
  try {
    const [statsRes, sourcesRes] = await Promise.all([
      fetch('/api/stats'),
      fetch('/api/sources')
    ]);
    if (statsRes.ok) {
      const stats = await statsRes.json();
      if (stats.lastPollTime) state.lastPollTime = stats.lastPollTime;
      state.isScanning = Boolean(stats.isScanning);
      renderLiveStatus();
    }
    if (sourcesRes.ok) {
      state.sources = await sourcesRes.json();
      updateFooterSourceCount();
    }
  } catch (err) {
    // Non-critical metadata fetch
  }
}

// --- Server-Sent Events (SSE) ---

function connectSSE() {
  if (eventSource) {
    eventSource.close();
  }
  if (reconnectTimer) {
    window.clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }

  eventSource = new EventSource('/api/stream');

  eventSource.onopen = () => {
    state.sseState = 'live';
    renderLiveStatus();
  };

  eventSource.onmessage = (e) => {
    try {
      const { type, data } = JSON.parse(e.data);

      if (type === 'CONNECTED') {
        state.sseState = 'live';
        renderLiveStatus();
      } else if (type === 'NEW_ALERT' && data) {
        const exists = state.events.some((ev) => ev.id === data.id);
        if (!exists) {
          state.events.unshift(data);
          if (window.scrollY > 220) {
            state.pendingNewCount += 1;
            renderNewArrivalsPill();
          }
        }
        state.eventsError = null;
        state.isLoadingEvents = false;
        renderTopicRail();
        renderEvents();
        playChime();

        if ('Notification' in window && Notification.permission === 'granted') {
          new Notification(`[${data.topicTitle || 'מבזקון'}] מבזק חדש`, {
            body: data.title || '',
            icon: '/icons/icon-192.png',
            tag: data.id
          });
        }
      } else if (type === 'CLUSTER_UPDATED' && data) {
        const idx = state.events.findIndex((ev) => ev.id === data.id);
        if (idx !== -1) {
          state.events[idx] = data;
          renderEvents();
        }
      } else if (type === 'CLUSTER_DELETED' && data && data.id) {
        state.events = state.events.filter((ev) => ev.id !== data.id);
        renderTopicRail();
        renderEvents();
      } else if (type === 'ALL_CLEARED') {
        state.events = [];
        dismissNewArrivalsPill();
        renderTopicRail();
        renderEvents();
      } else if (type === 'STATUS_UPDATE' && data) {
        state.isScanning = Boolean(data.isScanning);
        if (data.lastPollTime) state.lastPollTime = data.lastPollTime;
        renderLiveStatus();
      }
    } catch (err) {
      console.error('Error handling SSE message:', err);
    }
  };

  eventSource.onerror = () => {
    state.sseState = 'reconnecting';
    renderLiveStatus();
    if (eventSource) {
      eventSource.close();
      eventSource = null;
    }
    reconnectTimer = window.setTimeout(connectSSE, 3000);
  };
}

// --- Keyboard Shortcuts ---

function initKeyboardShortcuts() {
  const searchInput = document.getElementById('searchInput');
  const clearSearchBtn = document.getElementById('clearSearchBtn');
  const kbdHint = document.getElementById('searchShortcutHint');

  document.addEventListener('keydown', (e) => {
    if (document.querySelector('dialog[open]')) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;

    const active = document.activeElement;
    const isEditable =
      active &&
      (active.tagName === 'INPUT' ||
        active.tagName === 'TEXTAREA' ||
        active.tagName === 'SELECT' ||
        active.isContentEditable);

    if (isEditable) {
      if (e.key === 'Escape' && active === searchInput) {
        if (searchInput.value.length > 0) {
          searchInput.value = '';
          state.searchQuery = '';
          if (clearSearchBtn) clearSearchBtn.classList.add('hidden');
          if (kbdHint) kbdHint.classList.remove('hidden');
          renderEvents();
        } else {
          searchInput.blur();
        }
      }
      return;
    }

    if (e.key === '/') {
      e.preventDefault();
      if (searchInput) {
        searchInput.focus();
        searchInput.select();
      }
    } else if (e.key === 'r' || e.key === 'R') {
      e.preventDefault();
      triggerManualPoll();
    } else if (e.key === 't' || e.key === 'T') {
      e.preventDefault();
      toggleTheme();
    } else if (e.key === 's' || e.key === 'S') {
      e.preventDefault();
      toggleSidebar();
    }
  });
}

// --- Minimalist Sidebar & Responsive Drawer ---

const SIDEBAR_STORAGE_KEY = 'mivzakon-sidebar-collapsed';

function isDesktopViewport() {
  return window.innerWidth >= 1024;
}

function initSidebar() {
  const pageShell = document.querySelector('.page-shell');
  const toggleBtn = document.getElementById('sidebarToggleBtn');
  const closeBtn = document.getElementById('sidebarCloseBtn');
  const backdrop = document.getElementById('sidebarBackdrop');

  let isCollapsed = false;
  try {
    isCollapsed = localStorage.getItem(SIDEBAR_STORAGE_KEY) === 'true';
  } catch (e) {}

  if (isDesktopViewport() && isCollapsed && pageShell) {
    pageShell.classList.add('is-sidebar-collapsed');
    if (toggleBtn) toggleBtn.setAttribute('aria-expanded', 'false');
  }

  toggleBtn?.addEventListener('click', toggleSidebar);
  closeBtn?.addEventListener('click', closeSidebarDrawer);
  backdrop?.addEventListener('click', closeSidebarDrawer);

  window.addEventListener('resize', () => {
    if (isDesktopViewport()) {
      closeSidebarDrawer();
    }
  });
}

function toggleSidebar() {
  const pageShell = document.querySelector('.page-shell');
  const sidebar = document.getElementById('sidebarPanel');
  const toggleBtn = document.getElementById('sidebarToggleBtn');

  if (isDesktopViewport()) {
    if (!pageShell) return;
    const isNowCollapsed = pageShell.classList.toggle('is-sidebar-collapsed');
    if (toggleBtn) {
      toggleBtn.setAttribute('aria-expanded', String(!isNowCollapsed));
    }
    try {
      localStorage.setItem(SIDEBAR_STORAGE_KEY, String(isNowCollapsed));
    } catch (e) {}
  } else {
    if (sidebar && sidebar.classList.contains('is-open')) {
      closeSidebarDrawer();
    } else {
      openSidebarDrawer();
    }
  }
}

function openSidebarDrawer() {
  const sidebar = document.getElementById('sidebarPanel');
  const backdrop = document.getElementById('sidebarBackdrop');
  const toggleBtn = document.getElementById('sidebarToggleBtn');
  if (sidebar) sidebar.classList.add('is-open');
  if (backdrop) backdrop.classList.remove('hidden');
  if (toggleBtn) toggleBtn.setAttribute('aria-expanded', 'true');
  document.body.style.overflow = 'hidden';
}

function closeSidebarDrawer() {
  const sidebar = document.getElementById('sidebarPanel');
  const backdrop = document.getElementById('sidebarBackdrop');
  const toggleBtn = document.getElementById('sidebarToggleBtn');
  if (sidebar) sidebar.classList.remove('is-open');
  if (backdrop) backdrop.classList.add('hidden');
  if (toggleBtn) toggleBtn.setAttribute('aria-expanded', 'false');
  document.body.style.overflow = '';
}

// --- Topic Options Popover Menu ---

let activeMenuTopicId = null;
let activeMenuTriggerBtn = null;

function openTopicActionMenu(topicId, triggerBtn) {
  const menu = document.getElementById('topicActionMenu');
  if (!menu) return;

  const topic = state.topics.find((t) => t.id === topicId);
  if (!topic) return;

  if (activeMenuTriggerBtn === triggerBtn && !menu.classList.contains('hidden')) {
    closeTopicActionMenu();
    return;
  }

  if (activeMenuTriggerBtn) {
    activeMenuTriggerBtn.setAttribute('aria-expanded', 'false');
  }

  activeMenuTopicId = topicId;
  activeMenuTriggerBtn = triggerBtn;
  triggerBtn.setAttribute('aria-expanded', 'true');

  const toggleText = document.getElementById('topicMenuToggleText');
  if (toggleText) {
    toggleText.textContent = topic.enabled ? 'כבה תחום (השתק)' : 'הפעל תחום';
  }

  menu.classList.remove('hidden');

  const rect = triggerBtn.getBoundingClientRect();
  const menuWidth = menu.offsetWidth || 160;
  const menuHeight = menu.offsetHeight || 82;

  let top = rect.bottom + 6;
  let left = rect.right - menuWidth;

  if (left < 10) left = 10;
  if (left + menuWidth > window.innerWidth - 10) {
    left = window.innerWidth - menuWidth - 10;
  }
  if (top + menuHeight > window.innerHeight - 10) {
    top = rect.top - menuHeight - 6;
  }

  menu.style.top = `${Math.round(top)}px`;
  menu.style.left = `${Math.round(left)}px`;

  const firstBtn = menu.querySelector('button');
  if (firstBtn) firstBtn.focus();
}

function closeTopicActionMenu() {
  const menu = document.getElementById('topicActionMenu');
  if (!menu || menu.classList.contains('hidden')) return;

  menu.classList.add('hidden');
  if (activeMenuTriggerBtn) {
    activeMenuTriggerBtn.setAttribute('aria-expanded', 'false');
    if (menu.contains(document.activeElement)) {
      activeMenuTriggerBtn.focus();
    }
  }
  activeMenuTopicId = null;
  activeMenuTriggerBtn = null;
}

function initTopicActionMenu() {
  window.addEventListener('pointerdown', (e) => {
    const menu = document.getElementById('topicActionMenu');
    if (!menu || menu.classList.contains('hidden')) return;
    if (menu.contains(e.target) || (activeMenuTriggerBtn && activeMenuTriggerBtn.contains(e.target))) {
      return;
    }
    closeTopicActionMenu();
  });

  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      closeTopicActionMenu();
    }
  });

  window.addEventListener('scroll', () => {
    closeTopicActionMenu();
  }, { passive: true });

  document.getElementById('topicMenuToggleBtn')?.addEventListener('click', async () => {
    if (!activeMenuTopicId) return;
    const topic = state.topics.find((t) => t.id === activeMenuTopicId);
    const targetId = activeMenuTopicId;
    closeTopicActionMenu();
    if (topic) {
      const nextEnabled = !topic.enabled;
      await setTopicEnabled(targetId, nextEnabled);
      showToast(nextEnabled ? `התחום "${topic.title}" הופעל מחדש.` : `התחום "${topic.title}" הושבת.`);
    }
  });

  document.getElementById('topicMenuDeleteBtn')?.addEventListener('click', async () => {
    if (!activeMenuTopicId) return;
    const targetId = activeMenuTopicId;
    closeTopicActionMenu();
    await deleteTopic(targetId);
  });
}

// --- Event Listeners Wiring ---

function bindEventListeners() {
  document.getElementById('themeToggleBtn').addEventListener('click', toggleTheme);
  document.getElementById('sourcesBtn').addEventListener('click', openSourcesDialog);
  document.getElementById('soundToggleBtn').addEventListener('click', toggleSound);
  document.getElementById('notifyBtn').addEventListener('click', toggleNotifications);
  document.getElementById('mobileBtn').addEventListener('click', openMobileDialog);
  document.getElementById('pollBtn').addEventListener('click', triggerManualPoll);

  document.getElementById('manageTopicsBtn').addEventListener('click', openTopicsDialog);
  document.getElementById('sortToggleBtn').addEventListener('click', () => {
    state.sortOrder = state.sortOrder === 'desc' ? 'asc' : 'desc';
    updateSortButtonUI();
    renderEvents();
  });
  document.getElementById('clearFeedBtn').addEventListener('click', clearAllEvents);

  document.getElementById('topicFilterRail').addEventListener('click', (e) => {
    const chevronBtn = e.target.closest('.topic-chevron-btn');
    if (chevronBtn) {
      e.stopPropagation();
      e.preventDefault();
      const topicId = chevronBtn.dataset.topicMenuId;
      if (topicId) openTopicActionMenu(topicId, chevronBtn);
      return;
    }

    const pill = e.target.closest('button[data-filter-topic]');
    if (!pill) return;
    state.filterTopic = pill.dataset.filterTopic;
    renderTopicRail();
    renderSidebarTopics();
    renderEvents();
  });

  document.getElementById('sidebarTopicsList')?.addEventListener('click', (e) => {
    const chevronBtn = e.target.closest('.topic-chevron-btn');
    if (chevronBtn) {
      e.stopPropagation();
      e.preventDefault();
      const topicId = chevronBtn.dataset.topicMenuId;
      if (topicId) openTopicActionMenu(topicId, chevronBtn);
      return;
    }

    const topicBtn = e.target.closest('button[data-filter-topic]');
    if (!topicBtn) return;
    state.filterTopic = topicBtn.dataset.filterTopic;
    renderTopicRail();
    renderSidebarTopics();
    renderEvents();

    if (window.innerWidth < 1024) {
      closeSidebarDrawer();
    }
  });

  // Sidebar utility and nav actions
  document.getElementById('sidebarManageTopicsBtn')?.addEventListener('click', openTopicsDialog);
  document.getElementById('sidebarSourcesBtn')?.addEventListener('click', openSourcesDialog);
  document.getElementById('sidebarSortBtn')?.addEventListener('click', () => {
    state.sortOrder = state.sortOrder === 'desc' ? 'asc' : 'desc';
    updateSortButtonUI();
    renderEvents();
  });
  document.getElementById('sidebarClearBtn')?.addEventListener('click', clearAllEvents);
  document.getElementById('sidebarThemeBtn')?.addEventListener('click', toggleTheme);
  document.getElementById('sidebarNotifyBtn')?.addEventListener('click', toggleNotifications);
  document.getElementById('sidebarSoundBtn')?.addEventListener('click', toggleSound);
  document.getElementById('sidebarMobileBtn')?.addEventListener('click', openMobileDialog);

  document.getElementById('newArrivalsBtn').addEventListener('click', () => {
    window.scrollTo({ top: 0, behavior: 'smooth' });
    dismissNewArrivalsPill();
  });

  window.addEventListener(
    'scroll',
    () => {
      if (window.scrollY < 100 && state.pendingNewCount > 0) {
        dismissNewArrivalsPill();
      }
    },
    { passive: true }
  );

  // Masthead search
  const searchInput = document.getElementById('searchInput');
  const clearSearchBtn = document.getElementById('clearSearchBtn');
  const kbdHint = document.getElementById('searchShortcutHint');
  searchInput.addEventListener('input', (e) => {
    state.searchQuery = e.target.value.trim();
    const hasQuery = state.searchQuery.length > 0;
    clearSearchBtn.classList.toggle('hidden', !hasQuery);
    if (kbdHint) kbdHint.classList.toggle('hidden', hasQuery);
    renderEvents();
  });
  clearSearchBtn.addEventListener('click', () => {
    searchInput.value = '';
    state.searchQuery = '';
    clearSearchBtn.classList.add('hidden');
    if (kbdHint) kbdHint.classList.remove('hidden');
    searchInput.focus();
    renderEvents();
  });

  // Feed item actions
  document.getElementById('eventsContainer').addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-action]');
    if (!btn) return;
    const action = btn.dataset.action;
    if (action === 'toggle-bookmark') {
      toggleBookmark(btn.dataset.id);
    } else if (action === 'share-event') {
      shareEvent(btn.dataset.id);
    } else if (action === 'delete-event') {
      deleteEvent(btn.dataset.id);
    } else if (action === 'retry-events') {
      loadEvents();
    } else if (action === 'poll-now') {
      triggerManualPoll();
    } else if (action === 'reset-filters') {
      state.filterTopic = 'all';
      state.searchQuery = '';
      searchInput.value = '';
      clearSearchBtn.classList.add('hidden');
      if (kbdHint) kbdHint.classList.remove('hidden');
      renderTopicRail();
      renderEvents();
    } else if (action === 'enable-topic') {
      const topicId = btn.dataset.id;
      if (topicId) {
        setTopicEnabled(topicId, true).then(() => {
          showToast('התחום הופעל מחדש.');
        });
      }
    }
  });

  // Topics Manager Dialog controls
  document.getElementById('addTopicForm').addEventListener('submit', handleCreateTopic);
  document.getElementById('topicsManagerList').addEventListener('change', (e) => {
    const checkbox = e.target.closest('input[type="checkbox"][data-topic-toggle]');
    if (!checkbox) return;
    setTopicEnabled(checkbox.dataset.topicToggle, checkbox.checked, checkbox);
  });
  document.getElementById('topicsManagerList').addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-action]');
    if (!btn) return;
    const action = btn.dataset.action;
    const id = btn.dataset.id;
    if (action === 'edit-topic') openEditTopicDialog(id);
    else if (action === 'delete-topic') deleteTopic(id);
  });

  // Edit Topic Dialog controls
  document.getElementById('editKeywordsBadges').addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-remove-kw]');
    if (!btn) return;
    const idx = Number(btn.dataset.removeKw);
    if (!Number.isNaN(idx)) {
      state.editingKeywords.splice(idx, 1);
      renderEditDialogKeywords();
    }
  });

  document.getElementById('addKeywordBtn').addEventListener('click', addKeywordToEditDialog);
  document.getElementById('newKeywordInput').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      addKeywordToEditDialog();
    }
  });
  document.getElementById('saveTopicBtn').addEventListener('click', saveEditedTopic);

  // Sources Dialog controls
  document.getElementById('sourcesDialogBody').addEventListener('change', (e) => {
    const checkbox = e.target.closest('input[type="checkbox"][data-source-id]');
    if (!checkbox) return;
    handleToggleSource(checkbox.dataset.sourceId, checkbox.checked, checkbox);
  });
  document.getElementById('sourcesPollNowBtn').addEventListener('click', handleSourcesPollNow);

  // Mobile Dialog controls
  document.getElementById('copyMobileUrlBtn').addEventListener('click', copyMobileUrl);
  document.getElementById('sendTestPushBtn').addEventListener('click', sendTestPushNotification);
}

// --- Bootstrap ---

document.addEventListener('DOMContentLoaded', () => {
  loadBookmarks();
  applyTheme(getCurrentTheme(), false);
  updateSortButtonUI();
  initDialogFallbacks();
  initSidebar();
  initTopicActionMenu();
  bindEventListeners();
  initKeyboardShortcuts();

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker
      .register('/sw.js')
      .then(() => {
        if ('Notification' in window && Notification.permission === 'granted') {
          registerPushSubscription();
        }
      })
      .catch((err) => {
        console.warn('[PWA] Service Worker registration failed:', err);
      });
  }

  if ('Notification' in window) {
    updateNotifyButtonUI(Notification.permission);
  }

  renderTopicRail();
  loadTopics();
  loadEvents();
  loadInitialMeta();
  connectSSE();

  window.setInterval(() => {
    if (!state.isLoadingEvents && !state.eventsError && state.events.length > 0) {
      renderEvents();
    }
  }, 30000);
});
