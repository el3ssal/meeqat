# Adhan recordings — license & attribution

Five bundled recordings in `src/audio/`: the regular adhan, three
additional muezzin recordings (Makkah, KLCC, Asim Javed) that the
muezzin selector swaps in for Dhuhr, Asr, Maghrib and Isha, and the
Fajr adhan (with «الصلاة خير من النوم» twice after حي على الفلاح),
which is one recording shared by every muezzin choice. No network
fetch at runtime; all five files ship inside the app.

## Regular adhan — `src/audio/adhan-regular.mp3`

- Work: "Beautiful adhan" (2 min 34 s)
- Author: Adam-synagda (own work, 29 April 2022)
- Source: https://commons.wikimedia.org/wiki/File:Beautiful_adhan.ogg
- License: CC0 1.0 Universal Public Domain Dedication
  (https://creativecommons.org/publicdomain/zero/1.0/)
- License evidence on the source page, verbatim: "I, the copyright
  holder of this work, hereby publish it under the following
  license: Creative Commons CC-Zero … CC0 1.0 Universal Public
  Domain Dedication."
- Changes: format conversion only (Ogg Vorbis → MP3 96 kbps, for
  WebView2/WKWebView compatibility). No trimming or editing.
- Attribution not required by CC0; credited here anyway.

## Fajr adhan — `src/audio/adhan-fajr.mp3`

- Work: "Eid al-Fitr Fajr azan at Malmö Mosque - 19 August 2012"
  (4 min 8 s; muezzin Besim Azemi, per the source description)
- Author / attribution: Islamic Center Malmö
- Source: https://commons.wikimedia.org/wiki/File:Eid_al-Fitr_Fajr_azan_at_Malm%C3%B6_Mosque_-_19_August_2012.webm
- License: Creative Commons Attribution 3.0 Unported (CC BY 3.0),
  https://creativecommons.org/licenses/by/3.0/ — released under the
  Creative Commons license option on YouTube; the Commons page
  records YouTubeReviewBot confirming that license at source on
  12 February 2020, and notes the license is irrevocable.
- Changes: audio extracted from the WebM video and converted to
  MP3 96 kbps. No trimming or editing; mosque ambience retained.
  (CC BY 3.0 permits adaptation with attribution and a changes
  note — this file is that note. It is not a NoDerivatives work.)

## Additional muezzins (22 Dec 2026)

No additional Fajr recording with a clean, verifiable licence was
found; the Fajr adhan remains the Malmö recording above for every
muezzin choice. The selector changes the regular adhan only.
Content was not listened to/transcribed; "full adhan" rests on
source title/description plus plausible duration (ffprobe-verified).
The maintainer should listen before shipping.

### Great Mosque of Makkah — `src/audio/adhan-makkah.mp3`
- Title: "Adhan, Great Mosque of Mecca - Jan 21, 2013"
- Attribution: Seyfula Islam (recorder/uploader; muezzin unnamed)
- Source: https://commons.wikimedia.org/wiki/File:Adhan,_Great_Mosque_of_Mecca_-_Jan_21,_2013.webm
- Licence: CC BY 3.0 (YouTube Creative Commons option, pre-Aug-2025).
  Source page verbatim: "This video, screenshot or audio excerpt was
  released under the Creative Commons license option on YouTube
  until 31 July 2025." … "Attribution: Seyfula Islam"
- Changes: audio extracted from WebM video, converted to MP3 96 kbps.
  No trimming/editing. 2,365,677 bytes, 3:17.

### KLCC Mosque, Kuala Lumpur — `src/audio/adhan-klcc.mp3`
- Title: "Azan Zhur Masjid KLCC" (Dhuhr)
- Source: https://archive.org/details/AzanZhurMasjidKlcc
- Licence: CC0 1.0; item metadata `licenseurl:
  http://creativecommons.org/publicdomain/zero/1.0/`; description
  first-person: "I captured the recording on my iPhone from the
  park-side of the mosque." (birdsong/reverb ambience)
- Changes: format conversion Ogg Vorbis → MP3 96 kbps only.
  2,240,410 bytes, 3:07.

### Asim Javed — `src/audio/adhan-asim-javed.mp3`
- Title: "ICR Friday Prayer 1st Adhan 17th May 2024 … By Asim Javed"
- Source: https://archive.org/details/icr-friday-prayer-1st-adhan-17th-may-2024-9th-dhul-qadah-1445-by-asim-javed
- Licence: CC0 1.0; metadata `licenseurl:
  https://creativecommons.org/publicdomain/zero/1.0/`,
  `creator: Asim Javed` (the caller himself).
- Changes: format conversion FLAC → MP3 96 kbps only.
  2,637,889 bytes, 3:40.
