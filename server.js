import express from 'express';
import cors from 'cors';
import path from 'path';
import os from 'os';
import { fileURLToPath } from 'url';
import { storage } from './src/services/storage.js';
import { poller } from './src/services/rssPoller.js';
import { notifier } from './src/services/notifier.js';
import { webPushService } from './src/services/webPushService.js';
import { dbService } from './src/services/db.js';
import { sortSourcesChronologically } from './src/services/deduplicator.js';
import { ISRAELI_NEWS_SOURCES } from './src/config/sources.js';
import { TELEGRAM_CHANNELS } from './src/services/telegramPoller.js';
import { DEFAULT_TOPICS, TOPIC_COLOR_KEYS, COLOR_KEY_TO_BADGE } from './src/config/defaultTopics.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = process.env.PORT || 3000;

app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

const DEFAULT_TOPIC_COLOR_MAP = new Map(DEFAULT_TOPICS.map(t => [t.id, t.colorKey]));

function inferColorKeyFromBadge(badgeColor = '') {
  if (badgeColor.includes('red') || badgeColor.includes('rose')) return 'crimson';
  if (badgeColor.includes('indigo')) return 'indigo';
  if (badgeColor.includes('amber') || badgeColor.includes('orange') || badgeColor.includes('yellow')) return 'amber';
  if (badgeColor.includes('emerald') || badgeColor.includes('green') || badgeColor.includes('teal')) return 'emerald';
  if (badgeColor.includes('violet') || badgeColor.includes('purple')) return 'violet';
  if (badgeColor.includes('slate') || badgeColor.includes('gray')) return 'slate';
  return 'sky';
}

function enrichTopicWithColorKey(topic, storedColorKeys = {}) {
  const colorKey =
    storedColorKeys[topic.id] ||
    DEFAULT_TOPIC_COLOR_MAP.get(topic.id) ||
    inferColorKeyFromBadge(topic.badgeColor);
  return {
    ...topic,
    colorKey
  };
}

function getAllDefinedSources() {
  return [
    ...TELEGRAM_CHANNELS.map(tg => ({
      id: tg.id,
      name: tg.name,
      type: 'telegram',
      url: tg.url,
      defaultEnabled: Boolean(tg.enabled)
    })),
    ...ISRAELI_NEWS_SOURCES.map(src => ({
      id: src.id,
      name: src.name,
      type: 'rss',
      url: src.url,
      defaultEnabled: Boolean(src.enabled)
    }))
  ];
}

function buildUnifiedSource(src, disabledSet, sourcesHealth) {
  const enabled = src.defaultEnabled && !disabledSet.has(src.id);
  const rawHealth = sourcesHealth[src.id];
  return {
    id: src.id,
    name: src.name,
    type: src.type,
    url: src.url,
    enabled,
    health: rawHealth
      ? {
          status: rawHealth.status,
          lastChecked: rawHealth.lastChecked || null,
          itemCount: rawHealth.itemCount ?? 0,
          error: rawHealth.error || null
        }
      : {
          status: enabled ? 'idle' : 'disabled',
          lastChecked: null,
          itemCount: 0,
          error: null
        }
  };
}

// פונקציית עזר למציאת כתובת ה-IP המקומית של המחשב ברשת ה-Wi-Fi
function getLocalIpAddress() {
  const interfaces = os.networkInterfaces();
  for (const name of Object.keys(interfaces)) {
    for (const iface of interfaces[name] || []) {
      if (iface.family === 'IPv4' && !iface.internal) {
        return iface.address;
      }
    }
  }
  return 'localhost';
}

// === Health Endpoint ===
app.get('/healthz', (req, res) => {
  res.status(200).json({
    status: 'ok',
    uptime: process.uptime(),
    timestamp: new Date().toISOString()
  });
});

// === API Routes ===

// 1. קבלת כל האשכולות והאירועים ישירות ממסד הנתונים SQLite
app.get('/api/events', (req, res) => {
  const { topicId, search, sort = 'desc' } = req.query;
  const clusters = storage.getClusters({ topicId, search, sort }).map(cluster => ({
    ...cluster,
    sources: sortSourcesChronologically(cluster.sources || [])
  }));
  res.json(clusters);
});

