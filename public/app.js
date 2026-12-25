/* Mivzakon client application */

const THEME_STORAGE_KEY = 'mivzakon-theme';
const VALID_COLOR_KEYS = ['crimson', 'sky', 'indigo', 'amber', 'emerald', 'violet', 'slate'];

const state = {
  events: [],
  topics: [],
  sources: [],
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
  lastPollTime: null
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

// --- Theme Management (Dark Default + Light Mode + Cross-Tab Sync) ---

function getCurrentTheme() {
  return document.documentElement.dataset.theme === 'light' ? 'light' : 'dark';
}

function applyTheme(theme, persist = false) {
  const next = theme === 'light' ? 'light' : 'dark';
  document.documentElement.dataset.theme = next;

  const cs = document.querySelector('meta[name="color-scheme"]');
  if (cs) cs.content = next;

  const tc = document.querySelector('meta[name="theme-color"]');
  if (tc) tc.content = next === 'light' ? '#f7f6f2' : '#0c0f14';

  const btn = document.getElementById('themeToggleBtn');
  const label = document.getElementById('themeToggleLabel');
  if (btn && label) {
    const isDark = next === 'dark';
    label.textContent = isDark ? 'בהיר' : 'כהה';
    btn.setAttribute('aria-label', isDark ? 'החלף למצב בהיר' : 'החלף למצב כהה');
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
    text.textContent = 'סורק מקורות...';
    return;
  }

  if (state.sseState === 'live') {
    pill.dataset.state = 'live';
    const updated = state.lastPollTime ? formatExactTime(state.lastPollTime) : '';
    text.textContent = updated ? `חי · עודכן ${updated}` : 'חי';
    return;
  }

  pill.dataset.state = 'connecting';
  text.textContent = 'מתחבר לעדכונים...';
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
  if (text) text.textContent = state.soundEnabled ? 'צליל' : 'מושתק';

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

// --- Topics Rendering & Actions ---

function renderTopics() {
  const container = document.getElementById('topicsContainer');
  const select = document.getElementById('filterTopicSelect');
  if (!container || !select) return;

  if (state.topics.length === 0) {
    container.innerHTML = '<span class="section-hint">אין תחומים מוגדרים. הוסף תחום כדי להתחיל לעקוב.</span>';
  } else {
    container.innerHTML = state.topics
      .map((topic) => {
        const colorKey = resolveTopicColorKey(topic);
        const safeId = escapeHtml(topic.id);
        const safeTitle = escapeHtml(topic.title);
        const kwPreview = escapeHtml((topic.keywords || []).join(', '));
        const disabledClass = topic.enabled ? '' : ' is-disabled';

        return `
          <div class="topic-chip topic-color-${colorKey}${disabledClass}" role="listitem" title="${kwPreview}">
            <button type="button" class="topic-chip-toggle" data-action="toggle-topic" data-id="${safeId}" aria-pressed="${Boolean(topic.enabled)}">
              <span>${safeTitle}</span>
            </button>
            <button type="button" class="topic-chip-action" data-action="edit-topic" data-id="${safeId}" aria-label="ערוך תחום ${safeTitle}" title="ערוך מילות מפתח">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M12 20h9"/>
                <path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"/>
              </svg>
            </button>
            <button type="button" class="topic-chip-action topic-chip-delete" data-action="delete-topic" data-id="${safeId}" aria-label="מחק תחום ${safeTitle}" title="מחק תחום">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <line x1="18" y1="6" x2="6" y2="18"/>
                <line x1="6" y1="6" x2="18" y2="18"/>
              </svg>
            </button>
          </div>
        `;
      })
      .join('');
  }

  select.innerHTML =
    '<option value="all">כל התחומים</option>' +
    state.topics
      .map((t) => {
        const selected = state.filterTopic === t.id ? ' selected' : '';
        return `<option value="${escapeHtml(t.id)}"${selected}>${escapeHtml(t.title)}</option>`;
      })
      .join('');
}

function toggleAddTopicForm(forceHide = false) {
  const form = document.getElementById('addTopicForm');
  const btn = document.getElementById('toggleTopicFormBtn');
  if (!form || !btn) return;

  const shouldHide = forceHide ? true : !form.classList.contains('hidden');
  form.classList.toggle('hidden', shouldHide);
  btn.setAttribute('aria-expanded', String(!shouldHide));

  if (!shouldHide) {
    document.getElementById('newTopicTitle').focus();
  }
}

async function handleCreateTopic(e) {
  e.preventDefault();
  const titleInput = document.getElementById('newTopicTitle');
  const keywordsInput = document.getElementById('newTopicKeywords');
  const title = titleInput.value.trim();
  const keywords = keywordsInput.value.trim();

  if (!title || !keywords) {
    showToast('נא להזין שם תחום ומילות מפתח.', true);
    return;
  }

  try {
    const res = await fetch('/api/topics', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title, keywords })
    });
    if (!res.ok) throw new Error('Request failed');
    const created = await res.json();
    state.topics.push(created);
    renderTopics();
    titleInput.value = '';
    keywordsInput.value = '';
    toggleAddTopicForm(true);
    showToast(`התחום "${created.title}" נוסף למעקב.`);
  } catch (err) {
    console.error('Failed to create topic:', err);
    showToast('שגיאה ביצירת התחום.', true);
  }
}

