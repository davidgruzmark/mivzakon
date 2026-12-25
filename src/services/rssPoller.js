import Parser from 'rss-parser';
import zlib from 'zlib';
import { ISRAELI_NEWS_SOURCES } from '../config/sources.js';
import { storage } from './storage.js';
import { NewsDeduplicator, sortSourcesChronologically } from './deduplicator.js';
import { notifier } from './notifier.js';
import {
  stripAndDecodeHtml,
  normalizeHebrewQuotes,
  containsHebrewKeyword
} from '../utils/textProcessor.js';
import { telegramPoller, TELEGRAM_CHANNELS } from './telegramPoller.js';
import { aiClassifier } from './aiClassifier.js';

const SECURITY_TOPIC_IDS = new Set(['security_attacks', 'lebanon', 'yemen', 'hostages']);
const SECURITY_NOISE_REGEX = /(בורסה|וול סטריט|דאו ג'ונס|נאסד"ק|מניית|ענני עדשה|צלחת מעופפת)/;
const METAPHOR_NOISE_REGEX = /(הפגישה עם נתניהו - פיגוע|פיגוע פוליטי|פיגוע כלכלי|פיגוע תדמיתי)/;
const PER_SOURCE_TIMEOUT_MS = 8000;

function toValidIsoDate(rawDate) {
  if (!rawDate) return new Date().toISOString();
  const parsed = new Date(rawDate);
  return Number.isNaN(parsed.getTime()) ? new Date().toISOString() : parsed.toISOString();
}

export class RssPoller {
  constructor() {
    this.parser = new Parser({
      headers: {
        'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36',
        'Accept': 'application/rss+xml, application/xml, text/xml, */*'
      },
      timeout: PER_SOURCE_TIMEOUT_MS
    });

    this.settings = storage.getSettings();
    this.deduplicator = new NewsDeduplicator({
      similarityThreshold: this.settings.similarityThreshold || 0.30,
      timeWindowHours: this.settings.timeWindowHours || 12
    });

    this.isPolling = false;
    this.timer = null;
    this.aiRejectedUrls = new Set();
    this.sourcesHealth = {};
    this.stats = {
      lastPollTime: null,
      totalScans: 0,
      totalItemsChecked: 0,
      newAlertsCount: 0,
      dedupedCount: 0
    };
  }

  getDisabledSourcesSet() {
    const settings = storage.getSettings();
    const disabled = Array.isArray(settings.disabledSources) ? settings.disabledSources : [];
    return new Set(disabled);
  }

  start() {
    this.settings = storage.getSettings();
    this.revalidateExistingClusters();

    const intervalSec = this.settings.pollIntervalSeconds || 20;
    const aiMode = aiClassifier.isEnabled() ? ' + אימות Gemini AI' : '';
    console.log(`[RssPoller] מפעיל סורק מבזקים מהיר במקביל (כל ${intervalSec} שניות) הכולל RSS וטלגרם${aiMode}...`);

    this.pollAll();

    this.timer = setInterval(() => {
      this.pollAll();
    }, intervalSec * 1000);
  }

  stop() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  async fetchAndParseFeed(url, timeoutMs = PER_SOURCE_TIMEOUT_MS) {
    const res = await fetch(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36',
        'Accept': 'application/rss+xml, application/xml, text/xml, */*',
        'Accept-Encoding': 'gzip, deflate, br'
      },
      signal: AbortSignal.timeout(timeoutMs)
    });

    if (!res.ok) {
      throw new Error(`Status code ${res.status}`);
    }

    const buf = Buffer.from(await res.arrayBuffer());
    // בדיקה אם השרת החזיר gzip גולמי גם אם הכותרת חסרה
    const xmlText = (buf.length >= 2 && buf[0] === 0x1f && buf[1] === 0x8b)
      ? zlib.gunzipSync(buf).toString('utf8')
      : buf.toString('utf8');

    return await this.parser.parseString(xmlText);
  }

  matchTopic(item, activeTopics) {
    const normalizedTitle = normalizeHebrewQuotes(item.title || '').toLowerCase();
    const normalizedSummary = normalizeHebrewQuotes(item.summary || '').toLowerCase();
    const combinedText = `${normalizedTitle} ${normalizedSummary}`;

    const isSecurityNoise = SECURITY_NOISE_REGEX.test(combinedText);
    const isMetaphorNoise = METAPHOR_NOISE_REGEX.test(combinedText);

    let bestTopic = null;
    let bestScore = 0;

    for (const topic of activeTopics) {
      if (!topic.enabled) continue;
      if (isSecurityNoise && SECURITY_TOPIC_IDS.has(topic.id)) continue;

      let score = 0;
      for (const kw of topic.keywords || []) {
        const normalizedKw = normalizeHebrewQuotes(kw).toLowerCase().trim();
        if (!normalizedKw) continue;
        if (isMetaphorNoise && normalizedKw.includes('פיגוע')) continue;

        const isPhrase = normalizedKw.includes(' ');
        if (containsHebrewKeyword(normalizedTitle, normalizedKw)) {
          score += isPhrase ? 5 : 3;
        } else if (normalizedSummary && containsHebrewKeyword(normalizedSummary, normalizedKw)) {
          score += isPhrase ? 2 : 1;
        }
      }

      if (score >= 2 && score > bestScore) {
        bestScore = score;
        bestTopic = topic;
      }
    }

    return bestTopic;
  }

  revalidateExistingClusters() {
    const activeTopics = storage.getTopics().filter(t => t.enabled);
    const existing = storage.getClusters({ sort: 'asc' });
    if (existing.length === 0) return;

    let deletedCount = 0;
    let reclassifiedCount = 0;
    let mergedCount = 0;
    const cleanedClusters = [];

    for (const cluster of existing) {
      const matchedTopic = this.matchTopic(cluster, activeTopics);
      if (!matchedTopic) {
        storage.deleteCluster(cluster.id);
        deletedCount++;
        continue;
      }

      if (cluster.topicId !== matchedTopic.id || cluster.topicTitle !== matchedTopic.title) {
        reclassifiedCount++;
      }

      // סינון מקורות כפולים מאותו אתר+כותרת בתוך אותו אשכול ומיון כרונולוגי
      const uniqueSources = [];
      for (const src of cluster.sources || []) {
        const dup = uniqueSources.some(
          u => u.url === src.url || (u.sourceId && src.sourceId && u.sourceId === src.sourceId && u.title === src.title)
        );
        if (!dup) uniqueSources.push(src);
      }

      const sortedSources = sortSourcesChronologically(uniqueSources);
      const earliestSourceDate = sortedSources[0]?.pubDate;
      const candidateFirstReported =
        earliestSourceDate && new Date(earliestSourceDate).getTime() < new Date(cluster.firstReportedAt).getTime()
          ? earliestSourceDate
          : cluster.firstReportedAt;

      const candidate = {
        ...cluster,
        topicId: matchedTopic.id,
        topicTitle: matchedTopic.title,
        firstReportedAt: candidateFirstReported,
        sources: sortedSources
      };

      // בדיקה אם קיים כבר אשכול זהה שאפשר לאחד אליו
      let mergedIntoExisting = false;
      for (const target of cleanedClusters) {
        if (target.topicId && candidate.topicId && target.topicId !== candidate.topicId) continue;
        const t1 = new Date(target.firstReportedAt).getTime();
        const t2 = new Date(candidate.firstReportedAt).getTime();
        if (Math.abs(t2 - t1) / (1000 * 60 * 60) > this.deduplicator.timeWindowHours) continue;

        if (this.deduplicator.isSameEvent({ title: target.title, summary: target.summary }, { title: candidate.title, summary: candidate.summary })) {
          for (const s of candidate.sources) {
            const exists = target.sources.some(
              ts => ts.url === s.url || (ts.sourceId && s.sourceId && ts.sourceId === s.sourceId && ts.title === s.title)
            );
            if (!exists) target.sources.push(s);
          }
          target.sources = sortSourcesChronologically(target.sources);
          if (target.sources[0]?.pubDate && new Date(target.sources[0].pubDate).getTime() < new Date(target.firstReportedAt).getTime()) {
            target.firstReportedAt = target.sources[0].pubDate;
          }
          target.lastUpdatedAt = candidate.lastUpdatedAt > target.lastUpdatedAt ? candidate.lastUpdatedAt : target.lastUpdatedAt;
          storage.saveClusters([target]);
          storage.deleteCluster(candidate.id);
          mergedCount++;
          mergedIntoExisting = true;
          break;
        }
      }

      if (!mergedIntoExisting) {
        cleanedClusters.push(candidate);
        storage.saveClusters([candidate]);
      }
    }

    if (deletedCount > 0 || reclassifiedCount > 0 || mergedCount > 0) {
      console.log(
        `✨ [Revalidate] נוקו ${deletedCount} התראות שווא, סווגו מחדש ${reclassifiedCount} אירועים, ואוחדו ${mergedCount} כפילויות.`
      );
    }
  }

  isItemTooOld(pubDateIso, retentionHours = 48) {
    if (!pubDateIso) return false;
    const itemTime = new Date(pubDateIso).getTime();
    if (Number.isNaN(itemTime)) return false;
    const cutoffMs = retentionHours * 60 * 60 * 1000;
    return (Date.now() - itemTime) > cutoffMs;
  }

  async handleIngestedItem(item, clusters, activeTopics, onNew, onDedup) {
    const retentionHours = this.settings.retentionHours || 48;
    if (this.isItemTooOld(item.pubDate, retentionHours)) {
      return; // מתעלמים מידיעות ישנות מעל 48 שעות כדי שלא ייקלטו מחדש אחרי מחיקה אוטומטית
    }

    let matchedTopic = this.matchTopic(item, activeTopics);
    if (!matchedTopic) return;

    if (aiClassifier.isEnabled()) {
      const alreadyStored = item.url && clusters.some(c => (c.sources || []).some(s => s.url === item.url));
      if (!alreadyStored) {
        if (item.url && this.aiRejectedUrls.has(item.url)) return;
        matchedTopic = await aiClassifier.verifyTopicMatch(item, matchedTopic, activeTopics);
        if (!matchedTopic) {
          if (item.url) {
            if (this.aiRejectedUrls.size > 1000) this.aiRejectedUrls.clear();
            this.aiRejectedUrls.add(item.url);
          }
          return;
        }
      }
    }

    item.topicId = matchedTopic.id;
    item.topicTitle = matchedTopic.title;

    const result = this.deduplicator.processItem(clusters, item);

    if (result.isNew) {
      if (onNew) onNew();
      this.stats.newAlertsCount++;
      clusters.unshift(result.cluster);

      clusters.sort((a, b) => {
        const timeA = new Date(a.firstReportedAt || a.lastUpdatedAt || 0).getTime();
        const timeB = new Date(b.firstReportedAt || b.lastUpdatedAt || 0).getTime();
        return timeB - timeA;
      });

      if (clusters.length > 400) {
        clusters.length = 400;
      }

      storage.saveClusters([result.cluster]);
      notifier.notifyNewAlert(result.cluster);
    } else if (result.matched && !result.alreadyRecorded) {
      if (onDedup) onDedup();
      this.stats.dedupedCount++;

      clusters.sort((a, b) => {
        const timeA = new Date(a.firstReportedAt || a.lastUpdatedAt || 0).getTime();
        const timeB = new Date(b.firstReportedAt || b.lastUpdatedAt || 0).getTime();
        return timeB - timeA;
      });

      storage.saveClusters([result.cluster]);
      notifier.notifyClusterUpdated(result.cluster, item);
    }
  }

  async fetchTelegramSource(tg) {
    try {
      const tgItems = await telegramPoller.fetchChannel(tg.channel, PER_SOURCE_TIMEOUT_MS);
      this.sourcesHealth[tg.id] = {
        status: 'ok',
        name: tg.name,
        lastChecked: new Date().toISOString(),
        itemCount: tgItems.length,
        error: null
      };

      return tgItems.map(item => ({
        title: item.title,
        summary: item.summary,
        url: item.url,
        source: tg.name,
        sourceId: tg.id,
        pubDate: toValidIsoDate(item.pubDate)
      }));
    } catch (tgErr) {
      this.sourcesHealth[tg.id] = {
        status: 'error',
        name: tg.name,
        lastChecked: new Date().toISOString(),
        itemCount: 0,
        error: tgErr.message
      };
      return [];
    }
  }

  async fetchRssSource(source) {
    try {
      const feed = await this.fetchAndParseFeed(source.url, PER_SOURCE_TIMEOUT_MS);
      const rawItems = (feed.items || []).slice(0, 20);
      this.sourcesHealth[source.id] = {
        status: 'ok',
        name: source.name,
        lastChecked: new Date().toISOString(),
        itemCount: feed.items ? feed.items.length : 0,
        error: null
      };

      const normalized = [];
      for (const rawItem of rawItems) {
        let cleanTitle = stripAndDecodeHtml(rawItem.title || '');
        let cleanSummary = stripAndDecodeHtml(rawItem.contentSnippet || rawItem.content || rawItem.description || '');

        if (!cleanTitle) continue;

        // ניקוי סיומת שם האתר וכותרות לא קשורות מתוך תיאור של Google News
        if (source.id === 'google_news_il') {
          cleanTitle = cleanTitle.replace(/\s+-\s+[^-]+$/, '').trim();
          cleanSummary = '';
        }

        normalized.push({
          title: cleanTitle,
          summary: cleanSummary,
          url: rawItem.link || rawItem.guid,
          source: source.name,
          sourceId: source.id,
          pubDate: toValidIsoDate(rawItem.pubDate || rawItem.isoDate)
        });
      }

      return normalized;
    } catch (sourceErr) {
      this.sourcesHealth[source.id] = {
        status: 'error',
        name: source.name,
        lastChecked: new Date().toISOString(),
        itemCount: 0,
        error: sourceErr.message
      };
      return [];
    }
  }

  async pollAll() {
    if (this.isPolling) return;
    this.isPolling = true;

    try {
      this.settings = storage.getSettings();
      const retentionHours = this.settings.retentionHours || 48;
      storage.pruneOldClusters(retentionHours);

      const disabledSources = this.getDisabledSourcesSet();
      const activeTopics = storage.getTopics().filter(t => t.enabled);
      const clusters = storage.getClusters();
      let newAlertsThisRun = 0;
      let dedupedThisRun = 0;
      let itemsCheckedThisRun = 0;

      notifier.notifyStatus({ isScanning: true, message: 'סורק מבזקים וטלגרם במקביל כעת...' });

      const activeTelegram = TELEGRAM_CHANNELS.filter(tg => tg.enabled && !disabledSources.has(tg.id));
      const activeRss = ISRAELI_NEWS_SOURCES.filter(src => src.enabled && !disabledSources.has(src.id));

      // סריקה מקבילית של כל ערוצי הטלגרם ואתרי ה-RSS בבת אחת (Promise.allSettled)
      const fetchPromises = [
        ...activeTelegram.map(tg => this.fetchTelegramSource(tg)),
        ...activeRss.map(src => this.fetchRssSource(src))
      ];

      const settledResults = await Promise.allSettled(fetchPromises);
      const fetchedItems = [];

      for (const result of settledResults) {
        if (result.status === 'fulfilled' && Array.isArray(result.value)) {
          fetchedItems.push(...result.value);
        }
      }

      // מיון כרונולוגי עולה לפי זמן פרסום כדי שהמקור שדיווח ראשון ייקלט ראשון
      fetchedItems.sort((a, b) => new Date(a.pubDate).getTime() - new Date(b.pubDate).getTime());

      // קליטה סדרתית בטוחה למנוע ה-Deduplication ולמסד הנתונים (ללא race conditions)
      for (const normalizedItem of fetchedItems) {
        itemsCheckedThisRun++;
        await this.handleIngestedItem(
          normalizedItem,
          clusters,
          activeTopics,
          () => newAlertsThisRun++,
          () => dedupedThisRun++
        );
      }

      this.stats.lastPollTime = new Date().toISOString();
      this.stats.totalScans++;
      this.stats.totalItemsChecked += itemsCheckedThisRun;

      notifier.notifyStatus({
        isScanning: false,
        lastPollTime: this.stats.lastPollTime,
        activeClusters: clusters.length,
        newAlertsThisRun,
        dedupedThisRun,
        sourcesHealth: this.sourcesHealth
      });
    } catch (err) {
      console.error('[RssPoller] שגיאה כללית בסריקה:', err);
    } finally {
      this.isPolling = false;
    }
  }

  getStats() {
    return {
      ...this.stats,
      sourcesHealth: this.sourcesHealth
    };
  }
}

export const poller = new RssPoller();
