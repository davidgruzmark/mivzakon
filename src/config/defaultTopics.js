export const TOPIC_COLOR_KEYS = [
  'crimson',
  'sky',
  'indigo',
  'amber',
  'emerald',
  'violet',
  'slate'
];

export const COLOR_KEY_TO_BADGE = {
  crimson: 'border-red-500/40 text-red-400 bg-red-500/10',
  sky: 'border-blue-500/40 text-blue-400 bg-blue-500/10',
  indigo: 'border-indigo-500/40 text-indigo-400 bg-indigo-500/10',
  amber: 'border-amber-500/40 text-amber-400 bg-amber-500/10',
  emerald: 'border-emerald-500/40 text-emerald-400 bg-emerald-500/10',
  violet: 'border-violet-500/40 text-violet-400 bg-violet-500/10',
  slate: 'border-slate-500/40 text-slate-300 bg-slate-500/10'
};

export const DEFAULT_TOPICS = [
  {
    id: 'yemen',
    title: 'מלחמה בתימן והחות\'ים',
    enabled: true,
    keywords: ['תימן', 'חותים', 'חות\'ים', 'צנעא', 'חודיידה', 'ים סוף', 'טיל מתימן', 'כטב"ם מתימן', 'יירוט מתימן', 'באב אל מנדב', 'טיל חות\'י'],
    colorKey: 'crimson',
    badgeColor: 'border-red-500/40 text-red-400 bg-red-500/10'
  },
  {
    id: 'ukraine',
    title: 'מלחמת רוסיה-אוקראינה',
    enabled: true,
    keywords: ['אוקראינה', 'אוקראינית', 'רוסיה', 'פוטין', 'זלנסקי', 'קייב', 'מוסקבה', 'קורסק', 'דונבאס', 'חרקוב', 'לוהנסק'],
    colorKey: 'sky',
    badgeColor: 'border-blue-500/40 text-blue-400 bg-blue-500/10'
  },
  {
    id: 'us_politics',
    title: 'בחירות ופוליטיקה בארה"ב',
    enabled: true,
    keywords: ['טראמפ', 'ביידן', 'האריס', 'הקונגרס', 'הבית הלבן', 'ממשל ארה"ב', 'בחירות בארה"ב', 'הסנאט האמריקני', 'ממשל טראמפ'],
    colorKey: 'indigo',
    badgeColor: 'border-indigo-500/40 text-indigo-400 bg-indigo-500/10'
  },
  {
    id: 'security_attacks',
    title: 'אירועים ביטחוניים, פיגועים ויירוטים',
    enabled: true,
    keywords: ['פיגוע', 'ניסיון פיגוע', 'חשד לפיגוע', 'פיגוע ירי', 'פיגוע דריסה', 'פיגוע דקירה', 'מחבל', 'מחבלים', 'חוסל', 'חוסלו', 'חיסול', 'יירוט', 'יורט', 'אזעקה', 'אזעקות', 'צבע אדום', 'כטב"ם', 'כטב"מים', 'רקטה', 'רקטות', 'טיל בליסטי', 'שיגורים', 'מערך ההגנה האווירית', 'כיפת ברזל', 'קלע דוד'],
    colorKey: 'amber',
    badgeColor: 'border-amber-500/40 text-amber-400 bg-amber-500/10'
  },
  {
    id: 'hostages',
    title: 'עסקת חטופים ושבויים',
    enabled: true,
    keywords: ['חטופים', 'חטופות', 'שבויים', 'עסקת חטופים', 'שחרור חטופים', 'משא ומתן לעסקה', 'מתווה החטופים', 'משפחות החטופים'],
    colorKey: 'violet',
    badgeColor: 'border-yellow-500/40 text-yellow-400 bg-yellow-500/10'
  },
  {
    id: 'lebanon',
    title: 'חזית הצפון ולבנון (חיזבאללה)',
    enabled: true,
    keywords: ['חיזבאללה', 'חזבאללה', 'לבנון', 'ביירות', 'דאחייה', 'כוח רדואן', 'יוניפיל', 'מטולה', 'קריית שמונה', 'גבול הצפון', 'יירוט בצפון', 'אזעקות בצפון', 'ירי לצפון', 'דרום לבנון'],
    colorKey: 'emerald',
    badgeColor: 'border-emerald-500/40 text-emerald-400 bg-emerald-500/10'
  }
];
