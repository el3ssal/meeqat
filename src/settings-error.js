'use strict';
/* Error banner for BOTH windows (audit 28; widget round-7
   small): loaded FIRST so it also catches errors in the scripts
   after it (settings: logic/i18n/settings/settings-app; widget:
   logic/calc/i18n/settings/app). External file because
   CSP script-src 'self' blocks inline scripts. Never a silent white
   window: any uncaught error shows the window's banner
   (#settings-error / #widget-error) with its message.
   Round-5 small: the banner speaks the UI language (i18n keys
   settingsError/settingsErrorUnknown in all six languages, read at
   show time so a language switch + refresh() re-renders it),
   auto-dismisses, and dismisses on click instead of staying for
   the whole session. Round-6 small: a script/stylesheet that
   fails to LOAD fires no bubbling window error — only a capture
   phase resource error on the element — so the listener runs in
   capture phase and names the failed file; that banner stays
   until clicked, because a dead settings window must not go
   silent again after 15 s. (If this file itself fails to load
   nothing can report it; it is first and dependency-free.)
   Round-9 small 6: both pages load this file in <head>,
   BEFORE the stylesheet link — at the end of <body> the
   listener registered after the CSS error had already fired,
   so a failed stylesheet never reached the banner. An error
   caught that early is stored and rendered on
   DOMContentLoaded (the banner element does not exist yet),
   and a post-load check names any stylesheet whose sheet
   never arrived, in case the error event was missed.
   The widget banner speaks widgetError, the settings banner
   settingsError. Before i18n loads (or if i18n itself failed)
   the document language is still the Arabic default, so the
   Arabic fallback matches the visible UI.
   Round-14 small: the settings banner is keyboard-dismissible
   like the widget's (round 13 wired only the widget): it is
   focusable (tabindex in settings.html, reasserted in
   render), Escape/Enter/Space while it holds focus dismiss
   it, and focus hands to the settings nav instead of
   dropping to nowhere when it hides under focus. */
