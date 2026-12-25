import assert from 'node:assert';
import { poller } from '../src/services/rssPoller.js';
import { storage } from '../src/services/storage.js';

console.log('--- בדיקת אינטגרציה מלאה (סריקה מקבילית של כל מקורות המבזקים) ---');

async function runE2ETest() {
  const t0 = Date.now();
  console.log('מפעיל סריקה מקבילית יחידה של כל מקורות ה-RSS והטלגרם...');
  await poller.pollAll();
  const elapsedMs = Date.now() - t0;

  const stats = poller.getStats();
  const clusters = storage.getClusters();

  console.log('\n--- תוצאות הסריקה ---');
  console.log(`זמן סריקה מקבילית: ${elapsedMs}ms`);
  console.log(`סה"כ מבזקים שנסרקו: ${stats.totalItemsChecked}`);
  console.log(`אירועים פעילים שנשמרו: ${clusters.length}`);
  console.log(`כפילויות שנמנעו: ${stats.dedupedCount}`);

  console.log('\nפירוט אירועים שנקלטו:');
  for (const c of clusters.slice(0, 5)) {
    console.log(`- [${c.topicTitle}] ${c.title} (מקורות: ${c.sources.map(s => s.source).join(', ')})`);
  }

  console.log('\nסטטוס מקורות חדשות:');
  const failedSources = [];
  for (const [id, health] of Object.entries(stats.sourcesHealth)) {
    const icon = health.status === 'ok' ? '✅ תקין (' + health.itemCount + ' פריטים)' : '❌ שגיאה (' + health.error + ')';
    console.log(`  [${id}] ${health.name}: ${icon}`);
    if (health.status !== 'ok') {
      failedSources.push({ id, name: health.name, error: health.error });
    }
  }

  assert.strictEqual(
    failedSources.length,
    0,
    `מקורות חדשות שנכשלו: ${failedSources.map(s => `${s.id} (${s.error})`).join(', ')}`
  );

  console.log('\n🎉 בדיקת האינטגרציה הסתיימה בהצלחה — כל המקורות הפעילים תקינים!');
  process.exit(0);
}

runE2ETest().catch(err => {
  console.error('שגיאה בבדיקת אינטגרציה:', err);
  process.exit(1);
});
