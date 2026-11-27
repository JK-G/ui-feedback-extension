// Skrypt izolowany: bufor logów strony, kontekst urządzenia, wybór elementu i fragmentu ekranu,
// pinezka z komentarzem, rejestrowanie kliknięć w trybie ścieżki.
(() => {
  const KEY = '__uifbAgent';
  const alive = () => {
    try {
      return !!(chrome.runtime && chrome.runtime.id);
    } catch (_) {
      return false;
    }
  };
  if (window[KEY] && window[KEY].alive()) return;
  window[KEY] = { alive };

  const MAX_LOGS = 500;
  const logs = [];
  let tracking = false;
  let pending = [];
  let flushTimer = null;
  let cancelActive = null;

  const send = (msg) => {
    if (!alive()) return;
    try {
      chrome.runtime.sendMessage(msg).catch(() => {});
    } catch (_) {}
  };

  // --- Flaga zbierania (panel otwarty) ---------------------------------------------------
  try {
    chrome.storage.local.get('uifbCollect').then((r) => {
      tracking = !!r.uifbCollect;
    });
    chrome.storage.onChanged.addListener((ch, area) => {
      if (area === 'local' && ch.uifbCollect) tracking = !!ch.uifbCollect.newValue;
    });
  } catch (_) {}

  // --- Logi z hook-main.js ----------------------------------------------------
  document.addEventListener('__uifb_log', (e) => {
    let entry;
    try {
      entry = JSON.parse(e.detail);
    } catch (_) {
      return;
    }
    logs.push(entry);
    if (logs.length > MAX_LOGS) logs.shift();
    if (tracking && (entry.level === 'error' || entry.level === 'warn')) {
      pending.push(entry);
      if (!flushTimer) {
        flushTimer = setTimeout(() => {
          flushTimer = null;
          const entries = pending;
          pending = [];
          send({ type: 'uifb:page-logs', entries });
        }, 1000);
      }
    }
  });

  // --- Kliknięcia (tylko przy otwartym panelu, bez wartości pól formularzy) --------
  document.addEventListener(
    'click',
    (e) => {
      if (!tracking || cancelActive) return;
      const target = e.target instanceof Element ? e.target : null;
      if (!target) return;
      const el = target.closest('a,button,[role=button],[role=link],[role=tab],[role=menuitem],input,select,textarea,label,summary,[onclick]') || target;
      send({
        type: 'uifb:page-click',
        click: {
          at: Date.now(),
          url: location.href,
          label: labelOf(el),
          selector: cssPath(el),
          href: el.closest('a') ? el.closest('a').href : undefined,
          x: Math.round(e.clientX),
          y: Math.round(e.clientY),
        },
      });
    },
    true
  );

  // --- Pomocnicze ---------------------------------------------------------------
  function shortDesc(el) {
    const tag = el.tagName.toLowerCase();
    const id = el.id ? '#' + el.id : '';
    const cls = el.classList.length ? '.' + [...el.classList].slice(0, 2).join('.') : '';
    return tag + id + cls;
  }

  function labelOf(el) {
    const tag = el.tagName.toLowerCase();
    const aria = el.getAttribute('aria-label');
    if (aria) return `${tag} "${aria.trim().slice(0, 80)}"`;
    if (tag === 'input' || tag === 'textarea' || tag === 'select') {
      // Nigdy nie zapisujemy wpisanej wartości.
      const name = el.getAttribute('placeholder') || el.getAttribute('name') || el.getAttribute('type') || '';
      return `${tag}${name ? ' [' + name.slice(0, 60) + ']' : ''}`;
    }
    const text = (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim();
    if (text) return `${tag} "${text.slice(0, 80)}"`;
    const alt = el.getAttribute('alt') || el.getAttribute('title');
    return alt ? `${tag} "${alt.slice(0, 80)}"` : shortDesc(el);
  }

  function cssPath(el) {
    if (!(el instanceof Element)) return '';
    const parts = [];
    let node = el;
    while (node && node.nodeType === 1 && parts.length < 6) {
      if (node.id && document.querySelectorAll('#' + CSS.escape(node.id)).length === 1) {
        parts.unshift('#' + CSS.escape(node.id));
        break;
      }
      let part = node.tagName.toLowerCase();
      const parent = node.parentElement;
      if (parent) {
        const same = [...parent.children].filter((c) => c.tagName === node.tagName);
        if (same.length > 1) part += `:nth-of-type(${same.indexOf(node) + 1})`;
      }
      parts.unshift(part);
      node = parent;
    }
    return parts.join(' > ');
  }

  function afterPaint() {
    return new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 40))));
  }

  function browserInfo() {
    const uad = navigator.userAgentData;
    const brands = uad && uad.brands ? uad.brands.filter((b) => !/not.?a.?brand/i.test(b.brand)).map((b) => `${b.brand} ${b.version}`) : [];
    return {
      userAgent: navigator.userAgent,
      brands,
      platform: (uad && uad.platform) || navigator.platform,
      mobile: uad ? uad.mobile : /Mobi/i.test(navigator.userAgent),
    };
  }

  function getContext(opts = {}) {
    const nav = performance.getEntriesByType('navigation')[0];
    const resources = performance.getEntriesByType('resource');
    const conn = navigator.connection;
    const counts = { error: 0, warn: 0, network: 0, exception: 0 };
    for (const l of logs) {
      if (l.level === 'error') counts.error++;
      if (l.level === 'warn') counts.warn++;
      if (l.kind === 'network') counts.network++;
      if (l.kind === 'exception' || l.kind === 'promise') counts.exception++;
    }
    const ctx = {
      url: location.href,
      title: document.title,
      capturedAt: new Date().toISOString(),
      device: {
        ...browserInfo(),
        language: navigator.language,
        languages: navigator.languages ? [...navigator.languages] : [],
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        devicePixelRatio: window.devicePixelRatio,
        screen: {
          width: screen.width,
          height: screen.height,
          availWidth: screen.availWidth,
          availHeight: screen.availHeight,
          orientation: screen.orientation ? screen.orientation.type : undefined,
        },
        viewport: { width: window.innerWidth, height: window.innerHeight },
        touchPoints: navigator.maxTouchPoints,
        colorScheme: matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light',
        reducedMotion: matchMedia('(prefers-reduced-motion: reduce)').matches,
        cpuCores: navigator.hardwareConcurrency,
        memoryGB: navigator.deviceMemory,
        online: navigator.onLine,
        connection: conn ? { effectiveType: conn.effectiveType, downlinkMbps: conn.downlink, rttMs: conn.rtt, saveData: conn.saveData } : undefined,
      },
      page: {
        documentSize: {
          width: document.documentElement.scrollWidth,
          height: document.documentElement.scrollHeight,
        },
        scroll: { x: Math.round(window.scrollX), y: Math.round(window.scrollY) },
        lang: document.documentElement.lang || undefined,
        referrer: document.referrer || undefined,
        readyState: document.readyState,
        domNodes: document.getElementsByTagName('*').length,
        timing: nav
          ? {
              type: nav.type,
              ttfbMs: Math.round(nav.responseStart),
              domContentLoadedMs: Math.round(nav.domContentLoadedEventEnd),
              loadMs: Math.round(nav.loadEventEnd),
              transferKB: Math.round((nav.transferSize || 0) / 1024),
            }
          : undefined,
        resources: {
          count: resources.length,
          transferKB: Math.round(resources.reduce((s, r) => s + (r.transferSize || 0), 0) / 1024),
        },
        jsHeapMB: performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1048576) : undefined,
      },
      counts,
    };
    if (!opts.light) ctx.logs = logs.slice();
    return ctx;
  }

  function makeHost(interactive) {
    const host = document.createElement('uifb-overlay');
    host.style.cssText = `all: initial; position: fixed; inset: 0; z-index: 2147483647; pointer-events: ${interactive ? 'auto' : 'none'}; cursor: ${interactive ? 'crosshair' : 'default'};`;
    const root = host.attachShadow({ mode: 'closed' });
    // Otwarte okno modalne (<dialog>) wyłącza wszystko poza sobą: nakładka poza nim nie przyjmuje
    // kliknięć ani fokusu, więc musi trafić do jego środka.
    let parent = document.documentElement;
    try {
      const modals = document.querySelectorAll('dialog:modal');
      if (modals.length) parent = modals[modals.length - 1];
    } catch (_) {}
    parent.appendChild(host);
    // Warstwa wierzchnia: nad oknami modalnymi i popoverami strony, niezależnie od z-index i transformacji.
    try {
      host.popover = 'manual';
      host.showPopover();
    } catch (_) {
      host.removeAttribute('popover');
    }
    return { host, root };
  }

  const HINT_CSS = `.hint{position:fixed;top:12px;left:50%;transform:translateX(-50%);background:#111;color:#fff;font:13px/1.4 system-ui,-apple-system,sans-serif;padding:8px 14px;border-radius:999px;box-shadow:0 6px 20px rgba(0,0,0,.25);pointer-events:none;white-space:nowrap}`;

  // Wycinek zrzutu dla pinezki: wokół małego elementu albo wokół wskazanego punktu.
  // Te same reguły co pinImage() w sidepanel/sidepanel.js, tutaj do podglądu na stronie.
  function pinCrop(point, r) {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const byElement = r.width > 0 && r.height > 0 && r.width <= vw * 0.6 && r.height <= vh * 0.6;
    const width = Math.min(byElement ? Math.max(360, r.width + 112) : 520, vw);
    const height = Math.min(byElement ? Math.max(240, r.height + 112) : 360, vh);
    const cx = byElement ? r.left + r.width / 2 : point.x;
    const cy = byElement ? r.top + r.height / 2 : point.y;
    return { byElement, x: Math.max(0, Math.min(cx - width / 2, vw - width)), y: Math.max(0, Math.min(cy - height / 2, vh - height)), width, height };
  }

  // --- Oznaczanie elementu -------------------------------------------------------
  // pin = true: ten sam wybór, ale wynik zawiera też kliknięty punkt (pinezka z komentarzem),
  // a przerywana ramka pokazuje wycinek, który trafi do zrzutu.
  function pickElement(pin = false) {
    return new Promise((resolve) => {
      const { host, root } = makeHost(false);
      root.innerHTML = `<style>
        .box{position:fixed;border:2px solid #111;outline:1px solid #fff;background:rgba(0,0,0,.08);border-radius:3px;pointer-events:none;display:none}
        .crop{position:fixed;box-sizing:border-box;border:2px dashed #111;outline:1px solid rgba(255,255,255,.9);border-radius:4px;box-shadow:0 0 0 100vmax rgba(0,0,0,.18);pointer-events:none;display:none}
        .tag{position:fixed;background:#111;color:#fff;font:12px/1.4 ui-monospace,Menlo,monospace;padding:2px 6px;border-radius:4px;pointer-events:none;white-space:nowrap;display:none}
        ${HINT_CSS}
      </style><div class="crop"></div><div class="box"></div><div class="tag"></div><div class="hint">${pin ? 'Kliknij miejsce, które chcesz skomentować. Ramka pokazuje zrzut. Esc anuluje.' : 'Kliknij element, który chcesz oznaczyć. Esc anuluje.'}</div>`;
      const box = root.querySelector('.box');
      const crop = root.querySelector('.crop');
      const tag = root.querySelector('.tag');
      let current = null;

      const draw = (el, point) => {
        const r = el.getBoundingClientRect();
        const c = pin ? pinCrop(point, r) : null;
        // Duży element przy pinezce: zrzut obejmie tylko okolicę punktu, więc obrys elementu by mylił.
        const outlined = !c || c.byElement;
        if (outlined) Object.assign(box.style, { display: 'block', left: r.left + 'px', top: r.top + 'px', width: r.width + 'px', height: r.height + 'px' });
        else box.style.display = 'none';
        if (c) Object.assign(crop.style, { display: 'block', left: c.x + 'px', top: c.y + 'px', width: c.width + 'px', height: c.height + 'px' });
        const a = outlined ? { x: r.left, y: r.top, bottom: r.bottom } : { x: c.x, y: c.y, bottom: c.y + c.height };
        tag.textContent = outlined ? `${shortDesc(el)}  ${Math.round(r.width)}×${Math.round(r.height)}` : `wycinek ${Math.round(c.width)}×${Math.round(c.height)}`;
        Object.assign(tag.style, { display: 'block', left: Math.max(4, a.x) + 'px', top: (a.y > 26 ? a.y - 24 : a.bottom + 4) + 'px' });
      };
      const onMove = (e) => {
        const el = document.elementFromPoint(e.clientX, e.clientY);
        if (!el || el === host) return;
        current = el;
        draw(el, { x: e.clientX, y: e.clientY });
      };
      const block = (e) => {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
      };
      const onClick = (e) => {
        block(e);
        finish(current || document.elementFromPoint(e.clientX, e.clientY), { x: e.clientX, y: e.clientY });
      };
      const onKey = (e) => {
        if (e.key === 'Escape') {
          block(e);
          finish(null);
        }
      };
      const blockers = ['mousedown', 'mouseup', 'pointerdown', 'pointerup', 'auxclick', 'dblclick'];

      function cleanup() {
        window.removeEventListener('mousemove', onMove, true);
        window.removeEventListener('click', onClick, true);
        window.removeEventListener('keydown', onKey, true);
        blockers.forEach((t) => window.removeEventListener(t, block, true));
        host.remove();
        cancelActive = null;
      }
      function finish(el, point) {
        cleanup();
        if (!el) return resolve(null);
        const info = describeElement(el);
        afterPaint().then(() => resolve(pin ? { point, element: info } : info));
      }

      window.addEventListener('mousemove', onMove, true);
      window.addEventListener('click', onClick, true);
      window.addEventListener('keydown', onKey, true);
      blockers.forEach((t) => window.addEventListener(t, block, true));
      cancelActive = () => finish(null);
    });
  }

  function describeElement(el) {
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    const attrs = {};
    for (const name of ['id', 'class', 'href', 'src', 'alt', 'name', 'type', 'role', 'aria-label', 'placeholder', 'title', 'data-testid']) {
      const v = el.getAttribute(name);
      if (v) attrs[name] = v.slice(0, 200);
    }
    const isField = /^(input|textarea|select)$/i.test(el.tagName);
    return {
      selector: cssPath(el),
      tag: el.tagName.toLowerCase(),
      label: labelOf(el),
      text: isField ? undefined : (el.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 300) || undefined,
      attributes: attrs,
      rect: { x: r.left, y: r.top, width: r.width, height: r.height },
      styles: {
        display: cs.display,
        position: cs.position,
        fontFamily: cs.fontFamily,
        fontSize: cs.fontSize,
        fontWeight: cs.fontWeight,
        lineHeight: cs.lineHeight,
        color: cs.color,
        backgroundColor: cs.backgroundColor,
        padding: cs.padding,
        margin: cs.margin,
        border: cs.border,
        borderRadius: cs.borderRadius,
        zIndex: cs.zIndex,
        opacity: cs.opacity,
      },
      viewport: { width: window.innerWidth, height: window.innerHeight },
      devicePixelRatio: window.devicePixelRatio,
      url: location.href,
      title: document.title,
    };
  }

  // --- Pinezka: komentarz przy klikniętym punkcie ------------------------------------
  // Zrzut jest już zrobiony przez panel, więc dymek może zasłaniać stronę.
  function pinComment(point) {
    return new Promise((resolve) => {
      const { host, root } = makeHost(true);
      host.style.cursor = 'default';
      const W = 280;
      root.innerHTML = `<style>
        .pin{position:fixed;width:20px;height:20px;margin:-10px 0 0 -10px;box-sizing:border-box;border-radius:50%;border:2.5px solid #111;background:rgba(0,0,0,.12);box-shadow:0 0 0 2px #fff,0 2px 8px rgba(0,0,0,.35);pointer-events:none}
        .bubble{position:fixed;width:${W}px;box-sizing:border-box;background:#fff;color:#18181b;border-radius:10px;padding:8px;box-shadow:0 8px 28px rgba(0,0,0,.3);font:13px/1.4 system-ui,-apple-system,"Segoe UI",sans-serif}
        textarea{display:block;width:100%;box-sizing:border-box;min-height:54px;resize:none;border:1px solid #d4d4d8;border-radius:6px;padding:6px 8px;font:inherit;color:inherit;background:#fff;outline:none}
        textarea:focus{border-color:#111}
        .row{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-top:6px}
        .keys{font-size:11px;color:#6b6b70}
        button{font:inherit;font-weight:600;color:#fff;background:#111;border:none;border-radius:6px;padding:5px 12px;cursor:pointer}
      </style><div class="pin"></div><div class="bubble"><textarea rows="2" placeholder="Komentarz do tego miejsca"></textarea><div class="row"><span class="keys">Enter dodaje · Esc anuluje</span><button type="button">Dodaj</button></div></div>`;
      const pin = root.querySelector('.pin');
      const bubble = root.querySelector('.bubble');
      const ta = root.querySelector('textarea');
      Object.assign(pin.style, { left: point.x + 'px', top: point.y + 'px' });
      bubble.style.left = Math.max(8, Math.min(point.x + 16, window.innerWidth - W - 8)) + 'px';
      if (point.y + 150 < window.innerHeight) bubble.style.top = point.y + 16 + 'px';
      else bubble.style.bottom = window.innerHeight - point.y + 16 + 'px';

      const submit = () => {
        const text = ta.value.trim();
        if (!text) return ta.focus();
        finish(text);
      };
      // Wszystko, co dzieje się w dymku, obsługujemy na window w fazie capture, czyli zanim zobaczy to
      // kod strony. Strony z pułapką fokusu, własnymi skrótami albo polem, które po utracie fokusu
      // samo go odzyskuje, inaczej blokują wpisanie komentarza.
      const button = root.querySelector('button');
      const onKey = (e) => {
        if (e.type === 'keydown' && e.key === 'Escape') {
          e.preventDefault();
          e.stopImmediatePropagation();
          return finish(null);
        }
        if (e.target !== host) return;
        e.stopImmediatePropagation();
        if (e.type === 'keydown' && e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
          e.preventDefault();
          submit();
        }
      };
      const onPointer = (e) => {
        if (e.target !== host) return;
        e.stopImmediatePropagation();
        const inner = root.elementFromPoint(e.clientX, e.clientY);
        if (e.type === 'mousedown' && !(inner && bubble.contains(inner))) {
          e.preventDefault();
          ta.focus();
        }
        if (e.type === 'click' && inner === button) submit();
      };
      // Limit chroni przed pętlą ze stroną, która co chwilę sama ustawia fokus.
      let refocusLeft = 40;
      const onFocus = (e) => {
        if (e.target === window || e.target === document) return;
        e.stopImmediatePropagation();
        const leaving = e.type === 'blur' || e.type === 'focusout';
        if (e.target === host || leaving) return;
        if (refocusLeft-- > 0) setTimeout(() => host.isConnected && ta.focus(), 0);
      };
      const shield = (e) => {
        if (e.target === host) e.stopImmediatePropagation();
      };
      const listeners = [
        [['keydown', 'keyup', 'keypress'], onKey],
        [['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'click', 'dblclick', 'auxclick', 'contextmenu'], onPointer],
        [['focus', 'focusin', 'blur', 'focusout'], onFocus],
        [['beforeinput', 'input', 'paste', 'copy', 'cut', 'compositionstart', 'compositionupdate', 'compositionend'], shield],
      ];

      // Strona nie widziała utraty fokusu, więc po zamknięciu dymka oddajemy go tam, gdzie był.
      const prevFocus = document.activeElement;

      function finish(text) {
        listeners.forEach(([types, fn]) => types.forEach((t) => window.removeEventListener(t, fn, true)));
        host.remove();
        cancelActive = null;
        try {
          if (prevFocus && prevFocus !== document.body && prevFocus.isConnected) prevFocus.focus({ preventScroll: true });
        } catch (_) {}
        resolve(text == null ? null : { text });
      }

      listeners.forEach(([types, fn]) => types.forEach((t) => window.addEventListener(t, fn, true)));
      cancelActive = () => finish(null);
      ta.focus();
      requestAnimationFrame(() => host.isConnected && ta.focus());
    });
  }

  // --- Zaznaczanie fragmentu --------------------------------------------------------
  function selectArea() {
    return new Promise((resolve) => {
      const { host, root } = makeHost(true);
      root.innerHTML = `<style>
        .dim{position:fixed;inset:0;background:rgba(0,0,0,.28)}
        .sel{position:fixed;border:2px solid #fff;outline:1px solid #111;box-shadow:0 0 0 100vmax rgba(0,0,0,.38);display:none}
        .size{position:fixed;background:#111;color:#fff;font:12px/1.4 ui-monospace,Menlo,monospace;padding:2px 6px;border-radius:4px;display:none}
        ${HINT_CSS}
      </style><div class="dim"></div><div class="sel"></div><div class="size"></div><div class="hint">Przeciągnij, aby zaznaczyć fragment. Esc anuluje.</div>`;
      const dim = root.querySelector('.dim');
      const sel = root.querySelector('.sel');
      const size = root.querySelector('.size');
      const hint = root.querySelector('.hint');
      let start = null;
      let rect = null;

      const onDown = (e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        start = { x: e.clientX, y: e.clientY };
        dim.style.display = 'none';
        hint.style.display = 'none';
      };
      const onMove = (e) => {
        if (!start) return;
        const x = Math.min(start.x, e.clientX);
        const y = Math.min(start.y, e.clientY);
        const w = Math.abs(e.clientX - start.x);
        const h = Math.abs(e.clientY - start.y);
        rect = { x, y, width: w, height: h };
        Object.assign(sel.style, { display: 'block', left: x + 'px', top: y + 'px', width: w + 'px', height: h + 'px' });
        size.textContent = `${Math.round(w)}×${Math.round(h)}`;
        Object.assign(size.style, { display: 'block', left: x + 'px', top: (y > 24 ? y - 22 : y + h + 4) + 'px' });
      };
      const onUp = () => {
        if (!start) return;
        start = null;
        finish(rect && rect.width > 4 && rect.height > 4 ? rect : null);
      };
      const onKey = (e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          finish(null);
        }
      };

      function cleanup() {
        host.removeEventListener('pointerdown', onDown, true);
        window.removeEventListener('pointermove', onMove, true);
        window.removeEventListener('pointerup', onUp, true);
        window.removeEventListener('keydown', onKey, true);
        host.remove();
        cancelActive = null;
      }
      function finish(r) {
        cleanup();
        if (!r) return resolve(null);
        afterPaint().then(() =>
          resolve({ rect: r, viewport: { width: window.innerWidth, height: window.innerHeight }, devicePixelRatio: window.devicePixelRatio, url: location.href, title: document.title })
        );
      }

      host.addEventListener('pointerdown', onDown, true);
      window.addEventListener('pointermove', onMove, true);
      window.addEventListener('pointerup', onUp, true);
      window.addEventListener('keydown', onKey, true);
      cancelActive = () => finish(null);
    });
  }

  // --- Narzędziownik: przytrzymany prawy przycisk -------------------------------------
  // Sekunda trzymania (pierścień przy kursorze pokazuje odliczanie) otwiera listę narzędzi. Dla wybranej
  // pozycji strona pokazuje, co narzędzie obejmie. Puszczenie przycisku uruchamia narzędzie w panelu,
  // a Pinezka i Element biorą od razu wskazane miejsce. Kółko w trakcie trzymania otwiera listę od razu.
  // Działa tam, gdzie menu kontekstowe otwiera się po puszczeniu przycisku (Windows).
  // Bez „Nagraj”: wybór ekranu do nagrania wymaga kliknięcia w samym panelu.
  const MENU_TOOLS = [
    ['pin', 'Pinezka'],
    ['element', 'Element'],
    ['area', 'Fragment'],
    ['visible', 'Ekran'],
    ['full', 'Cała strona'],
  ];
  const HOLD_MS = 1000;
  const RING_DELAY_MS = 180; // zwykły prawy klik nie pokazuje pierścienia
  const HOLD_SLOP = 8; // ruch kursora o więcej pikseli przerywa odliczanie
  const MENU_W = 216;

  let gesture = null; // { x, y, ringTimer, openTimer, ringHost, menu: null | { host, parts, items, index, el } }
  let blockContextMenu = false;
  let lastMenuStep = 0;

  const swallow = (e) => {
    e.preventDefault();
    e.stopImmediatePropagation();
  };

  function beginGesture(x, y) {
    endGesture();
    gesture = { x, y, ringHost: null, menu: null, ringTimer: 0, openTimer: 0 };
    gesture.ringTimer = setTimeout(showHoldRing, RING_DELAY_MS);
    gesture.openTimer = setTimeout(openToolMenu, HOLD_MS);
    // Blokujący nasłuch kółka jest podpięty tylko na czas trzymania prawego przycisku,
    // żeby nie spowalniać zwykłego przewijania stron.
    window.addEventListener('wheel', onGestureWheel, { capture: true, passive: false });
    window.addEventListener('mousemove', onGestureMove, true);
    window.addEventListener('keydown', onGestureKey, true);
  }

  // Kończy gest. Zwraca wybór, jeśli lista była otwarta: { tool, point, el }.
  function endGesture() {
    if (!gesture) return null;
    const g = gesture;
    gesture = null;
    clearTimeout(g.ringTimer);
    clearTimeout(g.openTimer);
    if (g.ringHost) g.ringHost.remove();
    window.removeEventListener('wheel', onGestureWheel, true);
    window.removeEventListener('mousemove', onGestureMove, true);
    window.removeEventListener('keydown', onGestureKey, true);
    if (!g.menu) return null;
    g.menu.host.remove();
    return { tool: MENU_TOOLS[g.menu.index][0], point: { x: g.x, y: g.y }, el: g.menu.el };
  }

  function showHoldRing() {
    if (!gesture || gesture.menu) return;
    const { host, root } = makeHost(false);
    gesture.ringHost = host;
    const ms = HOLD_MS - RING_DELAY_MS;
    root.innerHTML = `<style>
      svg{position:fixed;left:${gesture.x - 20}px;top:${gesture.y - 20}px;width:40px;height:40px;transform:rotate(-90deg);filter:drop-shadow(0 1px 3px rgba(0,0,0,.35));animation:in .12s ease-out}
      circle{fill:none;stroke-linecap:round}
      .bg{stroke:rgba(255,255,255,.92);stroke-width:6}
      .fg{stroke:#111;stroke-width:3.5;stroke-dasharray:100;stroke-dashoffset:100;animation:fill ${ms}ms linear forwards}
      @keyframes fill{to{stroke-dashoffset:0}}
      @keyframes in{from{opacity:0;transform:rotate(-90deg) scale(.6)}}
    </style><svg viewBox="0 0 40 40"><circle class="bg" cx="20" cy="20" r="15"/><circle class="fg" cx="20" cy="20" r="15" pathLength="100"/></svg>`;
  }

  function openToolMenu() {
    if (!gesture || gesture.menu) return;
    clearTimeout(gesture.ringTimer);
    clearTimeout(gesture.openTimer);
    if (gesture.ringHost) gesture.ringHost.remove();
    gesture.ringHost = null;
    // Element pod wskazanym punktem (nasze nakładki nie łapią kursora, więc to element strony).
    const el = document.elementFromPoint(gesture.x, gesture.y) || document.documentElement;
    const { host, root } = makeHost(false);
    root.innerHTML = `<style>
      .dim{position:fixed;inset:0;background:rgba(0,0,0,.28);display:none}
      .crop{position:fixed;box-sizing:border-box;border:2px dashed #111;outline:1px solid rgba(255,255,255,.9);border-radius:4px;box-shadow:0 0 0 100vmax rgba(0,0,0,.24);display:none}
      .el{position:fixed;box-sizing:border-box;border:2px solid #111;outline:1px solid #fff;border-radius:3px;display:none}
      .el.spot{box-shadow:0 0 0 100vmax rgba(0,0,0,.32)}
      .frame{position:fixed;inset:0;box-sizing:border-box;border:4px solid #111;box-shadow:inset 0 0 0 1px #fff;display:none}
      .frame.more-up{border-top-style:dashed}
      .frame.more-down{border-bottom-style:dashed}
      .dot{position:fixed;width:20px;height:20px;margin:-10px 0 0 -10px;box-sizing:border-box;border-radius:50%;border:2.5px solid #111;background:rgba(0,0,0,.12);box-shadow:0 0 0 2px #fff,0 2px 8px rgba(0,0,0,.35);display:none}
      .menu{position:fixed;width:${MENU_W}px;box-sizing:border-box;background:#111;color:#fff;border-radius:10px;padding:6px;box-shadow:0 8px 28px rgba(0,0,0,.35);font:13px/1.4 system-ui,-apple-system,"Segoe UI",sans-serif;animation:pop .12s ease-out}
      .item{padding:5px 10px;border-radius:6px}
      .item.on{background:#fff;color:#111;font-weight:600}
      .desc{margin-top:4px;padding:7px 10px 4px;border-top:1px solid rgba(255,255,255,.18);font-size:12px;min-height:34px;overflow-wrap:anywhere}
      .foot{padding:2px 10px 3px;font-size:11px;opacity:.6}
      @keyframes pop{from{opacity:0;transform:scale(.94)}}
    </style><div class="dim"></div><div class="crop"></div><div class="el"></div><div class="frame"></div><div class="dot"></div>
    <div class="menu">${MENU_TOOLS.map(([, label]) => `<div class="item">${label}</div>`).join('')}<div class="desc"></div><div class="foot">Wybierz kółkiem albo ruchem myszy. Puść przycisk, aby użyć. Esc anuluje.</div></div>`;
    const parts = {};
    for (const name of ['dim', 'crop', 'el', 'frame', 'dot', 'menu', 'desc']) parts[name] = root.querySelector('.' + name);

    // Lista staje obok wskazanego elementu, żeby go nie zasłaniać. Gdy element jest duży, obok kursora.
    const vw = window.innerWidth;
    const r = el.getBoundingClientRect();
    let left = gesture.x + 14;
    if (pinCrop(gesture, r).byElement) {
      if (r.right + 12 + MENU_W <= vw - 8 && r.right - gesture.x <= 220) left = r.right + 12;
      else if (r.left - 12 - MENU_W >= 8 && gesture.x - r.left <= 220) left = r.left - 12 - MENU_W;
    }
    if (left + MENU_W > vw - 8) left = gesture.x - 14 - MENU_W;
    parts.menu.style.left = Math.max(8, left) + 'px';

    gesture.menu = { host, parts, items: [...root.querySelectorAll('.item')], index: 0, el };
    blockContextMenu = true;
    drawToolMenu();
    // Wysokość z zapasem na najdłuższy opis, żeby lista nie wyszła poza okno.
    parts.menu.style.top = Math.max(8, Math.min(gesture.y - 16, window.innerHeight - parts.menu.offsetHeight - 26)) + 'px';
  }

  // Zaznaczona pozycja i podgląd tego, co narzędzie obejmie.
  function drawToolMenu() {
    const m = gesture.menu;
    const p = m.parts;
    m.items.forEach((el, i) => el.classList.toggle('on', i === m.index));
    const tool = MENU_TOOLS[m.index][0];
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const r = m.el.getBoundingClientRect();
    const size = (w, h) => `${Math.round(w)}×${Math.round(h)}`;
    const place = (node, b) => Object.assign(node.style, { display: 'block', left: b.x + 'px', top: b.y + 'px', width: b.width + 'px', height: b.height + 'px' });
    const elBox = { x: r.left, y: r.top, width: r.width, height: r.height };
    for (const name of ['dim', 'crop', 'el', 'frame', 'dot']) p[name].style.display = 'none';
    p.el.classList.remove('spot');
    p.frame.classList.remove('more-up', 'more-down');

    let text;
    if (tool === 'pin') {
      const c = pinCrop(gesture, r);
      place(p.crop, c);
      if (c.byElement) place(p.el, elBox);
      Object.assign(p.dot.style, { display: 'block', left: gesture.x + 'px', top: gesture.y + 'px' });
      text = c.byElement ? `Wycinek z elementem ${shortDesc(m.el)} i Twój komentarz.` : `Wycinek ${size(c.width, c.height)} wokół tego punktu i Twój komentarz.`;
    } else if (tool === 'element') {
      place(p.el, elBox);
      p.el.classList.add('spot');
      text = `Zrzut ekranu z oznaczonym ${shortDesc(m.el)} (${size(r.width, r.height)}).`;
    } else if (tool === 'area') {
      p.dim.style.display = 'block';
      text = 'Po puszczeniu przycisku przeciągnij prostokąt.';
    } else if (tool === 'visible') {
      p.frame.style.display = 'block';
      text = `Zrzut widocznej części strony (${size(vw, vh)}).`;
    } else {
      const de = document.documentElement;
      const up = window.scrollY > 1;
      const downMore = window.scrollY + vh < de.scrollHeight - 1;
      p.frame.style.display = 'block';
      p.frame.classList.toggle('more-up', up);
      p.frame.classList.toggle('more-down', downMore);
      text = `Zrzut całej strony (${size(de.scrollWidth, de.scrollHeight)})${up || downMore ? ', także tego, czego teraz nie widać' : ''}.`;
    }
    p.desc.textContent = text;
  }

  function onGestureKey(e) {
    if (e.key !== 'Escape' || !gesture) return;
    if (gesture.menu) swallow(e);
    endGesture();
  }

  function onGestureWheel(e) {
    if (!gesture) return;
    if (!gesture.menu && !(e.buttons & 2)) return;
    swallow(e);
    const now = Date.now();
    if (now - lastMenuStep < 70) return;
    lastMenuStep = now;
    if (!gesture.menu) return openToolMenu();
    const m = gesture.menu;
    const n = MENU_TOOLS.length;
    m.index = (m.index + (e.deltaY > 0 ? 1 : -1) + n) % n;
    drawToolMenu();
  }

  function onGestureMove(e) {
    if (!gesture) return;
    // Przycisk puszczony poza stroną (np. nad panelem): nie zostawiamy otwartej listy.
    if (!(e.buttons & 2)) return void endGesture();
    const m = gesture.menu;
    if (!m) {
      if (Math.hypot(e.clientX - gesture.x, e.clientY - gesture.y) > HOLD_SLOP) endGesture();
      return;
    }
    const i = m.items.findIndex((el) => {
      const b = el.getBoundingClientRect();
      return e.clientX >= b.left && e.clientX <= b.right && e.clientY >= b.top && e.clientY <= b.bottom;
    });
    if (i >= 0 && i !== m.index) {
      m.index = i;
      drawToolMenu();
    }
  }

  window.addEventListener(
    'mousedown',
    (e) => {
      if (e.button !== 2) return;
      blockContextMenu = false;
      if (!tracking || cancelActive || !alive()) return;
      beginGesture(e.clientX, e.clientY);
    },
    true
  );
  window.addEventListener(
    'mouseup',
    (e) => {
      if (e.button !== 2) return;
      const picked = endGesture();
      if (!picked) return;
      swallow(e);
      const msg = { type: 'uifb:run-tool', tool: picked.tool };
      if ((picked.tool === 'pin' || picked.tool === 'element') && picked.el.isConnected) {
        msg.point = picked.point;
        msg.element = describeElement(picked.el);
      }
      // Najpierw znika podgląd, potem panel robi zrzut.
      afterPaint().then(() => send(msg));
    },
    true
  );
  window.addEventListener(
    'contextmenu',
    (e) => {
      if (blockContextMenu) {
        blockContextMenu = false;
        swallow(e);
        return;
      }
      // Mac i Linux: menu systemowe otwiera się już przy wciśnięciu przycisku.
      endGesture();
    },
    true
  );
  window.addEventListener('blur', () => endGesture());

  // --- Wiadomości z panelu i service workera -----------------------------------------
  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    switch (msg && msg.type) {
      case 'uifb:ping':
        sendResponse({ ok: true });
        return false;
      case 'uifb:get-context':
        sendResponse(getContext(msg));
        return false;
      case 'uifb:viewport':
        sendResponse({ viewport: { width: window.innerWidth, height: window.innerHeight }, devicePixelRatio: window.devicePixelRatio, url: location.href, title: document.title });
        return false;
      case 'uifb:pick-element':
        if (cancelActive) cancelActive();
        pickElement().then(sendResponse);
        return true;
      case 'uifb:pin-point':
        if (cancelActive) cancelActive();
        pickElement(true).then(sendResponse);
        return true;
      case 'uifb:pin-comment':
        if (cancelActive) cancelActive();
        pinComment(msg.point).then(sendResponse);
        return true;
      case 'uifb:select-area':
        if (cancelActive) cancelActive();
        selectArea().then(sendResponse);
        return true;
      case 'uifb:cancel-overlay':
        if (cancelActive) cancelActive();
        sendResponse({ ok: true });
        return false;
      default:
        return false;
    }
  });
})();