// מחיקת אירוע ספציפי ממסד הנתונים
app.delete('/api/events/:id', (req, res) => {
  storage.deleteCluster(req.params.id);
  notifier.broadcast('CLUSTER_DELETED', { id: req.params.id });
  res.json({ success: true });
});

// ניקוי כל האירועים ממסד הנתונים
app.delete('/api/events', (req, res) => {
  storage.clearAllClusters();
  notifier.broadcast('ALL_CLEARED', {});
  res.json({ success: true });
});

// 2. ניהול נושאי מעקב
app.get('/api/topics', (req, res) => {
  const settings = storage.getSettings();
  const storedColorKeys = settings.topicColorKeys || {};
  const topics = storage.getTopics().map(t => enrichTopicWithColorKey(t, storedColorKeys));
  res.json(topics);
});

app.post('/api/topics', (req, res) => {
  const { title, keywords, badgeColor, colorKey } = req.body;
  if (!title || !keywords) {
    return res.status(400).json({ error: 'כותרת ומילות מפתח הן שדות חובה' });
  }

  const topics = storage.getTopics();
  const kwList = Array.isArray(keywords)
    ? keywords
    : keywords.split(',').map(s => s.trim()).filter(Boolean);

  const resolvedColorKey = TOPIC_COLOR_KEYS.includes(colorKey)
    ? colorKey
    : TOPIC_COLOR_KEYS[topics.length % TOPIC_COLOR_KEYS.length] || 'sky';

  const newTopic = {
    id: `topic_${Date.now()}`,
    title: title.trim(),
    keywords: kwList,
    enabled: true,
    colorKey: resolvedColorKey,
    badgeColor: badgeColor || COLOR_KEY_TO_BADGE[resolvedColorKey] || COLOR_KEY_TO_BADGE.sky
  };

  topics.push(newTopic);
  storage.saveTopics(topics);

  const settings = storage.getSettings();
  const topicColorKeys = { ...(settings.topicColorKeys || {}), [newTopic.id]: resolvedColorKey };
  storage.updateSettings({ topicColorKeys });

  res.json(newTopic);
});

app.put('/api/topics/:id', (req, res) => {
  const topics = storage.getTopics();
  const index = topics.findIndex(t => t.id === req.params.id);
  if (index === -1) return res.status(404).json({ error: 'נושא לא נמצא' });

  const updateData = { ...req.body };
  if (updateData.keywords !== undefined) {
    updateData.keywords = Array.isArray(updateData.keywords)
      ? updateData.keywords
      : updateData.keywords.split(',').map(s => s.trim()).filter(Boolean);
  }

  const settings = storage.getSettings();
  const topicColorKeys = { ...(settings.topicColorKeys || {}) };

  if (updateData.colorKey && TOPIC_COLOR_KEYS.includes(updateData.colorKey)) {
    topicColorKeys[req.params.id] = updateData.colorKey;
    if (!updateData.badgeColor) {
      updateData.badgeColor = COLOR_KEY_TO_BADGE[updateData.colorKey];
    }
    storage.updateSettings({ topicColorKeys });
  }

  topics[index] = { ...topics[index], ...updateData };
  storage.saveTopics(topics);

  res.json(enrichTopicWithColorKey(topics[index], topicColorKeys));
});

app.delete('/api/topics/:id', (req, res) => {
  let topics = storage.getTopics();
  topics = topics.filter(t => t.id !== req.params.id);
  storage.saveTopics(topics);

  const settings = storage.getSettings();
  if (settings.topicColorKeys && settings.topicColorKeys[req.params.id]) {
    const topicColorKeys = { ...settings.topicColorKeys };
    delete topicColorKeys[req.params.id];
    storage.updateSettings({ topicColorKeys });
  }

  res.json({ success: true });
});

// 3. מקורות (RSS + טלגרם מאוחדים), סטטיסטיקות ומידע רשת לחיבור מסמארטפון
app.get('/api/sources', (req, res) => {
  const settings = storage.getSettings();
  const disabledSet = new Set(Array.isArray(settings.disabledSources) ? settings.disabledSources : []);
  const { sourcesHealth } = poller.getStats();

  const unified = getAllDefinedSources().map(src =>
    buildUnifiedSource(src, disabledSet, sourcesHealth)
  );
  res.json(unified);
});

