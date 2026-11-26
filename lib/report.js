// Formatowanie, podsumowania danych strony i raport Markdown dla całej sesji.

export const TYPE_LABELS = {
  screenshot: 'Zrzut ekranu',
  fullpage: 'Zrzut całej strony',
  area: 'Fragment ekranu',
  element: 'Oznaczony element',
  pin: 'Pinezka',
  video: 'Nagranie ekranu',
};

export const VIA_LABELS = {
  start: 'początek',
  link: 'kliknięcie linku',
  typed: 'wpisany adres',
  reload: 'odświeżenie',
  form_submit: 'wysłanie formularza',
  auto_bookmark: 'zakładka',
  generated: 'pasek adresu',
  keyword: 'pasek adresu',
  keyword_generated: 'pasek adresu',
  auto_toplevel: 'otwarcie automatyczne',
  back_forward: 'wstecz / dalej',
  spa: 'zmiana widoku',
  hash: 'kotwica (#)',
  tab_switch: 'przełączenie karty',
};

const pad = (n) => String(n).padStart(2, '0');

export function fmtTime(ts) {
  const d = new Date(ts);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export function fmtDateTime(ts) {
  const d = new Date(ts);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${fmtTime(ts)}`;
}

export function fmtDuration(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  return `${pad(Math.floor(s / 60))}:${pad(s % 60)}`;
}

export function plural(n, one, few, many) {
  if (n === 1) return one;
  const d = n % 10;
  const dd = n % 100;
  return d >= 2 && d <= 4 && (dd < 12 || dd > 14) ? few : many;
}

export function slugify(s) {
  return (
    (s || 'sesja')
      .toLowerCase()
      .replace(/ł/g, 'l')
      .normalize('NFD')
      .replace(/[̀-ͯ]/g, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 50) || 'sesja'
  );
}

export function pagePath(p) {
  try {
    const u = new URL(p.url);
    return u.pathname + u.search + u.hash || '/';
  } catch (_) {
    return p.url;
  }
}

export function noteHeadline(note) {
  const first = (note.text || '').trim().split('\n')[0];
  if (first) return first.length > 90 ? first.slice(0, 89) + '…' : first;
  const n = note.attachments.length;
  return n ? `Bez opisu (${n} ${plural(n, 'załącznik', 'załączniki', 'załączników')})` : 'Bez opisu';
}

export function pageStats(p) {
  const logs = p.logs || [];
  return {
    errors: logs.filter((l) => l.level === 'error').length,
    warns: logs.filter((l) => l.level === 'warn').length,
    network: logs.filter((l) => l.kind === 'network').length,
    exceptions: logs.filter((l) => l.kind === 'exception' || l.kind === 'promise').length,
  };
}

export function noteStats(note) {
  return note.pages.reduce(
    (acc, p) => {
      const s = pageStats(p);
      acc.errors += s.errors;
      acc.warns += s.warns;
      return acc;
    },
    { errors: 0, warns: 0 }
  );
}

export function browserName(device) {
  if (!device) return '';
  if (device.brands && device.brands.length) return device.brands.find((b) => !/^Chromium/.test(b)) || device.brands[0];
  const m = (device.userAgent || '').match(/(Edg|OPR|Chrome|Firefox|Safari)\/(\d+)/);
  return m ? `${m[1]} ${m[2]}` : device.userAgent || '';
}

export function deviceSummary(ctx) {
  if (!ctx || !ctx.device) return '';
  const d = ctx.device;
  const parts = [browserName(d), d.platform + (d.mobile ? ' (mobile)' : '')];
  if (d.viewport) parts.push(`okno ${d.viewport.width}×${d.viewport.height} @${d.devicePixelRatio}x`);
  if (d.screen) parts.push(`ekran ${d.screen.width}×${d.screen.height}`);
  return parts.filter(Boolean).join(' · ');
}

export function loadSummary(ctx) {
  if (!ctx || !ctx.page) return '';
  const p = ctx.page;
  const parts = [];
  if (p.timing) parts.push(`load ${p.timing.loadMs} ms`, `TTFB ${p.timing.ttfbMs} ms`);
  if (p.resources) parts.push(`${p.resources.count} zasobów, ${p.resources.transferKB} KB`);
  if (p.documentSize) parts.push(`strona ${p.documentSize.width}×${p.documentSize.height} px`);
  return parts.join(' · ');
}

export function logLine(l) {
  const where = l.source ? ` (${String(l.source).split('/').pop()}:${l.line})` : '';
  const kind = l.kind && l.kind !== 'console' ? `[${l.kind}] ` : '';
  return `${kind}${String(l.message || '').split('\n')[0].slice(0, 300)}${where}`;
}

function environmentLines(ctx) {
  const d = ctx.device || {};
  const out = [];
  out.push(`- Przeglądarka: ${browserName(d)} · ${d.platform || '?'}${d.mobile ? ' (mobile)' : ''}`);
  if (d.viewport) out.push(`- Okno: ${d.viewport.width}×${d.viewport.height} px, DPR ${d.devicePixelRatio}, ekran ${d.screen ? d.screen.width + '×' + d.screen.height : '?'}`);
  if (d.language) out.push(`- Język: ${d.language}, strefa ${d.timezone}, motyw ${d.colorScheme}`);
  if (d.connection) out.push(`- Sieć: ${d.connection.effectiveType || '?'}, RTT ${d.connection.rttMs ?? '?'} ms`);
  out.push(`- User-Agent: \`${d.userAgent}\``);
  return out;
}

