import { stripAndDecodeHtml } from '../utils/textProcessor.js';

export const TELEGRAM_CHANNELS = [
  {
    id: 'n12_telegram',
    name: 'N12 צ\'אט הכתבים (טלגרם)',
    type: 'telegram',
    channel: 'N12chat',
    url: 'https://t.me/s/N12chat',
    enabled: true
  },
  {
    id: 'idf_telegram',
    name: 'דובר צה"ל רשמי (טלגרם)',
    type: 'telegram',
    channel: 'idfofficial',
    url: 'https://t.me/s/idfofficial',
    enabled: true
  },
  {
    id: 'kann_telegram',
    name: 'כאן חדשות (טלגרם)',
    type: 'telegram',
    channel: 'kann_news',
    url: 'https://t.me/s/kann_news',
    enabled: true
  },
  {
    id: 'abuali_telegram',
    name: 'אבו עלי אקספרס (טלגרם)',
    type: 'telegram',
    channel: 'abualiexpress',
    url: 'https://t.me/s/abualiexpress',
    enabled: true
  },
  {
    id: 'amitsegal_telegram',
    name: 'עמית סגל (טלגרם)',
    type: 'telegram',
    channel: 'amitsegal',
    url: 'https://t.me/s/amitsegal',
    enabled: true
  },
  {
    id: 'yediot_telegram',
    name: 'ידיעות אחרונות (טלגרם)',
    type: 'telegram',
    channel: 'yediotnews25',
    url: 'https://t.me/s/yediotnews25',
    enabled: true
  },
  {
    id: 'maariv_telegram',
    name: 'מעריב חדשות (טלגרם)',
    type: 'telegram',
    channel: 'maarivnews',
    url: 'https://t.me/s/maarivnews',
    enabled: true
  },
  {
    id: 'israelhayom_telegram',
    name: 'ישראל היום (טלגרם)',
    type: 'telegram',
    channel: 'IsraelHayomNews',
    url: 'https://t.me/s/IsraelHayomNews',
    enabled: true
  },
  {
    id: 'ch14_telegram',
    name: 'ערוץ 14 צ\'אט הכתבים (טלגרם)',
    type: 'telegram',
    channel: 'now14israel',
    url: 'https://t.me/s/now14israel',
    enabled: true
  }
];

export class TelegramPoller {
  async fetchChannel(channelName, timeoutMs = 8000) {
    const res = await fetch(`https://t.me/s/${channelName}`, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36'
      },
      signal: AbortSignal.timeout(timeoutMs)
    });

    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }

    const html = await res.text();
    const items = [];
    // מחלץ בלוקי הודעות: data-post="channel/id"
    const messageRegex = /<div class="tgme_widget_message_wrap[^>]*>[\s\S]*?data-post="([^"]+)"[\s\S]*?<div class="tgme_widget_message_text[^>]*>([\s\S]*?)<\/div>[\s\S]*?<time datetime="([^"]+)"/g;

    let match;
    while ((match = messageRegex.exec(html)) !== null) {
      const postId = match[1];
      const rawContent = match[2];
      const datetime = match[3];

      // הסרת קרדיט כתב בתחילת הודעת טלגרם (למשל "<b>אסף רוזנצוייג</b><br>...")
      const withoutCreditHtml = rawContent
        .replace(/^\s*<(?:b|strong)>([^<]{2,28})<\/(?:b|strong)>\s*(?:<br\s*\/?>|\n|:|-)\s*/i, '')
        .replace(/^\s*<(?:b|strong)>([^<]{2,28}):\s*<\/(?:b|strong)>\s*/i, '');

      const cleanText = stripAndDecodeHtml(withoutCreditHtml).replace(/@\w+/g, '').trim();
      if (!cleanText || cleanText.length < 15) continue;

      // הכותרת היא המשפט הראשון או 80 התווים הראשונים
      const firstSentence = cleanText.split(/[.\n!]/)[0].trim();
      const title = firstSentence.length > 10 ? firstSentence : cleanText.slice(0, 80);

      items.push({
        title,
        summary: cleanText,
        url: `https://t.me/${postId}`,
        pubDate: datetime || new Date().toISOString()
      });
    }

    return items;
  }
}

export const telegramPoller = new TelegramPoller();
