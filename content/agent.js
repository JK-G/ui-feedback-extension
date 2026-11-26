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
    document.documentElement.appendChild(host);
    return { host, root };
  }

  const HINT_CSS = `.hint{position:fixed;top:12px;left:50%;transform:translateX(-50%);background:#1f1147;color:#fff;font:13px/1.4 system-ui,-apple-system,sans-serif;padding:8px 14px;border-radius:999px;box-shadow:0 6px 20px rgba(0,0,0,.25);pointer-events:none;white-space:nowrap}`;

  // --- Oznaczanie elementu -------------------------------------------------------
  // pin = true: ten sam wybór, ale wynik zawiera też kliknięty punkt (pinezka z komentarzem).
  function pickElement(pin = false) {
    return new Promise((resolve) => {
      const { host, root } = makeHost(false);
      root.innerHTML = `<style>
        .box{position:fixed;border:2px solid #7c3aed;background:rgba(124,58,237,.12);border-radius:3px;pointer-events:none;display:none}
        .tag{position:fixed;background:#7c3aed;color:#fff;font:12px/1.4 ui-monospace,Menlo,monospace;padding:2px 6px;border-radius:4px;pointer-events:none;white-space:nowrap;display:none}
        ${HINT_CSS}
      </style><div class="box"></div><div class="tag"></div><div class="hint">${pin ? 'Kliknij miejsce, które chcesz skomentować. Esc anuluje.' : 'Kliknij element, który chcesz oznaczyć. Esc anuluje.'}</div>`;
      const box = root.querySelector('.box');
      const tag = root.querySelector('.tag');
      let current = null;

      const draw = (el) => {
        const r = el.getBoundingClientRect();
        Object.assign(box.style, { display: 'block', left: r.left + 'px', top: r.top + 'px', width: r.width + 'px', height: r.height + 'px' });
        tag.textContent = `${shortDesc(el)}  ${Math.round(r.width)}×${Math.round(r.height)}`;
        Object.assign(tag.style, { display: 'block', left: Math.max(4, r.left) + 'px', top: (r.top > 26 ? r.top - 24 : r.bottom + 4) + 'px' });
      };
      const onMove = (e) => {
        const el = document.elementFromPoint(e.clientX, e.clientY);
        if (!el || el === host) return;
        current = el;
        draw(el);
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
        .pin{position:fixed;width:20px;height:20px;margin:-10px 0 0 -10px;box-sizing:border-box;border-radius:50%;border:2.5px solid #7c3aed;background:rgba(124,58,237,.18);box-shadow:0 0 0 2px #fff,0 2px 8px rgba(0,0,0,.35);pointer-events:none}
        .bubble{position:fixed;width:${W}px;box-sizing:border-box;background:#fff;color:#1c1830;border-radius:10px;padding:8px;box-shadow:0 8px 28px rgba(0,0,0,.3);font:13px/1.4 system-ui,-apple-system,"Segoe UI",sans-serif}
        textarea{display:block;width:100%;box-sizing:border-box;min-height:54px;resize:none;border:1px solid #d9d4ea;border-radius:6px;padding:6px 8px;font:inherit;color:inherit;background:#fff;outline:none}
        textarea:focus{border-color:#7c3aed}
        .row{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-top:6px}
        .keys{font-size:11px;color:#6b6684}
        button{font:inherit;font-weight:600;color:#fff;background:#6d28d9;border:none;border-radius:6px;padding:5px 12px;cursor:pointer}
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
      // Klawisze wpisywane w dymku nie mogą uruchamiać skrótów testowanej strony.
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
      // Strona z pułapką fokusu (np. okno modalne) nie może zabrać fokusu z dymka.
      const onFocus = (e) => {
        if (e.target === host) e.stopImmediatePropagation();
      };
      const keyTypes = ['keydown', 'keyup', 'keypress'];
      const focusTypes = ['focus', 'focusin'];
      const stop = (e) => e.stopPropagation();
      ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'click'].forEach((t) => host.addEventListener(t, stop));
      root.addEventListener('mousedown', (e) => {
        if (!bubble.contains(e.target)) {
          e.preventDefault();
          ta.focus();
        }
      });
      root.querySelector('button').addEventListener('click', submit);

      function finish(text) {
        keyTypes.forEach((t) => window.removeEventListener(t, onKey, true));
        focusTypes.forEach((t) => window.removeEventListener(t, onFocus, true));
        host.remove();
        cancelActive = null;
        resolve(text == null ? null : { text });
      }

      keyTypes.forEach((t) => window.addEventListener(t, onKey, true));
      focusTypes.forEach((t) => window.addEventListener(t, onFocus, true));
      cancelActive = () => finish(null);
      ta.focus();
    });
  }

  // --- Zaznaczanie fragmentu --------------------------------------------------------
  function selectArea() {
    return new Promise((resolve) => {
      const { host, root } = makeHost(true);
      root.innerHTML = `<style>
        .dim{position:fixed;inset:0;background:rgba(15,10,40,.28)}
        .sel{position:fixed;border:2px solid #fff;outline:1px solid #7c3aed;box-shadow:0 0 0 100vmax rgba(15,10,40,.38);display:none}
        .size{position:fixed;background:#7c3aed;color:#fff;font:12px/1.4 ui-monospace,Menlo,monospace;padding:2px 6px;border-radius:4px;display:none}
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