app.put('/api/sources/:id', (req, res) => {
  const { id } = req.params;
  const { enabled } = req.body;

  if (typeof enabled !== 'boolean') {
    return res.status(400).json({ error: 'השדה enabled חייב להיות ערך בוליאני (true/false)' });
  }

  const allSources = getAllDefinedSources();
  const target = allSources.find(s => s.id === id);
  if (!target) {
    return res.status(404).json({ error: 'מקור חדשות לא נמצא' });
  }

  const settings = storage.getSettings();
  const disabledSet = new Set(Array.isArray(settings.disabledSources) ? settings.disabledSources : []);

  if (enabled) {
    disabledSet.delete(id);
  } else {
    disabledSet.add(id);
  }

  storage.updateSettings({ disabledSources: Array.from(disabledSet) });
  const { sourcesHealth } = poller.getStats();

  res.json(buildUnifiedSource(target, disabledSet, sourcesHealth));
});

app.get('/api/network-info', (req, res) => {
  const localIp = getLocalIpAddress();
  res.json({
    localIp,
    port: PORT,
    localUrl: `http://localhost:${PORT}`,
    mobileUrl: `http://${localIp}:${PORT}`
  });
});

app.get('/api/stats', (req, res) => {
  const clusters = storage.getClusters();
  const stats = poller.getStats();
  res.json({
    ...stats,
    cloudDbConnected: dbService.isCloudConnected(),
    cloudDbStatus: dbService.getCloudStatus(),
    totalClustersCount: clusters.length,
    totalSourcesReported: clusters.reduce((acc, c) => acc + (c.sources ? c.sources.length : 0), 0)
  });
});

// 4. סריקה יזומה מיידית
app.post('/api/poll-now', async (req, res) => {
  poller.pollAll();
  res.json({ message: 'סריקה הופעלה' });
});

// 5. נתיבי Web Push להתראות מסך נעילה בסמארטפון
app.get('/api/push/public-key', (req, res) => {
  res.json({ publicKey: webPushService.getPublicKey() });
});

app.post('/api/push/subscribe', (req, res) => {
  const { subscription } = req.body;
  if (!subscription) return res.status(400).json({ error: 'Missing subscription' });
  dbService.savePushSubscription(subscription, req.headers['user-agent'] || '');
  console.log('[WebPush] נרשם מכשיר סמארטפון חדש לקבלת התראות Push!');
  res.json({ success: true });
});

app.post('/api/push/update-topics', (req, res) => {
  const { endpoint, topics } = req.body;
  if (!endpoint || !topics) return res.status(400).json({ error: 'Missing parameters' });
  dbService.updatePushSubscriptionTopics(endpoint, topics);
  res.json({ success: true });
});

app.post('/api/push/test', async (req, res) => {
  await webPushService.sendPushNotification({
    id: 'test_' + Date.now(),
    topicTitle: 'בדיקת מערכת',
    title: 'התראת Push פועלת בהצלחה בסמארטפון שלך! 🔔',
    sources: [{ url: '/' }]
  });
  res.json({ success: true });
});

// 6. ערוץ עדכונים חי (Server-Sent Events)
app.get('/api/stream', (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.flushHeaders();

  notifier.addClient(res);

  res.write(`data: ${JSON.stringify({ type: 'CONNECTED', message: 'מחובר לזרם העדכונים החי' })}\n\n`);

  req.on('close', () => {
    notifier.removeClient(res);
  });
});

// הפעלת השרת והאזנה לכל ממשקי הרשת (0.0.0.0) לגישה מסמארטפונים ובענן
async function startServer() {
  await dbService.initCloudSync();
  webPushService.initVapid();

  app.listen(PORT, '0.0.0.0', () => {
    const localIp = getLocalIpAddress();
    const dbMode = dbService.isCloudConnected()
      ? '☁️ PostgreSQL בענן + מטמון SQLite מהיר'
      : '📁 SQLite מקומי (data/news.db)';
    console.log(`\n======================================================`);
    console.log(`🚀 אפליקציית התראות המבזקים פועלת!`);
    console.log(`🗄️ מסד נתונים:     ${dbMode}`);
    console.log(`💻 במחשב זה:      http://localhost:${PORT}`);
    console.log(`📱 מהסמארטפון שלך: http://${localIp}:${PORT} (באותה רשת Wi-Fi)`);
    console.log(`======================================================\n`);

    poller.start();
  });
}

startServer();