(function () {
  var lastMessage = null; // raw detail; null = nothing to show
  var hideTimer = null;
  // Round-8 small: a persistent banner (failed script load =
  // dead window) is sticky — a later non-persistent runtime
  // error (e.g. the ReferenceError the missing script causes)
  // must not replace it and start the 15 s auto-hide that
  // would silence the dead window. Only a click (hide) or a
  // newer persistent error replaces it.
  var persistentShown = false;

  function text(key, fallback) {
    try {
      var lang = document.documentElement.lang || 'ar';
      var I = window.MeeqatI18n;
      if (I && I.STRINGS && I.STRINGS[lang] && I.STRINGS[lang][key]) {
        return I.STRINGS[lang][key];
      }
    } catch (e) { /* fall through to the Arabic default */ }
    return fallback;
  }
  function bannerEl() {
    return document.getElementById('settings-error')
      || document.getElementById('widget-error');
  }
  function render() {
    var banner = bannerEl();
    if (!banner) return;
    // Focusable so keyboard users can reach and dismiss it
    // (round-14 small; settings.html carries tabindex="0",
    // this also covers the widget banner and any page whose
    // markup predates it). Shape unchanged.
    banner.tabIndex = 0;
    if (lastMessage === null) { banner.hidden = true; return; }
    var isWidget = banner.id === 'widget-error';
    banner.textContent = text(isWidget ? 'widgetError' : 'settingsError',
      isWidget ? 'حدث خطأ في الويدجيت' : 'حدث خطأ في نافذة الإعدادات')
      + ': ' + lastMessage;
    banner.hidden = false;
  }
  function hide() {
    var banner = bannerEl();
    var hadFocus = !!(banner && document.activeElement === banner);
    lastMessage = null;
    persistentShown = false;
    if (hideTimer) { clearTimeout(hideTimer); hideTimer = null; }
    render();
    if (hadFocus) {
      // Focus must not drop to nowhere when the banner hides
      // under it (keyboard dismissal, click, or the auto-hide
      // timer): hand it to the settings nav's active section
      // (widget: the settings gear, mirroring app.js).
      var target = null;
      try {
        if (typeof document.querySelector === 'function') {
          target = document.querySelector('#section-nav button.active')
            || document.querySelector('#section-nav button')
            || document.querySelector('#btn-location');
        }
      } catch (e) { target = null; }
      if (target && typeof target.focus === 'function') target.focus();
      else if (banner && typeof banner.blur === 'function') banner.blur();
    }
  }
  function show(message, persistent) {
    if (persistentShown && !persistent) return;
    if (persistent) persistentShown = true;
    lastMessage = message;
    render();
    if (hideTimer) { clearTimeout(hideTimer); hideTimer = null; }
    // Visible long enough to read, never permanent — except a
    // failed script load, which leaves the window dead: that
    // banner stays until the user clicks it away.
    if (!persistent) hideTimer = setTimeout(hide, 15000);
  }
  function unknown() {
    return text('settingsErrorUnknown', 'خطأ غير معروف');
  }
  // Capture phase: resource load errors (script/link) do not
  // bubble, so a bubble-phase window listener never sees them.
  // Runtime errors reach the capture listener too, unchanged.
  window.addEventListener('error', function (event) {
    var target = event && event.target;
    if (target && target !== window && target.tagName) {
      var tag = String(target.tagName).toUpperCase();
      if (tag !== 'SCRIPT' && tag !== 'LINK') return;
      var url = target.src || target.href || '';
      var name = url ? String(url).split('/').pop() : tag.toLowerCase();
      show(name, true);
      return;
    }
    show(event && event.message ? event.message : unknown());
  }, true);
  window.addEventListener('unhandledrejection', function (event) {
    var reason = event && event.reason;
    show(reason && reason.message ? reason.message
      : String(reason || unknown()));
  });
  // Round-9 small 6: post-load stylesheet check. By window
  // load every stylesheet has settled; a link whose sheet is
  // still null failed to load, so name the file in the
  // persistent banner even if its error event was missed.
  function checkStylesheets() {
    if (!document.querySelectorAll) return;
    document.querySelectorAll('link[rel="stylesheet"]')
      .forEach(function (link) {
        if (link.sheet === null) {
          var url = link.href || '';
          show(url ? String(url).split('/').pop() : 'stylesheet',
            true);
        }
      });
  }
  window.addEventListener('load', checkStylesheets);
  // Loaded in <head> (round-9 small 6): an error caught before
  // the banner element was parsed is stored by show() but
  // render() found nothing to paint — repaint once the DOM
  // exists, and run the stylesheet check then too.
  if (document.readyState === 'loading'
      && document.addEventListener) {
    document.addEventListener('DOMContentLoaded', function () {
      render();
      checkStylesheets();
    });
  }
  // Click dismisses; settings-app calls refresh() on language
  // change so a visible banner follows the new UI language.
  document.addEventListener('click', function (event) {
    if (event && event.target
        && (event.target.id === 'settings-error'
          || event.target.id === 'widget-error')) hide();
  });
  // Keyboard dismissal (round-14 small, mirroring the widget
  // banner's round-13 wiring): Escape/Enter/Space while the
  // banner holds focus. Document-level because this file runs
  // before the banner element exists; the target check keeps
  // every other control's keys untouched. On the widget,
  // app.js's own banner handler runs first, stops
  // propagation and calls this same hide() (round-15 small:
  // hiding only the element left lastMessage alive, so a
  // language-change refresh resurrected the banner), so
  // this never double-dismisses there — it is the settings
  // path (and a fallback if app.js failed).
  document.addEventListener('keydown', function (event) {
    if (!event || !event.target
        || (event.target.id !== 'settings-error'
          && event.target.id !== 'widget-error')) return;
    if (event.key !== 'Escape' && event.key !== 'Enter'
        && event.key !== ' ') return;
    if (event.preventDefault) event.preventDefault();
    if (event.stopPropagation) event.stopPropagation();
    hide();
  });
  window.MeeqatSettingsError = {
    show: show, hide: hide, refresh: render
  };
  window.MeeqatWidgetError = window.MeeqatSettingsError;
})();
