// Świat MAIN strony, document_start: przechwytuje konsolę, wyjątki i nieudane żądania sieciowe.
// Wpisy trafiają do skryptu izolowanego (agent.js) jako CustomEvent z JSON-em w `detail`.
(() => {
  if (window.__uifbHooked) return;
  window.__uifbHooked = true;

  const MAX_LEN = 2000;

  function serialize(value, depth = 0, seen = new WeakSet()) {
    try {
      if (value === null || value === undefined) return String(value);
      const t = typeof value;
      if (t === 'string') return value;
      if (t === 'number' || t === 'boolean' || t === 'bigint') return String(value);
      if (t === 'function') return `ƒ ${value.name || 'anonymous'}()`;
      if (t === 'symbol') return value.toString();
      if (value instanceof Error) return `${value.name}: ${value.message}${value.stack ? '\n' + value.stack : ''}`;
      if (typeof Element !== 'undefined' && value instanceof Element) {
        const id = value.id ? '#' + value.id : '';
        const cls = value.classList && value.classList.length ? '.' + [...value.classList].slice(0, 3).join('.') : '';
        return `<${value.tagName.toLowerCase()}${id}${cls}>`;
      }
      if (seen.has(value)) return '[Circular]';
      seen.add(value);
      if (depth > 2) return Array.isArray(value) ? `[Array(${value.length})]` : '[Object]';
      if (Array.isArray(value)) {
        return '[' + value.slice(0, 20).map((v) => serialize(v, depth + 1, seen)).join(', ') + (value.length > 20 ? ', …' : '') + ']';
      }
      const keys = Object.keys(value).slice(0, 20);
      return '{' + keys.map((k) => `${k}: ${serialize(value[k], depth + 1, seen)}`).join(', ') + (Object.keys(value).length > 20 ? ', …' : '') + '}';
    } catch (_) {
      return '[nie da się odczytać]';
    }
  }

  function emit(entry) {
    entry.time = Date.now();
    entry.url = location.href;
    if (entry.message && entry.message.length > MAX_LEN) entry.message = entry.message.slice(0, MAX_LEN) + '…';
    try {
      document.dispatchEvent(new CustomEvent('__uifb_log', { detail: JSON.stringify(entry) }));
    } catch (_) {}
  }

  // Konsola: tylko błędy i ostrzeżenia (raport i tak używa tylko ich).
  // Oryginalne wywołanie idzie przez mikrozadanie z funkcją natywną, więc na stosie nie ma kodu wtyczki.
  // Inaczej Chrome przypisuje każdy console.error/warn strony do wtyczki i zasypuje nimi chrome://extensions → Błędy.
  // Koszt: w DevTools te komunikaty nie mają linku do miejsca w kodzie strony (kolejność zostaje zachowana).
  for (const level of ['error', 'warn']) {
    const original = console[level];
    if (typeof original !== 'function') continue;
    const target = console;
    console[level] = function (...args) {
      try {
        emit({ level, kind: 'console', message: args.map((a) => serialize(a)).join(' ') });
      } catch (_) {}
      queueMicrotask(Function.prototype.apply.bind(original, target, args));
    };
  }

  // Wyjątki JS i błędy ładowania zasobów
  window.addEventListener(
    'error',
    (e) => {
      const target = e.target;
      if (target && target !== window && target.tagName) {
        const src = target.src || target.href || target.currentSrc || '';
        emit({ level: 'error', kind: 'resource', message: `Nie załadowano zasobu <${target.tagName.toLowerCase()}>: ${src}` });
        return;
      }
      emit({
        level: 'error',
        kind: 'exception',
        message: e.message || 'Nieznany błąd',
        source: e.filename,
        line: e.lineno,
        column: e.colno,
        stack: e.error && e.error.stack ? String(e.error.stack).slice(0, MAX_LEN) : undefined,
      });
    },
    true
  );

  window.addEventListener('unhandledrejection', (e) => {
    emit({ level: 'error', kind: 'promise', message: 'Nieobsłużone odrzucenie: ' + serialize(e.reason) });
  });

  // fetch
  const originalFetch = window.fetch;
  if (typeof originalFetch === 'function') {
    window.fetch = function (input, init) {
      const started = performance.now();
      let url = '';
      let method = 'GET';
      try {
        url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        method = (init && init.method) || (input && input.method) || 'GET';
      } catch (_) {}
      return originalFetch.apply(this, arguments).then(
        (res) => {
          if (!res.ok) {
            emit({ level: 'error', kind: 'network', message: `${method.toUpperCase()} ${url} → ${res.status} ${res.statusText}`, status: res.status, requestUrl: url, method, durationMs: Math.round(performance.now() - started) });
          }
          return res;
        },
        (err) => {
          emit({ level: 'error', kind: 'network', message: `${method.toUpperCase()} ${url} → błąd sieci: ${err && err.message}`, status: 0, requestUrl: url, method, durationMs: Math.round(performance.now() - started) });
          throw err;
        }
      );
    };
  }

  // XMLHttpRequest
  const XHR = window.XMLHttpRequest;
  if (XHR) {
    const open = XHR.prototype.open;
    const send = XHR.prototype.send;
    XHR.prototype.open = function (method, url) {
      this.__uifb = { method: String(method || 'GET').toUpperCase(), url: String(url) };
      return open.apply(this, arguments);
    };
    XHR.prototype.send = function () {
      const meta = this.__uifb;
      if (meta) {
        const started = performance.now();
        this.addEventListener('loadend', () => {
          if (this.status === 0 || this.status >= 400) {
            emit({ level: 'error', kind: 'network', message: `${meta.method} ${meta.url} → ${this.status || 'błąd sieci'}`, status: this.status, requestUrl: meta.url, method: meta.method, durationMs: Math.round(performance.now() - started) });
          }
        });
      }
      return send.apply(this, arguments);
    };
  }
})();
