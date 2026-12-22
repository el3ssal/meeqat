// Meeqat i18n + global data: UI strings (ar/en/ur/id/tr/fr),
// calculation methods,
// country -> method mapping, muezzin catalogue, Hijri formatting.
// Method IDs verified against https://api.aladhan.com/v1/methods
// (fetched 22 Dec 2026): MWL 3, ISNA 2, Egypt 5, Makkah/Umm Al-Qura 4,
// Karachi 1, Tehran 7, Jafari 0, Gulf 8, Kuwait 9, Qatar 10,
// Singapore 11, France 12, Turkey/Diyanet 13, Russia 14,
// Moonsighting 15, Dubai 16, JAKIM 17, Tunisia 18, Algeria 19,
// KEMENAG Indonesia 20, Morocco 21, Portugal 22, Jordan 23.
// No DOM, no network here; Node-tested.
(function (global) {
  'use strict';

  var NAMES = {
    ar: { fajr: 'الفجر', sunrise: 'الشروق', dhuhr: 'الظهر', asr: 'العصر', maghrib: 'المغرب', isha: 'العشاء' },
    en: { fajr: 'Fajr', sunrise: 'Sunrise', dhuhr: 'Dhuhr', asr: 'Asr', maghrib: 'Maghrib', isha: 'Isha' },
    ur: { fajr: 'فجر', sunrise: 'طلوعِ آفتاب', dhuhr: 'ظہر', asr: 'عصر', maghrib: 'مغرب', isha: 'عشاء' },
    id: { fajr: 'Subuh', sunrise: 'Terbit', dhuhr: 'Dzuhur', asr: 'Ashar', maghrib: 'Maghrib', isha: 'Isya' },
    tr: { fajr: 'İmsak', sunrise: 'Güneş', dhuhr: 'Öğle', asr: 'İkindi', maghrib: 'Akşam', isha: 'Yatsı' },
    fr: { fajr: 'Fajr', sunrise: 'Lever du soleil', dhuhr: 'Dhuhr', asr: 'Asr', maghrib: 'Maghrib', isha: 'Isha' }
  };

  // Supported UI languages, in selector order. `label` is the
  // language's own name; `dir` drives document direction.
  var LANGS = [
    { id: 'ar', label: 'العربية', dir: 'rtl' },
    { id: 'en', label: 'English', dir: 'ltr' },
    { id: 'ur', label: 'اردو', dir: 'rtl' },
    { id: 'id', label: 'Bahasa Indonesia', dir: 'ltr' },
    { id: 'tr', label: 'Türkçe', dir: 'ltr' },
    { id: 'fr', label: 'Français', dir: 'ltr' }
  ];

  var METHODS = [
    { id: 5, ar: 'الهيئة المصرية العامة للمساحة', en: 'Egyptian General Authority of Survey', ur: 'مصری جنرل اتھارٹی آف سروے', tr: 'Mısır Genel Ölçme Kurumu', fr: 'Autorité générale égyptienne de topographie', labels: { ar: 'الهيئة المصرية العامة للمساحة', en: 'Egyptian General Authority of Survey', ur: 'مصری جنرل اتھارٹی آف سروے', id: 'Otoritas Umum Survei Mesir', tr: 'Mısır Genel Ölçme Kurumu', fr: 'Autorité générale égyptienne de topographie' } },
    { id: 4, ar: 'أم القرى، مكة المكرمة', en: 'Umm Al-Qura University, Makkah', ur: 'جامعہ ام القریٰ، مکہ مکرمہ', tr: 'Ümmü\'l-Kurâ Üniversitesi, Mekke', fr: 'Université Umm Al-Qura, La Mecque', labels: { ar: 'أم القرى، مكة المكرمة', en: 'Umm Al-Qura University, Makkah', ur: 'جامعہ ام القریٰ، مکہ مکرمہ', id: 'Universitas Umm Al-Qura, Makkah', tr: 'Ümmü\'l-Kurâ Üniversitesi, Mekke', fr: 'Université Umm Al-Qura, La Mecque' } },
    { id: 3, ar: 'رابطة العالم الإسلامي', en: 'Muslim World League', ur: 'رابطہ عالم اسلامی', tr: 'Dünya Müslüman Birliği', fr: 'Ligue islamique mondiale', labels: { ar: 'رابطة العالم الإسلامي', en: 'Muslim World League', ur: 'رابطہ عالم اسلامی', id: 'Liga Muslim Dunia', tr: 'Dünya Müslüman Birliği', fr: 'Ligue islamique mondiale' } },
    { id: 2, ar: 'الجمعية الإسلامية لأمريكا الشمالية (ISNA)', en: 'Islamic Society of North America (ISNA)', ur: 'اسلامک سوسائٹی آف نارتھ امریکہ (ISNA)', tr: 'Kuzey Amerika İslam Toplumu (ISNA)', fr: 'Société islamique d\'Amérique du Nord (ISNA)', labels: { ar: 'الجمعية الإسلامية لأمريكا الشمالية (ISNA)', en: 'Islamic Society of North America (ISNA)', ur: 'اسلامک سوسائٹی آف نارتھ امریکہ (ISNA)', id: 'Islamic Society of North America (ISNA)', tr: 'Kuzey Amerika İslam Toplumu (ISNA)', fr: 'Société islamique d\'Amérique du Nord (ISNA)' } },
    { id: 13, ar: 'الشؤون الدينية التركية (ديانت)', en: 'Diyanet İşleri Başkanlığı, Turkey', ur: 'ترکی کی دینی امور کی صدارت (دیانت)', tr: 'Diyanet İşleri Başkanlığı, Türkiye', fr: 'Diyanet İşleri Başkanlığı, Turquie', labels: { ar: 'الشؤون الدينية التركية (ديانت)', en: 'Diyanet İşleri Başkanlığı, Turkey', ur: 'ترکی کی دینی امور کی صدارت (دیانت)', id: 'Diyanet İşleri Başkanlığı, Turki', tr: 'Diyanet İşleri Başkanlığı, Türkiye', fr: 'Diyanet İşleri Başkanlığı, Turquie' } },
    { id: 20, ar: 'وزارة الشؤون الدينية الإندونيسية (KEMENAG)', en: 'Kementerian Agama Republik Indonesia (KEMENAG)', ur: 'انڈونیشیا کی وزارتِ مذہبی امور (KEMENAG)', tr: 'Endonezya Din İşleri Bakanlığı (KEMENAG)', fr: 'Ministère indonésien des Affaires religieuses (KEMENAG)', labels: { ar: 'وزارة الشؤون الدينية الإندونيسية (KEMENAG)', en: 'Kementerian Agama Republik Indonesia (KEMENAG)', ur: 'انڈونیشیا کی وزارتِ مذہبی امور (KEMENAG)', id: 'Kementerian Agama Republik Indonesia (KEMENAG)', tr: 'Endonezya Din İşleri Bakanlığı (KEMENAG)', fr: 'Ministère indonésien des Affaires religieuses (KEMENAG)' } },
    { id: 1, ar: 'جامعة العلوم الإسلامية، كراتشي', en: 'University of Islamic Sciences, Karachi', ur: 'جامعہ علومِ اسلامیہ، کراچی', tr: 'İslami İlimler Üniversitesi, Karaçi', fr: 'Université des sciences islamiques, Karachi', labels: { ar: 'جامعة العلوم الإسلامية، كراتشي', en: 'University of Islamic Sciences, Karachi', ur: 'جامعہ علومِ اسلامیہ، کراچی', id: 'Universitas Ilmu Islam, Karachi', tr: 'İslami İlimler Üniversitesi, Karaçi', fr: 'Université des sciences islamiques, Karachi' } },
    { id: 17, ar: 'JAKIM، ماليزيا', en: 'Jabatan Kemajuan Islam Malaysia (JAKIM)', ur: 'JAKIM، ملائیشیا', tr: 'Malezya İslam Kalkınma Dairesi (JAKIM)', fr: 'Jabatan Kemajuan Islam Malaysia (JAKIM)', labels: { ar: 'JAKIM، ماليزيا', en: 'Jabatan Kemajuan Islam Malaysia (JAKIM)', ur: 'JAKIM، ملائیشیا', id: 'Jabatan Kemajuan Islam Malaysia (JAKIM)', tr: 'Malezya İslam Kalkınma Dairesi (JAKIM)', fr: 'Jabatan Kemajuan Islam Malaysia (JAKIM)' } },
    { id: 11, ar: 'المجلس الإسلامي في سنغافورة', en: 'Majlis Ugama Islam Singapura, Singapore', ur: 'مجلسِ اسلامی سنگاپور', tr: 'Singapur İslam Dini Konseyi', fr: 'Majlis Ugama Islam Singapura, Singapour', labels: { ar: 'المجلس الإسلامي في سنغافورة', en: 'Majlis Ugama Islam Singapura, Singapore', ur: 'مجلسِ اسلامی سنگاپور', id: 'Majlis Ugama Islam Singapura, Singapura', tr: 'Singapur İslam Dini Konseyi', fr: 'Majlis Ugama Islam Singapura, Singapour' } },
    { id: 8, ar: 'منطقة الخليج', en: 'Gulf Region', ur: 'خلیجی خطہ', tr: 'Körfez Bölgesi', fr: 'Région du Golfe', labels: { ar: 'منطقة الخليج', en: 'Gulf Region', ur: 'خلیجی خطہ', id: 'Kawasan Teluk', tr: 'Körfez Bölgesi', fr: 'Région du Golfe' } },
    { id: 9, ar: 'الكويت', en: 'Kuwait', ur: 'کویت', tr: 'Kuveyt', fr: 'Koweït', labels: { ar: 'الكويت', en: 'Kuwait', ur: 'کویت', id: 'Kuwait', tr: 'Kuveyt', fr: 'Koweït' } },
    { id: 10, ar: 'قطر', en: 'Qatar', ur: 'قطر', tr: 'Katar', fr: 'Qatar', labels: { ar: 'قطر', en: 'Qatar', ur: 'قطر', id: 'Qatar', tr: 'Katar', fr: 'Qatar' } },
    { id: 16, ar: 'دبي', en: 'Dubai', ur: 'دبئی', tr: 'Dubai', fr: 'Dubaï', labels: { ar: 'دبي', en: 'Dubai', ur: 'دبئی', id: 'Dubai', tr: 'Dubai', fr: 'Dubaï' } },
    { id: 21, ar: 'المغرب', en: 'Morocco', ur: 'مراکش', tr: 'Fas', fr: 'Maroc', labels: { ar: 'المغرب', en: 'Morocco', ur: 'مراکش', id: 'Maroko', tr: 'Fas', fr: 'Maroc' } },
    { id: 19, ar: 'الجزائر', en: 'Algeria', ur: 'الجزائر', tr: 'Cezayir', fr: 'Algérie', labels: { ar: 'الجزائر', en: 'Algeria', ur: 'الجزائر', id: 'Aljazair', tr: 'Cezayir', fr: 'Algérie' } },
    { id: 18, ar: 'تونس', en: 'Tunisia', ur: 'تیونس', tr: 'Tunus', fr: 'Tunisie', labels: { ar: 'تونس', en: 'Tunisia', ur: 'تیونس', id: 'Tunisia', tr: 'Tunus', fr: 'Tunisie' } },
    { id: 23, ar: 'الأردن', en: 'Jordan (Ministry of Awqaf)', ur: 'اردن (وزارتِ اوقاف)', tr: 'Ürdün (Vakıflar Bakanlığı)', fr: 'Jordanie (ministère des Awqaf)', labels: { ar: 'الأردن', en: 'Jordan (Ministry of Awqaf)', ur: 'اردن (وزارتِ اوقاف)', id: 'Yordania (Kementerian Wakaf)', tr: 'Ürdün (Vakıflar Bakanlığı)', fr: 'Jordanie (ministère des Awqaf)' } },
    { id: 12, ar: 'اتحاد المنظمات الإسلامية في فرنسا', en: 'Union Organization Islamic de France', ur: 'فرانس کی اسلامی تنظیموں کا اتحاد', tr: 'Fransa İslam Kuruluşları Birliği', fr: 'Union des organisations islamiques de France', labels: { ar: 'اتحاد المنظمات الإسلامية في فرنسا', en: 'Union Organization Islamic de France', ur: 'فرانس کی اسلامی تنظیموں کا اتحاد', id: 'Union Organization Islamic de France', tr: 'Fransa İslam Kuruluşları Birliği', fr: 'Union des organisations islamiques de France' } },
    { id: 14, ar: 'الإدارة الدينية لمسلمي روسيا', en: 'Spiritual Administration of Muslims of Russia', ur: 'روس کے مسلمانوں کی دینی انتظامیہ', tr: 'Rusya Müslümanları Dini İdaresi', fr: 'Administration spirituelle des musulmans de Russie', labels: { ar: 'الإدارة الدينية لمسلمي روسيا', en: 'Spiritual Administration of Muslims of Russia', ur: 'روس کے مسلمانوں کی دینی انتظامیہ', id: 'Administrasi Spiritual Muslim Rusia', tr: 'Rusya Müslümanları Dini İdaresi', fr: 'Administration spirituelle des musulmans de Russie' } },
    { id: 15, ar: 'لجنة رؤية الهلال العالمية', en: 'Moonsighting Committee Worldwide', ur: 'عالمی رویتِ ہلال کمیٹی', tr: 'Dünya Hilal Gözlem Komitesi', fr: 'Comité mondial d\'observation du croissant', labels: { ar: 'لجنة رؤية الهلال العالمية', en: 'Moonsighting Committee Worldwide', ur: 'عالمی رویتِ ہلال کمیٹی', id: 'Komite Rukyatul Hilal Dunia', tr: 'Dünya Hilal Gözlem Komitesi', fr: 'Comité mondial d\'observation du croissant' } },
    { id: 22, ar: 'الجالية الإسلامية في لشبونة، البرتغال', en: 'Comunidade Islamica de Lisboa, Portugal', ur: 'لزبن کی اسلامی کمیونٹی، پرتگال', tr: 'Lizbon İslam Topluluğu, Portekiz', fr: 'Comunidade Islamica de Lisboa, Portugal', labels: { ar: 'الجالية الإسلامية في لشبونة، البرتغال', en: 'Comunidade Islamica de Lisboa, Portugal', ur: 'لزبن کی اسلامی کمیونٹی، پرتگال', id: 'Comunidade Islamica de Lisboa, Portugal', tr: 'Lizbon İslam Topluluğu, Portekiz', fr: 'Comunidade Islamica de Lisboa, Portugal' } },
    { id: 7, ar: 'معهد الجيوفيزياء، جامعة طهران', en: 'Institute of Geophysics, University of Tehran', ur: 'انسٹیٹیوٹ آف جیو فزکس، جامعہ تہران', tr: 'Jeofizik Enstitüsü, Tahran Üniversitesi', fr: 'Institut de géophysique, université de Téhéran', labels: { ar: 'معهد الجيوفيزياء، جامعة طهران', en: 'Institute of Geophysics, University of Tehran', ur: 'انسٹیٹیوٹ آف جیو فزکس، جامعہ تہران', id: 'Institut Geofisika, Universitas Teheran', tr: 'Jeofizik Enstitüsü, Tahran Üniversitesi', fr: 'Institut de géophysique, université de Téhéran' } },
    { id: 0, ar: 'الشيعة الاثنا عشرية، قم', en: 'Shia Ithna-Ashari, Leva Institute, Qum', ur: 'شیعہ اثنا عشریہ، قم', tr: 'Şii İsnâaşeriyye, Kum', fr: 'Chiite ithna-achari, Qom', labels: { ar: 'الشيعة الاثنا عشرية، قم', en: 'Shia Ithna-Ashari, Leva Institute, Qum', ur: 'شیعہ اثنا عشریہ، قم', id: 'Syiah Itsna Asyariah, Qum', tr: 'Şii İsnâaşeriyye, Kum', fr: 'Chiite ithna-achari, Qom' } }
  ];
  var METHOD_IDS = METHODS.map(function (m) { return m.id; });

  // Country (English or Arabic name, normalized) -> default method.
  // Unlisted countries fall back to MWL (3), Aladhan's own default.
  var COUNTRY_METHOD = {
    'egypt': 5, 'مصر': 5, 'syria': 5, 'سوريا': 5, 'lebanon': 5, 'لبنان': 5,
    'iraq': 5, 'العراق': 5, 'palestine': 5, 'فلسطين': 5, 'sudan': 5, 'السودان': 5,
    'libya': 5, 'ليبيا': 5, 'yemen': 5, 'اليمن': 5,
    'saudi arabia': 4, 'السعودية': 4, 'المملكة العربية السعودية': 4,
    'united states': 2, 'usa': 2, 'united states of america': 2, 'canada': 2,
    'أمريكا': 2, 'الولايات المتحدة': 2, 'كندا': 2, 'mexico': 2,
    'turkey': 13, 'türkiye': 13, 'turkiye': 13, 'تركيا': 13,
    'indonesia': 20, 'إندونيسيا': 20, 'اندونيسيا': 20,
    'pakistan': 1, 'bangladesh': 1, 'india': 1, 'afghanistan': 1,
    'باكستان': 1, 'الهند': 1, 'بنغلاديش': 1, 'أفغانستان': 1,
    'malaysia': 17, 'ماليزيا': 17,
    'singapore': 11, 'سنغافورة': 11,
    'united arab emirates': 8, 'uae': 8, 'الإمارات': 8, 'oman': 8, 'عمان': 8,
    'bahrain': 8, 'البحرين': 8,
    'kuwait': 9, 'الكويت': 9,
    'qatar': 10, 'قطر': 10,
    'morocco': 21, 'المغرب': 21,
    'algeria': 19, 'الجزائر': 19,
    'tunisia': 18, 'تونس': 18,
    'jordan': 23, 'الأردن': 23, 'الاردن': 23,
    'france': 12, 'فرنسا': 12,
    'russia': 14, 'روسيا': 14,
    'portugal': 22, 'البرتغال': 22,
    'iran': 7, 'إيران': 7, 'ايران': 7
  };
  // IANA timezone -> country key above (for geolocation syncs, where
  // no country name is known until the API answers with a timezone).
  var TZ_COUNTRY = {
    'Africa/Cairo': 'egypt', 'Asia/Riyadh': 'saudi arabia',
    'Asia/Dubai': 'united arab emirates', 'Asia/Qatar': 'qatar',
    'Asia/Kuwait': 'kuwait', 'Asia/Baghdad': 'iraq',
    'Asia/Damascus': 'syria', 'Asia/Beirut': 'lebanon',
    'Asia/Jerusalem': 'palestine', 'Asia/Hebron': 'palestine',
    'Asia/Amman': 'jordan', 'Asia/Aden': 'yemen',
    'Africa/Khartoum': 'sudan', 'Africa/Tripoli': 'libya',
    'Africa/Casablanca': 'morocco', 'Africa/Algiers': 'algeria',
    'Africa/Tunis': 'tunisia', 'Europe/Istanbul': 'turkey',
    'Asia/Jakarta': 'indonesia', 'Asia/Makassar': 'indonesia',
    'Asia/Jayapura': 'indonesia', 'Asia/Kuala_Lumpur': 'malaysia',
    'Asia/Singapore': 'singapore', 'Asia/Karachi': 'pakistan',
    'Asia/Dhaka': 'bangladesh', 'Asia/Kolkata': 'india',
    'Asia/Kabul': 'afghanistan', 'Asia/Tehran': 'iran',
    'Europe/Paris': 'france', 'Europe/Lisbon': 'portugal',
    'Europe/Moscow': 'russia'
  };

  function normalizeCountry(c) {
    return typeof c === 'string' ? c.trim().toLowerCase().replace(/\s+/g, ' ') : '';
  }
  // Auto method for a country name; North-American timezones -> ISNA.
  function methodForCountry(country) {
    var key = normalizeCountry(country);
    return Object.prototype.hasOwnProperty.call(COUNTRY_METHOD, key)
      ? COUNTRY_METHOD[key] : 3;
  }
  function methodForTimezone(tz) {
    if (!tz) return null;
    if (TZ_COUNTRY[tz]) return methodForCountry(TZ_COUNTRY[tz]);
    if (/^(America|Canada|US|Mexico)\//.test(tz)) return 2;
    return 3;
  }
  function countryForTimezone(tz) { return TZ_COUNTRY[tz] || null; }

  // Muezzin catalogue. `regular`/`fajr` are bundled files under
  // src/audio/. Licences documented in assets/adhan-LICENSE.md.
  var MUEZZINS = [
    { id: 'default', ar: 'المؤذن الافتراضي', en: 'Default muezzin', ur: 'طے شدہ مؤذن', tr: 'Varsayılan müezzin', fr: 'Muezzin par défaut',
      labels: { ar: 'المؤذن الافتراضي', en: 'Default muezzin', ur: 'طے شدہ مؤذن', id: 'Muazin bawaan', tr: 'Varsayılan müezzin', fr: 'Muezzin par défaut' },
      regular: 'audio/adhan-regular.mp3', fajr: 'audio/adhan-fajr.mp3' },
    // Additional regular voices; no licensed Fajr alternative exists,
    // so Fajr keeps the Malmö recording for every choice (honest UI:
    // selector changes the regular adhan only).
    { id: 'makkah', ar: 'الحرم المكي', en: 'Great Mosque of Makkah', ur: 'مسجد الحرام، مکہ', tr: 'Mescid-i Harâm, Mekke', fr: 'Grande Mosquée de La Mecque',
      labels: { ar: 'الحرم المكي', en: 'Great Mosque of Makkah', ur: 'مسجد الحرام، مکہ', id: 'Masjidil Haram, Makkah', tr: 'Mescid-i Harâm, Mekke', fr: 'Grande Mosquée de La Mecque' },
      regular: 'audio/adhan-makkah.mp3', fajr: 'audio/adhan-fajr.mp3' },
    { id: 'klcc', ar: 'مسجد KLCC، كوالالمبور', en: 'KLCC Mosque, Kuala Lumpur', ur: 'مسجد KLCC، کوالالمپور', tr: 'KLCC Camii, Kuala Lumpur', fr: 'Mosquée KLCC, Kuala Lumpur',
      labels: { ar: 'مسجد KLCC، كوالالمبور', en: 'KLCC Mosque, Kuala Lumpur', ur: 'مسجد KLCC، کوالالمپور', id: 'Masjid KLCC, Kuala Lumpur', tr: 'KLCC Camii, Kuala Lumpur', fr: 'Mosquée KLCC, Kuala Lumpur' },
      regular: 'audio/adhan-klcc.mp3', fajr: 'audio/adhan-fajr.mp3' },
    { id: 'asim-javed', ar: 'عاصم جاويد', en: 'Asim Javed', ur: 'عاصم جاوید', tr: 'Asim Javed', fr: 'Asim Javed',
      labels: { ar: 'عاصم جاويد', en: 'Asim Javed', ur: 'عاصم جاوید', id: 'Asim Javed', tr: 'Asim Javed', fr: 'Asim Javed' },
      regular: 'audio/adhan-asim-javed.mp3', fajr: 'audio/adhan-fajr.mp3' }
  ];

  var STRINGS = {
    ar: {
      settings: 'الإعدادات', secLocation: 'الموقع والمواقيت', secAdhan: 'الأذان والإشعارات', secAppearance: 'المظهر واللغة', secRamadan: 'رمضان والتتبع', secShortcuts: 'الاختصارات والنسخ الاحتياطي', secAbout: 'حول والتحديث', currentLocationLabel: 'الموقع الحالي', windowSettings: 'النافذة والنظام',
      untilAdhan: 'تبقى على الأذان', location: 'الموقع', close: 'إغلاق',
      currentLocation: '◎ موقعي الحالي', city: 'المدينة', country: 'الدولة',
      search: 'بحث', resize: 'تغيير الحجم', prayerTimes: 'مواقيت الصلاة',
      chooseLocation: 'اختيار الموقع', menuLabel: 'قائمة ميقات',
      adhanAtTime: 'الأذان عند دخول الوقت', adhanEachPrayer: 'أذان كل صلاة',
      fajrAdhan: 'الفجر (أذان الفجر)', adhanVolume: 'مستوى صوت الأذان',
      stopAdhan: 'إيقاف الأذان', prayerNotification: 'إشعار عند دخول وقت الصلاة',
      reminder: 'تنبيه قبل الصلاة بربع ساعة', dst: 'التوقيت الصيفي',
      dstAuto: 'تلقائي', dstOn: 'مفعّل', dstOff: 'معطّل',
      asrCalc: 'حساب العصر', asrStandard: 'القياسي (مصر)', asrHanafi: 'الحنفي',
      language: 'لغة الواجهة', calcMethod: 'طريقة الحساب',
      methodAuto: 'تلقائي حسب البلد', muezzin: 'المؤذن', theme: 'المظهر',
      themeDark: 'داكن', themeLight: 'فاتح', fontSize: 'حجم الخط',
      hijriAdjust: 'تعديل التاريخ الهجري', hijriMinus: 'يوم أقل',
      hijriZero: 'بدون تعديل', hijriPlus: 'يوم أكثر',
      offsets: 'تعديل يدوي بالدقائق', resetOffsets: 'تصفير التعديلات',
      minutes: 'دقيقة',
      toggleWidget: 'إظهار/إخفاء الويدجيت', locationSettings: 'الموقع والإعدادات',
      autostart: 'التشغيل مع بدء النظام', trayIcon: 'إظهار أيقونة الشريط',
      quit: 'إغلاق', problem: 'حصلت مشكلة: ',
      autostartOn: 'مفعّل', autostartOff: 'غير مفعّل',
      trayShown: 'ظاهرة', trayHidden: 'مخفية',
      shellLine: 'التشغيل مع بدء النظام: {a} · أيقونة الشريط: {t}',
      needNetFirst: 'محتاج نت أول مرة للموقع ده',
      notFound: 'مش لاقي الموقع ده، اتأكد من الاسم',
      tempProblem: 'حصلت مشكلة مؤقتة، جرّب تاني',
      enterCityCountry: 'اكتب المدينة والدولة',
      geoUnavailable: 'الموقع الحالي مش متاح هنا، جرّب البحث',
      geoFailed: 'مش قادر أوصل لموقعك، جرّب البحث',
      saveFailed: 'مش قادر أحفظ الإعدادات، اتأكد من إعدادات إشعارات النظام',
      reminderFailed: 'مش قادر أفعّل التنبيه، اتأكد من إعدادات إشعارات النظام',
      needNetSchool: 'محتاج نت عشان أغيّر حساب العصر',
      needNetMethod: 'محتاج نت عشان أغيّر طريقة الحساب',
      currentPlace: 'موقعي الحالي', benhaEgypt: 'بنها، مصر',
      about: 'حول ميقات', autoUpdateCheck: 'التحقق التلقائي من التحديثات', backup: 'النسخ الاحتياطي للإعدادات', backupDone: 'تم', backupFailed: 'ملف النسخة الاحتياطية غير صالح',
      tracking: 'متابعة الصلاة', trackingEnable: 'تفعيل متابعة الصلاة', prayedOnTime: 'صليت في وقتها؟', todayCount: 'صلوات اليوم', streak: 'أيام متتالية', last7: 'آخر 7 أيام', last30: 'آخر 30 يوم', resetTracking: 'تصفير المتابعة', monitor: 'الشاشة', monitorAuto: 'تلقائي (الحالية)', checkUpdates: 'التحقق من التحديثات', exportSettings: 'تصدير الإعدادات', highLat: 'قاعدة خطوط العرض العالية', highLatAngle: 'حسب الزاوية', highLatMiddle: 'منتصف الليل', highLatSeventh: 'سبع الليل', iftar: 'تبقى على الإفطار', importSettings: 'استيراد الإعدادات', installUpdate: 'تثبيت التحديث', license: 'الترخيص: MIT', ramadanAuto: 'تلقائي', ramadanMode: 'وضع رمضان', ramadanOff: 'معطّل', ramadanOn: 'مفعّل', ramadanReminder: 'تنبيه قبل الإفطار بربع ساعة', redistribute: 'ميقات برنامج حر ومفتوح المصدر. لو حابب تاخده وتنشره عندك على أي متجر أو منصة (زي Microsoft Store أو غيره) فده مرحب بيه جدًا، بس حافظ على اسم المؤلف Ahmed Elassal ونص الترخيص. صاحب البرنامج معندوش حسابات على المتاجر دي، فنشرك ليه بيساعد يوصل لناس أكتر.', releases: 'كل الإصدارات', repo: 'المشروع على GitHub', shortcutStop: 'إيقاف الأذان', shortcutToggle: 'إظهار/إخفاء الويدجيت', shortcuts: 'اختصارات لوحة المفاتيح', suhoor: 'تبقى على نهاية السحور', support: 'ادعم المشروع', upToDate: 'أنت على أحدث إصدار', updateAvailable: 'يوجد تحديث جديد', updateFailed: 'مش قادر أتحقق من التحديثات', version: 'الإصدار'
    },
    en: {
      settings: 'Settings', secLocation: 'Location & times', secAdhan: 'Adhan & notifications', secAppearance: 'Appearance & language', secRamadan: 'Ramadan & tracking', secShortcuts: 'Shortcuts & backup', secAbout: 'About & updates', currentLocationLabel: 'Current location', windowSettings: 'Window & system',
      untilAdhan: 'until the adhan', location: 'Location', close: 'Close',
      currentLocation: '◎ My current location', city: 'City', country: 'Country',
      search: 'Search', resize: 'Resize', prayerTimes: 'Prayer times',
      chooseLocation: 'Choose location', menuLabel: 'Meeqat menu',
      adhanAtTime: 'Adhan at prayer time', adhanEachPrayer: 'Adhan per prayer',
      fajrAdhan: 'Fajr (Fajr adhan)', adhanVolume: 'Adhan volume',
      stopAdhan: 'Stop adhan', prayerNotification: 'Notification at prayer time',
      reminder: 'Reminder 15 minutes before', dst: 'Daylight saving time',
      dstAuto: 'Automatic', dstOn: 'On', dstOff: 'Off',
      asrCalc: 'Asr calculation', asrStandard: 'Standard (Egypt)', asrHanafi: 'Hanafi',
      language: 'Interface language', calcMethod: 'Calculation method',
      methodAuto: 'Automatic by country', muezzin: 'Muezzin', theme: 'Theme',
      themeDark: 'Dark', themeLight: 'Light', fontSize: 'Font size',
      hijriAdjust: 'Hijri date adjustment', hijriMinus: 'One day less',
      hijriZero: 'No adjustment', hijriPlus: 'One day more',
      offsets: 'Manual minute offsets', resetOffsets: 'Reset offsets',
      minutes: 'min',
      toggleWidget: 'Show/hide widget', locationSettings: 'Location & settings',
      autostart: 'Start with system', trayIcon: 'Show tray icon',
      quit: 'Quit', problem: 'Something went wrong: ',
      autostartOn: 'on', autostartOff: 'off',
      trayShown: 'shown', trayHidden: 'hidden',
      shellLine: 'Start with system: {a} · Tray icon: {t}',
      needNetFirst: 'Internet is needed the first time for this location',
      notFound: 'Location not found — check the name',
      tempProblem: 'Temporary problem, try again',
      enterCityCountry: 'Enter city and country',
      geoUnavailable: 'Current location is unavailable here — try search',
      geoFailed: 'Could not get your location — try search',
      saveFailed: 'Could not save settings — check system notification settings',
      reminderFailed: 'Could not enable the reminder — check system notification settings',
      needNetSchool: 'Internet is needed to change the Asr calculation',
      needNetMethod: 'Internet is needed to change the calculation method',
      currentPlace: 'My current location', benhaEgypt: 'Benha, Egypt',
      about: 'About Meeqat', autoUpdateCheck: 'Automatically check for updates', backup: 'Settings backup', backupDone: 'Done', backupFailed: 'Invalid backup file',
      tracking: 'Prayer tracking', trackingEnable: 'Enable prayer tracking', prayedOnTime: 'Prayed on time?', todayCount: 'Today', streak: 'Day streak', last7: 'Last 7 days', last30: 'Last 30 days', resetTracking: 'Reset tracking', monitor: 'Monitor', monitorAuto: 'Automatic (current)', checkUpdates: 'Check for updates', exportSettings: 'Export settings', highLat: 'High-latitude rule', highLatAngle: 'Angle-based', highLatMiddle: 'Middle of night', highLatSeventh: 'One-seventh of night', iftar: 'until iftar', importSettings: 'Import settings', installUpdate: 'Install update', license: 'License: MIT', ramadanAuto: 'Automatic', ramadanMode: 'Ramadan mode', ramadanOff: 'Off', ramadanOn: 'On', ramadanReminder: 'Reminder 15 minutes before iftar', redistribute: 'Meeqat is free and open-source software. If you would like to take it and publish it on any store or platform (such as the Microsoft Store or others), you are very welcome to — just keep the author name (Ahmed Elassal) and the license text. The author has no accounts on those stores, so publishing it helps it reach more people.', releases: 'All releases', repo: 'Project on GitHub', shortcutStop: 'Stop adhan', shortcutToggle: 'Show/hide widget', shortcuts: 'Keyboard shortcuts', suhoor: 'until suhoor ends', support: 'Support the project', upToDate: 'You are on the latest version', updateAvailable: 'A new update is available', updateFailed: 'Could not check for updates', version: 'Version'
    },
    ur: {
      settings: 'ترتیبات', secLocation: 'مقام اور اوقات', secAdhan: 'اذان اور اطلاعات', secAppearance: 'ظاہری شکل اور زبان', secRamadan: 'رمضان اور نگرانی', secShortcuts: 'شارٹ کٹس اور بیک اپ', secAbout: 'بارے میں اور اپڈیٹس', currentLocationLabel: 'موجودہ مقام', windowSettings: 'ونڈو اور سسٹم',
      untilAdhan: 'اذان میں باقی وقت', location: 'مقام',
      close: 'بند کریں', currentLocation: '◎ میرا موجودہ مقام',
      city: 'شہر', country: 'ملک',
      search: 'تلاش', resize: 'سائز تبدیل کریں',
      prayerTimes: 'نماز کے اوقات', chooseLocation: 'مقام منتخب کریں',
      menuLabel: 'میقات مینو', adhanAtTime: 'وقت پر اذان',
      adhanEachPrayer: 'ہر نماز کی اذان', fajrAdhan: 'فجر (اذانِ فجر)',
      adhanVolume: 'اذان کی آواز', stopAdhan: 'اذان بند کریں',
      prayerNotification: 'نماز کے وقت اطلاع', reminder: 'پندرہ منٹ پہلے یاد دہانی',
      dst: 'ڈے لائٹ سیونگ ٹائم', dstAuto: 'خودکار',
      dstOn: 'فعال', dstOff: 'غیر فعال',
      asrCalc: 'عصر کا حساب', asrStandard: 'معیاری (مصر)',
      asrHanafi: 'حنفی', language: 'انٹرفیس کی زبان',
      calcMethod: 'حساب کا طریقہ', methodAuto: 'ملک کے مطابق خودکار',
      muezzin: 'مؤذن', theme: 'تھیم',
      themeDark: 'گہرا', themeLight: 'ہلکا',
      fontSize: 'فونٹ کا سائز', hijriAdjust: 'ہجری تاریخ کی درستگی',
      hijriMinus: 'ایک دن کم', hijriZero: 'کوئی تبدیلی نہیں',
      hijriPlus: 'ایک دن زیادہ', offsets: 'منٹوں میں دستی تبدیلی',
      resetOffsets: 'تبدیلیاں صفر کریں', minutes: 'منٹ',
      toggleWidget: 'ویجٹ دکھائیں/چھپائیں', locationSettings: 'مقام اور ترتیبات',
      autostart: 'سسٹم کے ساتھ شروع کریں', trayIcon: 'ٹرے آئیکن دکھائیں',
      quit: 'خروج', problem: 'کچھ مسئلہ ہوا: ',
      autostartOn: 'فعال', autostartOff: 'غیر فعال',
      trayShown: 'ظاہر', trayHidden: 'پوشیدہ',
      shellLine: 'سسٹم کے ساتھ آغاز: {a} · ٹرے آئیکن: {t}', needNetFirst: 'اس مقام کے لیے پہلی بار انٹرنیٹ درکار ہے',
      notFound: 'مقام نہیں ملا — نام چیک کریں', tempProblem: 'عارضی مسئلہ، دوبارہ کوشش کریں',
      enterCityCountry: 'شہر اور ملک لکھیں', geoUnavailable: 'موجودہ مقام یہاں دستیاب نہیں — تلاش آزمائیں',
      geoFailed: 'آپ کا مقام حاصل نہیں ہو سکا — تلاش آزمائیں', saveFailed: 'ترتیبات محفوظ نہیں ہو سکیں — سسٹم اطلاع کی ترتیبات چیک کریں',
      reminderFailed: 'یاد دہانی فعال نہیں ہو سکی — سسٹم اطلاع کی ترتیبات چیک کریں', needNetSchool: 'عصر کا حساب بدلنے کے لیے انٹرنیٹ درکار ہے',
      needNetMethod: 'حساب کا طریقہ بدلنے کے لیے انٹرنیٹ درکار ہے', currentPlace: 'میرا موجودہ مقام',
      benhaEgypt: 'بنہا، مصر',
      about: 'میقات کے بارے میں', autoUpdateCheck: 'خودکار اپڈیٹ چیک', backup: 'ترتیبات کا بیک اپ', backupDone: 'ہو گیا', backupFailed: 'غلط بیک اپ فائل',
      tracking: 'نماز کی نگرانی', trackingEnable: 'نماز کی نگرانی فعال کریں', prayedOnTime: 'وقت پر نماز پڑھی؟', todayCount: 'آج', streak: 'مسلسل دن', last7: 'پچھلے 7 دن', last30: 'پچھلے 30 دن', resetTracking: 'نگرانی ری سیٹ کریں', monitor: 'مانیٹر', monitorAuto: 'خودکار (موجودہ)', checkUpdates: 'اپڈیٹس چیک کریں', exportSettings: 'ترتیبات برآمد کریں', highLat: 'بلند عرض بلد کا اصول', highLatAngle: 'زاویے کی بنیاد پر', highLatMiddle: 'آدھی رات', highLatSeventh: 'رات کا ساتواں حصہ', iftar: 'افطار تک باقی', importSettings: 'ترتیبات درآمد کریں', installUpdate: 'اپڈیٹ انسٹال کریں', license: 'لائسنس: MIT', ramadanAuto: 'خودکار', ramadanMode: 'رمضان موڈ', ramadanOff: 'آف', ramadanOn: 'آن', ramadanReminder: 'افطار سے 15 منٹ پہلے یاد دہانی', redistribute: 'میقات آزاد اور اوپن سورس سافٹ ویئر ہے۔ اگر آپ اسے کسی اسٹور یا پلیٹ فارم پر شائع کرنا چاہیں تو خوش آمدید، بس مصنف کا نام (Ahmed Elassal) اور لائسنس برقرار رکھیں۔', releases: 'تمام ریلیزز', repo: 'GitHub پر منصوبہ', shortcutStop: 'اذان روکیں', shortcutToggle: 'ویجٹ دکھائیں/چھپائیں', shortcuts: 'کی بورڈ شارٹ کٹس', suhoor: 'سحری ختم ہونے تک باقی', support: 'منصوبے کی حمایت کریں', upToDate: 'آپ تازہ ترین ورژن پر ہیں', updateAvailable: 'نیا اپڈیٹ دستیاب ہے', updateFailed: 'اپڈیٹس چیک نہیں ہو سکیں', version: 'ورژن'
    },
    id: {
      settings: 'Pengaturan', secLocation: 'Lokasi & jadwal', secAdhan: 'Azan & notifikasi', secAppearance: 'Tampilan & bahasa', secRamadan: 'Ramadan & pelacakan', secShortcuts: 'Pintasan & cadangan', secAbout: 'Tentang & pembaruan', currentLocationLabel: 'Lokasi saat ini', windowSettings: 'Jendela & sistem',
      untilAdhan: 'menuju azan', location: 'Lokasi',
      close: 'Tutup', currentLocation: '◎ Lokasi saya saat ini',
      city: 'Kota', country: 'Negara',
      search: 'Cari', resize: 'Ubah ukuran',
      prayerTimes: 'Jadwal salat', chooseLocation: 'Pilih lokasi',
      menuLabel: 'Menu Meeqat', adhanAtTime: 'Azan saat waktu salat',
      adhanEachPrayer: 'Azan setiap salat', fajrAdhan: 'Subuh (azan Subuh)',
      adhanVolume: 'Volume azan', stopAdhan: 'Hentikan azan',
      prayerNotification: 'Notifikasi saat waktu salat', reminder: 'Pengingat 15 menit sebelum',
      dst: 'Waktu musim panas (DST)', dstAuto: 'Otomatis',
      dstOn: 'Aktif', dstOff: 'Nonaktif',
      asrCalc: 'Perhitungan Ashar', asrStandard: 'Standar (Mesir)',
      asrHanafi: 'Hanafi', language: 'Bahasa antarmuka',
      calcMethod: 'Metode perhitungan', methodAuto: 'Otomatis menurut negara',
      muezzin: 'Muazin', theme: 'Tema',
      themeDark: 'Gelap', themeLight: 'Terang',
      fontSize: 'Ukuran huruf', hijriAdjust: 'Penyesuaian tanggal Hijriah',
      hijriMinus: 'Kurangi satu hari', hijriZero: 'Tanpa penyesuaian',
      hijriPlus: 'Tambah satu hari', offsets: 'Penyesuaian menit manual',
      resetOffsets: 'Atur ulang penyesuaian', minutes: 'mnt',
      toggleWidget: 'Tampilkan/sembunyikan widget', locationSettings: 'Lokasi & pengaturan',
      autostart: 'Mulai bersama sistem', trayIcon: 'Tampilkan ikon baki',
      quit: 'Keluar', problem: 'Terjadi masalah: ',
      autostartOn: 'aktif', autostartOff: 'nonaktif',
      trayShown: 'ditampilkan', trayHidden: 'disembunyikan',
      shellLine: 'Mulai bersama sistem: {a} · Ikon baki: {t}', needNetFirst: 'Internet diperlukan pertama kali untuk lokasi ini',
      notFound: 'Lokasi tidak ditemukan — periksa namanya', tempProblem: 'Masalah sementara, coba lagi',
      enterCityCountry: 'Masukkan kota dan negara', geoUnavailable: 'Lokasi saat ini tidak tersedia di sini — coba pencarian',
      geoFailed: 'Tidak dapat memperoleh lokasi Anda — coba pencarian', saveFailed: 'Tidak dapat menyimpan pengaturan — periksa pengaturan notifikasi sistem',
      reminderFailed: 'Tidak dapat mengaktifkan pengingat — periksa pengaturan notifikasi sistem', needNetSchool: 'Internet diperlukan untuk mengubah perhitungan Ashar',
      needNetMethod: 'Internet diperlukan untuk mengubah metode perhitungan', currentPlace: 'Lokasi saya saat ini',
      benhaEgypt: 'Benha, Mesir',
      about: 'Tentang Meeqat', autoUpdateCheck: 'Periksa pembaruan otomatis', backup: 'Cadangan pengaturan', backupDone: 'Selesai', backupFailed: 'Berkas cadangan tidak valid',
      tracking: 'Pelacakan salat', trackingEnable: 'Aktifkan pelacakan salat', prayedOnTime: 'Salat tepat waktu?', todayCount: 'Hari ini', streak: 'Hari beruntun', last7: '7 hari terakhir', last30: '30 hari terakhir', resetTracking: 'Atur ulang pelacakan', monitor: 'Monitor', monitorAuto: 'Otomatis (saat ini)', checkUpdates: 'Periksa pembaruan', exportSettings: 'Ekspor pengaturan', highLat: 'Aturan lintang tinggi', highLatAngle: 'Berdasarkan sudut', highLatMiddle: 'Tengah malam', highLatSeventh: 'Sepertujuh malam', iftar: 'menuju berbuka', importSettings: 'Impor pengaturan', installUpdate: 'Pasang pembaruan', license: 'Lisensi: MIT', ramadanAuto: 'Otomatis', ramadanMode: 'Mode Ramadan', ramadanOff: 'Nonaktif', ramadanOn: 'Aktif', ramadanReminder: 'Pengingat 15 menit sebelum berbuka', redistribute: 'Meeqat adalah perangkat lunak bebas dan sumber terbuka. Jika Anda ingin menerbitkannya di toko atau platform mana pun, silakan — cukup pertahankan nama penulis (Ahmed Elassal) dan teks lisensi.', releases: 'Semua rilis', repo: 'Proyek di GitHub', shortcutStop: 'Hentikan adzan', shortcutToggle: 'Tampilkan/sembunyikan widget', shortcuts: 'Pintasan keyboard', suhoor: 'menuju akhir sahur', support: 'Dukung proyek', upToDate: 'Anda memakai versi terbaru', updateAvailable: 'Pembaruan baru tersedia', updateFailed: 'Tidak dapat memeriksa pembaruan', version: 'Versi'
    },
    tr: {
      settings: 'Ayarlar', secLocation: 'Konum ve vakitler', secAdhan: 'Ezan ve bildirimler', secAppearance: 'Görünüm ve dil', secRamadan: 'Ramazan ve takip', secShortcuts: 'Kısayollar ve yedek', secAbout: 'Hakkında ve güncellemeler', currentLocationLabel: 'Mevcut konum', windowSettings: 'Pencere ve sistem',
      untilAdhan: 'ezana kalan süre', location: 'Konum',
      close: 'Kapat', currentLocation: '◎ Mevcut konumum',
      city: 'Şehir', country: 'Ülke',
      search: 'Ara', resize: 'Boyutu değiştir',
      prayerTimes: 'Namaz vakitleri', chooseLocation: 'Konum seç',
      menuLabel: 'Meeqat menüsü', adhanAtTime: 'Vaktinde ezan',
      adhanEachPrayer: 'Her namaz için ezan', fajrAdhan: 'İmsak (sabah ezanı)',
      adhanVolume: 'Ezan sesi', stopAdhan: 'Ezanı durdur',
      prayerNotification: 'Namaz vaktinde bildirim', reminder: '15 dakika önce hatırlatma',
      dst: 'Yaz saati uygulaması', dstAuto: 'Otomatik',
      dstOn: 'Açık', dstOff: 'Kapalı',
      asrCalc: 'İkindi hesabı', asrStandard: 'Standart (Mısır)',
      asrHanafi: 'Hanefi', language: 'Arayüz dili',
      calcMethod: 'Hesaplama yöntemi', methodAuto: 'Ülkeye göre otomatik',
      muezzin: 'Müezzin', theme: 'Tema',
      themeDark: 'Koyu', themeLight: 'Açık',
      fontSize: 'Yazı boyutu', hijriAdjust: 'Hicri tarih düzeltmesi',
      hijriMinus: 'Bir gün eksik', hijriZero: 'Düzeltme yok',
      hijriPlus: 'Bir gün fazla', offsets: 'Dakika cinsinden el ile düzeltme',
      resetOffsets: 'Düzeltmeleri sıfırla', minutes: 'dk',
      toggleWidget: 'Widget\'ı göster/gizle', locationSettings: 'Konum ve ayarlar',
      autostart: 'Sistemle başlat', trayIcon: 'Tepsi simgesini göster',
      quit: 'Çıkış', problem: 'Bir sorun oluştu: ',
      autostartOn: 'açık', autostartOff: 'kapalı',
      trayShown: 'gösteriliyor', trayHidden: 'gizli',
      shellLine: 'Sistemle başlat: {a} · Tepsi simgesi: {t}', needNetFirst: 'Bu konum için ilk seferde internet gerekli',
      notFound: 'Konum bulunamadı — adı kontrol edin', tempProblem: 'Geçici bir sorun, tekrar deneyin',
      enterCityCountry: 'Şehir ve ülke girin', geoUnavailable: 'Mevcut konum burada kullanılamıyor — aramayı deneyin',
      geoFailed: 'Konumunuz alınamadı — aramayı deneyin', saveFailed: 'Ayarlar kaydedilemedi — sistem bildirim ayarlarını kontrol edin',
      reminderFailed: 'Hatırlatma etkinleştirilemedi — sistem bildirim ayarlarını kontrol edin', needNetSchool: 'İkindi hesabını değiştirmek için internet gerekli',
      needNetMethod: 'Hesaplama yöntemini değiştirmek için internet gerekli', currentPlace: 'Mevcut konumum',
      benhaEgypt: 'Benha, Mısır',
      about: 'Meeqat hakkında', autoUpdateCheck: 'Güncellemeleri otomatik denetle', backup: 'Ayar yedeği', backupDone: 'Tamam', backupFailed: 'Geçersiz yedek dosyası',
      tracking: 'Namaz takibi', trackingEnable: 'Namaz takibini etkinleştir', prayedOnTime: 'Vaktinde kıldın mı?', todayCount: 'Bugün', streak: 'Gün serisi', last7: 'Son 7 gün', last30: 'Son 30 gün', resetTracking: 'Takibi sıfırla', monitor: 'Monitör', monitorAuto: 'Otomatik (geçerli)', checkUpdates: 'Güncellemeleri denetle', exportSettings: 'Ayarları dışa aktar', highLat: 'Yüksek enlem kuralı', highLatAngle: 'Açıya göre', highLatMiddle: 'Gece yarısı', highLatSeventh: 'Gecenin yedide biri', iftar: 'iftara kalan', importSettings: 'Ayarları içe aktar', installUpdate: 'Güncellemeyi kur', license: 'Lisans: MIT', ramadanAuto: 'Otomatik', ramadanMode: 'Ramazan modu', ramadanOff: 'Kapalı', ramadanOn: 'Açık', ramadanReminder: 'İftardan 15 dakika önce hatırlatma', redistribute: 'Meeqat özgür ve açık kaynaklı bir yazılımdır. Herhangi bir mağaza veya platformda yayımlamak isterseniz memnuniyetle — yazar adını (Ahmed Elassal) ve lisans metnini koruyun.', releases: 'Tüm sürümler', repo: 'GitHub projesi', shortcutStop: 'Ezanı durdur', shortcutToggle: 'Widgeti göster/gizle', shortcuts: 'Klavye kısayolları', suhoor: 'sahur bitimine kalan', support: 'Projeyi destekle', upToDate: 'En son sürümdesiniz', updateAvailable: 'Yeni güncelleme var', updateFailed: 'Güncellemeler denetlenemedi', version: 'Sürüm'
    },
    fr: {
      settings: 'Paramètres', secLocation: 'Lieu et horaires', secAdhan: 'Adhan et notifications', secAppearance: 'Apparence et langue', secRamadan: 'Ramadan et suivi', secShortcuts: 'Raccourcis et sauvegarde', secAbout: 'À propos et mises à jour', currentLocationLabel: 'Lieu actuel', windowSettings: 'Fenêtre et système',
      untilAdhan: 'avant l\'adhan', location: 'Lieu',
      close: 'Fermer', currentLocation: '◎ Ma position actuelle',
      city: 'Ville', country: 'Pays',
      search: 'Rechercher', resize: 'Redimensionner',
      prayerTimes: 'Horaires de prière', chooseLocation: 'Choisir le lieu',
      menuLabel: 'Menu Meeqat', adhanAtTime: 'Adhan à l\'heure de la prière',
      adhanEachPrayer: 'Adhan pour chaque prière', fajrAdhan: 'Fajr (adhan du Fajr)',
      adhanVolume: 'Volume de l\'adhan', stopAdhan: 'Arrêter l\'adhan',
      prayerNotification: 'Notification à l\'heure de la prière', reminder: 'Rappel 15 minutes avant',
      dst: 'Heure d\'été', dstAuto: 'Automatique',
      dstOn: 'Activée', dstOff: 'Désactivée',
      asrCalc: 'Calcul de l\'Asr', asrStandard: 'Standard (Égypte)',
      asrHanafi: 'Hanafite', language: 'Langue de l\'interface',
      calcMethod: 'Méthode de calcul', methodAuto: 'Automatique selon le pays',
      muezzin: 'Muezzin', theme: 'Thème',
      themeDark: 'Sombre', themeLight: 'Clair',
      fontSize: 'Taille de police', hijriAdjust: 'Ajustement de la date hégirienne',
      hijriMinus: 'Un jour de moins', hijriZero: 'Aucun ajustement',
      hijriPlus: 'Un jour de plus', offsets: 'Ajustements manuels en minutes',
      resetOffsets: 'Réinitialiser les ajustements', minutes: 'min',
      toggleWidget: 'Afficher/masquer le widget', locationSettings: 'Lieu et paramètres',
      autostart: 'Démarrer avec le système', trayIcon: 'Afficher l\'icône de la zone de notification',
      quit: 'Quitter', problem: 'Un problème est survenu : ',
      autostartOn: 'activé', autostartOff: 'désactivé',
      trayShown: 'affichée', trayHidden: 'masquée',
      shellLine: 'Démarrer avec le système : {a} · Icône de notification : {t}', needNetFirst: 'Internet est requis la première fois pour ce lieu',
      notFound: 'Lieu introuvable — vérifiez le nom', tempProblem: 'Problème temporaire, réessayez',
      enterCityCountry: 'Saisissez la ville et le pays', geoUnavailable: 'Position actuelle indisponible ici — essayez la recherche',
      geoFailed: 'Impossible d\'obtenir votre position — essayez la recherche', saveFailed: 'Impossible d\'enregistrer les paramètres — vérifiez les paramètres de notification du système',
      reminderFailed: 'Impossible d\'activer le rappel — vérifiez les paramètres de notification du système', needNetSchool: 'Internet est requis pour changer le calcul de l\'Asr',
      needNetMethod: 'Internet est requis pour changer la méthode de calcul', currentPlace: 'Ma position actuelle',
      benhaEgypt: 'Benha, Égypte',
      about: 'À propos de Meeqat', autoUpdateCheck: 'Vérifier automatiquement les mises à jour', backup: 'Sauvegarde des réglages', backupDone: 'Terminé', backupFailed: 'Fichier de sauvegarde invalide',
      tracking: 'Suivi des prières', trackingEnable: 'Activer le suivi des prières', prayedOnTime: 'Prié à l’heure ?', todayCount: 'Aujourd’hui', streak: 'Jours consécutifs', last7: '7 derniers jours', last30: '30 derniers jours', resetTracking: 'Réinitialiser le suivi', monitor: 'Écran', monitorAuto: 'Automatique (actuel)', checkUpdates: 'Rechercher des mises à jour', exportSettings: 'Exporter les réglages', highLat: 'Règle des hautes latitudes', highLatAngle: 'Selon l’angle', highLatMiddle: 'Milieu de la nuit', highLatSeventh: 'Un septième de la nuit', iftar: 'avant l’iftar', importSettings: 'Importer les réglages', installUpdate: 'Installer la mise à jour', license: 'Licence : MIT', ramadanAuto: 'Automatique', ramadanMode: 'Mode Ramadan', ramadanOff: 'Désactivé', ramadanOn: 'Activé', ramadanReminder: 'Rappel 15 minutes avant l’iftar', redistribute: 'Meeqat est un logiciel libre et open source. Si vous souhaitez le publier sur une boutique ou une plateforme, vous êtes le bienvenu — conservez simplement le nom de l’auteur (Ahmed Elassal) et le texte de la licence.', releases: 'Toutes les versions', repo: 'Projet sur GitHub', shortcutStop: 'Arrêter l’adhan', shortcutToggle: 'Afficher/masquer le widget', shortcuts: 'Raccourcis clavier', suhoor: 'avant la fin du suhoor', support: 'Soutenir le projet', upToDate: 'Vous avez la dernière version', updateAvailable: 'Une mise à jour est disponible', updateFailed: 'Impossible de vérifier les mises à jour', version: 'Version'
    }
  };

  function t(lang, key) {
    var table = STRINGS[lang] || STRINGS.ar;
    return table[key] || STRINGS.ar[key] || key;
  }

  // Hijri date via Intl islamic calendar, ±adjust days. `date` is a
  // location-local wall-clock Date. Returns e.g. "٣ رجب ١٤٤٨ هـ" /
  // "3 Rajab 1448 AH", or '' if Intl lacks the calendar.
  function hijriDate(date, lang, adjust) {
    try {
      var d = new Date(date.getFullYear(), date.getMonth(),
        date.getDate() + (adjust || 0), 12);
      var locales = { ar: 'ar-u-ca-islamic', en: 'en-u-ca-islamic',
        ur: 'ur-u-ca-islamic', id: 'id-u-ca-islamic',
        tr: 'tr-u-ca-islamic', fr: 'fr-u-ca-islamic' };
      var locale = locales[lang] || locales.ar;
      return new Intl.DateTimeFormat(locale, {
        day: 'numeric', month: 'long', year: 'numeric'
      }).format(d);
    } catch (e) { return ''; }
  }

  var api = {
    NAMES: NAMES, LANGS: LANGS, METHODS: METHODS, METHOD_IDS: METHOD_IDS,
    COUNTRY_METHOD: COUNTRY_METHOD, TZ_COUNTRY: TZ_COUNTRY,
    MUEZZINS: MUEZZINS, STRINGS: STRINGS, t: t,
    methodForCountry: methodForCountry, methodForTimezone: methodForTimezone,
    countryForTimezone: countryForTimezone, hijriDate: hijriDate
  };
  global.MeeqatI18n = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
