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
    // US territories (round 7): city search «Guam, United States»
    // already resolves ISNA via the country; the territory name
    // itself and its timezone (below) must agree, not MWL.
    'guam': 2, 'northern mariana islands': 2, 'american samoa': 2,
    'puerto rico': 2, 'us virgin islands': 2,
    'أمريكا': 2, 'الولايات المتحدة': 2, 'كندا': 2, 'mexico': 2,
    'turkey': 13, 'türkiye': 13, 'turkiye': 13, 'تركيا': 13,
    'indonesia': 20, 'إندونيسيا': 20, 'اندونيسيا': 20,
    'pakistan': 1, 'bangladesh': 1, 'india': 1, 'afghanistan': 1,
    'باكستان': 1, 'الهند': 1, 'بنغلاديش': 1, 'أفغانستان': 1,
    'malaysia': 17, 'ماليزيا': 17,
    'federation of malaysia': 17, 'اتحاد ماليزيا': 17,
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
    'iran': 7, 'إيران': 7, 'ايران': 7,
    // Official long-form names (Arabic + English) — geocoders and
    // backups carry these; they must not fall through to MWL
    // (round-4 #14). Hamza-folded duplicates match
    // normalizeCountry's إ/أ/آ -> ا folding.
    'جمهورية مصر العربية': 5, 'arab republic of egypt': 5,
    'الجمهورية العربية السورية': 5, 'syrian arab republic': 5,
    'الجمهورية اللبنانية': 5, 'lebanese republic': 5,
    'جمهورية العراق': 5, 'republic of iraq': 5,
    'دولة فلسطين': 5, 'state of palestine': 5,
    'جمهورية السودان': 5, 'republic of the sudan': 5,
    'دولة ليبيا': 5, 'state of libya': 5,
    'الجمهورية اليمنية': 5, 'republic of yemen': 5,
    'kingdom of saudi arabia': 4,
    'سلطنة عمان': 8, 'sultanate of oman': 8,
    'الإمارات العربية المتحدة': 8, 'الامارات العربية المتحدة': 8,
    'الامارات': 8,
    'مملكة البحرين': 8, 'kingdom of bahrain': 8,
    'دولة الكويت': 9, 'state of kuwait': 9,
    'دولة قطر': 10, 'state of qatar': 10,
    'المملكة الأردنية الهاشمية': 23, 'المملكة الاردنية الهاشمية': 23,
    'hashemite kingdom of jordan': 23,
    'المملكة المغربية': 21, 'kingdom of morocco': 21,
    'الجمهورية الجزائرية الديمقراطية الشعبية': 19,
    "people's democratic republic of algeria": 19,
    'الجمهورية التونسية': 18, 'republic of tunisia': 18,
    'جمهورية تركيا': 13, 'republic of türkiye': 13,
    'republic of turkey': 13,
    'جمهورية إندونيسيا': 20, 'جمهورية اندونيسيا': 20,
    'republic of indonesia': 20,
    'جمهورية سنغافورة': 11, 'republic of singapore': 11,
    'جمهورية باكستان الإسلامية': 1, 'جمهورية باكستان الاسلامية': 1,
    'islamic republic of pakistan': 1,
    'جمهورية بنغلاديش الشعبية': 1,
    "people's republic of bangladesh": 1,
    'جمهورية الهند': 1, 'republic of india': 1,
    'islamic emirate of afghanistan': 1, 'افغانستان': 1,
    'الجمهورية الفرنسية': 12, 'french republic': 12,
    'الاتحاد الروسي': 14, 'russian federation': 14,
    'الجمهورية البرتغالية': 22, 'portuguese republic': 22,
    'الجمهورية الإسلامية الإيرانية': 7,
    'الجمهورية الاسلامية الايرانية': 7,
    'islamic republic of iran': 7,
    'الولايات المتحدة الأمريكية': 2, 'الولايات المتحدة الامريكية': 2,
    'امريكا': 2,
    'المكسيك': 2, 'الولايات المتحدة المكسيكية': 2,
    'united mexican states': 2
  };
  // IANA timezone -> country key above (for geolocation syncs, where
  // no country name is known until the API answers with a timezone).
  var TZ_COUNTRY = {
    'Africa/Cairo': 'egypt', 'Asia/Riyadh': 'saudi arabia',
    'Asia/Dubai': 'united arab emirates', 'Asia/Qatar': 'qatar',
    'Asia/Kuwait': 'kuwait', 'Asia/Muscat': 'oman',
    'Asia/Bahrain': 'bahrain', 'Asia/Baghdad': 'iraq',
    'Asia/Damascus': 'syria', 'Asia/Beirut': 'lebanon',
    'Asia/Jerusalem': 'palestine', 'Asia/Hebron': 'palestine',
    'Asia/Gaza': 'palestine',
    'Asia/Amman': 'jordan', 'Asia/Aden': 'yemen',
    'Africa/Khartoum': 'sudan', 'Africa/Tripoli': 'libya', 'Libya': 'libya',
    'Africa/Casablanca': 'morocco', 'Africa/Algiers': 'algeria',
    'Africa/Tunis': 'tunisia', 'Europe/Istanbul': 'turkey',
    'Asia/Jakarta': 'indonesia', 'Asia/Makassar': 'indonesia',
    'Asia/Jayapura': 'indonesia', 'Asia/Pontianak': 'indonesia',
    'Asia/Kuala_Lumpur': 'malaysia', 'Asia/Kuching': 'malaysia',
    'Asia/Singapore': 'singapore', 'Asia/Karachi': 'pakistan',
    'Asia/Dhaka': 'bangladesh', 'Asia/Kolkata': 'india',
    'Asia/Kabul': 'afghanistan', 'Asia/Tehran': 'iran',
    'Europe/Paris': 'france', 'Europe/Lisbon': 'portugal',
    'Atlantic/Madeira': 'portugal', 'Atlantic/Azores': 'portugal',
    // Russia: every IANA zone in the Russian Federation, not
    // only Moscow (round-4 #14).
    'Europe/Kaliningrad': 'russia', 'Europe/Moscow': 'russia',
    'Europe/Kirov': 'russia', 'Europe/Samara': 'russia',
    'Europe/Volgograd': 'russia', 'Europe/Saratov': 'russia',
    'Europe/Astrakhan': 'russia', 'Europe/Ulyanovsk': 'russia',
    'Asia/Yekaterinburg': 'russia', 'Asia/Omsk': 'russia',
    'Asia/Novosibirsk': 'russia', 'Asia/Barnaul': 'russia',
    'Asia/Tomsk': 'russia', 'Asia/Novokuznetsk': 'russia',
    'Asia/Krasnoyarsk': 'russia', 'Asia/Irkutsk': 'russia',
    'Asia/Chita': 'russia', 'Asia/Yakutsk': 'russia',
    'Asia/Khandyga': 'russia', 'Asia/Vladivostok': 'russia',
    'Asia/Ust-Nera': 'russia', 'Asia/Magadan': 'russia',
    'Asia/Sakhalin': 'russia', 'Asia/Srednekolymsk': 'russia',
    'Asia/Kamchatka': 'russia', 'Asia/Anadyr': 'russia',
    // Legacy IANA aliases (mirror of Rust country_for_timezone).
    'Asia/Istanbul': 'turkey', 'Turkey': 'turkey',
    'Asia/Ujung_Pandang': 'indonesia', 'Asia/Dacca': 'bangladesh',
    'Asia/Calcutta': 'india', 'Singapore': 'singapore',
    'Iran': 'iran', 'Portugal': 'portugal', 'W-SU': 'russia',
    'Egypt': 'egypt',
    // North-American country mirror (round 6): country lookup
    // must match Rust country_for_timezone, not only the ISNA
    // method list below. Honolulu is a US state (ISNA).
    'America/Yellowknife': 'canada',
    'America/Atka': 'united states',
    'America/Fort_Wayne': 'united states',
    'America/Knox_IN': 'united states',
    'America/Shiprock': 'united states',
    'America/Virgin': 'united states',
    'America/Ensenada': 'mexico',
    'America/Santa_Isabel': 'mexico',
    'Pacific/Honolulu': 'united states',
    // US Pacific territories (round 7): coordinates in Guam /
    // Saipan / Pago Pago carry these zones, so the auto method
    // by timezone is ISNA (2), matching city search.
    'Pacific/Guam': 'united states',
    'Pacific/Saipan': 'united states',
    'Pacific/Pago_Pago': 'united states',
    // US Caribbean territories (round 8): same ISNA identity.
    'America/Puerto_Rico': 'united states',
    'America/St_Thomas': 'united states'
  };
  // America/* zones that are actually North America (USA,
  // Canada, Mexico) -> ISNA. Every other America/* zone
  // (South/Central America, Caribbean) falls through to MWL:
  // Sao_Paulo is not ISNA territory (round-4 #14). Legacy
  // Canada/*, US/*, Mexico/* prefixes stay ISNA below.
  var NORTH_AMERICA_TIMEZONES = [
    // USA
    'America/Adak', 'America/Anchorage', 'America/Boise',
    'America/Chicago', 'America/Denver', 'America/Detroit',
    'America/Indiana/Indianapolis', 'America/Indiana/Knox',
    'America/Indiana/Marengo', 'America/Indiana/Petersburg',
    'America/Indiana/Tell_City', 'America/Indiana/Vevay',
    'America/Indiana/Vincennes', 'America/Indiana/Winamac',
    'America/Indianapolis', 'America/Juneau',
    'America/Kentucky/Louisville', 'America/Kentucky/Monticello',
    'America/Los_Angeles', 'America/Louisville',
    'America/Menominee', 'America/Metlakatla',
    'America/New_York', 'America/Nome',
    'America/North_Dakota/Beulah', 'America/North_Dakota/Center',
    'America/North_Dakota/New_Salem', 'America/Phoenix',
    'America/Puerto_Rico', 'America/Sitka', 'America/St_Thomas',
    'America/Yakutat',
    // Legacy US/Mexico aliases (round-5 #7).
    'America/Atka', 'America/Fort_Wayne', 'America/Knox_IN',
    'America/Shiprock', 'America/Virgin', 'America/Ensenada',
    'America/Santa_Isabel',
    // Canada
    'America/Atikokan', 'America/Blanc-Sablon',
    'America/Cambridge_Bay', 'America/Coral_Harbour',
    'America/Creston', 'America/Dawson', 'America/Dawson_Creek',
    'America/Edmonton', 'America/Fort_Nelson',
    'America/Glace_Bay', 'America/Goose_Bay', 'America/Halifax',
    'America/Inuvik', 'America/Iqaluit', 'America/Moncton',
    'America/Montreal', 'America/Nipigon',
    'America/Pangnirtung', 'America/Rainy_River',
    'America/Rankin_Inlet', 'America/Regina',
    'America/Resolute', 'America/St_Johns',
    'America/Swift_Current', 'America/Thunder_Bay',
    'America/Toronto', 'America/Vancouver',
    'America/Whitehorse', 'America/Winnipeg', 'America/Yellowknife',
    // Mexico
    'America/Bahia_Banderas', 'America/Cancun',
    'America/Chihuahua', 'America/Ciudad_Juarez',
    'America/Hermosillo', 'America/Matamoros',
    'America/Mazatlan', 'America/Merida', 'America/Mexico_City',
    'America/Monterrey', 'America/Ojinaga', 'America/Tijuana'
  ];

  function normalizeCountry(c) {
    if (typeof c !== 'string') return '';
    // Trim/collapse whitespace, lowercase, strip Arabic
    // diacritics/tatweel, fold إ/أ/آ to ا — «سلطنة عُمان» and
    // «الامارات العربية المتحدة» must match their table keys.
    return c.trim().toLowerCase().replace(/\s+/g, ' ')
      .replace(/[\u0640\u064B-\u065F\u0670]/g, '')
      .replace(/[إأآ]/g, 'ا');
  }
  // Auto method for a country name; North-American timezones -> ISNA.
  function methodForCountry(country) {
    var key = normalizeCountry(country);
    return Object.prototype.hasOwnProperty.call(COUNTRY_METHOD, key)
      ? COUNTRY_METHOD[key] : 3;
  }
  function methodForTimezone(tz) {
    if (!tz) return null;
    if (Object.prototype.hasOwnProperty.call(TZ_COUNTRY, tz)) {
      return methodForCountry(TZ_COUNTRY[tz]);
    }
    if (NORTH_AMERICA_TIMEZONES.indexOf(tz) !== -1) return 2;
    // POSIX/legacy North-American zone names (round-5 mirror).
    if (['Navajo', 'EST', 'EST5EDT', 'CST6CDT', 'MST', 'MST7MDT',
      'PST8PDT', 'HST'].indexOf(tz) !== -1) return 2;
    if (/^(Canada|US|Mexico)\//.test(tz)) return 2;
    return 3;
  }
  function countryForTimezone(tz) {
    // hasOwnProperty: 'constructor' must be null, not the
    // inherited Object constructor (round 6, simple item).
    return Object.prototype.hasOwnProperty.call(TZ_COUNTRY, tz)
      ? TZ_COUNTRY[tz] : null;
  }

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
      settings: 'الإعدادات', brandName: 'ميقات', hijriDate: 'التاريخ الهجري', settingsError: 'حدث خطأ في نافذة الإعدادات', widgetError: 'حدث خطأ في الويدجيت', trackingDisabled: 'متابعة الصلاة معطّلة حاليًا، فما اتسجلش التعليم', widgetChangeSuperseded: 'تغيّر أحدث حلّ محل تغييرك أثناء الاستيراد، فما اتطبّقش التغيير الأول', geoCancelledByBackup: 'اتلغى طلب موقعك الحالي لأن نسخًا احتياطيًا أو استيرادًا بدأ، أو موقعًا أحدث حلّ محله. جرّب تاني لو لسه عايزه', scaleSaveFailed: 'مش قادر أحفظ حجم الويدجيت على القرص، فالحجم الحالي ممكن يضيع عند إعادة التشغيل. غيّر الحجم تاني بعد ما تصلّح المشكلة', trackingSaveFailed: 'مش قادر أحفظ تعليم الصلاة، جرّب تاني', trackingRecordFull: 'سجل التتبع ممتلئ بأيام مستقبلية مستوردة، فما اتسجلش التعليم. صدّر نسخة احتياطية وراجعها', settingsErrorUnknown: 'خطأ غير معروف', secLocation: 'الموقع والمواقيت', secAdhan: 'الأذان والإشعارات', secAppearance: 'المظهر واللغة', secRamadan: 'رمضان والتتبع', secShortcuts: 'الاختصارات والنسخ الاحتياطي', secAbout: 'حول والتحديث', currentLocationLabel: 'الموقع الحالي', windowSettings: 'النافذة والنظام',
      untilAdhan: 'تبقى على الأذان',       currentLocation: '◎ موقعي الحالي', city: 'المدينة', country: 'الدولة',
      search: 'بحث', resize: 'تغيير الحجم', prayerTimes: 'مواقيت الصلاة', menuLabel: 'قائمة ميقات',
      adhanAtTime: 'الأذان عند دخول الوقت', adhanEachPrayer: 'أذان كل صلاة',
      fajrAdhan: 'الفجر (أذان الفجر)', adhanVolume: 'مستوى صوت الأذان',
      stopAdhan: 'إيقاف الأذان', previewAdhan: 'استماع للأذان', stopPreviewAdhan: 'إيقاف الاستماع', adhanPreviewFailed: 'مش قادر أشغّل المعاينة، جرّب تاني', settingsOpenFailed: 'مش قادر أفتح نافذة الإعدادات، جرّب تاني', stopAdhanFailed: 'مش قادر أوقف الأذان، جرّب تاني', prayerNotification: 'إشعار عند دخول وقت الصلاة',
      reminder: 'تنبيه قبل الصلاة بربع ساعة', dst: 'التوقيت الصيفي',
      dstAuto: 'تلقائي', dstOn: 'مفعّل', dstOff: 'معطّل',
      asrCalc: 'حساب العصر', asrStandard: 'القياسي (مصر)', asrHanafi: 'الحنفي',
      language: 'لغة الواجهة', calcMethod: 'طريقة الحساب',
      methodAuto: 'تلقائي حسب البلد', muezzin: 'المؤذن', theme: 'المظهر',
      themeDark: 'داكن', themeLight: 'فاتح', themeAmoled: 'أسود AMOLED',
      themeWidget: 'مظهر الودجت', themeSettings: 'مظهر الإعدادات',
      fontSize: 'حجم الخط',
      hijriAdjust: 'تعديل التاريخ الهجري', hijriMinus: 'يوم أقل',
      hijriZero: 'بدون تعديل', hijriPlus: 'يوم أكثر',
      offsets: 'تعديل يدوي بالدقائق', resetOffsets: 'تصفير التعديلات',
      minutes: 'دقيقة',
      toggleWidget: 'إظهار/إخفاء الويدجيت',
      autostart: 'التشغيل مع بدء النظام', trayIcon: 'إظهار أيقونة الشريط',
      quit: 'إغلاق', problem: 'حصلت مشكلة: ',
      autostartOn: 'مفعّل', autostartOff: 'غير مفعّل',
      trayShown: 'ظاهرة', trayHidden: 'مخفية',
      shellLine: 'التشغيل مع بدء النظام: {a} · أيقونة الشريط: {t}',
      needNetFirst: 'محتاج نت أول مرة للموقع ده',
      notFound: 'مش لاقي الموقع ده، اتأكد من الاسم',
      tempProblem: 'حصلت مشكلة مؤقتة، جرّب تاني',
      syncRetryFailed: 'المزامنة ما كملتش بعد كذا محاولة، فالتغيير ما اتطبّقش. جرّب تاني',
      enterCityCountry: 'اكتب المدينة والدولة',
      geoUnavailable: 'الموقع الحالي مش متاح هنا، جرّب البحث',
      geoFailed: 'مش قادر أوصل لموقعك، جرّب البحث',
      saveFailed: 'مش قادر أحفظ الإعدادات، اتأكد من إعدادات إشعارات النظام',
      reminderFailed: 'مش قادر أفعّل التنبيه، اتأكد من إعدادات إشعارات النظام',
      
      currentPlace: 'موقعي الحالي', benhaEgypt: 'بنها، مصر',
      about: 'حول ميقات', autoUpdateCheck: 'التحقق التلقائي من التحديثات', backup: 'النسخ الاحتياطي للإعدادات', backupDone: 'تم', backupFailed: 'ملف النسخة الاحتياطية غير صالح', exportFailed: 'مش قادر أصدّر الإعدادات، جرّب تاني', importFailed: 'مش قادر أستورد الإعدادات، جرّب تاني', shortcutRegisterFailed: 'مش قادر أسجّل اختصار لوحة المفاتيح، جرّب تركيبة تانية',
      trackingEnable: 'تفعيل متابعة الصلاة', prayedOnTime: 'صليت في وقتها؟', todayCount: 'صلوات اليوم', streak: 'أيام متتالية', last7: 'آخر 7 أيام', last30: 'آخر 30 يوم', resetTracking: 'تصفير المتابعة', monitor: 'الشاشة', monitorAuto: 'تلقائي (الحالية)', checkUpdates: 'التحقق من التحديثات', exportSettings: 'تصدير الإعدادات', highLat: 'قاعدة خطوط العرض العالية', highLatAngle: 'حسب الزاوية', highLatMiddle: 'منتصف الليل', highLatSeventh: 'سبع الليل', iftar: 'تبقى على الإفطار', importSettings: 'استيراد الإعدادات', installUpdate: 'تثبيت التحديث', license: 'الترخيص: MIT', ramadanAuto: 'تلقائي', ramadanMode: 'وضع رمضان', ramadanOff: 'معطّل', ramadanOn: 'مفعّل', ramadanReminder: 'تنبيه قبل الإفطار بربع ساعة', redistribute: 'ميقات برنامج حر ومفتوح المصدر. لو حابب تاخده وتنشره عندك على أي متجر أو منصة (زي Microsoft Store أو غيره) فده مرحب بيه جدًا، بس حافظ على اسم المؤلف Ahmed Elassal ونص الترخيص. صاحب البرنامج معندوش حسابات على المتاجر دي، فنشرك ليه بيساعد يوصل لناس أكتر.', releases: 'كل الإصدارات', repo: 'المشروع على GitHub', shortcutStop: 'إيقاف الأذان', shortcutToggle: 'إظهار/إخفاء الويدجيت', shortcuts: 'اختصارات لوحة المفاتيح', suhoor: 'تبقى على نهاية السحور', support: 'ادعم المشروع', upToDate: 'أنت على أحدث إصدار', updateAvailable: 'يوجد تحديث جديد', updateFailed: 'مش قادر أتحقق من التحديثات', version: 'الإصدار', fajrAdhanNote: 'ملحوظة: أذان الفجر تسجيل واحد ثابت لكل المؤذنين حاليًا، واختيار المؤذن يغيّر أذان باقي الصلوات.', updateInstalling: 'جارٍ تثبيت التحديث…', geoDenied: 'إذن الموقع مرفوض، فعّله من إعدادات النظام أو جرّب البحث بالاسم', geoTimeout: 'تحديد الموقع أخذ وقت طويل، جرّب تاني أو ابحث بالاسم', shortcutDuplicate: 'الاختصاران زي بعض، غيّر واحد منهم', shortcutDangerous: 'الاختصار ده خطر أو محجوز للنظام، اختار تركيبة تانية بمفتاح تعديل', shortcutInvalid: 'صيغة الاختصار مش صح، مثال: Ctrl+Alt+M', shortcutEmptyHint: 'سيب الحقل فاضي لو عايز تعطّل الاختصار خالص.', importConfirm: 'الاستيراد هيبدّل إعداداتك الحالية، وممكن يغيّر التشغيل مع النظام وأيقونة الشريط والاختصارات والموقع وحجم الويدجيت. دوس تاني للتأكيد.', importConfirmBtn: 'تأكيد الاستيراد', appliedOffline: 'اتحفظ واتطبّق محليًا بالحساب الداخلي، والمزامنة هتكمل لما النت يرجع', shortcutUnknownKey: 'اسم المفتاح ده مش معروف، استخدم حرف أو رقم أو مفتاح زي F5 أو Space، مثال: Ctrl+Alt+M', updateChecking: 'جارٍ التحقق من التحديثات… استنى لحظة', geoMacUnavailable: '«موقعي الحالي» مش متاح على macOS حاليًا، ابحث بالمدينة والدولة بدلًا منه', locationSaveFailed: 'مش قادر أحفظ الموقع، جرّب تاني', locationUnknown: 'الموقع غير معروف بعد', loadStateFailed: 'مش قادر أقرأ الموقع الحالي، جرّب تفتح الإعدادات تاني', monitorsFailed: 'مش قادر أقرأ قائمة الشاشات', linkOpenFailed: 'مش قادر أفتح الرابط في المتصفح', ramadanReminderFailed: 'مش قادر أفعّل تنبيه الإفطار: إذن الإشعارات مرفوض، فعّله من إعدادات النظام وجرّب تاني', prayerNotificationFailed: 'مش قادر أفعّل إشعار الصلاة: إذن الإشعارات مرفوض، فعّله من إعدادات النظام وجرّب تاني', importInProgress: 'فيه استيراد شغال دلوقتي، استنى لما يخلص وجرّب تاني', importSuperseded: 'الاستيراد اتلغى لأن الموقع أو الإعدادات اتغيّرت أثناءه، جرّب تاني', invalidBackupSavedLocation: 'الموقع المحفوظ في ملف النسخة الاحتياطية غير صالح، فما استوردتش حاجة', cacheSaveFailed: 'مش قادر أكتب بيانات المواقيت على القرص، جرّب تاني', savedLocationSaveFailed: 'مش قادر أحفظ الموقع المختار على القرص، جرّب تاني', invalidBackupShortcut: 'اختصار في ملف النسخة الاحتياطية غير صالح (طويل زيادة)، فما استوردتش حاجة', backupAbortedSaveFailed: 'ألغيت العملية: آخر تغييرات ما اتحفظتش، فمش هصدّر أو أستورد حالة قديمة. صلّح الحفظ وجرّب تاني', importSettingsChanged: 'الاستيراد اتلغى لأن إعداداتك اتغيّرت أثناءه، وما اتطبقش حاجة. جرّب تاني', importPartialApplied: 'الإعدادات اتطبقت لكن بيانات المواقيت ما اتحفظتش، والمزامنة هتصلّحها. جرّب تاني لو استمرت', importPartialRefreshFailed: 'الإعدادات المستوردة اتطبقت، لكن قراءة الحالة الحالية فشلت؛ الضوابط هتفضل مقفولة وهنعيد المحاولة تلقائيًا', importSettingsSaveFailed: 'مش قادر أحفظ الإعدادات المستوردة، فما اتطبقش حاجة. جرّب تاني', settingsFileCorrupt: 'ملف إعداداتك الحالي تالف، فرفضت التصدير بدل ما أصدّر افتراضيات. أعد تشغيل البرنامج وجرّب تاني', autostartFailed: 'حصلت مشكلة في التشغيل مع النظام', trayFailed: 'حصلت مشكلة في أيقونة الشريط', offsetLimit: 'التعديل وصل للحد الأقصى (±30 دقيقة)', changeSupersededByImport: 'فيه استيراد اتطبّق أثناء الحفظ، فما اتحفظش تغييرك القديم. راجع القيم الحالية وجرّب تاني', exportWaitingLocation: 'استنى لما تحديد الموقع أو مزامنته يخلص، وبعدين صدّر تاني عشان النسخة تلتقط المكان الجديد'
    },
    en: {
      settings: 'Settings', brandName: 'Meeqat', hijriDate: 'Hijri date', settingsError: 'An error occurred in the settings window', widgetError: 'An error occurred in the widget', trackingDisabled: 'Prayer tracking is currently disabled, so the mark was not saved', widgetChangeSuperseded: 'A newer change replaced yours during the import, so the earlier change was not applied', geoCancelledByBackup: 'Your current-location request was cancelled because a backup or import started, or a newer location replaced it — try again if you still want it', scaleSaveFailed: 'Could not save the widget size to disk, so the current size may be lost on restart — resize again after fixing the problem', trackingSaveFailed: 'Could not save the prayer mark — try again', trackingRecordFull: 'Tracking record is full of imported future days, so the mark was not saved — export a backup and review it', settingsErrorUnknown: 'Unknown error', secLocation: 'Location & times', secAdhan: 'Adhan & notifications', secAppearance: 'Appearance & language', secRamadan: 'Ramadan & tracking', secShortcuts: 'Shortcuts & backup', secAbout: 'About & updates', currentLocationLabel: 'Current location', windowSettings: 'Window & system',
      untilAdhan: 'until the adhan',       currentLocation: '◎ My current location', city: 'City', country: 'Country',
      search: 'Search', resize: 'Resize', prayerTimes: 'Prayer times', menuLabel: 'Meeqat menu',
      adhanAtTime: 'Adhan at prayer time', adhanEachPrayer: 'Adhan per prayer',
      fajrAdhan: 'Fajr (Fajr adhan)', adhanVolume: 'Adhan volume',
      stopAdhan: 'Stop adhan', previewAdhan: 'Preview adhan', stopPreviewAdhan: 'Stop preview', adhanPreviewFailed: 'Could not play the preview — try again', settingsOpenFailed: 'Could not open the settings window — try again', stopAdhanFailed: 'Could not stop the adhan — try again', prayerNotification: 'Notification at prayer time',
      reminder: 'Reminder 15 minutes before', dst: 'Daylight saving time',
      dstAuto: 'Automatic', dstOn: 'On', dstOff: 'Off',
      asrCalc: 'Asr calculation', asrStandard: 'Standard (Egypt)', asrHanafi: 'Hanafi',
      language: 'Interface language', calcMethod: 'Calculation method',
      methodAuto: 'Automatic by country', muezzin: 'Muezzin', theme: 'Theme',
      themeDark: 'Dark', themeLight: 'Light', themeAmoled: 'AMOLED black',
      themeWidget: 'Widget theme', themeSettings: 'Settings theme',
      fontSize: 'Font size',
      hijriAdjust: 'Hijri date adjustment', hijriMinus: 'One day less',
      hijriZero: 'No adjustment', hijriPlus: 'One day more',
      offsets: 'Manual minute offsets', resetOffsets: 'Reset offsets',
      minutes: 'min',
      toggleWidget: 'Show/hide widget',
      autostart: 'Start with system', trayIcon: 'Show tray icon',
      quit: 'Quit', problem: 'Something went wrong: ',
      autostartOn: 'on', autostartOff: 'off',
      trayShown: 'shown', trayHidden: 'hidden',
      shellLine: 'Start with system: {a} · Tray icon: {t}',
      needNetFirst: 'Internet is needed the first time for this location',
      notFound: 'Location not found — check the name',
      tempProblem: 'Temporary problem, try again',
      syncRetryFailed: 'Sync did not finish after several attempts, so the change was not applied. Try again',
      enterCityCountry: 'Enter city and country',
      geoUnavailable: 'Current location is unavailable here — try search',
      geoFailed: 'Could not get your location — try search',
      saveFailed: 'Could not save settings — check system notification settings',
      reminderFailed: 'Could not enable the reminder — check system notification settings',
      
      currentPlace: 'My current location', benhaEgypt: 'Benha, Egypt',
      about: 'About Meeqat', autoUpdateCheck: 'Automatically check for updates', backup: 'Settings backup', backupDone: 'Done', backupFailed: 'Invalid backup file', exportFailed: 'Could not export settings — try again', importFailed: 'Could not import settings — try again', shortcutRegisterFailed: 'Could not register the keyboard shortcut — try another combination',
      trackingEnable: 'Enable prayer tracking', prayedOnTime: 'Prayed on time?', todayCount: 'Today', streak: 'Day streak', last7: 'Last 7 days', last30: 'Last 30 days', resetTracking: 'Reset tracking', monitor: 'Monitor', monitorAuto: 'Automatic (current)', checkUpdates: 'Check for updates', exportSettings: 'Export settings', highLat: 'High-latitude rule', highLatAngle: 'Angle-based', highLatMiddle: 'Middle of night', highLatSeventh: 'One-seventh of night', iftar: 'until iftar', importSettings: 'Import settings', installUpdate: 'Install update', license: 'License: MIT', ramadanAuto: 'Automatic', ramadanMode: 'Ramadan mode', ramadanOff: 'Off', ramadanOn: 'On', ramadanReminder: 'Reminder 15 minutes before iftar', redistribute: 'Meeqat is free and open-source software. If you would like to take it and publish it on any store or platform (such as the Microsoft Store or others), you are very welcome to — just keep the author name (Ahmed Elassal) and the license text. The author has no accounts on those stores, so publishing it helps it reach more people.', releases: 'All releases', repo: 'Project on GitHub', shortcutStop: 'Stop adhan', shortcutToggle: 'Show/hide widget', shortcuts: 'Keyboard shortcuts', suhoor: 'until suhoor ends', support: 'Support the project', upToDate: 'You are on the latest version', updateAvailable: 'A new update is available', updateFailed: 'Could not check for updates', version: 'Version', fajrAdhanNote: 'Note: the Fajr adhan is currently one fixed recording for every muezzin; the muezzin choice changes the other prayers.', updateInstalling: 'Installing update…', geoDenied: 'Location permission denied — enable it in system settings or search by name', geoTimeout: 'Locating took too long — try again or search by name', shortcutDuplicate: 'Both shortcuts are the same — change one of them', shortcutDangerous: 'That shortcut is dangerous or reserved by the system — pick another combination with a modifier key', shortcutInvalid: 'Invalid shortcut format, example: Ctrl+Alt+M', shortcutEmptyHint: 'Leave the field empty to disable the shortcut entirely.', importConfirm: 'Importing replaces your current settings and may change start-with-system, the tray icon, shortcuts, location and widget size. Press again to confirm.', importConfirmBtn: 'Confirm import', appliedOffline: 'Saved and applied locally with the built-in calculation; sync will finish when you are back online', shortcutUnknownKey: 'That key name is not recognized — use a letter, a digit, or a key like F5 or Space, example: Ctrl+Alt+M', updateChecking: 'Checking for updates… please wait', geoMacUnavailable: '“My current location” is not available on macOS yet — search by city and country instead', locationSaveFailed: 'Could not save the location — try again', locationUnknown: 'Location not known yet', loadStateFailed: 'Could not read the current location — reopen Settings to retry', monitorsFailed: 'Could not read the monitor list', linkOpenFailed: 'Could not open the link in your browser', ramadanReminderFailed: 'Could not enable the iftar reminder: notification permission was denied — enable it in system settings and try again', prayerNotificationFailed: 'Could not enable the prayer notification: notification permission was denied — enable it in system settings and try again', importInProgress: 'An import is already in progress — wait for it to finish and try again', importSuperseded: 'Import was cancelled because the location or settings changed during it — try again', invalidBackupSavedLocation: 'The saved location in the backup file is invalid, so nothing was imported', cacheSaveFailed: 'Could not write the prayer-times data to disk — try again', savedLocationSaveFailed: 'Could not save the chosen location to disk — try again', invalidBackupShortcut: 'A shortcut in the backup file is invalid (too long), so nothing was imported', backupAbortedSaveFailed: 'Operation cancelled: your latest changes could not be saved, so no stale state was exported or imported. Fix saving and try again', importSettingsChanged: 'Import cancelled because your settings changed during it; nothing was applied. Try again', importPartialApplied: 'Settings were applied but the prayer-times data could not be saved; sync will repair it. Try again if it persists', importPartialRefreshFailed: 'Imported settings were applied, but reading the current state failed; controls stay locked while retrying automatically', importSettingsSaveFailed: 'Could not save the imported settings, so nothing was applied. Try again', settingsFileCorrupt: 'Your current settings file is corrupt, so export was refused instead of exporting defaults. Restart the app and try again', autostartFailed: 'There was a problem with start-with-system', trayFailed: 'There was a problem with the tray icon', offsetLimit: 'That adjustment is already at its limit (±30 minutes)', changeSupersededByImport: 'An import was applied while saving, so your older change was not saved. Check the current values and try again', exportWaitingLocation: 'Wait for the location fix or sync to finish, then export again so the backup captures the new place'
    },
    ur: {
      settings: 'ترتیبات', brandName: 'میقات', hijriDate: 'ہجری تاریخ', settingsError: 'ترتیبات کی ونڈو میں خرابی پیش آئی', widgetError: 'ویجٹ میں خرابی پیش آئی', trackingDisabled: 'نماز کی نگرانی اس وقت بند ہے، اس لیے نشان محفوظ نہیں ہوا', widgetChangeSuperseded: 'درآمد کے دوران ایک نئی تبدیلی نے آپ کی تبدیلی کی جگہ لے لی، اس لیے پہلی تبدیلی لاگو نہیں ہوئی', geoCancelledByBackup: 'آپ کے موجودہ مقام کی درخواست منسوخ ہو گئی کیونکہ بیک اپ یا درآمد شروع ہو گیا، یا نئے مقام نے اس کی جگہ لے لی — اگر اب بھی چاہتے ہیں تو دوبارہ کوشش کریں', scaleSaveFailed: 'ویجٹ کا سائز ڈسک پر محفوظ نہیں ہو سکا، اس لیے موجودہ سائز دوبارہ شروع کرنے پر ختم ہو سکتا ہے — مسئلہ حل کر کے دوبارہ سائز بدلیں', trackingSaveFailed: 'نماز کا نشان محفوظ نہیں ہو سکا — دوبارہ کوشش کریں', trackingRecordFull: 'ٹریکنگ ریکارڈ درآمد شدہ مستقبل کے دنوں سے بھرا ہے، اس لیے نشان محفوظ نہیں ہوا — بیک اپ برآمد کر کے جائزہ لیں', settingsErrorUnknown: 'نامعلوم خرابی', secLocation: 'مقام اور اوقات', secAdhan: 'اذان اور اطلاعات', secAppearance: 'ظاہری شکل اور زبان', secRamadan: 'رمضان اور نگرانی', secShortcuts: 'شارٹ کٹس اور بیک اپ', secAbout: 'بارے میں اور اپڈیٹس', currentLocationLabel: 'موجودہ مقام', windowSettings: 'ونڈو اور سسٹم',
      untilAdhan: 'اذان میں باقی وقت',       currentLocation: '◎ میرا موجودہ مقام',
      city: 'شہر', country: 'ملک',
      search: 'تلاش', resize: 'سائز تبدیل کریں',
      prayerTimes: 'نماز کے اوقات',
      menuLabel: 'میقات مینو', adhanAtTime: 'وقت پر اذان',
      adhanEachPrayer: 'ہر نماز کی اذان', fajrAdhan: 'فجر (اذانِ فجر)',
      adhanVolume: 'اذان کی آواز', stopAdhan: 'اذان بند کریں', previewAdhan: 'اذان سنیں', stopPreviewAdhan: 'سننا بند کریں', adhanPreviewFailed: 'پیش نظارہ نہیں چل سکا — دوبارہ کوشش کریں', settingsOpenFailed: 'ترتیبات کی ونڈو نہیں کھل سکی — دوبارہ کوشش کریں', stopAdhanFailed: 'اذان بند نہیں ہو سکی — دوبارہ کوشش کریں', 
      prayerNotification: 'نماز کے وقت اطلاع', reminder: 'پندرہ منٹ پہلے یاد دہانی',
      dst: 'ڈے لائٹ سیونگ ٹائم', dstAuto: 'خودکار',
      dstOn: 'فعال', dstOff: 'غیر فعال',
      asrCalc: 'عصر کا حساب', asrStandard: 'معیاری (مصر)',
      asrHanafi: 'حنفی', language: 'انٹرفیس کی زبان',
      calcMethod: 'حساب کا طریقہ', methodAuto: 'ملک کے مطابق خودکار',
      muezzin: 'مؤذن', theme: 'تھیم',
      themeDark: 'گہرا', themeLight: 'ہلکا', themeAmoled: 'AMOLED سیاہ',
      themeWidget: 'ویجٹ تھیم', themeSettings: 'سیٹنگز تھیم',
      fontSize: 'فونٹ کا سائز', hijriAdjust: 'ہجری تاریخ کی درستگی',
      hijriMinus: 'ایک دن کم', hijriZero: 'کوئی تبدیلی نہیں',
      hijriPlus: 'ایک دن زیادہ', offsets: 'منٹوں میں دستی تبدیلی',
      resetOffsets: 'تبدیلیاں صفر کریں', minutes: 'منٹ',
      toggleWidget: 'ویجٹ دکھائیں/چھپائیں',
      autostart: 'سسٹم کے ساتھ شروع کریں', trayIcon: 'ٹرے آئیکن دکھائیں',
      quit: 'خروج', problem: 'کچھ مسئلہ ہوا: ',
      autostartOn: 'فعال', autostartOff: 'غیر فعال',
      trayShown: 'ظاہر', trayHidden: 'پوشیدہ',
      shellLine: 'سسٹم کے ساتھ آغاز: {a} · ٹرے آئیکن: {t}', needNetFirst: 'اس مقام کے لیے پہلی بار انٹرنیٹ درکار ہے',
      notFound: 'مقام نہیں ملا — نام چیک کریں', tempProblem: 'عارضی مسئلہ، دوبارہ کوشش کریں', syncRetryFailed: 'کئی کوششوں کے بعد ہم وقت سازی مکمل نہیں ہوئی، اس لیے تبدیلی لاگو نہیں ہوئی۔ دوبارہ کوشش کریں',
      enterCityCountry: 'شہر اور ملک لکھیں', geoUnavailable: 'موجودہ مقام یہاں دستیاب نہیں — تلاش آزمائیں',
      geoFailed: 'آپ کا مقام حاصل نہیں ہو سکا — تلاش آزمائیں', saveFailed: 'ترتیبات محفوظ نہیں ہو سکیں — سسٹم اطلاع کی ترتیبات چیک کریں',
      reminderFailed: 'یاد دہانی فعال نہیں ہو سکی — سسٹم اطلاع کی ترتیبات چیک کریں',
      currentPlace: 'میرا موجودہ مقام',
      benhaEgypt: 'بنہا، مصر',
      about: 'میقات کے بارے میں', autoUpdateCheck: 'خودکار اپڈیٹ چیک', backup: 'ترتیبات کا بیک اپ', backupDone: 'ہو گیا', backupFailed: 'غلط بیک اپ فائل', exportFailed: 'ترتیبات برآمد نہیں ہو سکیں — دوبارہ کوشش کریں', importFailed: 'ترتیبات درآمد نہیں ہو سکیں — دوبارہ کوشش کریں', shortcutRegisterFailed: 'کی بورڈ شارٹ کٹ رجسٹر نہیں ہو سکا — کوئی اور مجموعہ آزمائیں',
      trackingEnable: 'نماز کی نگرانی فعال کریں', prayedOnTime: 'وقت پر نماز پڑھی؟', todayCount: 'آج', streak: 'مسلسل دن', last7: 'پچھلے 7 دن', last30: 'پچھلے 30 دن', resetTracking: 'نگرانی ری سیٹ کریں', monitor: 'مانیٹر', monitorAuto: 'خودکار (موجودہ)', checkUpdates: 'اپڈیٹس چیک کریں', exportSettings: 'ترتیبات برآمد کریں', highLat: 'بلند عرض بلد کا اصول', highLatAngle: 'زاویے کی بنیاد پر', highLatMiddle: 'آدھی رات', highLatSeventh: 'رات کا ساتواں حصہ', iftar: 'افطار تک باقی', importSettings: 'ترتیبات درآمد کریں', installUpdate: 'اپڈیٹ انسٹال کریں', license: 'لائسنس: MIT', ramadanAuto: 'خودکار', ramadanMode: 'رمضان موڈ', ramadanOff: 'آف', ramadanOn: 'آن', ramadanReminder: 'افطار سے 15 منٹ پہلے یاد دہانی', redistribute: 'میقات آزاد اور اوپن سورس سافٹ ویئر ہے۔ اگر آپ اسے کسی اسٹور یا پلیٹ فارم پر شائع کرنا چاہیں تو خوش آمدید، بس مصنف کا نام (Ahmed Elassal) اور لائسنس برقرار رکھیں۔', releases: 'تمام ریلیزز', repo: 'GitHub پر منصوبہ', shortcutStop: 'اذان روکیں', shortcutToggle: 'ویجٹ دکھائیں/چھپائیں', shortcuts: 'کی بورڈ شارٹ کٹس', suhoor: 'سحری ختم ہونے تک باقی', support: 'منصوبے کی حمایت کریں', upToDate: 'آپ تازہ ترین ورژن پر ہیں', updateAvailable: 'نیا اپڈیٹ دستیاب ہے', updateFailed: 'اپڈیٹس چیک نہیں ہو سکیں', version: 'ورژن', fajrAdhanNote: 'نوٹ: فجر کی اذان فی الحال ہر مؤذن کے لیے ایک ہی ریکارڈنگ ہے؛ مؤذن کا انتخاب باقی نمازوں کی اذان بدلتا ہے۔', updateInstalling: 'اپڈیٹ انسٹال ہو رہا ہے…', geoDenied: 'مقام کی اجازت مسترد ہے — سسٹم ترتیبات میں فعال کریں یا نام سے تلاش کریں', geoTimeout: 'مقام معلوم کرنے میں زیادہ وقت لگا — دوبارہ کوشش کریں یا نام سے تلاش کریں', shortcutDuplicate: 'دونوں شارٹ کٹس ایک جیسے ہیں — ایک کو بدلیں', shortcutDangerous: 'یہ شارٹ کٹ خطرناک یا سسٹم کے لیے مخصوص ہے — ترمیمی کلید کے ساتھ دوسرا مجموعہ منتخب کریں', shortcutInvalid: 'غلط شارٹ کٹ فارمیٹ، مثال: Ctrl+Alt+M', shortcutEmptyHint: 'شارٹ کٹ مکمل بند کرنے کے لیے خانہ خالی چھوڑیں۔', importConfirm: 'درآمد آپ کی موجودہ ترتیبات بدل دے گی اور سسٹم کے ساتھ آغاز، ٹرے آئیکن، شارٹ کٹس، مقام اور ویجٹ کا سائز بدل سکتا ہے۔ تصدیق کے لیے دوبارہ دبائیں۔', importConfirmBtn: 'درآمد کی تصدیق', appliedOffline: 'محفوظ ہو کر اندرونی حساب سے مقامی طور پر لاگو ہو گیا؛ انٹرنیٹ واپس آنے پر ہم آہنگی مکمل ہوگی', shortcutUnknownKey: 'یہ کلید کا نام پہچانا نہیں گیا — حرف، عدد یا F5/Space جیسی کلید استعمال کریں، مثال: Ctrl+Alt+M', updateChecking: 'اپڈیٹس چیک ہو رہی ہیں… براہ کرم انتظار کریں', geoMacUnavailable: '«میرا موجودہ مقام» فی الحال macOS پر دستیاب نہیں — اس کے بجائے شہر اور ملک سے تلاش کریں', locationSaveFailed: 'مقام محفوظ نہیں ہو سکا — دوبارہ کوشش کریں', locationUnknown: 'مقام ابھی معلوم نہیں', loadStateFailed: 'موجودہ مقام پڑھا نہیں جا سکا — دوبارہ کوشش کے لیے ترتیبات دوبارہ کھولیں', monitorsFailed: 'مانیٹرز کی فہرست پڑھی نہیں جا سکی', linkOpenFailed: 'لنک براؤزر میں نہیں کھل سکا', ramadanReminderFailed: 'افطار کی یاد دہانی فعال نہیں ہو سکی: اطلاع کی اجازت مسترد ہے — سسٹم ترتیبات میں فعال کر کے دوبارہ کوشش کریں', prayerNotificationFailed: 'نماز کی اطلاع فعال نہیں ہو سکی: اطلاع کی اجازت مسترد ہے — سسٹم ترتیبات میں فعال کر کے دوبارہ کوشش کریں', importInProgress: 'درآمد پہلے سے جاری ہے — مکمل ہونے کا انتظار کر کے دوبارہ کوشش کریں', importSuperseded: 'درآمد منسوخ ہو گیا کیونکہ اس دوران مقام یا ترتیبات بدل گئیں — دوبارہ کوشش کریں', invalidBackupSavedLocation: 'بیک اپ فائل میں محفوظ مقام غلط ہے، اس لیے کچھ درآمد نہیں ہوا', cacheSaveFailed: 'نماز کے اوقات کا ڈیٹا ڈسک پر نہیں لکھا جا سکا — دوبارہ کوشش کریں', savedLocationSaveFailed: 'منتخب مقام ڈسک پر محفوظ نہیں ہو سکا — دوبارہ کوشش کریں', invalidBackupShortcut: 'بیک اپ فائل میں ایک شارٹ کٹ غلط ہے (بہت لمبا)، اس لیے کچھ درآمد نہیں ہوا', backupAbortedSaveFailed: 'عمل منسوخ کر دیا گیا: آپ کی تازہ تبدیلیاں محفوظ نہیں ہو سکیں، اس لیے پرانی حالت برآمد یا درآمد نہیں کی گئی۔ محفوظ کرنا درست کر کے دوبارہ کوشش کریں', importSettingsChanged: 'درآمد منسوخ ہو گیا کیونکہ اس دوران آپ کی ترتیبات بدل گئیں؛ کچھ لاگو نہیں ہوا۔ دوبارہ کوشش کریں', importPartialApplied: 'ترتیبات لاگو ہو گئیں مگر نماز کے اوقات کا ڈیٹا محفوظ نہیں ہو سکا؛ ہم آہنگی اسے درست کر دے گی', importPartialRefreshFailed: 'درآمد شدہ ترتیبات لاگو ہو گئیں، مگر موجودہ حالت پڑھنا ناکام رہا؛ خودکار دوبارہ کوشش کے دوران کنٹرول بند رہیں گے', importSettingsSaveFailed: 'درآمد شدہ ترتیبات محفوظ نہیں ہو سکیں، اس لیے کچھ لاگو نہیں ہوا۔ دوبارہ کوشش کریں', settingsFileCorrupt: 'آپ کی موجودہ ترتیبات کی فائل خراب ہے، اس لیے ڈیفالٹس برآمد کرنے کے بجائے برآمد مسترد کر دی گئی۔ ایپ دوبارہ شروع کر کے کوشش کریں', autostartFailed: 'سسٹم کے ساتھ آغاز میں مسئلہ پیش آیا', trayFailed: 'ٹرے آئیکن میں مسئلہ پیش آیا', offsetLimit: 'یہ تبدیلی پہلے ہی اپنی حد (±30 منٹ) پر ہے', changeSupersededByImport: 'محفوظ کرتے وقت درآمد لاگو ہو گیا، اس لیے آپ کی پرانی تبدیلی محفوظ نہیں ہوئی۔ موجودہ اقدار دیکھ کر دوبارہ کوشش کریں', exportWaitingLocation: 'مقام معلوم ہونے یا ہم آہنگی مکمل ہونے کا انتظار کریں، پھر دوبارہ برآمد کریں تاکہ بیک اپ نیا مقام شامل کرے'
    },
    id: {
      settings: 'Pengaturan', brandName: 'Meeqat', hijriDate: 'Tanggal Hijriah', settingsError: 'Terjadi kesalahan di jendela pengaturan', widgetError: 'Terjadi kesalahan di widget', trackingDisabled: 'Pelacakan salat saat ini nonaktif, jadi tanda tidak tersimpan', widgetChangeSuperseded: 'Perubahan yang lebih baru menggantikan perubahan Anda selama impor, jadi perubahan sebelumnya tidak diterapkan', geoCancelledByBackup: 'Permintaan lokasi saat ini dibatalkan karena cadangan atau impor dimulai, atau lokasi yang lebih baru menggantikannya — coba lagi jika masih diinginkan', scaleSaveFailed: 'Tidak dapat menyimpan ukuran widget ke disk, jadi ukuran saat ini mungkin hilang saat dimulai ulang — ubah ukuran lagi setelah masalah diperbaiki', trackingSaveFailed: 'Tidak dapat menyimpan tanda salat — coba lagi', trackingRecordFull: 'Catatan pelacakan penuh dengan hari masa depan hasil impor, jadi tanda tidak tersimpan — ekspor cadangan dan periksa', settingsErrorUnknown: 'Kesalahan tidak diketahui', secLocation: 'Lokasi & jadwal', secAdhan: 'Azan & notifikasi', secAppearance: 'Tampilan & bahasa', secRamadan: 'Ramadan & pelacakan', secShortcuts: 'Pintasan & cadangan', secAbout: 'Tentang & pembaruan', currentLocationLabel: 'Lokasi saat ini', windowSettings: 'Jendela & sistem',
      untilAdhan: 'menuju azan',       currentLocation: '◎ Lokasi saya saat ini',
      city: 'Kota', country: 'Negara',
      search: 'Cari', resize: 'Ubah ukuran',
      prayerTimes: 'Jadwal salat',
      menuLabel: 'Menu Meeqat', adhanAtTime: 'Azan saat waktu salat',
      adhanEachPrayer: 'Azan setiap salat', fajrAdhan: 'Subuh (azan Subuh)',
      adhanVolume: 'Volume azan', stopAdhan: 'Hentikan azan', previewAdhan: 'Dengarkan azan', stopPreviewAdhan: 'Hentikan pratinjau', adhanPreviewFailed: 'Tidak dapat memutar pratinjau — coba lagi', settingsOpenFailed: 'Tidak dapat membuka jendela pengaturan — coba lagi', stopAdhanFailed: 'Tidak dapat menghentikan azan — coba lagi', 
      prayerNotification: 'Notifikasi saat waktu salat', reminder: 'Pengingat 15 menit sebelum',
      dst: 'Waktu musim panas (DST)', dstAuto: 'Otomatis',
      dstOn: 'Aktif', dstOff: 'Nonaktif',
      asrCalc: 'Perhitungan Ashar', asrStandard: 'Standar (Mesir)',
      asrHanafi: 'Hanafi', language: 'Bahasa antarmuka',
      calcMethod: 'Metode perhitungan', methodAuto: 'Otomatis menurut negara',
      muezzin: 'Muazin', theme: 'Tema',
      themeDark: 'Gelap', themeLight: 'Terang', themeAmoled: 'Hitam AMOLED',
      themeWidget: 'Tema widget', themeSettings: 'Tema pengaturan',
      fontSize: 'Ukuran huruf', hijriAdjust: 'Penyesuaian tanggal Hijriah',
      hijriMinus: 'Kurangi satu hari', hijriZero: 'Tanpa penyesuaian',
      hijriPlus: 'Tambah satu hari', offsets: 'Penyesuaian menit manual',
      resetOffsets: 'Atur ulang penyesuaian', minutes: 'mnt',
      toggleWidget: 'Tampilkan/sembunyikan widget',
      autostart: 'Mulai bersama sistem', trayIcon: 'Tampilkan ikon baki',
      quit: 'Keluar', problem: 'Terjadi masalah: ',
      autostartOn: 'aktif', autostartOff: 'nonaktif',
      trayShown: 'ditampilkan', trayHidden: 'disembunyikan',
      shellLine: 'Mulai bersama sistem: {a} · Ikon baki: {t}', needNetFirst: 'Internet diperlukan pertama kali untuk lokasi ini',
      notFound: 'Lokasi tidak ditemukan — periksa namanya', tempProblem: 'Masalah sementara, coba lagi', syncRetryFailed: 'Sinkronisasi tidak selesai setelah beberapa kali percobaan, jadi perubahan tidak diterapkan. Coba lagi',
      enterCityCountry: 'Masukkan kota dan negara', geoUnavailable: 'Lokasi saat ini tidak tersedia di sini — coba pencarian',
      geoFailed: 'Tidak dapat memperoleh lokasi Anda — coba pencarian', saveFailed: 'Tidak dapat menyimpan pengaturan — periksa pengaturan notifikasi sistem',
      reminderFailed: 'Tidak dapat mengaktifkan pengingat — periksa pengaturan notifikasi sistem',
      currentPlace: 'Lokasi saya saat ini',
      benhaEgypt: 'Benha, Mesir',
      about: 'Tentang Meeqat', autoUpdateCheck: 'Periksa pembaruan otomatis', backup: 'Cadangan pengaturan', backupDone: 'Selesai', backupFailed: 'Berkas cadangan tidak valid', exportFailed: 'Tidak dapat mengekspor pengaturan — coba lagi', importFailed: 'Tidak dapat mengimpor pengaturan — coba lagi', shortcutRegisterFailed: 'Tidak dapat mendaftarkan pintasan papan ketik — coba kombinasi lain',
      trackingEnable: 'Aktifkan pelacakan salat', prayedOnTime: 'Salat tepat waktu?', todayCount: 'Hari ini', streak: 'Hari beruntun', last7: '7 hari terakhir', last30: '30 hari terakhir', resetTracking: 'Atur ulang pelacakan', monitor: 'Monitor', monitorAuto: 'Otomatis (saat ini)', checkUpdates: 'Periksa pembaruan', exportSettings: 'Ekspor pengaturan', highLat: 'Aturan lintang tinggi', highLatAngle: 'Berdasarkan sudut', highLatMiddle: 'Tengah malam', highLatSeventh: 'Sepertujuh malam', iftar: 'menuju berbuka', importSettings: 'Impor pengaturan', installUpdate: 'Pasang pembaruan', license: 'Lisensi: MIT', ramadanAuto: 'Otomatis', ramadanMode: 'Mode Ramadan', ramadanOff: 'Nonaktif', ramadanOn: 'Aktif', ramadanReminder: 'Pengingat 15 menit sebelum berbuka', redistribute: 'Meeqat adalah perangkat lunak bebas dan sumber terbuka. Jika Anda ingin menerbitkannya di toko atau platform mana pun, silakan — cukup pertahankan nama penulis (Ahmed Elassal) dan teks lisensi.', releases: 'Semua rilis', repo: 'Proyek di GitHub', shortcutStop: 'Hentikan adzan', shortcutToggle: 'Tampilkan/sembunyikan widget', shortcuts: 'Pintasan keyboard', suhoor: 'menuju akhir sahur', support: 'Dukung proyek', upToDate: 'Anda memakai versi terbaru', updateAvailable: 'Pembaruan baru tersedia', updateFailed: 'Tidak dapat memeriksa pembaruan', version: 'Versi', fajrAdhanNote: 'Catatan: azan Subuh saat ini satu rekaman tetap untuk semua muazin; pilihan muazin mengubah azan salat lainnya.', updateInstalling: 'Memasang pembaruan…', geoDenied: 'Izin lokasi ditolak — aktifkan di pengaturan sistem atau cari berdasarkan nama', geoTimeout: 'Penentuan lokasi terlalu lama — coba lagi atau cari berdasarkan nama', shortcutDuplicate: 'Kedua pintasan sama — ubah salah satunya', shortcutDangerous: 'Pintasan itu berbahaya atau dicadangkan sistem — pilih kombinasi lain dengan tombol pengubah', shortcutInvalid: 'Format pintasan tidak valid, contoh: Ctrl+Alt+M', shortcutEmptyHint: 'Kosongkan kolom untuk menonaktifkan pintasan sepenuhnya.', importConfirm: 'Impor mengganti pengaturan Anda saat ini dan dapat mengubah mulai bersama sistem, ikon baki, pintasan, lokasi, dan ukuran widget. Tekan lagi untuk mengonfirmasi.', importConfirmBtn: 'Konfirmasi impor', appliedOffline: 'Tersimpan dan diterapkan secara lokal dengan perhitungan bawaan; sinkronisasi selesai saat kembali online', shortcutUnknownKey: 'Nama tombol itu tidak dikenal — gunakan huruf, angka, atau tombol seperti F5 atau Space, contoh: Ctrl+Alt+M', updateChecking: 'Memeriksa pembaruan… mohon tunggu', geoMacUnavailable: '“Lokasi saya saat ini” belum tersedia di macOS — cari berdasarkan kota dan negara', locationSaveFailed: 'Tidak dapat menyimpan lokasi — coba lagi', locationUnknown: 'Lokasi belum diketahui', loadStateFailed: 'Tidak dapat membaca lokasi saat ini — buka lagi Pengaturan untuk mencoba lagi', monitorsFailed: 'Tidak dapat membaca daftar monitor', linkOpenFailed: 'Tidak dapat membuka tautan di peramban', ramadanReminderFailed: 'Tidak dapat mengaktifkan pengingat berbuka: izin notifikasi ditolak — aktifkan di pengaturan sistem lalu coba lagi', prayerNotificationFailed: 'Tidak dapat mengaktifkan notifikasi salat: izin notifikasi ditolak — aktifkan di pengaturan sistem lalu coba lagi', importInProgress: 'Impor sedang berjalan — tunggu sampai selesai lalu coba lagi', importSuperseded: 'Impor dibatalkan karena lokasi atau pengaturan berubah selama proses — coba lagi', invalidBackupSavedLocation: 'Lokasi tersimpan di berkas cadangan tidak valid, jadi tidak ada yang diimpor', cacheSaveFailed: 'Tidak dapat menulis data jadwal salat ke disk — coba lagi', savedLocationSaveFailed: 'Tidak dapat menyimpan lokasi terpilih ke disk — coba lagi', invalidBackupShortcut: 'Pintasan di berkas cadangan tidak valid (terlalu panjang), jadi tidak ada yang diimpor', backupAbortedSaveFailed: 'Operasi dibatalkan: perubahan terakhir Anda tidak dapat disimpan, jadi keadaan lama tidak diekspor atau diimpor. Perbaiki penyimpanan lalu coba lagi', importSettingsChanged: 'Impor dibatalkan karena pengaturan Anda berubah selama proses; tidak ada yang diterapkan. Coba lagi', importPartialApplied: 'Pengaturan diterapkan tetapi data jadwal salat tidak dapat disimpan; sinkronisasi akan memperbaikinya', importPartialRefreshFailed: 'Pengaturan impor diterapkan, tetapi membaca status saat ini gagal; kontrol tetap terkunci selama mencoba lagi otomatis', importSettingsSaveFailed: 'Tidak dapat menyimpan pengaturan yang diimpor, jadi tidak ada yang diterapkan. Coba lagi', settingsFileCorrupt: 'Berkas pengaturan Anda saat ini rusak, jadi ekspor ditolak daripada mengekspor bawaan. Mulai ulang aplikasi dan coba lagi', autostartFailed: 'Ada masalah dengan mulai bersama sistem', trayFailed: 'Ada masalah dengan ikon baki', offsetLimit: 'Penyesuaian itu sudah mencapai batasnya (±30 menit)', changeSupersededByImport: 'Impor diterapkan saat menyimpan, jadi perubahan lama Anda tidak tersimpan. Periksa nilai saat ini dan coba lagi', exportWaitingLocation: 'Tunggu penentuan lokasi atau sinkronisasi selesai, lalu ekspor lagi agar cadangan menangkap tempat baru'
    },
    tr: {
      settings: 'Ayarlar', brandName: 'Meeqat', hijriDate: 'Hicri tarih', settingsError: 'Ayarlar penceresinde bir hata oluştu', widgetError: 'Widget\'ta bir hata oluştu', trackingDisabled: 'Namaz takibi şu anda kapalı, bu yüzden işaret kaydedilmedi', widgetChangeSuperseded: 'İçe aktarma sırasında daha yeni bir değişiklik sizinkinin yerini aldı, bu yüzden önceki değişiklik uygulanmadı', geoCancelledByBackup: 'Mevcut konum isteğiniz iptal edildi çünkü yedekleme veya içe aktarma başladı ya da daha yeni bir konum onun yerini aldı — hâlâ istiyorsanız tekrar deneyin', scaleSaveFailed: 'Widget boyutu diske kaydedilemedi, bu yüzden geçerli boyut yeniden başlatmada kaybolabilir — sorunu giderdikten sonra boyutu tekrar değiştirin', trackingSaveFailed: 'Namaz işareti kaydedilemedi — tekrar deneyin', trackingRecordFull: 'Takip kaydı içe aktarılan gelecek günlerle dolu, bu yüzden işaret kaydedilmedi — yedek dışa aktarıp inceleyin', settingsErrorUnknown: 'Bilinmeyen hata', secLocation: 'Konum ve vakitler', secAdhan: 'Ezan ve bildirimler', secAppearance: 'Görünüm ve dil', secRamadan: 'Ramazan ve takip', secShortcuts: 'Kısayollar ve yedek', secAbout: 'Hakkında ve güncellemeler', currentLocationLabel: 'Mevcut konum', windowSettings: 'Pencere ve sistem',
      untilAdhan: 'ezana kalan süre',       currentLocation: '◎ Mevcut konumum',
      city: 'Şehir', country: 'Ülke',
      search: 'Ara', resize: 'Boyutu değiştir',
      prayerTimes: 'Namaz vakitleri',
      menuLabel: 'Meeqat menüsü', adhanAtTime: 'Vaktinde ezan',
      adhanEachPrayer: 'Her namaz için ezan', fajrAdhan: 'İmsak (sabah ezanı)',
      adhanVolume: 'Ezan sesi', stopAdhan: 'Ezanı durdur', previewAdhan: 'Ezanı dinle', stopPreviewAdhan: 'Önizlemeyi durdur', adhanPreviewFailed: 'Önizleme oynatılamadı — tekrar deneyin', settingsOpenFailed: 'Ayarlar penceresi açılamadı — tekrar deneyin', stopAdhanFailed: 'Ezan durdurulamadı — tekrar deneyin', 
      prayerNotification: 'Namaz vaktinde bildirim', reminder: '15 dakika önce hatırlatma',
      dst: 'Yaz saati uygulaması', dstAuto: 'Otomatik',
      dstOn: 'Açık', dstOff: 'Kapalı',
      asrCalc: 'İkindi hesabı', asrStandard: 'Standart (Mısır)',
      asrHanafi: 'Hanefi', language: 'Arayüz dili',
      calcMethod: 'Hesaplama yöntemi', methodAuto: 'Ülkeye göre otomatik',
      muezzin: 'Müezzin', theme: 'Tema',
      themeDark: 'Koyu', themeLight: 'Açık', themeAmoled: 'AMOLED siyah',
      themeWidget: 'Widget teması', themeSettings: 'Ayarlar teması',
      fontSize: 'Yazı boyutu', hijriAdjust: 'Hicri tarih düzeltmesi',
      hijriMinus: 'Bir gün eksik', hijriZero: 'Düzeltme yok',
      hijriPlus: 'Bir gün fazla', offsets: 'Dakika cinsinden el ile düzeltme',
      resetOffsets: 'Düzeltmeleri sıfırla', minutes: 'dk',
      toggleWidget: 'Widget\'ı göster/gizle',
      autostart: 'Sistemle başlat', trayIcon: 'Tepsi simgesini göster',
      quit: 'Çıkış', problem: 'Bir sorun oluştu: ',
      autostartOn: 'açık', autostartOff: 'kapalı',
      trayShown: 'gösteriliyor', trayHidden: 'gizli',
      shellLine: 'Sistemle başlat: {a} · Tepsi simgesi: {t}', needNetFirst: 'Bu konum için ilk seferde internet gerekli',
      notFound: 'Konum bulunamadı — adı kontrol edin', tempProblem: 'Geçici bir sorun, tekrar deneyin', syncRetryFailed: 'Senkronizasyon birkaç denemeden sonra tamamlanmadı, bu yüzden değişiklik uygulanmadı. Tekrar deneyin',
      enterCityCountry: 'Şehir ve ülke girin', geoUnavailable: 'Mevcut konum burada kullanılamıyor — aramayı deneyin',
      geoFailed: 'Konumunuz alınamadı — aramayı deneyin', saveFailed: 'Ayarlar kaydedilemedi — sistem bildirim ayarlarını kontrol edin',
      reminderFailed: 'Hatırlatma etkinleştirilemedi — sistem bildirim ayarlarını kontrol edin',
      currentPlace: 'Mevcut konumum',
      benhaEgypt: 'Benha, Mısır',
      about: 'Meeqat hakkında', autoUpdateCheck: 'Güncellemeleri otomatik denetle', backup: 'Ayar yedeği', backupDone: 'Tamam', backupFailed: 'Geçersiz yedek dosyası', exportFailed: 'Ayarlar dışa aktarılamadı — tekrar deneyin', importFailed: 'Ayarlar içe aktarılamadı — tekrar deneyin', shortcutRegisterFailed: 'Klavye kısayolu kaydedilemedi — başka bir kombinasyon deneyin',
      trackingEnable: 'Namaz takibini etkinleştir', prayedOnTime: 'Vaktinde kıldın mı?', todayCount: 'Bugün', streak: 'Gün serisi', last7: 'Son 7 gün', last30: 'Son 30 gün', resetTracking: 'Takibi sıfırla', monitor: 'Monitör', monitorAuto: 'Otomatik (geçerli)', checkUpdates: 'Güncellemeleri denetle', exportSettings: 'Ayarları dışa aktar', highLat: 'Yüksek enlem kuralı', highLatAngle: 'Açıya göre', highLatMiddle: 'Gece yarısı', highLatSeventh: 'Gecenin yedide biri', iftar: 'iftara kalan', importSettings: 'Ayarları içe aktar', installUpdate: 'Güncellemeyi kur', license: 'Lisans: MIT', ramadanAuto: 'Otomatik', ramadanMode: 'Ramazan modu', ramadanOff: 'Kapalı', ramadanOn: 'Açık', ramadanReminder: 'İftardan 15 dakika önce hatırlatma', redistribute: 'Meeqat özgür ve açık kaynaklı bir yazılımdır. Herhangi bir mağaza veya platformda yayımlamak isterseniz memnuniyetle — yazar adını (Ahmed Elassal) ve lisans metnini koruyun.', releases: 'Tüm sürümler', repo: 'GitHub projesi', shortcutStop: 'Ezanı durdur', shortcutToggle: 'Widgeti göster/gizle', shortcuts: 'Klavye kısayolları', suhoor: 'sahur bitimine kalan', support: 'Projeyi destekle', upToDate: 'En son sürümdesiniz', updateAvailable: 'Yeni güncelleme var', updateFailed: 'Güncellemeler denetlenemedi', version: 'Sürüm', fajrAdhanNote: 'Not: Sabah ezanı şu anda her müezzin için tek bir sabit kayıttır; müezzin seçimi diğer namazların ezanını değiştirir.', updateInstalling: 'Güncelleme kuruluyor…', geoDenied: 'Konum izni reddedildi — sistem ayarlarından etkinleştirin veya adla arayın', geoTimeout: 'Konum bulma çok uzun sürdü — tekrar deneyin veya adla arayın', shortcutDuplicate: 'İki kısayol da aynı — birini değiştirin', shortcutDangerous: 'Bu kısayol tehlikeli veya sistem tarafından ayrılmış — değiştirici tuşlu başka bir birleşim seçin', shortcutInvalid: 'Geçersiz kısayol biçimi, örnek: Ctrl+Alt+M', shortcutEmptyHint: 'Kısayolu tamamen kapatmak için alanı boş bırakın.', importConfirm: 'İçe aktarma mevcut ayarlarınızı değiştirir; sistemle başlatma, tepsi simgesi, kısayollar, konum ve widget boyutu değişebilir. Onaylamak için tekrar basın.', importConfirmBtn: 'İçe aktarmayı onayla', appliedOffline: 'Kaydedildi ve yerleşik hesaplamayla yerel olarak uygulandı; eşitleme çevrimiçi olunca tamamlanacak', shortcutUnknownKey: 'Bu tuş adı tanınmıyor — harf, rakam ya da F5/Space gibi bir tuş kullanın, örnek: Ctrl+Alt+M', updateChecking: 'Güncellemeler denetleniyor… lütfen bekleyin', geoMacUnavailable: '“Mevcut konumum” macOS’ta henüz kullanılamıyor — onun yerine şehir ve ülkeyle arayın', locationSaveFailed: 'Konum kaydedilemedi — tekrar deneyin', locationUnknown: 'Konum henüz bilinmiyor', loadStateFailed: 'Mevcut konum okunamadı — tekrar denemek için Ayarlar’ı yeniden açın', monitorsFailed: 'Monitör listesi okunamadı', linkOpenFailed: 'Bağlantı tarayıcıda açılamadı', ramadanReminderFailed: 'İftar hatırlatması etkinleştirilemedi: bildirim izni reddedildi — sistem ayarlarından etkinleştirip tekrar deneyin', prayerNotificationFailed: 'Namaz bildirimi etkinleştirilemedi: bildirim izni reddedildi — sistem ayarlarından etkinleştirip tekrar deneyin', importInProgress: 'İçe aktarma zaten sürüyor — bitmesini bekleyip tekrar deneyin', importSuperseded: 'İçe aktarma iptal edildi çünkü işlem sırasında konum veya ayarlar değişti — tekrar deneyin', invalidBackupSavedLocation: 'Yedek dosyasındaki kayıtlı konum geçersiz, bu yüzden hiçbir şey içe aktarılmadı', cacheSaveFailed: 'Namaz vakitleri verisi diske yazılamadı — tekrar deneyin', savedLocationSaveFailed: 'Seçilen konum diske kaydedilemedi — tekrar deneyin', invalidBackupShortcut: 'Yedek dosyasındaki bir kısayol geçersiz (çok uzun), bu yüzden hiçbir şey içe aktarılmadı', backupAbortedSaveFailed: 'İşlem iptal edildi: son değişiklikleriniz kaydedilemedi, bu yüzden eski durum dışa veya içe aktarılmadı. Kaydetmeyi düzeltip tekrar deneyin', importSettingsChanged: 'İçe aktarma iptal edildi çünkü işlem sırasında ayarlarınız değişti; hiçbir şey uygulanmadı. Tekrar deneyin', importPartialApplied: 'Ayarlar uygulandı ancak namaz vakitleri verisi kaydedilemedi; eşitleme bunu onaracak', importPartialRefreshFailed: 'İçe aktarılan ayarlar uygulandı ancak geçerli durum okunamadı; otomatik yeniden deneme sırasında denetimler kilitli kalacak', importSettingsSaveFailed: 'İçe aktarılan ayarlar kaydedilemedi, bu yüzden hiçbir şey uygulanmadı. Tekrar deneyin', settingsFileCorrupt: 'Mevcut ayar dosyanız bozuk, bu yüzden varsayılanları dışa aktarmak yerine dışa aktarma reddedildi. Uygulamayı yeniden başlatıp tekrar deneyin', autostartFailed: 'Sistemle başlatmada bir sorun oluştu', trayFailed: 'Tepsi simgesinde bir sorun oluştu', offsetLimit: 'Bu ayarlama zaten sınırında (±30 dakika)', changeSupersededByImport: 'Kaydederken bir içe aktarma uygulandı, bu yüzden eski değişikliğiniz kaydedilmedi. Geçerli değerleri denetleyip tekrar deneyin', exportWaitingLocation: 'Konum bulma veya eşitleme bitene kadar bekleyin, sonra yedeğin yeni yeri alması için tekrar dışa aktarın'
    },
    fr: {
      settings: 'Paramètres', brandName: 'Meeqat', hijriDate: 'Date hégirienne', settingsError: 'Une erreur est survenue dans la fenêtre des paramètres', widgetError: 'Une erreur est survenue dans le widget', trackingDisabled: 'Le suivi de prière est actuellement désactivé, la marque n\'a pas été enregistrée', widgetChangeSuperseded: 'Un changement plus récent a remplacé le vôtre pendant l’import, le premier changement n’a donc pas été appliqué', geoCancelledByBackup: 'Votre demande de position actuelle a été annulée car une sauvegarde ou un import a commencé, ou un lieu plus récent l’a remplacée — réessayez si vous la voulez toujours', scaleSaveFailed: 'Impossible d’enregistrer la taille du widget sur le disque, la taille actuelle peut donc être perdue au redémarrage — redimensionnez après avoir corrigé le problème', trackingSaveFailed: 'Impossible d’enregistrer la marque de prière — réessayez', trackingRecordFull: 'Le suivi est plein de jours futurs importés, la marque n\'a donc pas été enregistrée — exportez une sauvegarde et vérifiez-la', settingsErrorUnknown: 'Erreur inconnue', secLocation: 'Lieu et horaires', secAdhan: 'Adhan et notifications', secAppearance: 'Apparence et langue', secRamadan: 'Ramadan et suivi', secShortcuts: 'Raccourcis et sauvegarde', secAbout: 'À propos et mises à jour', currentLocationLabel: 'Lieu actuel', windowSettings: 'Fenêtre et système',
      untilAdhan: 'avant l\'adhan',       currentLocation: '◎ Ma position actuelle',
      city: 'Ville', country: 'Pays',
      search: 'Rechercher', resize: 'Redimensionner',
      prayerTimes: 'Horaires de prière',
      menuLabel: 'Menu Meeqat', adhanAtTime: 'Adhan à l\'heure de la prière',
      adhanEachPrayer: 'Adhan pour chaque prière', fajrAdhan: 'Fajr (adhan du Fajr)',
      adhanVolume: 'Volume de l\'adhan', stopAdhan: 'Arrêter l\'adhan', previewAdhan: 'Écouter l’adhan', stopPreviewAdhan: 'Arrêter l’aperçu', adhanPreviewFailed: 'Impossible de lire l’aperçu — réessayez', settingsOpenFailed: 'Impossible d’ouvrir la fenêtre des réglages — réessayez', stopAdhanFailed: 'Impossible d’arrêter l’adhan — réessayez', 
      prayerNotification: 'Notification à l\'heure de la prière', reminder: 'Rappel 15 minutes avant',
      dst: 'Heure d\'été', dstAuto: 'Automatique',
      dstOn: 'Activée', dstOff: 'Désactivée',
      asrCalc: 'Calcul de l\'Asr', asrStandard: 'Standard (Égypte)',
      asrHanafi: 'Hanafite', language: 'Langue de l\'interface',
      calcMethod: 'Méthode de calcul', methodAuto: 'Automatique selon le pays',
      muezzin: 'Muezzin', theme: 'Thème',
      themeDark: 'Sombre', themeLight: 'Clair', themeAmoled: 'Noir AMOLED',
      themeWidget: 'Thème du widget', themeSettings: 'Thème des réglages',
      fontSize: 'Taille de police', hijriAdjust: 'Ajustement de la date hégirienne',
      hijriMinus: 'Un jour de moins', hijriZero: 'Aucun ajustement',
      hijriPlus: 'Un jour de plus', offsets: 'Ajustements manuels en minutes',
      resetOffsets: 'Réinitialiser les ajustements', minutes: 'min',
      toggleWidget: 'Afficher/masquer le widget',
      autostart: 'Démarrer avec le système', trayIcon: 'Afficher l\'icône de la zone de notification',
      quit: 'Quitter', problem: 'Un problème est survenu : ',
      autostartOn: 'activé', autostartOff: 'désactivé',
      trayShown: 'affichée', trayHidden: 'masquée',
      shellLine: 'Démarrer avec le système : {a} · Icône de notification : {t}', needNetFirst: 'Internet est requis la première fois pour ce lieu',
      notFound: 'Lieu introuvable — vérifiez le nom', tempProblem: 'Problème temporaire, réessayez', syncRetryFailed: 'La synchronisation n’a pas abouti après plusieurs tentatives, le changement n’a donc pas été appliqué. Réessayez',
      enterCityCountry: 'Saisissez la ville et le pays', geoUnavailable: 'Position actuelle indisponible ici — essayez la recherche',
      geoFailed: 'Impossible d\'obtenir votre position — essayez la recherche', saveFailed: 'Impossible d\'enregistrer les paramètres — vérifiez les paramètres de notification du système',
      reminderFailed: 'Impossible d\'activer le rappel — vérifiez les paramètres de notification du système',
      currentPlace: 'Ma position actuelle',
      benhaEgypt: 'Benha, Égypte',
      about: 'À propos de Meeqat', autoUpdateCheck: 'Vérifier automatiquement les mises à jour', backup: 'Sauvegarde des réglages', backupDone: 'Terminé', backupFailed: 'Fichier de sauvegarde invalide', exportFailed: 'Impossible d’exporter les réglages — réessayez', importFailed: 'Impossible d’importer les réglages — réessayez', shortcutRegisterFailed: 'Impossible d’enregistrer le raccourci clavier — essayez une autre combinaison',
      trackingEnable: 'Activer le suivi des prières', prayedOnTime: 'Prié à l’heure ?', todayCount: 'Aujourd’hui', streak: 'Jours consécutifs', last7: '7 derniers jours', last30: '30 derniers jours', resetTracking: 'Réinitialiser le suivi', monitor: 'Écran', monitorAuto: 'Automatique (actuel)', checkUpdates: 'Rechercher des mises à jour', exportSettings: 'Exporter les réglages', highLat: 'Règle des hautes latitudes', highLatAngle: 'Selon l’angle', highLatMiddle: 'Milieu de la nuit', highLatSeventh: 'Un septième de la nuit', iftar: 'avant l’iftar', importSettings: 'Importer les réglages', installUpdate: 'Installer la mise à jour', license: 'Licence : MIT', ramadanAuto: 'Automatique', ramadanMode: 'Mode Ramadan', ramadanOff: 'Désactivé', ramadanOn: 'Activé', ramadanReminder: 'Rappel 15 minutes avant l’iftar', redistribute: 'Meeqat est un logiciel libre et open source. Si vous souhaitez le publier sur une boutique ou une plateforme, vous êtes le bienvenu — conservez simplement le nom de l’auteur (Ahmed Elassal) et le texte de la licence.', releases: 'Toutes les versions', repo: 'Projet sur GitHub', shortcutStop: 'Arrêter l’adhan', shortcutToggle: 'Afficher/masquer le widget', shortcuts: 'Raccourcis clavier', suhoor: 'avant la fin du suhoor', support: 'Soutenir le projet', upToDate: 'Vous avez la dernière version', updateAvailable: 'Une mise à jour est disponible', updateFailed: 'Impossible de vérifier les mises à jour', version: 'Version', fajrAdhanNote: 'Remarque : l’adhan du Fajr est actuellement un seul enregistrement fixe pour tous les muezzins ; le choix du muezzin change l’adhan des autres prières.', updateInstalling: 'Installation de la mise à jour…', geoDenied: 'Autorisation de localisation refusée — activez-la dans les paramètres système ou recherchez par nom', geoTimeout: 'La localisation a pris trop de temps — réessayez ou recherchez par nom', shortcutDuplicate: 'Les deux raccourcis sont identiques — modifiez-en un', shortcutDangerous: 'Ce raccourci est dangereux ou réservé par le système — choisissez une autre combinaison avec une touche de modification', shortcutInvalid: 'Format de raccourci invalide, exemple : Ctrl+Alt+M', shortcutEmptyHint: 'Laissez le champ vide pour désactiver complètement le raccourci.', importConfirm: 'L’import remplace vos réglages actuels et peut changer le démarrage avec le système, l’icône de notification, les raccourcis, le lieu et la taille du widget. Appuyez à nouveau pour confirmer.', importConfirmBtn: 'Confirmer l’import', appliedOffline: 'Enregistré et appliqué localement avec le calcul intégré ; la synchronisation se terminera au retour en ligne', shortcutUnknownKey: 'Ce nom de touche n’est pas reconnu — utilisez une lettre, un chiffre ou une touche comme F5 ou Space, exemple : Ctrl+Alt+M', updateChecking: 'Recherche de mises à jour… veuillez patienter', geoMacUnavailable: '« Ma position actuelle » n’est pas encore disponible sur macOS — recherchez par ville et pays', locationSaveFailed: 'Impossible d’enregistrer le lieu — réessayez', locationUnknown: 'Lieu pas encore connu', loadStateFailed: 'Impossible de lire le lieu actuel — rouvrez les Paramètres pour réessayer', monitorsFailed: 'Impossible de lire la liste des écrans', linkOpenFailed: 'Impossible d’ouvrir le lien dans le navigateur', ramadanReminderFailed: 'Impossible d’activer le rappel d’iftar : autorisation de notification refusée — activez-la dans les paramètres système et réessayez', prayerNotificationFailed: 'Impossible d’activer la notification de prière : autorisation de notification refusée — activez-la dans les paramètres système et réessayez', importInProgress: 'Un import est déjà en cours — attendez sa fin et réessayez', importSuperseded: 'Import annulé car le lieu ou les réglages ont changé pendant l’opération — réessayez', invalidBackupSavedLocation: 'Le lieu enregistré dans le fichier de sauvegarde est invalide, rien n’a donc été importé', cacheSaveFailed: 'Impossible d’écrire les données des horaires sur le disque — réessayez', savedLocationSaveFailed: 'Impossible d’enregistrer le lieu choisi sur le disque — réessayez', invalidBackupShortcut: 'Un raccourci du fichier de sauvegarde est invalide (trop long), rien n’a donc été importé', backupAbortedSaveFailed: 'Opération annulée : vos derniers changements n’ont pas pu être enregistrés, aucun état ancien n’a donc été exporté ou importé. Corrigez l’enregistrement et réessayez', importSettingsChanged: 'Import annulé car vos réglages ont changé pendant l’opération ; rien n’a été appliqué. Réessayez', importPartialApplied: 'Les réglages ont été appliqués mais les horaires n’ont pas pu être enregistrés ; la synchronisation les réparera', importPartialRefreshFailed: 'Les réglages importés ont été appliqués, mais la lecture de l’état actuel a échoué ; les contrôles restent verrouillés pendant la nouvelle tentative automatique', importSettingsSaveFailed: 'Impossible d’enregistrer les réglages importés, rien n’a donc été appliqué. Réessayez', settingsFileCorrupt: 'Votre fichier de réglages actuel est corrompu, l’export a donc été refusé plutôt que d’exporter les valeurs par défaut. Redémarrez l’application et réessayez', autostartFailed: 'Un problème est survenu avec le démarrage avec le système', trayFailed: 'Un problème est survenu avec l’icône de notification', offsetLimit: 'Cet ajustement est déjà à sa limite (±30 minutes)', changeSupersededByImport: 'Un import a été appliqué pendant l’enregistrement, votre ancien changement n’a donc pas été enregistré. Vérifiez les valeurs actuelles et réessayez', exportWaitingLocation: 'Attendez la fin de la localisation ou de la synchronisation, puis exportez à nouveau pour que la sauvegarde capture le nouveau lieu'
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
    NORTH_AMERICA_TIMEZONES: NORTH_AMERICA_TIMEZONES,
    MUEZZINS: MUEZZINS, STRINGS: STRINGS, t: t,
    methodForCountry: methodForCountry, methodForTimezone: methodForTimezone,
    countryForTimezone: countryForTimezone, hijriDate: hijriDate
  };
  global.MeeqatI18n = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