function pageDetailLines(p, indent) {
  const out = [];
  const load = loadSummary(p.context);
  if (load) out.push(`${indent}- Ładowanie: ${load}`);
  const vp = p.context && p.context.device && p.context.device.viewport;
  if (vp) out.push(`${indent}- Okno: ${vp.width}×${vp.height} px`);
  if (p.clicks && p.clicks.length) {
    const list = p.clicks.slice(0, 12).map((c) => c.label).join(', ');
    out.push(`${indent}- Kliknięcia: ${list}${p.clicks.length > 12 ? `, … (+${p.clicks.length - 12})` : ''}`);
  }
  const important = (p.logs || []).filter((l) => l.level === 'error' || l.level === 'warn');
  if (important.length) {
    out.push(`${indent}- Konsola i sieć (${important.length}):`);
    important.slice(0, 30).forEach((l) => out.push(`${indent}  - \`${l.level}\` ${logLine(l)}`));
    if (important.length > 30) out.push(`${indent}  - … i ${important.length - 30} więcej (pełna lista w dane.json)`);
  } else if (p.context) {
    out.push(`${indent}- Konsola: bez błędów i ostrzeżeń`);
  }
  return out;
}

// files: Map attachmentId -> ścieżka pliku w ZIP
export function noteMarkdown(note, num, files = new Map()) {
  const L = [];
  L.push(`## ${num}. ${noteHeadline(note)}`, '');
  L.push(`- Dodano: ${fmtDateTime(note.savedAt || note.createdAt)}`);
  const pages = note.pages || [];
  if (pages.length === 1) {
    const p = pages[0];
    L.push(`- Strona: [${p.title || pagePath(p)}](${p.url})`, ...pageDetailLines(p, ''));
  } else if (pages.length > 1) {
    L.push(`- Ścieżka (${pages.length} ${plural(pages.length, 'strona', 'strony', 'stron')}):`);
    pages.forEach((p, i) => {
      const extra = [i > 0 ? VIA_LABELS[p.via] || p.via : null, i < pages.length - 1 ? `na stronie ${fmtDuration(pages[i + 1].at - p.at)}` : null].filter(Boolean).join(' · ');
      L.push(`  ${i + 1}. ${fmtTime(p.at)} [${p.title || pagePath(p)}](${p.url})${extra ? ' · ' + extra : ''}`, ...pageDetailLines(p, '     '));
    });
  }
  L.push('', note.text && note.text.trim() ? note.text.trim() : '_brak opisu_', '');

  const atts = note.attachments || [];
  if (atts.length) {
    L.push('**Załączniki**', '');
    const images = [];
    atts.forEach((a, i) => {
      const label = TYPE_LABELS[a.type] || a.type;
      const file = files.get(a.id);
      L.push(`${i + 1}. ${label}${a.caption ? ': ' + a.caption : ''}${file ? ` (\`${file}\`)` : ''}`);
      // Pinezka z wycinkiem wokół punktu wskazuje duży kontener, więc jego dane nic nie mówią o uwadze.
      if (a.meta && a.meta.element && !(a.meta.pin && a.meta.pin.mode === 'area')) {
        const el = a.meta.element;
        L.push(`   - Element: \`${el.selector}\`, ${Math.round(el.rect.width)}×${Math.round(el.rect.height)} px, font ${el.styles.fontSize} ${el.styles.fontWeight}, kolor ${el.styles.color}, tło ${el.styles.backgroundColor}, margines ${el.styles.margin}, padding ${el.styles.padding}`);
      }
      if (a.meta && a.meta.pin) {
        const p = a.meta.pin.point;
        L.push(`   - Punkt: ${Math.round(p.x)}, ${Math.round(p.y)} px w oknie${a.meta.pin.mode === 'area' ? `, w obrębie \`${a.meta.element.selector}\`` : ''}`);
      }
      if (a.type === 'video' && a.meta) {
        L.push(`   - Długość ${fmtDuration(a.meta.durationMs || 0)}`);
        pages
          .filter((p) => p.at >= a.meta.startedAt && p.at <= a.meta.endedAt)
          .forEach((p) => L.push(`   - ${fmtDuration(p.at - a.meta.startedAt)} ${p.title || pagePath(p)}`));
      }
      if (a.meta && a.meta.truncated) L.push('   - Strona bardzo długa, zrzut obcięty.');
      if (file && /\.(png|jpe?g|webp)$/.test(file)) images.push(`![${label}](${file})`);
    });
    if (images.length) L.push('', ...images);
    L.push('');
  }
  return L.join('\n');
}

function findEnvironment(notes) {
  for (const n of notes) for (const p of n.pages) if (p.context && p.context.device) return p.context;
  return null;
}

export function sessionMarkdown(session, files = new Map()) {
  const notes = session.notes;
  const L = [`# ${session.title}`, ''];
  L.push(`- Uwag: ${notes.length}`);
  if (notes.length) L.push(`- Okres: ${fmtDateTime(notes[0].createdAt)} – ${fmtDateTime(notes[notes.length - 1].savedAt || notes[notes.length - 1].createdAt)}`);
  const env = findEnvironment(notes);
  if (env) L.push(`- Środowisko: ${deviceSummary(env)}`);
  L.push('');

  if (notes.length) {
    L.push('## Spis uwag', '', '| # | Uwaga | Gdzie | Zał. | Błędy |', '|---|---|---|---|---|');
    notes.forEach((n, i) => {
      const where = n.pages.length > 1 ? `ścieżka, ${n.pages.length} ${plural(n.pages.length, 'strona', 'strony', 'stron')}` : n.pages[0] ? pagePath(n.pages[0]) : '';
      const st = noteStats(n);
      L.push(`| ${i + 1} | ${noteHeadline(n).replace(/\|/g, '/')} | ${where.replace(/\|/g, '/')} | ${n.attachments.length} | ${st.errors} |`);
    });
    L.push('');
  }
  notes.forEach((n, i) => L.push(noteMarkdown(n, i + 1, files)));
  if (env) L.push('## Środowisko testu', '', ...environmentLines(env), '');
  return L.join('\n');
}
