/**
 * Feedback reports: a floating button for people who may report. Tapping it reads where they are
 * (page, URL, open dialogs, page text, what's filled in), draws the screen into an image, then opens
 * the report dialog: Bug or Idea, a description, the screenshot, attached pictures and what is sent
 * with it. The app's config sends the report to its own backend.
 *
 * Shared CursorSites pattern: canonical copy in cursor-sites-shared/feedback/, synced into each app
 * by scripts/sync-ui.ps1. Don't edit an app's copy; the app's settings go in window.FeedbackReportConfig
 * (see cursor-sites-shared/feedback/FEEDBACK_REPORT.md), loaded before this script.
 *
 * The report dialog has its own overlay above every other dialog, so the dialog being reported stays
 * open. Escape and Cancel close only the report. The screenshot library (modern-screenshot) loads on
 * first use.
 *
 * Native modal <dialog>s (showModal) sit in the browser's top layer and make the rest of the page
 * inert, so while one is open the button and the report mount inside the topmost one (see host()).
 */
var FeedbackReport = (function () {
  'use strict';

  /* ---------- the app's settings ---------- */

  /** Class names for the dialog's parts. An app maps them onto its own dialog, field and button styles. */
  var DEFAULT_UI = {
    card: 'feedback-dialog__card',
    head: 'feedback-dialog__head',
    title: 'feedback-dialog__title',
    aside: 'feedback-dialog__aside',
    body: 'feedback-dialog__body',
    hint: 'feedback-dialog__hint',
    error: 'feedback-dialog__error',
    actions: 'feedback-dialog__actions',
    field: 'feedback-dialog__field',
    label: 'feedback-dialog__label',
    input: 'feedback-dialog__input',
    button: 'feedback-dialog__btn',
    primary: 'feedback-dialog__btn--primary',
    quiet: 'feedback-dialog__btn--quiet',
    small: 'feedback-dialog__btn--small'
  };

  var CFG = null;
  var UI = null;

  /**
   * window.FeedbackReportConfig: canReport() and submit(payload) are required; the rest are optional.
   * libUrl, logoPng, cachePrefix, accountEvent, ready(), reportsUrl(), openReports(), ui (class names, see DEFAULT_UI).
   * openReports(): when set, the "Your reports" link closes the report and calls it instead of following
   * reportsUrl (for apps whose Reports list is a dialog, not a page).
   */
  function config() {
    if (CFG) return CFG;
    var c = window.FeedbackReportConfig || {};
    CFG = {
      libUrl: c.libUrl || 'assets/js/vendor/modern-screenshot.js',
      logoPng: c.logoPng || 'assets/icons/jpLogo-white-rotated-2000.png',
      cachePrefix: c.cachePrefix || '',
      accountEvent: c.accountEvent || '',
      ready: typeof c.ready === 'function' ? c.ready : null,
      canReport: typeof c.canReport === 'function' ? c.canReport : function () { return false; },
      submit: typeof c.submit === 'function' ? c.submit : function () { return Promise.reject(new Error('Reports are not set up in this app.')); },
      reportsUrl: typeof c.reportsUrl === 'function' ? c.reportsUrl : function () { return ''; },
      openReports: typeof c.openReports === 'function' ? c.openReports : null,
      themed: !!c.ui
    };
    UI = {};
    Object.keys(DEFAULT_UI).forEach(function (k) { UI[k] = (c.ui && c.ui[k]) || DEFAULT_UI[k]; });
    return CFG;
  }

  /* ---------- limits ---------- */

  var MAX_IMAGES = 3;
  var MAX_IMAGE_W = 1280;
  var MAX_IMAGE_H = 2000;
  var TARGET_BYTES = 110 * 1024;
  var MAX_PAGE_TEXT = 50000;
  var MAX_FIELD_VALUE = 2000;
  var MAX_FIELDS = 150;
  var MAX_DESCRIPTION = 5000;
  var CAPTURE_TIMEOUT_MS = 8000;
  /** How long to wait for pictures on screen that are still loading, before copying. */
  var VISIBLE_IMAGES_MS = 3000;
  /**
   * The screenshot library's own media timeout. It waits for every <img> in the page to load, not
   * only those it draws (BGS's leaderboard has over 100 photos in collapsed rows that are still
   * downloading, or never start if lazy), and uses the same timeout to fetch the ones it embeds.
   * Pictures on screen are waited for first (visibleImagesLoaded), and off-screen ones are blanked
   * in the copy, so a short timeout here only cuts that useless wait.
   */
  var LIB_MEDIA_TIMEOUT_MS = 1500;
  var SKIP_CLASSES = ['feedback-fab', 'feedback-dialog', 'working-indicator', 'brief-message'];
  var BLANK_GIF = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';

  var fab = null;
  var overlay = null;
  var busy = false;
  var libPromise = null;
  var extraContext = [];

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  /* ---------- context ---------- */

  function isVisible(el) {
    if (!el || !el.getClientRects().length) return false;
    var cs = getComputedStyle(el);
    return cs.visibility !== 'hidden' && cs.display !== 'none';
  }

  function openDialogs() {
    var list = document.querySelectorAll('[role="dialog"][aria-modal="true"], [role="alertdialog"], dialog[open]');
    var out = [];
    for (var i = 0; i < list.length; i++) {
      var el = list[i];
      if (el.closest('.feedback-dialog') || !isVisible(el)) continue;
      out.push(el);
    }
    return out;
  }

  /**
   * Where the button and the report mount: the topmost open modal <dialog> if there is one (it sits in
   * the top layer and makes everything else inert), otherwise <body>. Both are position: fixed, so
   * they stay in place either way.
   */
  function host() {
    var open = document.querySelectorAll('dialog[open]');
    for (var i = open.length - 1; i >= 0; i--) {
      try {
        if (open[i].matches(':modal')) return open[i];
      } catch (e) {
        return open[i]; // no :modal support: assume the last open dialog is on top
      }
    }
    return document.body;
  }

  /** Keep the button in the current host as modal dialogs open and close. */
  function rehost() {
    // The app closed the dialog the report was in: the report went with it.
    var inside = overlay && overlay.parentNode;
    if (inside && inside !== document.body && inside.tagName === 'DIALOG' && !inside.open) close();
    if (!fab) return;
    var h = host();
    if (fab.parentNode !== h) h.appendChild(fab);
  }

  /** A brief message is appended to <body>; under an open modal dialog it must move into it. */
  function brief(text, anchor, opts) {
    if (!window.BriefMessage) return;
    BriefMessage.show(text, anchor, opts);
    var h = host();
    if (h === document.body) return;
    var msgs = document.body.querySelectorAll(':scope > .brief-message');
    if (msgs.length) h.appendChild(msgs[msgs.length - 1]);
  }

  function dialogTitle(el) {
    var id = el.getAttribute('aria-labelledby');
    var t = id && document.getElementById(id);
    if (t) return t.textContent.trim();
    var h = el.querySelector('h1, h2, h3, [class*="title"]');
    return h ? h.textContent.trim() : (el.getAttribute('aria-label') || '');
  }

  function fieldLabel(el) {
    if (el.labels && el.labels.length) {
      var lab = el.labels[0];
      var span = lab.querySelector('.field__label');
      if (span) return span.textContent.replace(/\s+/g, ' ').trim();
      // A label wrapping a list would read out every option: take its own text only.
      var copy = lab.cloneNode(true);
      copy.querySelectorAll('input, select, textarea, option').forEach(function (n) { n.remove(); });
      var own = copy.textContent.replace(/\s+/g, ' ').trim();
      if (own) return own;
    }
    return el.getAttribute('aria-label') || el.getAttribute('placeholder') || el.name || el.id || el.tagName.toLowerCase();
  }

  function isSecret(el) {
    var type = (el.getAttribute('type') || '').toLowerCase();
    var auto = (el.getAttribute('autocomplete') || '').toLowerCase();
    return type === 'password' || auto.indexOf('password') !== -1 || !!el.closest('[data-feedback-skip]');
  }

  function fieldsIn(root, where, out) {
    var list = root.querySelectorAll('input, select, textarea');
    for (var i = 0; i < list.length && out.length < MAX_FIELDS; i++) {
      var el = list[i];
      var type = (el.getAttribute('type') || el.tagName).toLowerCase();
      if (type === 'hidden' || type === 'submit' || type === 'button' || type === 'reset' || type === 'image') continue;
      if (isSecret(el) || !isVisible(el)) continue;
      var value;
      if (type === 'checkbox') value = el.checked ? 'ticked' : 'not ticked';
      else if (type === 'radio') { if (!el.checked) continue; value = el.value || 'chosen'; }
      else if (type === 'file') {
        if (!el.files || !el.files.length) continue;
        value = Array.prototype.map.call(el.files, function (f) { return f.name; }).join(', ');
      }
      else if (el.tagName === 'SELECT') {
        value = Array.prototype.filter.call(el.options, function (o) { return o.selected; })
          .map(function (o) { return o.textContent.trim(); }).join(', ');
      } else value = el.value;
      out.push({ where: where, label: fieldLabel(el).slice(0, 200), value: String(value == null ? '' : value).slice(0, MAX_FIELD_VALUE) });
    }
  }

  function tidyText(s) {
    return String(s || '').replace(/[ \t ]+/g, ' ').replace(/\s*\n\s*/g, '\n').replace(/\n{2,}/g, '\n').trim();
  }

  /** Everything read at the moment of the tap, before the screen changes. */
  function readContext() {
    var dialogs = openDialogs();
    var main = document.querySelector('main') || document.body;
    var fields = [];
    dialogs.forEach(function (d) { fieldsIn(d, 'dialog: ' + dialogTitle(d), fields); });
    fieldsIn(main, 'page', fields);

    var texts = ['[page]\n' + tidyText(main.innerText)];
    dialogs.forEach(function (d) { texts.push('[dialog: ' + dialogTitle(d) + ']\n' + tidyText(d.innerText)); });
    var pageText = texts.join('\n\n');
    if (pageText.length > MAX_PAGE_TEXT) pageText = pageText.slice(0, MAX_PAGE_TEXT) + '\n[cut at ' + MAX_PAGE_TEXT + ' characters]';

    var extra = {};
    extraContext.forEach(function (fn) {
      try { Object.assign(extra, fn() || {}); } catch (e) { /* a page hook failing must not stop the report */ }
    });

    var standalone = (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) || navigator.standalone === true;
    return {
      page: document.body.getAttribute('data-page') || '',
      url: location.href,
      basics: {
        title: document.title,
        viewport: document.documentElement.clientWidth + 'x' + window.innerHeight,
        devicePixelRatio: window.devicePixelRatio || 1,
        scroll: Math.round(window.scrollX) + ',' + Math.round(window.scrollY),
        installedApp: !!standalone,
        online: navigator.onLine,
        language: navigator.language || '',
        userAgent: navigator.userAgent,
        reportedAt: new Date().toISOString(),
        dialogs: dialogs.map(function (d) { return { title: dialogTitle(d), className: String(d.className || '').slice(0, 120) }; }),
        page: Object.keys(extra).length ? extra : undefined
      },
      fields: fields,
      pageText: pageText
    };
  }

  function appVersion() {
    if (!window.caches || !caches.keys) return Promise.resolve('');
    return caches.keys().then(function (keys) {
      return keys.filter(function (k) { return CFG.cachePrefix && k.indexOf(CFG.cachePrefix) === 0; }).sort().pop() || '';
    }).catch(function () { return ''; });
  }

  /* ---------- screenshot ---------- */

  function loadLib() {
    if (window.modernScreenshot) return Promise.resolve(window.modernScreenshot);
    if (libPromise) return libPromise;
    libPromise = new Promise(function (resolve, reject) {
      var s = document.createElement('script');
      s.src = CFG.libUrl;
      s.onload = function () { window.modernScreenshot ? resolve(window.modernScreenshot) : reject(new Error('Screenshot library missing')); };
      s.onerror = function () { libPromise = null; reject(new Error('Screenshot library failed to load')); };
      document.head.appendChild(s);
    });
    return libPromise;
  }

  function pageBackground() {
    var clear = function (c) { return !c || c === 'transparent' || c === 'rgba(0, 0, 0, 0)'; };
    var b = getComputedStyle(document.body).backgroundColor;
    if (!clear(b)) return b;
    var h = getComputedStyle(document.documentElement).backgroundColor;
    return clear(h) ? '#ffffff' : h;
  }

  function keepNode(node) {
    // The contents of an off-screen item (markLayout) are left out; the item stays, at its size.
    var parent = node.parentElement;
    if (parent && parent.hasAttribute('data-fb-off')) return false;
    if (node.nodeType !== 1 || !node.classList) return true;
    if (node.hasAttribute('data-fb-none')) return false;   // display: none draws nothing
    for (var i = 0; i < SKIP_CLASSES.length; i++) if (node.classList.contains(SKIP_CLASSES[i])) return false;
    return true;
  }

  /** No margin inside el reaches through its top or bottom edge (which a fixed size would lose). */
  function marginsStayInside(el) {
    var edges = [['firstElementChild', 'Top'], ['lastElementChild', 'Bottom']];
    for (var e = 0; e < edges.length; e++) {
      var node = el;
      var cs = getComputedStyle(node);
      while (cs.display !== 'flow-root' && cs.overflow === 'visible' &&
             !parseFloat(cs['padding' + edges[e][1]]) && !parseFloat(cs['border' + edges[e][1] + 'Width'])) {
        node = node[edges[e][0]];
        if (!node) break;
        cs = getComputedStyle(node);
        if (cs.position === 'absolute' || cs.position === 'fixed' || cs.display === 'none') break;
        if (parseFloat(cs['margin' + edges[e][1]])) return false;
        if (/flex|grid|table|inline/.test(cs.display)) break;   // its children's margins stay inside it
      }
    }
    return true;
  }

  /**
   * May el, if it is off screen, be copied as an empty box of its size? Items of flex and grid
   * containers always: their children's margins never collapse through them. Blocks in a block
   * container when no inner margin reaches through their edges.
   */
  function mayEmpty(el, parent) {
    var pd = getComputedStyle(parent).display;
    if (/flex|grid/.test(pd)) return true;
    if (!/^(block|list-item|flow-root)$/.test(pd)) return false;
    var cs = getComputedStyle(el);
    if (!/^(block|list-item|flow-root|flex|grid)$/.test(cs.display) || cs.position !== 'static' || cs.float !== 'none') return false;
    if (/^(flow-root|flex|grid)$/.test(cs.display)) return true;
    return marginsStayInside(el);
  }

  /**
   * Does el's content draw outside its own box? Then el being off screen says nothing about what it
   * shows: Ierne Snooker's bracket track is as wide as its scrolled viewport, and its rounds overflow
   * it sideways, so with the viewport scrolled far right the track is wholly off screen while the
   * round in view is one of its children. Content that a clipping overflow keeps inside doesn't count.
   */
  function spillsOut(el) {
    var cs = getComputedStyle(el);
    var wide = el.scrollWidth > el.clientWidth + 1 && cs.overflowX === 'visible';
    var tall = el.scrollHeight > el.clientHeight + 1 && cs.overflowY === 'visible';
    return wide || tall;
  }

  /**
   * Mark what the copy would get wrong: sticky elements that are stuck (with the offset that puts
   * them where they are on screen), boxes scrolled inside the page (with their scroll offsets),
   * open modal <dialog>s (with their place on screen: the copy is not in the top layer) and items of
   * flex and grid containers (and, where it is safe, blocks) that are wholly off screen (with their size).
   *
   * Off-screen items: the copy keeps each one as an empty box of the same size, so what is on screen
   * stays exactly where it is, but their contents are not copied. Copying is the slow part and grows
   * with the whole page, not the visible part: a long chord strip and beat grid (Stomper) took 5 s
   * to copy in full and under 1 s like this. Only items whose layout a fixed size reproduces are
   * emptied: see mayEmpty().
   *
   * Elements with display: none are left out of the copy altogether: they draw nothing and take no
   * space, but the copy would still clone and style every node inside them. BGS's leaderboard keeps
   * about 19,000 hidden hole-by-hole cells.
   *
   * Pictures wholly off screen keep their size but not their image: the copy would otherwise
   * download and embed every one (BGS's leaderboard has about 60 scorecard photos in table rows,
   * which mayEmpty() can't empty). With both, its capture went from about 40 s to about 1 s.
   */
  function markLayout() {
    var marked = [];
    var dialogs = document.querySelectorAll('dialog[open]');
    for (var d = 0; d < dialogs.length; d++) {
      var modal = false;
      try { modal = dialogs[d].matches(':modal'); } catch (e) { modal = true; }
      if (!modal) continue;
      var r = dialogs[d].getBoundingClientRect();
      dialogs[d].setAttribute('data-fb-modal', [r.left, r.top, r.width, r.height].map(Math.round).join(' '));
      marked.push(dialogs[d]);
    }
    var vw = window.innerWidth;
    var vh = window.innerHeight;
    var lastOff = null;
    var all = document.body.getElementsByTagName('*');
    for (var i = 0; i < all.length; i++) {
      var el = all[i];
      if (lastOff && lastOff.contains(el)) continue;   // inside an emptied item: not copied
      var display = getComputedStyle(el).display;
      if (display === 'none') {
        el.setAttribute('data-fb-none', '');
        marked.push(el);
        lastOff = el;
        continue;
      }
      if (el.tagName === 'IMG') {
        var pic = el.getBoundingClientRect();
        if (pic.bottom < 0 || pic.top > vh || pic.right < 0 || pic.left > vw) {
          var ps = getComputedStyle(el);
          el.setAttribute('data-fb-noimg', ps.width + ' ' + ps.height);
          marked.push(el);
          continue;
        }
      }
      var parent = el.parentElement;
      if (parent && parent !== document.body && el.firstChild && mayEmpty(el, parent)) {
        var box = el.getBoundingClientRect();
        if (box.width && box.height && (box.bottom < 0 || box.top > vh || box.right < 0 || box.left > vw) &&
            !spillsOut(el)) {
          // The layout size (the box on screen is after transforms such as scale), as the element's
          // own box-sizing measures it.
          var cs = getComputedStyle(el);
          el.setAttribute('data-fb-off', cs.width + ' ' + cs.height);
          marked.push(el);
          lastOff = el;
          continue;
        }
      }
      if (el.scrollLeft || el.scrollTop) {
        el.setAttribute('data-fb-scroll', el.scrollLeft + ' ' + el.scrollTop);
        marked.push(el);
      }
      if (getComputedStyle(el).position !== 'sticky') continue;
      var stuck = el.getBoundingClientRect().top;
      var prev = el.style.position;
      el.style.position = 'static';
      var natural = el.getBoundingClientRect().top;
      el.style.position = prev;
      var off = Math.round(stuck - natural);
      if (off) {
        el.setAttribute('data-fb-stick', String(off));
        marked.push(el);
      }
    }
    return marked;
  }

  function unmark(list) {
    list.forEach(function (el) {
      el.removeAttribute('data-fb-stick');
      el.removeAttribute('data-fb-scroll');
      el.removeAttribute('data-fb-modal');
      el.removeAttribute('data-fb-off');
      el.removeAttribute('data-fb-none');
      el.removeAttribute('data-fb-noimg');
    });
  }

  /** Fix the copy: stuck elements, scrolled boxes, and SMIL logos (they restart at an empty frame). */
  function fixClone(root) {
    if (!root.querySelectorAll) return;
    root.querySelectorAll('.jp-logo svg').forEach(function (svg) {
      var img = document.createElement('img');
      img.src = CFG.logoPng;
      img.width = 37;
      img.height = 22;
      img.alt = '';
      svg.replaceWith(img);
    });
    // Modal dialogs: put them where they are on screen, above the page, with a dimmed backdrop.
    root.querySelectorAll('[data-fb-modal]').forEach(function (n) {
      var r = n.getAttribute('data-fb-modal').split(' ');
      n.removeAttribute('data-fb-modal');
      var set = function (k, v) { n.style.setProperty(k, v, 'important'); };
      set('position', 'fixed');
      set('inset', 'auto');
      set('left', r[0] + 'px');
      set('top', r[1] + 'px');
      set('width', r[2] + 'px');
      set('height', r[3] + 'px');
      set('margin', '0');
      set('max-width', 'none');
      set('max-height', 'none');
      set('box-sizing', 'border-box');
      set('z-index', '2147483000');
      set('box-shadow', '0 0 0 200vmax rgba(0, 0, 0, 0.55)');
    });
    // Off-screen items, copied empty: keep them at their size.
    root.querySelectorAll('[data-fb-off]').forEach(function (n) {
      var wh = n.getAttribute('data-fb-off').split(' ');
      n.removeAttribute('data-fb-off');
      var set = function (k, v) { n.style.setProperty(k, v, 'important'); };
      set('width', wh[0]);
      set('min-width', wh[0]);
      set('max-width', wh[0]);
      set('height', wh[1]);
      set('min-height', wh[1]);
      set('max-height', wh[1]);
      set('flex', 'none');
    });
    // Off-screen pictures: a blank of the same size, so the copy doesn't download them (it embeds
    // images after this hook runs, and skips data URLs).
    root.querySelectorAll('img[data-fb-noimg]').forEach(function (img) {
      var wh = img.getAttribute('data-fb-noimg').split(' ');
      img.removeAttribute('data-fb-noimg');
      img.removeAttribute('srcset');
      img.src = BLANK_GIF;
      img.style.setProperty('width', wh[0], 'important');
      img.style.setProperty('height', wh[1], 'important');
    });
    root.querySelectorAll('[data-fb-stick]').forEach(function (n) {
      n.style.setProperty('position', 'relative', 'important');
      n.style.setProperty('top', n.getAttribute('data-fb-stick') + 'px', 'important');
      n.removeAttribute('data-fb-stick');
    });
    root.querySelectorAll('[data-fb-scroll]').forEach(function (box) {
      var xy = box.getAttribute('data-fb-scroll').split(' ');
      box.removeAttribute('data-fb-scroll');
      box.style.setProperty('overflow', 'hidden', 'important');
      var shift = 'translate(' + (-xy[0]) + 'px, ' + (-xy[1]) + 'px)';
      for (var c = box.firstElementChild; c; c = c.nextElementSibling) {
        var t = c.style.transform;
        c.style.setProperty('transform', shift + (t && t !== 'none' ? ' ' + t : ''), 'important');
      }
    });
  }

  function scaled(canvas, factor) {
    var d = document.createElement('canvas');
    d.width = Math.max(1, Math.round(canvas.width * factor));
    d.height = Math.max(1, Math.round(canvas.height * factor));
    d.getContext('2d').drawImage(canvas, 0, 0, d.width, d.height);
    return d;
  }

  /**
   * The canvas as a JPEG data URL of about TARGET_BYTES: at most MAX_IMAGE_W wide and MAX_IMAGE_H
   * tall, quality lowered step by step, and if the lowest quality is still too big, smaller again.
   */
  function canvasToJpeg(canvas) {
    var c = canvas;
    var fit = Math.min(1, MAX_IMAGE_W / c.width, MAX_IMAGE_H / c.height);
    if (fit < 1) c = scaled(c, fit);
    var url = '';
    for (var round = 0; round < 4; round++) {
      for (var q = 0.85; q >= 0.35; q -= 0.1) {
        url = c.toDataURL('image/jpeg', q);
        if ((url.length - 23) * 3 / 4 <= TARGET_BYTES) return url;
      }
      c = scaled(c, 0.8);
    }
    return url;
  }

  /** Resolves when the pictures on screen have loaded (or failed), or after VISIBLE_IMAGES_MS. */
  function visibleImagesLoaded() {
    var vw = window.innerWidth;
    var vh = window.innerHeight;
    var waits = [];
    for (var i = 0; i < document.images.length; i++) {
      var img = document.images[i];
      if (img.complete) continue;
      var r = img.getBoundingClientRect();
      if (!r.width || !r.height || r.bottom < 0 || r.top > vh || r.right < 0 || r.left > vw) continue;
      waits.push(new Promise(function (resolve) {
        img.addEventListener('load', resolve, { once: true });
        img.addEventListener('error', resolve, { once: true });
      }));
    }
    if (!waits.length) return Promise.resolve();
    return Promise.race([
      Promise.all(waits),
      new Promise(function (resolve) { setTimeout(resolve, VISIBLE_IMAGES_MS); })
    ]);
  }

  /** The visible part of the page, any open dialog included, as a JPEG data URL. */
  function captureScreen() {
    var marked = [];
    var lib = null;
    var work = loadLib().then(function (l) {
      lib = l;
      return visibleImagesLoaded();
    }).then(function () {
      marked = markLayout();
      var phone = window.devicePixelRatio > 1 && window.innerWidth < 700;
      return lib.domToCanvas(document.body, {
        scale: phone ? 2 : 1,
        width: document.documentElement.clientWidth,
        height: window.innerHeight,
        backgroundColor: pageBackground(),
        style: { marginTop: (-window.scrollY) + 'px', marginLeft: (-window.scrollX) + 'px' },
        filter: keepNode,
        onCloneNode: fixClone,
        timeout: LIB_MEDIA_TIMEOUT_MS
      });
    }).then(function (canvas) {
      unmark(marked);
      return canvasToJpeg(canvas);
    }, function (err) {
      unmark(marked);
      throw err;
    });
    var timeout = new Promise(function (_, reject) {
      setTimeout(function () { reject(new Error('Capture took too long')); }, CAPTURE_TIMEOUT_MS + 1000);
    });
    return Promise.race([work, timeout]);
  }

  /** An attached picture, shrunk to a JPEG of about TARGET_BYTES. */
  function compressFile(file) {
    return new Promise(function (resolve, reject) {
      var url = URL.createObjectURL(file);
      var img = new Image();
      img.onload = function () {
        URL.revokeObjectURL(url);
        var fit = Math.min(1, MAX_IMAGE_W / img.naturalWidth, MAX_IMAGE_H / img.naturalHeight);
        var w = Math.round(img.naturalWidth * fit);
        var h = Math.round(img.naturalHeight * fit);
        var c = document.createElement('canvas');
        c.width = w;
        c.height = h;
        var g = c.getContext('2d');
        g.fillStyle = '#ffffff';
        g.fillRect(0, 0, w, h);
        g.drawImage(img, 0, 0, w, h);
        resolve(canvasToJpeg(c));
      };
      img.onerror = function () {
        URL.revokeObjectURL(url);
        reject(new Error('That file could not be read as a picture'));
      };
      img.src = url;
    });
  }

  /* ---------- dialog ---------- */

  function close() {
    if (!overlay) return;
    window.removeEventListener('keydown', onKey, true);
    overlay.remove();
    overlay = null;
    document.body.classList.remove('feedback-open');
    if (fab) fab.focus({ preventScroll: true });
  }

  function onKey(ev) {
    if (ev.key !== 'Escape' || !overlay) return;
    if (document.querySelector('.help-popover, .confirm-dialog')) return;
    ev.preventDefault();
    ev.stopPropagation();
    close();
  }

  function detailsHtml(ctx, version) {
    var b = ctx.basics;
    var rows = [
      ['Page', ctx.page || '(none)'],
      ['Address', ctx.url],
      ['Dialog', b.dialogs.length ? b.dialogs.map(function (d) { return d.title || '(untitled)'; }).join(', ') : 'none'],
      ['Version', version || 'unknown'],
      ['Screen', b.viewport + ' at ' + b.devicePixelRatio + 'x' + (b.installedApp ? ', installed app' : '')],
      ['Device', b.userAgent]
    ];
    return '<dl class="feedback-dialog__facts">' + rows.map(function (r) {
      return '<dt>' + esc(r[0]) + '</dt><dd>' + esc(r[1]) + '</dd>';
    }).join('') + '</dl>';
  }

  function openReport(ctx, shot, shotError) {
    var attached = [];   // data URLs
    overlay = document.createElement('div');
    overlay.className = 'feedback-dialog' + (CFG.themed ? '' : ' feedback-dialog--plain');
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-labelledby', 'feedback-dialog-title');
    var fieldCount = ctx.fields.length;
    var reportsUrl = CFG.reportsUrl();
    overlay.innerHTML =
      '<form class="' + UI.card + '" novalidate>' +
      '<div class="' + UI.head + '"><h2 id="feedback-dialog-title" class="' + UI.title + '">Report a bug or idea</h2>' +
      (reportsUrl ? '<div class="' + UI.aside + '"><a href="' + esc(reportsUrl) + '" data-help="feedback.yourReports">Your reports</a></div>' : '') +
      '</div>' +
      '<div class="' + UI.body + '">' +
      '<div class="feedback-dialog__kind" role="radiogroup" aria-label="Kind" data-help="feedback.kind">' +
      '<label><input type="radio" name="kind" value="bug" checked> Bug</label>' +
      '<label><input type="radio" name="kind" value="idea"> Idea</label>' +
      '</div>' +
      '<label class="' + UI.field + '" data-help="feedback.description"><span class="' + UI.label + ' js-fb-label">What happened, and what did you expect?</span>' +
      '<textarea class="' + UI.input + '" name="description" rows="5" maxlength="' + MAX_DESCRIPTION + '" required></textarea></label>' +
      '<div class="feedback-dialog__shots">' +
      (shot
        ? '<figure class="feedback-dialog__shot" data-help="feedback.screenshot">' +
          '<button type="button" class="feedback-dialog__thumb js-fb-enlarge" aria-label="Show the screenshot larger"><img alt="Screenshot of the screen" src="' + shot + '"></button>' +
          '<figcaption><label class="feedback-dialog__tick"><input type="checkbox" name="includeShot" checked> Include screenshot</label></figcaption></figure>'
        : '<p class="' + UI.hint + ' feedback-dialog__noshot">' + esc(shotError ? 'Couldn\'t capture the screen. You can attach a picture.' : 'No screenshot.') + '</p>') +
      '<div class="feedback-dialog__attached js-fb-attached"></div>' +
      '</div>' +
      '<p><button type="button" class="' + UI.button + ' ' + UI.small + ' js-fb-attach" data-help="feedback.attach">Attach a picture</button>' +
      '<input type="file" accept="image/*" multiple hidden class="js-fb-file"></p>' +
      '<label class="feedback-dialog__tick" data-help="feedback.includeText"><input type="checkbox" name="includeText" checked> Text on the page</label>' +
      (fieldCount
        ? '<label class="feedback-dialog__tick" data-help="feedback.includeFields"><input type="checkbox" name="includeFields" checked> What\'s filled in (' + fieldCount + (fieldCount === 1 ? ' field' : ' fields') + ')</label>'
        : '') +
      '<details class="feedback-dialog__details" data-help="feedback.details"><summary>Details sent with it</summary><div class="js-fb-facts">' + detailsHtml(ctx, '') + '</div></details>' +
      '</div>' +
      '<p class="' + UI.error + ' js-fb-error" role="alert" hidden></p>' +
      '<div class="' + UI.actions + '">' +
      '<button type="button" class="' + UI.button + ' ' + UI.quiet + ' js-fb-cancel">Cancel</button>' +
      '<button type="submit" class="' + UI.button + ' ' + UI.primary + ' js-fb-send" data-help="feedback.send">Send report</button>' +
      '</div></form>';
    host().appendChild(overlay);
    document.body.classList.add('feedback-open');

    var form = overlay.querySelector('form');
    var errorEl = overlay.querySelector('.js-fb-error');
    var fileInput = overlay.querySelector('.js-fb-file');
    var attachBtn = overlay.querySelector('.js-fb-attach');
    var sendBtn = overlay.querySelector('.js-fb-send');
    var descLabel = overlay.querySelector('.js-fb-label');
    var desc = form.elements.description;
    var version = '';

    function showError(msg) {
      errorEl.textContent = msg || '';
      errorEl.hidden = !msg;
    }

    function imageCount() {
      return attached.length + (shot && form.elements.includeShot && form.elements.includeShot.checked ? 1 : 0);
    }

    function renderAttached() {
      var box = overlay.querySelector('.js-fb-attached');
      box.innerHTML = attached.map(function (src, i) {
        return '<figure class="feedback-dialog__shot"><img class="feedback-dialog__thumb" alt="Attached picture ' + (i + 1) + '" src="' + src + '">' +
          '<figcaption><button type="button" class="' + UI.button + ' ' + UI.quiet + ' ' + UI.small + '" data-fb-remove="' + i + '">Remove</button></figcaption></figure>';
      }).join('');
      attachBtn.disabled = imageCount() >= MAX_IMAGES;
    }

    appVersion().then(function (v) {
      version = v;
      var facts = overlay && overlay.querySelector('.js-fb-facts');
      if (facts) facts.innerHTML = detailsHtml(ctx, v);
    });

    form.addEventListener('change', function (ev) {
      var t = ev.target;
      if (t.name === 'kind') {
        descLabel.textContent = t.value === 'idea' ? 'What would you like?' : 'What happened, and what did you expect?';
      }
      if (t.name === 'includeShot') renderAttached();
    });
    overlay.querySelector('.js-fb-cancel').addEventListener('click', close);
    var reportsLink = overlay.querySelector('[data-help="feedback.yourReports"]');
    if (reportsLink && CFG.openReports) {
      reportsLink.addEventListener('click', function (ev) {
        ev.preventDefault();
        close();
        CFG.openReports();
      });
    }
    overlay.addEventListener('mousedown', function (ev) { if (ev.target === overlay) close(); });
    overlay.addEventListener('click', function (ev) {
      var big = ev.target.closest('.js-fb-enlarge');
      if (big) big.classList.toggle('is-large');
      var rm = ev.target.closest('[data-fb-remove]');
      if (rm) {
        attached.splice(Number(rm.getAttribute('data-fb-remove')), 1);
        renderAttached();
      }
    });
    attachBtn.addEventListener('click', function () { fileInput.click(); });
    fileInput.addEventListener('change', function () {
      var files = Array.prototype.slice.call(fileInput.files || [], 0, MAX_IMAGES - imageCount());
      fileInput.value = '';
      if (!files.length) return;
      showError('');
      var work = files.reduce(function (p, f) {
        return p.then(function () { return compressFile(f).then(function (u) { attached.push(u); }); });
      }, Promise.resolve());
      if (window.WorkingIndicator) work = WorkingIndicator.withWorking(work, 'Preparing the picture…');
      work.catch(function (err) { showError(err.message); }).then(renderAttached);
    });

    form.addEventListener('submit', function (ev) {
      ev.preventDefault();
      if (sendBtn.disabled) return;
      var text = desc.value.trim();
      if (!text) {
        showError('Describe the bug or idea first.');
        desc.focus();
        return;
      }
      showError('');
      var images = [];
      if (shot && form.elements.includeShot.checked) images.push(shot);
      images = images.concat(attached).slice(0, MAX_IMAGES).map(function (u) { return { base64: u, mimeType: 'image/jpeg' }; });
      var context = Object.assign({}, ctx.basics);
      if (form.elements.includeFields && form.elements.includeFields.checked) context.fields = ctx.fields;
      var payload = {
        kind: form.elements.kind.value,
        description: text,
        page: ctx.page,
        url: ctx.url,
        appVersion: version,
        context: context,
        pageText: form.elements.includeText.checked ? ctx.pageText : '',
        images: images
      };
      sendBtn.disabled = true;
      var work = CFG.submit(payload);
      if (window.WorkingIndicator) work = WorkingIndicator.withWorking(work, 'Sending the report…');
      work.then(function () {
        close();
        brief('Report sent', fab, { durationMs: 1600 });
      }, function (err) {
        showError(err && err.message ? err.message : String(err));
        sendBtn.disabled = false;
      });
    });

    window.addEventListener('keydown', onKey, true);
    setTimeout(function () { desc.focus(); }, 0);
  }

  /* ---------- the button ---------- */

  function start(ev) {
    // Keep the click from the "tap outside closes the menu" handler: an open menu is part of the screen.
    if (ev && ev.stopPropagation) ev.stopPropagation();
    if (busy || overlay) return;
    busy = true;
    var ctx;
    try {
      ctx = readContext();
    } catch (e) {
      busy = false;
      brief('Couldn\'t read the page: ' + e.message, fab);
      return;
    }
    // Show at once that the tap worked (a spinning ring), and let that be painted before the capture
    // keeps the browser busy. The button is left out of the screenshot.
    setBusyLook(true);
    afterPaint(function () {
      var work = captureScreen().then(function (shot) { return { shot: shot }; }, function (err) {
        if (window.console) console.warn('Feedback screenshot failed', err);
        return { shot: '', error: err };
      });
      if (window.WorkingIndicator) work = WorkingIndicator.withWorking(work, 'Capturing the screen…');
      work.then(function (r) {
        busy = false;
        setBusyLook(false);
        openReport(ctx, r.shot, r.error);
      });
    });
  }

  function setBusyLook(on) {
    if (!fab) return;
    fab.classList.toggle('is-busy', on);
    if (on) fab.setAttribute('aria-busy', 'true');
    else fab.removeAttribute('aria-busy');
  }

  /** Run fn once the current changes have been painted. */
  function afterPaint(fn) {
    if (window.requestAnimationFrame) requestAnimationFrame(function () { setTimeout(fn, 0); });
    else setTimeout(fn, 0);
  }

  function refresh() {
    if (fab) fab.hidden = !config().canReport();
  }

  function init() {
    if (fab) return;
    config();
    fab = document.createElement('button');
    fab.type = 'button';
    fab.className = 'feedback-fab';
    fab.hidden = true;
    fab.setAttribute('data-help', 'chrome.feedback');
    fab.setAttribute('aria-label', 'Report a bug or idea');
    fab.title = 'Report a bug or idea';
    fab.innerHTML =
      '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">' +
      '<path d="M4 4h16v11H9l-5 4z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/>' +
      '<path d="M12 7.5v3.5M12 13.2v.3" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';
    fab.addEventListener('click', start);
    document.body.appendChild(fab);
    rehost();
    // Native modal dialogs: follow them into the top layer as they open and close.
    if (window.MutationObserver) {
      new MutationObserver(rehost).observe(document.body, { subtree: true, attributes: true, attributeFilter: ['open'] });
    }
    refresh();
    if (CFG.accountEvent) window.addEventListener(CFG.accountEvent, refresh);
    if (CFG.ready) Promise.resolve(CFG.ready()).then(refresh, function () {});
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();

  return {
    /** Open a report from code (as the button does). */
    open: function () { start(); },
    /** A page adds state that isn't in the URL: fn() returns a small object, sent as context.page. */
    addContext: function (fn) { if (typeof fn === 'function') extraContext.push(fn); },
    refresh: refresh
  };
})();