async function toggleTopic(id) {
  const topic = state.topics.find((t) => t.id === id);
  if (!topic) return;
  const nextEnabled = !topic.enabled;

  try {
    const res = await fetch(`/api/topics/${encodeURIComponent(id)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: nextEnabled })
    });
    if (!res.ok) throw new Error('Request failed');
    topic.enabled = nextEnabled;
    renderTopics();
  } catch (err) {
    console.error('Failed to toggle topic:', err);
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
    renderTopics();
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

    renderTopics();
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

async function openSourcesDialog() {
  const dialog = document.getElementById('sourcesDialog');
  const body = document.getElementById('sourcesDialogBody');
  if (!dialog || !body) return;

  body.innerHTML = '<div class="sources-loading">טוען רשימת מקורות...</div>';
  dialog.showModal();

  try {
    const res = await fetch('/api/sources');
    if (!res.ok) throw new Error('Failed to load sources');
    state.sources = await res.json();
    renderSourcesDialog();
    updateFooterSourceCount();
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
        <h2 class="sources-group-title">${escapeHtml(title)}</h2>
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
            } else if (health && health.ok === false) {
              statusClass = 'source-status-err';
              statusLabel = 'שגיאה';
            } else if (health && health.status === 'error') {
              statusClass = 'source-status-err';
              statusLabel = 'שגיאה';
            }

            const errTitle = health && health.lastError ? ` title="${escapeHtml(health.lastError)}"` : '';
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
                  <span class="visually-hidden">הפעל או השבת את ${safeName}</span>
                  <input type="checkbox" data-source-id="${safeId}" ${isEnabled ? 'checked' : ''}>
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

function updateFooterSourceCount() {
  const el = document.getElementById('footerSourceCount');
  if (!el) return;
  if (Array.isArray(state.sources) && state.sources.length > 0) {
    const activeCount = state.sources.filter((s) => s.enabled !== false).length;
    el.textContent = `מנטר ${activeCount} מקורות חדשות בזמן אמת`;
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

// --- News Stream Rendering ---

function renderEvents() {
  const container = document.getElementById('eventsContainer');
  if (!container) return;

  container.setAttribute('aria-busy', String(state.isLoadingEvents));

  if (state.isLoadingEvents) {
    container.innerHTML = `
      <div class="skeleton-list" aria-label="טוען מבזקים">
        <div class="skeleton-card">
          <div class="skeleton-row"><span class="skeleton-pill"></span><span class="skeleton-meta"></span></div>
          <div class="skeleton-line skeleton-title"></div>
          <div class="skeleton-line skeleton-body"></div>
        </div>
        <div class="skeleton-card">
          <div class="skeleton-row"><span class="skeleton-pill"></span><span class="skeleton-meta"></span></div>
          <div class="skeleton-line skeleton-title"></div>
          <div class="skeleton-line skeleton-body"></div>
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
  const hasActiveFilter = state.filterTopic !== 'all' || state.searchQuery.length > 0;

  if (state.filterTopic !== 'all') {
    filtered = filtered.filter((e) => e.topicId === state.filterTopic);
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

  if (filtered.length === 0) {
    if (hasActiveFilter) {
      container.innerHTML = `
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

  container.innerHTML = filtered
    .map((evt) => {
      const colorKey = getTopicColorKeyById(evt.topicId);
      const sources = Array.isArray(evt.sources) ? evt.sources : [];
      const primarySource = sources[0] || null;
      const otherSources = sources.slice(1);
      const primaryUrl = primarySource ? safeUrl(primarySource.url) : '';
      const exactTime = formatExactTime(evt.firstReportedAt);
      const relTime = formatRelativeTime(evt.firstReportedAt);
      const timeLabel = exactTime && relTime ? `${exactTime} · ${relTime}` : relTime || exactTime;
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
               <span>דווח גם ב:</span>
               ${otherSources
                 .map((s) => {
                   const url = safeUrl(s.url);
                   const name = escapeHtml(s.source);
                   return url
                     ? `<a class="also-source-link" href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${name}</a>`
                     : `<span class="also-source-link">${name}</span>`;
                 })
                 .join('<span aria-hidden="true">, </span>')}
             </div>`
          : '';

      const sourcesRowMarkup = primarySource
        ? `<div class="news-sources-row">
             ${
               primaryUrl
                 ? `<a class="primary-source-link" href="${escapeHtml(primaryUrl)}" target="_blank" rel="noopener noreferrer">
                      <span>קרא ב-${escapeHtml(primarySource.source)}</span>
                      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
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
        <article class="news-card" data-event-id="${safeId}">
          <div class="news-card-meta">
            <div class="news-card-meta-start">
              <span class="topic-badge topic-color-${colorKey}">${safeTopicTitle}</span>
              ${firstReportedMarkup}
            </div>
            <div class="news-card-meta-end">
              <time class="news-time" datetime="${escapeHtml(evt.firstReportedAt || '')}">${escapeHtml(timeLabel)}</time>
              <button type="button" class="card-dismiss-btn" data-action="delete-event" data-id="${safeId}" aria-label="הסר מבזק מהפיד" title="הסר מהפיד">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <line x1="18" y1="6" x2="6" y2="18"/>
                  <line x1="6" y1="6" x2="18" y2="18"/>
                </svg>
              </button>
            </div>
          </div>

          <h3 class="news-headline">${headlineMarkup}</h3>
          ${safeSummary ? `<p class="news-summary">${safeSummary}</p>` : ''}
          ${sourcesRowMarkup}
        </article>
      `;
    })
    .join('');
}

// --- Event Actions ---

async function deleteEvent(id) {
  try {
    const res = await fetch(`/api/events/${encodeURIComponent(id)}`, { method: 'DELETE' });
    if (!res.ok) throw new Error('Delete failed');
    state.events = state.events.filter((e) => e.id !== id);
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
    renderTopics();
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
        }
        state.eventsError = null;
        state.isLoadingEvents = false;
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
        renderEvents();
      } else if (type === 'ALL_CLEARED') {
        state.events = [];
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

// --- Event Listeners Wiring ---

function bindEventListeners() {
  document.getElementById('themeToggleBtn').addEventListener('click', toggleTheme);
  document.getElementById('sourcesBtn').addEventListener('click', openSourcesDialog);
  document.getElementById('soundToggleBtn').addEventListener('click', toggleSound);
  document.getElementById('notifyBtn').addEventListener('click', toggleNotifications);
  document.getElementById('mobileBtn').addEventListener('click', openMobileDialog);
  document.getElementById('pollBtn').addEventListener('click', triggerManualPoll);

  document.getElementById('toggleTopicFormBtn').addEventListener('click', () => toggleAddTopicForm());
  document.getElementById('cancelAddTopicBtn').addEventListener('click', () => toggleAddTopicForm(true));
  document.getElementById('addTopicForm').addEventListener('submit', handleCreateTopic);

  document.getElementById('topicsContainer').addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-action]');
    if (!btn) return;
    const action = btn.dataset.action;
    const id = btn.dataset.id;
    if (action === 'toggle-topic') toggleTopic(id);
    else if (action === 'edit-topic') openEditTopicDialog(id);
    else if (action === 'delete-topic') deleteTopic(id);
  });

  document.getElementById('filterTopicSelect').addEventListener('change', (e) => {
    state.filterTopic = e.target.value;
    renderEvents();
  });

  document.getElementById('sortOrderSelect').addEventListener('change', (e) => {
    state.sortOrder = e.target.value;
    renderEvents();
  });

  const searchInput = document.getElementById('searchInput');
  const clearSearchBtn = document.getElementById('clearSearchBtn');
  searchInput.addEventListener('input', (e) => {
    state.searchQuery = e.target.value.trim();
    clearSearchBtn.classList.toggle('hidden', state.searchQuery.length === 0);
    renderEvents();
  });
  clearSearchBtn.addEventListener('click', () => {
    searchInput.value = '';
    state.searchQuery = '';
    clearSearchBtn.classList.add('hidden');
    searchInput.focus();
    renderEvents();
  });

  document.getElementById('clearFeedBtn').addEventListener('click', clearAllEvents);

  document.getElementById('eventsContainer').addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-action]');
    if (!btn) return;
    const action = btn.dataset.action;
    if (action === 'delete-event') {
      deleteEvent(btn.dataset.id);
    } else if (action === 'retry-events') {
      loadEvents();
    } else if (action === 'poll-now') {
      triggerManualPoll();
    } else if (action === 'reset-filters') {
      state.filterTopic = 'all';
      state.searchQuery = '';
      document.getElementById('filterTopicSelect').value = 'all';
      searchInput.value = '';
      clearSearchBtn.classList.add('hidden');
      renderEvents();
    }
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

  // Mobile Dialog controls
  document.getElementById('copyMobileUrlBtn').addEventListener('click', copyMobileUrl);
  document.getElementById('sendTestPushBtn').addEventListener('click', sendTestPushNotification);
}

// --- Bootstrap ---

document.addEventListener('DOMContentLoaded', () => {
  applyTheme(getCurrentTheme(), false);
  initDialogFallbacks();
  bindEventListeners();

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
