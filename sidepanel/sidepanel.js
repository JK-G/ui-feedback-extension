import { putBlob, getBlob, delBlob, dataUrlToBlob, allKeys } from '../lib/db.js';
import { makeZip } from '../lib/zip.js';
import { readZip } from '../lib/unzip.js';
import {
  TYPE_LABELS, VIA_LABELS, fmtTime, fmtDuration, plural, slugify, pagePath, noteHeadline,
  pageStats, noteStats, deviceSummary, loadSummary, logLine, noteMarkdown, sessionMarkdown,
} from '../lib/report.js';

const $ = (id) => document.getElementById(id);
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const pad2 = (n) => String(n).padStart(2, '0');
const MAX_LOGS_PER_PAGE = 200;
const MAX_CLICKS_PER_PAGE = 100;
const HISTORY_MAX = 30;
const TRASH_DAYS = 14;
const EXPORT_FORMAT = 'uifb-session';

const store = {
  get: async (k) => (await chrome.storage.local.get(k))[k],
  set: (k, v) => chrome.storage.local.set({ [k]: v }),
  del: (k) => chrome.storage.local.remove(k),
};

const state = {
  index: [],
  session: null,
  history: [],
  windowId: null,
  focus: null, // { tabId, url, title } aktywnej karty w oknie panelu
  expanded: new Set(),
  openDetails: new Set(),
  pools: { draft: [], list: [] },
  recorder: null,
  recStart: 0,
  recTimer: null,
  recTarget: null,
  busy: false,
};

// --- DOM -----------------------------------------------------------------------------

function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'text') el.textContent = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v);
  }
  for (const c of children.flat()) if (c != null && c !== false) el.append(c.nodeType ? c : String(c));
  return el;
}

let toastTimer;
let toastActionFn = null;
function toast(msg, isError = false, action = null) {
  $('toastText').textContent = msg;
  $('toast').classList.toggle('error', isError);
  $('toast').hidden = false;
  const btn = $('toastAction');
  toastActionFn = action ? action.fn : null;
  btn.hidden = !action;
  if (action) btn.textContent = action.label;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => ($('toast').hidden = true), action ? 7000 : isError ? 6000 : 2600);
}
const undoAction = { label: 'Cofnij', fn: () => guarded(undo)() };

let busyCancelFn = null;
function setBusy(text, cancelFn = null) {
  state.busy = true;
  $('busyText').textContent = text;
  $('busy').hidden = false;
  $('busyCancel').hidden = !cancelFn;
  busyCancelFn = cancelFn;
  renderToolsState();
}
function clearBusy() {
  state.busy = false;
  $('busy').hidden = true;
  busyCancelFn = null;
  renderToolsState();
}

function confirmClick(btn, label, fn) {
  if (btn.dataset.armed) {
    delete btn.dataset.armed;
    btn.classList.remove('confirm');
    btn.textContent = btn.dataset.orig;
    fn();
    return;
  }
  btn.dataset.orig = btn.textContent;
  btn.dataset.armed = '1';
  btn.textContent = label;
  btn.classList.add('confirm');
  setTimeout(() => {
    if (!btn.dataset.armed) return;
    delete btn.dataset.armed;
    btn.textContent = btn.dataset.orig;
    btn.classList.remove('confirm');
  }, 3000);
}

function friendlyError(e) {
  const m = (e && e.message) || String(e);
  if (/Receiving end does not exist|Could not establish connection/i.test(m)) return 'Strona nie odpowiada. Odśwież kartę i spróbuj ponownie.';
  if (/Cannot access|cannot be scripted|chrome:\/\/|extensions gallery/i.test(m)) return 'Chrome nie pozwala wtyczkom działać na tej stronie.';
  return m;
}

function guarded(fn) {
  return async (...args) => {
    try {
      await fn(...args);
    } catch (e) {
      console.error(e);
      toast(friendlyError(e), true);
    } finally {
      if (state.busy) clearBusy();
    }
  };
}

function revokePool(name) {
  for (const u of state.pools[name]) URL.revokeObjectURL(u);
  state.pools[name] = [];
}

function fmtDay(ts) {
  const d = new Date(ts);
  return `${pad2(d.getDate())}.${pad2(d.getMonth() + 1)} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

// --- Karta i strona ----------------------------------------------------------------------

function isRestricted(url) {
  return !url || /^(chrome|edge|about|chrome-extension|devtools|view-source|chrome-search):/i.test(url) || /^https:\/\/(chromewebstore\.google\.com|chrome\.google\.com\/webstore)/.test(url);
}

async function activeTab() {
  const [tab] = await chrome.tabs.query({ active: true, windowId: state.windowId });
  if (!tab) throw new Error('Brak aktywnej karty.');
  return tab;
}

async function ensureAgent(tab) {
  if (isRestricted(tab.url)) throw new Error('Chrome nie pozwala wtyczkom działać na tej stronie.');
  try {
    await chrome.tabs.sendMessage(tab.id, { type: 'uifb:ping' }, { frameId: 0 });
    return;
  } catch (_) {
    // Karta otwarta przed instalacją: wstrzykujemy skrypty teraz (logi od tej chwili).
  }
  await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['content/hook-main.js'], world: 'MAIN' });
  await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['content/agent.js'] });
}

// Narzędziownik na stronie (przytrzymany prawy przycisk) wymaga agenta w karcie. Karty otwarte przed
// instalacją albo przeładowaniem wtyczki go nie mają, więc panel dokłada go przy starcie i zmianie karty.
function primeAgent(tab) {
  if (!tab || !tab.id || isRestricted(tab.url || tab.pendingUrl || '')) return;
  ensureAgent(tab).catch(() => {});
}

async function ask(tab, msg) {
  await ensureAgent(tab);
  return chrome.tabs.sendMessage(tab.id, msg, { frameId: 0 });
}

function cancelOverlay(tab) {
  return () => chrome.tabs.sendMessage(tab.id, { type: 'uifb:cancel-overlay' }, { frameId: 0 }).catch(() => {});
}

// --- Obraz -------------------------------------------------------------------------------------

async function bitmapFrom(dataUrl) {
  return createImageBitmap(await dataUrlToBlob(dataUrl));
}

async function cropImage(dataUrl, rect, viewportWidth) {
  const bmp = await bitmapFrom(dataUrl);
  const s = bmp.width / viewportWidth;
  const sx = Math.max(0, Math.round(rect.x * s));
  const sy = Math.max(0, Math.round(rect.y * s));
  const sw = Math.max(1, Math.min(bmp.width - sx, Math.round(rect.width * s)));
  const sh = Math.max(1, Math.min(bmp.height - sy, Math.round(rect.height * s)));
  const c = new OffscreenCanvas(sw, sh);
  c.getContext('2d').drawImage(bmp, sx, sy, sw, sh, 0, 0, sw, sh);
  return c.convertToBlob({ type: 'image/png' });
}

async function highlightImage(dataUrl, rect, viewportWidth) {
  const bmp = await bitmapFrom(dataUrl);
  const c = new OffscreenCanvas(bmp.width, bmp.height);
  const g = c.getContext('2d');
  g.drawImage(bmp, 0, 0);
  const s = bmp.width / viewportWidth;
  const lw = Math.max(3, Math.round(2 * s));
  const x = rect.x * s - lw;
  const y = rect.y * s - lw;
  const w = rect.width * s + lw * 2;
  const hh = rect.height * s + lw * 2;
  g.fillStyle = 'rgba(15, 10, 40, 0.35)';
  g.beginPath();
  g.rect(0, 0, c.width, c.height);
  g.rect(x, y, w, hh);
  g.fill('evenodd');
  g.lineWidth = lw;
  g.strokeStyle = '#ef4444';
  g.strokeRect(x + lw / 2, y + lw / 2, w - lw, hh - lw);
  return c.convertToBlob({ type: 'image/png' });
}

// Pinezka: wycinek wokół elementu (gdy jest mały) albo wokół klikniętego punktu, ze znacznikiem w tym punkcie.
async function pinImage(dataUrl, pt) {
  const bmp = await bitmapFrom(dataUrl);
  const vw = pt.element.viewport.width;
  const vh = pt.element.viewport.height;
  const s = bmp.width / vw;
  const el = pt.element.rect;
  const byElement = el.width > 0 && el.height > 0 && el.width <= vw * 0.6 && el.height <= vh * 0.6;
  let w = byElement ? Math.max(360, el.width + 112) : 520;
  let hh = byElement ? Math.max(240, el.height + 112) : 360;
  w = Math.min(w, vw);
  hh = Math.min(hh, vh);
  const cx = byElement ? el.x + el.width / 2 : pt.point.x;
  const cy = byElement ? el.y + el.height / 2 : pt.point.y;
  const x = Math.max(0, Math.min(cx - w / 2, vw - w));
  const y = Math.max(0, Math.min(cy - hh / 2, vh - hh));
  const sx = Math.round(x * s);
  const sy = Math.round(y * s);
  const sw = Math.max(1, Math.min(bmp.width - sx, Math.round(w * s)));
  const sh = Math.max(1, Math.min(bmp.height - sy, Math.round(hh * s)));
  const c = new OffscreenCanvas(sw, sh);
  const g = c.getContext('2d');
  g.drawImage(bmp, sx, sy, sw, sh, 0, 0, sw, sh);
  if (byElement) {
    g.lineWidth = Math.max(2, Math.round(2 * s));
    g.strokeStyle = '#ef4444';
    g.strokeRect((el.x - x) * s, (el.y - y) * s, el.width * s, el.height * s);
  }
  // Pierścień zamiast pełnego koła, żeby nie zasłaniać komentowanego miejsca.
  const px = (pt.point.x - x) * s;
  const py = (pt.point.y - y) * s;
  g.beginPath();
  g.arc(px, py, 10 * s, 0, Math.PI * 2);
  g.fillStyle = 'rgba(239, 68, 68, 0.18)';
  g.fill();
  g.lineWidth = 6 * s;
  g.strokeStyle = '#ffffff';
  g.stroke();
  g.lineWidth = 3 * s;
  g.strokeStyle = '#ef4444';
  g.stroke();
  g.beginPath();
  g.arc(px, py, 1.5 * s, 0, Math.PI * 2);
  g.fillStyle = '#ef4444';
  g.fill();
  const blob = await c.convertToBlob({ type: 'image/png' });
  return { blob, mode: byElement ? 'element' : 'area', crop: { x, y, width: w, height: hh } };
}

// --- Model: sesja, szkic, strony ---------------------------------------------------------------

const newDraft = () => ({ id: uid(), text: '', pages: [], attachments: [], createdAt: Date.now() });
const draft = () => state.session.draft;
const isEmpty = (n) => !n.text.trim() && n.attachments.length === 0;
const findNote = (id) => (draft().id === id ? draft() : state.session.notes.find((n) => n.id === id));

function newPage(tabId, url, title, via) {
  return { id: uid(), tabId, url, title: title || '', at: Date.now(), via, context: null, logs: [], clicks: [] };
}

function findPage(note, tabId, url) {
  for (let i = note.pages.length - 1; i >= 0; i--) {
    const p = note.pages[i];
    if (p.tabId === tabId && (!url || p.url === url)) return p;
  }
  for (let i = note.pages.length - 1; i >= 0; i--) if (note.pages[i].tabId === tabId) return note.pages[i];
  return null;
}

function mergeLogs(page, entries) {
  const seen = new Set(page.logs.map((l) => `${l.time}|${l.message}`));
  for (const e of entries) {
    const key = `${e.time}|${e.message}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (page.logs.length < MAX_LOGS_PER_PAGE) page.logs.push(e);
    else page.logsTruncated = (page.logsTruncated || 0) + 1;
  }
}

// Dane strony: urządzenie, okno, czasy ładowania, a przy full także bufor logów od załadowania strony.
async function fillContext(page, full) {
  if (isRestricted(page.url)) return;
  try {
    const ctx = await ask({ id: page.tabId, url: page.url }, { type: 'uifb:get-context', light: !full });
    if (!ctx || ctx.url !== page.url) return;
    const { logs, ...rest } = ctx;
    page.context = rest;
    if (rest.title) page.title = rest.title;
    if (logs) mergeLogs(page, logs.filter((l) => l.level === 'error' || l.level === 'warn'));
    if (draft().pages.includes(page)) renderScope();
    else if (state.expanded.size) renderNotes();
    scheduleSave();
  } catch (_) {
    // strona mogła już zniknąć
  }
}

// Pusta uwaga podąża za aktywną stroną. Niepusta zbiera kolejne strony jako ścieżkę.
function onFocusPage(tabId, url, title, via) {
  state.focus = { tabId, url, title: title || '' };
  const d = draft();
  if (isEmpty(d)) {
    d.pages = isRestricted(url) ? [] : [newPage(tabId, url, title, 'start')];
    renderScope();
    scheduleSave();
    return;
  }
  if (isRestricted(url)) return;
  const last = d.pages[d.pages.length - 1];
  if (last && last.url === url && last.tabId === tabId) return;
  d.pages.push(newPage(tabId, url, title, via));
  renderScope();
  scheduleSave();
}

function anchorDraft() {
  const d = draft();
  const f = state.focus;
  if (f && !isRestricted(f.url)) {
    const p0 = d.pages[0];
    if (!p0 || p0.url !== f.url || p0.tabId !== f.tabId) d.pages = [newPage(f.tabId, f.url, f.title, 'start')];
  }
  d.createdAt = Date.now();
  const p = d.pages[0];
  if (p) {
    p.at = Date.now();
    fillContext(p, true);
  }
}

function resetToFocus() {
  const d = draft();
  const f = state.focus;
  d.pages = f && !isRestricted(f.url) ? [newPage(f.tabId, f.url, f.title, 'start')] : [];
}

function afterDraftChange(wasEmpty) {
  const nowEmpty = isEmpty(draft());
  if (wasEmpty && !nowEmpty) anchorDraft();
  else if (!wasEmpty && nowEmpty) resetToFocus();
  if (wasEmpty !== nowEmpty) renderScope();
  scheduleSave();
}

function setDraftText(value) {
  const d = draft();
  const wasEmpty = isEmpty(d);
  historyBurst('draft-text', 'Edycja opisu w edytorze');
  d.text = value;
  afterDraftChange(wasEmpty);
}

function insertIntoText(snippet) {
  const ta = $('text');
  const v = ta.value;
  const pos = document.activeElement === ta ? ta.selectionEnd : v.length;
  const before = v.slice(0, pos);
  const after = v.slice(pos);
  ta.value = before + snippet + after;
  const caret = (before + snippet).length;
  ta.focus();
  ta.setSelectionRange(caret, caret);
  setDraftText(ta.value);
}

async function addAttachment(type, blob, extra = {}, target = draft()) {
  const a = {
    id: uid(),
    type,
    at: Date.now(),
    caption: extra.caption || '',
    url: extra.url || '',
    title: extra.title || '',
    meta: extra.meta || {},
  };
  if (blob) {
    a.blobKey = 'att:' + a.id;
    a.mime = blob.type;
    a.size = blob.size;
    await putBlob(a.blobKey, blob);
  }
  pushHistory(`Dodano: ${(TYPE_LABELS[type] || type).toLowerCase()}`);
  const isDraft = target === draft();
  const wasEmpty = isEmpty(target);
  target.attachments.push(a);
  target.updatedAt = Date.now();
  if (isDraft) afterDraftChange(wasEmpty);
  const page = findPage(target, extra.tabId, a.url);
  a.pageId = page ? page.id : null;
  await saveNow();
  isDraft ? renderDraftAtts() : renderNotes();
  return a;
}

// Pliki nie są kasowane od razu: cofnięcie ma je przywrócić. Sprząta je gcBlobs() przy starcie panelu.
async function removeAttachment(note, a) {
  pushHistory(`Usunięto załącznik: ${(TYPE_LABELS[a.type] || a.type).toLowerCase()}`);
  const isDraft = note === draft();
  const wasEmpty = isEmpty(note);
  note.attachments = note.attachments.filter((x) => x.id !== a.id);
  if (isDraft) {
    afterDraftChange(wasEmpty);
    renderDraftAtts();
  } else {
    renderNotes();
  }
  await saveNow();
  toast('Usunięto załącznik', false, undoAction);
}

async function commitDraft() {
  const d = draft();
  if (isEmpty(d)) {
    toast('Najpierw opisz uwagę albo dodaj załącznik.');
    $('text').focus();
    return;
  }
  const last = d.pages[d.pages.length - 1];
  if (last) await fillContext(last, true);
  pushHistory(`Dodano uwagę ${state.session.notes.length + 1}`);
  d.savedAt = Date.now();
  d.updatedAt = d.savedAt;
  state.session.notes.push(d);
  state.session.draft = newDraft();
  resetToFocus();
  await saveNow();
  renderComposer();
  renderNotes();
  toast(`Dodano uwagę ${state.session.notes.length}`, false, undoAction);
  $('text').focus();
}

// Szybka uwaga z pinezki: trafia od razu na listę i nie rusza uwagi pisanej w edytorze.
async function addPinNote(text, img, pt, tab) {
  const el = pt.element;
  const now = Date.now();
  const page = newPage(tab.id, el.url, el.title || tab.title, 'start');
  await fillContext(page, true);
  const a = {
    id: uid(),
    type: 'pin',
    at: now,
    caption: img.mode === 'element' ? el.label || '' : '',
    url: el.url,
    title: el.title || '',
    meta: { pin: { point: pt.point, mode: img.mode, crop: img.crop }, element: el },
    pageId: page.id,
  };
  a.blobKey = 'att:' + a.id;
  a.mime = img.blob.type;
  a.size = img.blob.size;
  await putBlob(a.blobKey, img.blob);
  const num = state.session.notes.length + 1;
  pushHistory(`Dodano uwagę ${num} (pinezka)`);
  state.session.notes.push({ id: uid(), text, pages: [page], attachments: [a], createdAt: now, savedAt: now, updatedAt: now });
  await saveNow();
  renderNotes();
  toast(`Dodano uwagę ${num} z pinezką`, false, undoAction);
}

async function clearDraft() {
  pushHistory('Wyczyszczono edytor');
  state.session.draft = newDraft();
  resetToFocus();
  await saveNow();
  renderComposer();
  toast('Wyczyszczono edytor', false, undoAction);
}

// --- Historia i cofanie -----------------------------------------------------------------------

const snapshot = () => JSON.parse(JSON.stringify(state.session));

let historyTimer;
function persistHistory() {
  clearTimeout(historyTimer);
  const id = state.session.id;
  const entries = state.history;
  historyTimer = setTimeout(() => store.set('history:' + id, entries), 300);
}

function pushHistory(label) {
  if (!state.session) return;
  state.history.push({ id: uid(), at: Date.now(), label, snap: snapshot() });
  if (state.history.length > HISTORY_MAX) state.history.shift();
  persistHistory();
  renderUndo();
}

// Seria edycji tego samego pola = jeden krok historii (koniec serii po 4 s przerwy).
let burst = { key: null, timer: null };
function historyBurst(key, label) {
  if (burst.key !== key) pushHistory(label);
  burst.key = key;
  clearTimeout(burst.timer);
  burst.timer = setTimeout(() => (burst.key = null), 4000);
}

function applySnapshot(snap) {
  const s = JSON.parse(JSON.stringify(snap));
  if (!s.draft) s.draft = newDraft();
  state.session = s;
  if (isEmpty(s.draft)) resetToFocus();
  burst.key = null;
  renderAll();
  return saveNow();
}

async function undo() {
  if (state.recorder) return toast('Zatrzymaj nagrywanie, zanim cofniesz zmiany.', true);
  const e = state.history.pop();
  if (!e) return toast('Nie ma czego cofnąć.');
  await applySnapshot(e.snap);
  persistHistory();
  renderUndo();
  renderHistory();
  toast(`Cofnięto: ${e.label}`);
}

async function restoreHistory(entryId) {
  if (state.recorder) return toast('Zatrzymaj nagrywanie, zanim przywrócisz stan.', true);
  const e = state.history.find((x) => x.id === entryId);
  if (!e) return;
  pushHistory('Stan przed przywróceniem');
  await applySnapshot(e.snap);
  renderHistory();
  toast(`Przywrócono stan sprzed: ${e.label}`, false, undoAction);
}

// --- Sesje ---------------------------------------------------------------------------------

function sessionTitleFor(focus) {
  const d = new Date();
  let host = '';
  try {
    if (focus && !isRestricted(focus.url)) host = new URL(focus.url).hostname;
  } catch (_) {}
  return `Testy${host ? ': ' + host : ''} · ${pad2(d.getDate())}.${pad2(d.getMonth() + 1)}`;
}

function indexEntry(s) {
  return {
    id: s.id,
    title: s.title,
    createdAt: s.createdAt,
    updatedAt: s.updatedAt,
    count: s.notes.length,
    atts: s.notes.reduce((n, x) => n + x.attachments.length, 0),
    deletedAt: s.deletedAt || null,
    importedAt: s.importedAt || null,
  };
}

async function writeIndexEntry(s) {
  const entry = indexEntry(s);
  const i = state.index.findIndex((x) => x.id === s.id);
  if (i >= 0) state.index[i] = entry;
  else state.index.unshift(entry);
  await store.set('sessionsIndex', state.index);
}

async function createSession(title) {
  const now = Date.now();
  const session = { id: uid(), title: title || sessionTitleFor(state.focus), createdAt: now, updatedAt: now, notes: [], draft: newDraft() };
  await store.set('session:' + session.id, session);
  await writeIndexEntry(session);
  return session.id;
}

async function openSession(id) {
  const s = await store.get('session:' + id);
  if (!s) return;
  if (!s.draft) s.draft = newDraft();
  if (state.session && state.session.id !== id) await saveNow();
  state.session = s;
  state.history = (await store.get('history:' + id)) || [];
  state.expanded.clear();
  state.openDetails.clear();
  burst.key = null;
  if (isEmpty(s.draft)) resetToFocus();
  await store.set('currentSessionId', id);
  renderAll();
}

let saveTimer;
function scheduleSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveNow, 400);
}

async function saveNow() {
  clearTimeout(saveTimer);
  const s = state.session;
  if (!s) return;
  s.updatedAt = Date.now();
  await store.set('session:' + s.id, s);
  await writeIndexEntry(s);
  $('saveState').textContent = `Zapisano ${fmtTime(s.updatedAt).slice(0, 5)}`;
  $('saveState').title = 'Sesja zapisuje się automatycznie w przeglądarce';
}

const activeSessions = () => state.index.filter((x) => !x.deletedAt).sort((a, b) => b.updatedAt - a.updatedAt);
const trashedSessions = () => state.index.filter((x) => x.deletedAt).sort((a, b) => b.deletedAt - a.deletedAt);

// Usunięcie sesji = kosz na 14 dni (przywracalne).
async function trashSession(id) {
  const s = id === state.session.id ? state.session : await store.get('session:' + id);
  if (!s) return;
  s.deletedAt = Date.now();
  await store.set('session:' + s.id, s);
  await writeIndexEntry(s);
  if (id === state.session.id) {
    const next = activeSessions()[0];
    await openSession(next ? next.id : await createSession());
  }
  renderSessionsSheet();
  toast(`Usunięto sesję „${s.title}”`, false, { label: 'Cofnij', fn: () => guarded(restoreSession)(s.id, true) });
}

async function restoreSession(id, open = false) {
  const s = await store.get('session:' + id);
  if (!s) return;
  delete s.deletedAt;
  s.updatedAt = Date.now();
  await store.set('session:' + id, s);
  await writeIndexEntry(s);
  if (open) await openSession(id);
  renderSessionsSheet();
  toast(`Przywrócono sesję „${s.title}”`);
}

async function purgeSession(id) {
  await chrome.storage.local.remove(['session:' + id, 'history:' + id]);
  state.index = state.index.filter((x) => x.id !== id);
  await store.set('sessionsIndex', state.index);
  await gcBlobs();
  renderSessionsSheet();
  toast('Sesja usunięta na stałe');
}

async function purgeOldTrash() {
  const limit = Date.now() - TRASH_DAYS * 86_400_000;
  const old = state.index.filter((x) => x.deletedAt && x.deletedAt < limit);
  if (!old.length) return;
  await chrome.storage.local.remove(old.flatMap((x) => ['session:' + x.id, 'history:' + x.id]));
  state.index = state.index.filter((x) => !old.includes(x));
  await store.set('sessionsIndex', state.index);
}

// Kasuje pliki, do których nie odwołuje się żadna sesja (także w koszu) ani wpis historii.
async function gcBlobs() {
  const all = await chrome.storage.local.get(null);
  const refs = new Set();
  const collect = (s) => {
    if (!s) return;
    for (const n of [...(s.notes || []), s.draft].filter(Boolean)) for (const a of n.attachments || []) if (a.blobKey) refs.add(a.blobKey);
  };
  for (const [k, v] of Object.entries(all)) {
    if (k.startsWith('session:')) collect(v);
    if (k.startsWith('history:') && Array.isArray(v)) v.forEach((e) => collect(e.snap));
  }
  if (state.session) collect(state.session);
  for (const key of await allKeys()) if (!refs.has(key)) await delBlob(key).catch(() => {});
}

// --- Narzędzia -------------------------------------------------------------------------------

async function toolVisible() {
  const tab = await activeTab();
  const dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png' });
  await addAttachment('screenshot', await dataUrlToBlob(dataUrl), { url: tab.url, title: tab.title, tabId: tab.id });
  toast('Dodano zrzut ekranu');
}

async function toolFull() {
  const tab = await activeTab();
  if (isRestricted(tab.url)) throw new Error('Chrome nie pozwala wtyczkom działać na tej stronie.');
  setBusy('Robię zrzut całej strony…');
  const vp = await ask(tab, { type: 'uifb:viewport' }).catch(() => null);
  const dpr = (vp && vp.devicePixelRatio) || 1;
  const target = { tabId: tab.id };
  try {
    await chrome.debugger.attach(target, '1.3');
  } catch (e) {
    throw new Error('Nie udało się podłączyć do karty: ' + e.message);
  }
  try {
    const m = await chrome.debugger.sendCommand(target, 'Page.getLayoutMetrics');
    const size = m.cssContentSize || m.contentSize;
    const MAX_CSS_HEIGHT = 20000;
    const width = Math.ceil(size.width);
    const fullHeight = Math.ceil(size.height);
    const height = Math.min(fullHeight, MAX_CSS_HEIGHT);
    const scale = Math.min(1, 16000 / (height * Math.max(1, dpr)));
    const res = await chrome.debugger.sendCommand(target, 'Page.captureScreenshot', {
      format: 'png',
      captureBeyondViewport: true,
      clip: { x: 0, y: 0, width, height, scale },
    });
    const blob = await dataUrlToBlob('data:image/png;base64,' + res.data);
    await addAttachment('fullpage', blob, {
      url: tab.url,
      title: tab.title,
      tabId: tab.id,
      meta: { width, height: fullHeight, truncated: fullHeight > MAX_CSS_HEIGHT },
    });
    toast(fullHeight > MAX_CSS_HEIGHT ? 'Dodano zrzut (strona bardzo długa, obcięty do 20 000 px)' : 'Dodano zrzut całej strony');
  } finally {
    await chrome.debugger.detach(target).catch(() => {});
  }
}

async function toolArea() {
  const tab = await activeTab();
  await ensureAgent(tab);
  setBusy('Przeciągnij na stronie, aby zaznaczyć fragment. Esc anuluje.', cancelOverlay(tab));
  const r = await chrome.tabs.sendMessage(tab.id, { type: 'uifb:select-area' }, { frameId: 0 });
  if (!r) return;
  setBusy('Zapisuję fragment…');
  const dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png' });
  const blob = await cropImage(dataUrl, r.rect, r.viewport.width);
  await addAttachment('area', blob, { url: r.url, title: r.title, tabId: tab.id, meta: { rect: r.rect } });
  toast('Dodano fragment ekranu');
}

// preset: miejsce wskazane narzędziownikiem na stronie ({ point, element }), wtedy bez klikania.
async function toolElement(preset = null) {
  const tab = await activeTab();
  await ensureAgent(tab);
  let info = preset && preset.element;
  if (!info) {
    setBusy('Kliknij element na stronie. Esc anuluje.', cancelOverlay(tab));
    info = await chrome.tabs.sendMessage(tab.id, { type: 'uifb:pick-element' }, { frameId: 0 });
  }
  if (!info) return;
  setBusy('Zapisuję element…');
  const dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png' });
  const blob = await highlightImage(dataUrl, info.rect, info.viewport.width);
  await addAttachment('element', blob, { url: info.url, title: info.title, tabId: tab.id, caption: info.label, meta: { element: info } });
  toast('Oznaczono element');
}

// Pinezka: klik w punkt, zrzut (zanim dymek zasłoni stronę), komentarz w dymku przy punkcie.
async function toolPin(preset = null) {
  const tab = await activeTab();
  await ensureAgent(tab);
  let cancelled = false;
  const cancel = () => {
    cancelled = true;
    cancelOverlay(tab)();
  };
  let pt = preset;
  if (!pt) {
    setBusy('Kliknij miejsce na stronie. Esc anuluje.', cancel);
    pt = await chrome.tabs.sendMessage(tab.id, { type: 'uifb:pin-point' }, { frameId: 0 });
  }
  if (!pt || cancelled) return;
  const dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png' });
  if (cancelled) return;
  setBusy('Wpisz komentarz przy pinezce na stronie. Esc anuluje.', cancel);
  const res = await chrome.tabs.sendMessage(tab.id, { type: 'uifb:pin-comment', point: pt.point }, { frameId: 0 });
  if (!res || cancelled) return;
  setBusy('Zapisuję pinezkę…');
  await addPinNote(res.text, await pinImage(dataUrl, pt), pt, tab);
}

async function toolRecord() {
  if (state.recorder) {
    state.recorder.stop();
    return;
  }
  let stream;
  try {
    stream = await navigator.mediaDevices.getDisplayMedia({
      video: { frameRate: 30 },
      audio: true,
      selfBrowserSurface: 'exclude',
      surfaceSwitching: 'include',
    });
  } catch (e) {
    if (e && e.name === 'NotAllowedError') return toast('Nagrywanie anulowane');
    throw e;
  }
  const tab = await activeTab().catch(() => null);
  const track = stream.getVideoTracks()[0];
  const surface = track && track.getSettings ? track.getSettings().displaySurface : undefined;
  const mime = ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm'].find((m) => MediaRecorder.isTypeSupported(m));
  const rec = new MediaRecorder(stream, mime ? { mimeType: mime, videoBitsPerSecond: 2_500_000 } : {});
  const chunks = [];
  const startedAt = Date.now();
  state.recTarget = draft().id;
  rec.ondataavailable = (e) => e.data && e.data.size && chunks.push(e.data);
  rec.onstop = async () => {
    stream.getTracks().forEach((t) => t.stop());
    clearInterval(state.recTimer);
    state.recorder = null;
    renderRecording();
    const endedAt = Date.now();
    const blob = new Blob(chunks, { type: 'video/webm' });
    const target = findNote(state.recTarget) || draft();
    try {
      await addAttachment(
        'video',
        blob,
        { url: tab ? tab.url : '', title: tab ? tab.title : '', tabId: tab && tab.id, meta: { startedAt, endedAt, durationMs: endedAt - startedAt, surface } },
        target
      );
      toast(`Dodano nagranie (${fmtDuration(endedAt - startedAt)})`);
    } catch (e) {
      toast(friendlyError(e), true);
    }
  };
  if (track) track.addEventListener('ended', () => rec.state !== 'inactive' && rec.stop());
  rec.start(1000);
  state.recorder = rec;
  state.recStart = startedAt;
  state.recTimer = setInterval(renderRecording, 500);
  renderRecording();
}

// --- Eksport i wczytywanie ---------------------------------------------------------------------

function extFor(mime) {
  if (!mime) return 'bin';
  if (mime.includes('png')) return 'png';
  if (mime.includes('jpeg')) return 'jpg';
  if (mime.includes('webm')) return 'webm';
  if (mime.includes('mp4')) return 'mp4';
  return 'bin';
}

function mimeFor(name) {
  if (/\.png$/i.test(name)) return 'image/png';
  if (/\.jpe?g$/i.test(name)) return 'image/jpeg';
  if (/\.webm$/i.test(name)) return 'video/webm';
  if (/\.mp4$/i.test(name)) return 'video/mp4';
  return 'application/octet-stream';
}

async function downloadBlob(blob, ext, title) {
  const url = URL.createObjectURL(blob);
  const d = new Date();
  const stamp = `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}-${pad2(d.getHours())}${pad2(d.getMinutes())}`;
  const filename = `ui-feedback-${slugify(title)}-${stamp}.${ext}`;
  await chrome.downloads.download({ url, filename, saveAs: false });
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
  return filename;
}

async function sessionZip(s) {
  const files = [];
  const names = new Map();
  for (const [i, n] of s.notes.entries()) {
    for (const [j, a] of n.attachments.entries()) {
      if (!a.blobKey) continue;
      const blob = await getBlob(a.blobKey);
      if (!blob) continue;
      const name = `media/u${pad2(i + 1)}-${pad2(j + 1)}-${slugify(TYPE_LABELS[a.type] || a.type)}.${extFor(blob.type || a.mime)}`;
      names.set(a.id, name);
      files.push({ name, data: blob });
    }
  }
  const md = sessionMarkdown(s, names);
  const json = JSON.stringify(
    {
      format: EXPORT_FORMAT,
      formatVersion: 1,
      exportedAt: new Date().toISOString(),
      tool: 'UI Feedback ' + chrome.runtime.getManifest().version,
      session: {
        id: s.id,
        title: s.title,
        createdAt: s.createdAt,
        notes: s.notes.map((n) => ({ ...n, attachments: n.attachments.map((a) => ({ ...a, file: names.get(a.id) || null })) })),
      },
    },
    null,
    2
  );
  return makeZip([{ name: 'raport.md', data: md }, { name: 'dane.json', data: json }, ...files]);
}

async function exportSession(s) {
  if (!s.notes.length) throw new Error('Ta sesja nie ma jeszcze uwag.');
  setBusy('Pakuję sesję…');
  const filename = await downloadBlob(await sessionZip(s), 'zip', s.title);
  toast(`Zapisano w Pobranych: ${filename}`);
}

async function exportZip() {
  await saveNow();
  if (!state.session.notes.length) {
    toast(isEmpty(draft()) ? 'Sesja nie ma jeszcze uwag.' : 'Najpierw dodaj bieżącą uwagę do listy.', true);
    return;
  }
  if (!isEmpty(draft())) toast('Uwaga w edytorze nie jest jeszcze dodana, nie trafi do eksportu.');
  await exportSession(state.session);
}

async function exportMarkdown() {
  await saveNow();
  if (!state.session.notes.length) {
    toast(isEmpty(draft()) ? 'Sesja nie ma jeszcze uwag.' : 'Najpierw dodaj bieżącą uwagę do listy.', true);
    return;
  }
  const blob = new Blob([sessionMarkdown(state.session)], { type: 'text/markdown;charset=utf-8' });
  const filename = await downloadBlob(blob, 'md', state.session.title);
  toast(`Zapisano w Pobranych: ${filename}${isEmpty(draft()) ? '' : ' (bez uwagi z edytora)'}`);
}

async function copyMarkdown() {
  await saveNow();
  if (!state.session.notes.length) return toast('Sesja nie ma jeszcze uwag.', true);
  await navigator.clipboard.writeText(sessionMarkdown(state.session));
  toast('Skopiowano raport sesji (bez plików, pełny pakiet daje eksport ZIP)');
}

// Wczytuje paczkę ZIP z „Eksport ZIP” (albo sam dane.json) jako nową sesję.
async function importSessionFile(file) {
  setBusy(`Wczytuję ${file.name}…`);
  let data;
  let entries = new Map();
  if (/\.json$/i.test(file.name)) {
    data = JSON.parse(await file.text());
  } else {
    entries = await readZip(file);
    const key = [...entries.keys()].find((k) => k === 'dane.json' || k.endsWith('/dane.json'));
    if (!key) throw new Error('W paczce nie ma pliku dane.json: to nie jest eksport UI Feedback.');
    data = JSON.parse(new TextDecoder().decode(entries.get(key)));
    // Paczka rozpakowana i spakowana ponownie może mieć wspólny folder nadrzędny.
    const prefix = key.slice(0, -'dane.json'.length);
    if (prefix) entries = new Map([...entries].map(([k, v]) => [k.startsWith(prefix) ? k.slice(prefix.length) : k, v]));
  }
  const src = data && data.session;
  if (!src || !Array.isArray(src.notes)) throw new Error('Plik nie zawiera sesji UI Feedback (brak listy uwag).');

  let missing = 0;
  const notes = [];
  for (const n of src.notes) {
    const atts = [];
    for (const a of n.attachments || []) {
      const copy = { ...a, id: uid() };
      delete copy.file;
      delete copy.blobKey;
      const bytes = a.file ? entries.get(a.file) : null;
      if (bytes) {
        copy.blobKey = 'att:' + copy.id;
        await putBlob(copy.blobKey, new Blob([bytes], { type: a.mime || mimeFor(a.file) }));
      } else if (a.file || a.blobKey) {
        missing++;
      }
      atts.push(copy);
    }
    notes.push({ ...n, id: uid(), pages: n.pages || [], text: n.text || '', attachments: atts });
  }

  const exists = state.index.some((x) => x.id === src.id || (x.title === src.title && !x.deletedAt));
  const now = Date.now();
  const session = {
    id: uid(),
    title: (src.title || 'Wczytana sesja') + (exists ? ' (wczytana)' : ''),
    createdAt: src.createdAt || now,
    updatedAt: now,
    importedAt: now,
    notes,
    draft: newDraft(),
  };
  await store.set('session:' + session.id, session);
  await writeIndexEntry(session);
  await openSession(session.id);
  closeSheet('sessionsSheet');
  toast(`Wczytano sesję: ${notes.length} ${plural(notes.length, 'uwaga', 'uwagi', 'uwag')}${missing ? `, brak ${missing} plików` : ''}`, !!missing);
}

// --- Renderowanie ----------------------------------------------------------------------------

function renderAll() {
  $('sessionTitle').value = state.session.title;
  renderComposer();
  renderNotes();
  renderRecording();
  renderUndo();
}

function renderComposer() {
  $('text').value = draft().text;
  renderScope();
  renderDraftAtts();
}

function renderUndo() {
  const last = state.history[state.history.length - 1];
  $('undoBtn').disabled = !last || !!state.recorder;
  $('undoBtn').title = last ? `Cofnij: ${last.label} (⌘Z)` : 'Nie ma czego cofnąć';
}

function statsPill(page, onToggle) {
  const st = pageStats(page);
  const open = state.openDetails.has(page.id);
  let cls = 'pill';
  let text;
  if (st.errors) {
    cls += ' err';
    text = `${st.errors} ${plural(st.errors, 'błąd', 'błędy', 'błędów')}`;
  } else if (st.warns) {
    cls += ' warn';
    text = `${st.warns} ${plural(st.warns, 'ostrzeżenie', 'ostrzeżenia', 'ostrzeżeń')}`;
  } else if (!page.context) {
    text = 'zbieram dane…';
  } else {
    text = 'bez błędów';
  }
  return h('button', { class: cls, 'aria-expanded': String(open), title: 'Pokaż dane strony', text, onclick: onToggle });
}

function pageDetails(page) {
  const box = h('div', { class: 'details' });
  box.append(h('div', { class: 'url', text: page.url }));
  if (page.context) {
    box.append(h('div', {}, h('span', { class: 'k', text: 'Urządzenie: ' }), deviceSummary(page.context)));
    const load = loadSummary(page.context);
    if (load) box.append(h('div', {}, h('span', { class: 'k', text: 'Ładowanie: ' }), load));
  } else {
    box.append(h('div', { class: 'k', text: 'Dane urządzenia jeszcze nie zebrane (strona się ładuje albo nie odpowiada).' }));
  }
  if (page.clicks.length) {
    box.append(h('div', {}, h('span', { class: 'k', text: 'Kliknięcia: ' }), page.clicks.slice(-8).map((c) => c.label).join(', ')));
  }
  const important = page.logs.filter((l) => l.level === 'error' || l.level === 'warn');
  if (important.length) {
    important.slice(0, 15).forEach((l) => box.append(h('div', { class: 'log ' + l.level, text: logLine(l) })));
    if (important.length > 15) box.append(h('div', { class: 'k', text: `… i ${important.length - 15} więcej w eksporcie` }));
  } else if (page.context) {
    box.append(h('div', { class: 'k', text: 'Konsola: bez błędów i ostrzeżeń.' }));
  }
  return box;
}

function pageItem(note, page, i, { editable, onChange }) {
  const li = h('li', { class: 'page', title: page.url });
  const toggle = (e) => {
    e.stopPropagation();
    state.openDetails.has(page.id) ? state.openDetails.delete(page.id) : state.openDetails.add(page.id);
    li.replaceWith(pageItem(note, page, i, { editable, onChange }));
  };
  const sub = [pagePath(page), i > 0 ? VIA_LABELS[page.via] || page.via : null, fmtTime(page.at)].filter(Boolean).join(' · ');
  const remove =
    editable && note.pages.length > 1
      ? h('button', {
          class: 'x',
          title: 'Usuń tę stronę z uwagi',
          text: '×',
          onclick: (e) => {
            e.stopPropagation();
            pushHistory('Usunięto stronę ze ścieżki');
            note.pages = note.pages.filter((p) => p.id !== page.id);
            scheduleSave();
            onChange();
            toast('Usunięto stronę ze ścieżki', false, undoAction);
          },
        })
      : null;
  li.append(
    h(
      'div',
      { class: 'page-row' },
      h('span', { class: 'page-no', text: String(i + 1) }),
      h('div', { class: 'page-main' }, h('div', { class: 'page-title', text: page.title || pagePath(page) }), h('div', { class: 'page-sub', text: sub })),
      h('div', { class: 'page-side' }, statsPill(page, toggle), remove)
    )
  );
  if (state.openDetails.has(page.id)) li.append(pageDetails(page));
  return li;
}

function pagesList(note, opts) {
  const ol = h('ol', { class: 'pages' });
  note.pages.forEach((p, i) => ol.append(pageItem(note, p, i, opts)));
  return ol;
}

function renderScope() {
  const el = $('scope');
  el.textContent = '';
  const d = draft();
  if (!d.pages.length) {
    const sys = state.focus && isRestricted(state.focus.url);
    el.append(h('p', { class: 'hint', text: sys ? 'To strona systemowa Chrome: wtyczka tu nie działa. Przejdź na testowaną stronę.' : 'Otwórz stronę, którą testujesz.' }));
    return;
  }
  if (isEmpty(d)) {
    const p = d.pages[0];
    el.append(
      h('div', { class: 'scope-head' }, h('span', { class: 'pill', text: 'Teraz' }), h('span', { class: 'scope-text', title: p.url, text: `${p.title || pagePath(p)}  ${p.title ? pagePath(p) : ''}` })),
      h('p', { class: 'hint', text: 'Gdy zaczniesz pisać, uwaga przypnie się do tej strony. Przejście dalej zrobi z niej ścieżkę.' })
    );
    return;
  }
  const n = d.pages.length;
  const label = n === 1 ? 'Jedna strona' : `Ścieżka · ${n} ${plural(n, 'strona', 'strony', 'stron')}`;
  el.append(h('div', { class: 'scope-head' }, h('span', { class: 'pill accent', text: label }), n > 1 ? h('span', { class: 'hint', text: 'zbieram kolejne strony' }) : null));
  el.append(pagesList(d, { editable: true, onChange: renderScope }));
}

function attItem(note, a, j, pool, { insert }) {
  let thumb;
  if (a.type === 'video') {
    thumb = h('div', { class: 'thumb', title: 'Otwórz' });
    thumb.innerHTML = '<svg viewBox="0 0 24 24"><path d="M8 5l11 7-11 7z"/></svg>';
  } else {
    thumb = h('img', { class: 'thumb', alt: TYPE_LABELS[a.type] || a.type, title: 'Otwórz' });
    if (a.blobKey) {
      getBlob(a.blobKey).then((b) => {
        if (!b) return;
        const u = URL.createObjectURL(b);
        state.pools[pool].push(u);
        thumb.src = u;
      });
    }
  }
  const open = () => openViewer(note, a);
  thumb.addEventListener('click', open);

  let meta = fmtTime(a.at);
  if (a.type === 'video' && a.meta) meta += ` · ${fmtDuration(a.meta.durationMs || 0)}`;
  if (a.url) meta += ` · ${a.title || a.url}`;
  if (!a.blobKey) meta += ' · brak pliku';

  const cap = h('input', { class: 'cap', placeholder: 'Opis do załącznika', value: a.caption || '' });
  cap.addEventListener('input', () => {
    historyBurst('cap:' + a.id, 'Edycja opisu załącznika');
    a.caption = cap.value;
    scheduleSave();
  });
  const del = h('button', { class: 'btn link small', text: 'Usuń' });
  del.addEventListener('click', guarded(() => removeAttachment(note, a)));

  return h(
    'li',
    { class: 'att' },
    thumb,
    h(
      'div',
      { class: 'att-main' },
      h('div', { class: 'att-type', text: `${j + 1}. ${TYPE_LABELS[a.type] || a.type}` }),
      h('div', { class: 'att-meta', title: a.url || '', text: meta }),
      cap,
      h(
        'div',
        { class: 'att-actions' },
        h('button', { class: 'btn link small', text: 'Otwórz', onclick: open }),
        insert ? h('button', { class: 'btn link small', text: 'Wstaw do opisu', onclick: () => insertIntoText(`[Zał. ${j + 1}${a.caption ? ': ' + a.caption : ''}] `) }) : null,
        del
      )
    )
  );
}

function renderDraftAtts() {
  revokePool('draft');
  const ul = $('draftAtts');
  ul.textContent = '';
  const d = draft();
  d.attachments.forEach((a, j) => ul.append(attItem(d, a, j, 'draft', { insert: true })));
}

function renderNotes() {
  revokePool('list');
  const ol = $('notes');
  ol.textContent = '';
  const notes = state.session.notes;
  $('noteCount').textContent = notes.length ? String(notes.length) : '';
  $('notesEmpty').hidden = notes.length > 0;

  notes.forEach((n, i) => {
    const open = state.expanded.has(n.id);
    const st = noteStats(n);
    const toggle = () => {
      open ? state.expanded.delete(n.id) : state.expanded.add(n.id);
      renderNotes();
    };
    const title = h('span', { class: 'note-title', text: noteHeadline(n) });
    const head = h('button', { class: 'note-head', onclick: toggle, 'aria-expanded': String(open) }, h('span', { class: 'num', text: String(i + 1) }), title, h('span', { class: 'note-time', text: fmtTime(n.savedAt || n.createdAt) }));

    const where = n.pages.length > 1 ? `Ścieżka · ${n.pages.length} ${plural(n.pages.length, 'strona', 'strony', 'stron')}` : n.pages[0] ? n.pages[0].title || pagePath(n.pages[0]) : 'bez strony';
    const sub = h(
      'div',
      { class: 'note-sub' },
      h('span', { class: 'pill' + (n.pages.length > 1 ? ' accent' : ''), text: where }),
      n.attachments.length ? h('span', { class: 'pill', text: `${n.attachments.length} zał.` }) : null,
      st.errors ? h('span', { class: 'pill err', text: `${st.errors} ${plural(st.errors, 'błąd', 'błędy', 'błędów')}` }) : null
    );
    const li = h('li', { class: 'note' + (open ? ' open' : '') }, head, sub);

    if (open) {
      const body = h('div', { class: 'note-body' });
      const ta = h('textarea', { rows: '5', placeholder: 'Opis uwagi' });
      ta.value = n.text;
      ta.addEventListener('input', () => {
        historyBurst('note:' + n.id, `Edycja uwagi ${i + 1}`);
        n.text = ta.value;
        n.updatedAt = Date.now();
        title.textContent = noteHeadline(n);
        scheduleSave();
      });
      body.append(ta);
      if (n.pages.length) body.append(pagesList(n, { editable: true, onChange: renderNotes }));
      if (n.attachments.length) {
        const ul = h('ul', { class: 'atts' });
        n.attachments.forEach((a, j) => ul.append(attItem(n, a, j, 'list', { insert: false })));
        body.append(ul);
      }
      const del = h('button', {
        class: 'btn link small',
        text: 'Usuń uwagę',
        onclick: guarded(async () => {
          pushHistory(`Usunięto uwagę ${i + 1}`);
          state.session.notes = state.session.notes.filter((x) => x.id !== n.id);
          state.expanded.delete(n.id);
          await saveNow();
          renderNotes();
          toast(`Usunięto uwagę ${i + 1}`, false, undoAction);
        }),
      });
      body.append(
        h(
          'div',
          { class: 'note-actions' },
          h('button', {
            class: 'btn link small',
            text: 'Kopiuj jako Markdown',
            onclick: guarded(async () => {
              await navigator.clipboard.writeText(noteMarkdown(n, i + 1));
              toast(`Skopiowano uwagę ${i + 1}`);
            }),
          }),
          del,
          h('button', { class: 'btn link small', text: 'Zwiń', onclick: toggle })
        )
      );
      li.append(body);
    }
    ol.append(li);
  });
}

function openViewer(note, a) {
  const q = new URLSearchParams({ s: state.session.id, n: note.id, a: a.id });
  chrome.tabs.create({ url: chrome.runtime.getURL('viewer/viewer.html?' + q) });
}

function renderRecording() {
  const rec = !!state.recorder;
  $('recBtn').classList.toggle('recording', rec);
  $('recLabel').textContent = rec ? fmtDuration(Date.now() - state.recStart) : 'Nagraj';
  $('openSessions').disabled = rec;
  $('openHistory').disabled = rec;
  renderToolsState();
  renderUndo();
}

function renderToolsState() {
  document.querySelectorAll('.tools button').forEach((b) => {
    b.disabled = state.busy && b.dataset.tool !== 'record';
  });
}

// --- Skróty narzędzi zaznaczania ---------------------------------------------------------------
// S jak wycinek ekranu (Win+Shift+S), C jak wybór elementu w DevTools (Ctrl+Shift+C), P jak pinezka.

const TOOL_KEYS = { s: 'area', c: 'element', p: 'pin' };
const TOOL_COMMANDS = { 'tool-area': 'area', 'tool-element': 'element', 'tool-pin': 'pin' };
// Narzędzia, które wolno uruchomić z narzędziownika na stronie (lista w content/agent.js).
const MENU_TOOLS = ['pin', 'element', 'area', 'visible', 'full'];

// Miejsce wskazane narzędziownikiem: punkt i opis elementu z content/agent.js.
function toolPreset(msg) {
  const pt = msg.point;
  const el = msg.element;
  const num = (v) => typeof v === 'number' && isFinite(v);
  if (!pt || !el || !el.rect || !el.viewport) return null;
  if (![pt.x, pt.y, el.rect.x, el.rect.y, el.rect.width, el.rect.height, el.viewport.width, el.viewport.height].every(num)) return null;
  return { point: { x: pt.x, y: pt.y }, element: el };
}
const PRESET_TOOLS = { pin: (preset) => toolPin(preset), element: (preset) => toolElement(preset) };

// Skrót użyty w trakcie zaznaczania anuluje je, tak jak Esc.
function runTool(name, preset = null) {
  if (state.busy) {
    if (busyCancelFn) $('busyCancel').click();
    return;
  }
  const btn = document.querySelector(`.tools button[data-tool="${name}"]`);
  if (!btn || btn.disabled) return;
  if (preset && PRESET_TOOLS[name]) guarded(PRESET_TOOLS[name])(preset);
  else btn.click();
}

// Podpowiedzi przycisków pokazują skróty faktycznie ustawione w chrome://extensions/shortcuts.
async function renderShortcuts() {
  const commands = await chrome.commands.getAll();
  for (const [command, tool] of Object.entries(TOOL_COMMANDS)) {
    const btn = document.querySelector(`.tools button[data-tool="${tool}"]`);
    const key = Object.keys(TOOL_KEYS).find((k) => TOOL_KEYS[k] === tool).toUpperCase();
    const cmd = commands.find((c) => c.name === command);
    btn.title += cmd && cmd.shortcut ? ` (${cmd.shortcut}, w panelu samo ${key})` : ` (w panelu ${key})`;
  }
}

// --- Arkusze -------------------------------------------------------------------------------------

function openSheet(id) {
  if (id === 'sessionsSheet') renderSessionsSheet();
  if (id === 'historySheet') renderHistory();
  $(id).hidden = false;
}
function closeSheet(id) {
  $(id).hidden = true;
}

function sessionMeta(x) {
  const parts = [fmtDay(x.updatedAt), `${x.count || 0} ${plural(x.count || 0, 'uwaga', 'uwagi', 'uwag')}`];
  if (x.atts) parts.push(`${x.atts} zał.`);
  if (x.importedAt) parts.push('wczytana z pliku');
  return parts.join(' · ');
}

function renderSessionsSheet() {
  const list = $('sessionList');
  list.textContent = '';
  for (const x of activeSessions()) {
    const current = state.session && x.id === state.session.id;
    const save = h('button', {
      class: 'btn link small',
      text: 'Zapisz do pliku',
      title: 'Pobierz sesję jako ZIP (można ją potem wczytać)',
      onclick: guarded(async () => {
        if (current) await saveNow();
        const s = current ? state.session : await store.get('session:' + x.id);
        await exportSession(s);
      }),
    });
    const del = h('button', { class: 'btn link small', text: 'Usuń', onclick: guarded(() => trashSession(x.id)) });
    list.append(
      h(
        'li',
        { class: 'srow' + (current ? ' current' : '') },
        h(
          'button',
          {
            class: 'srow-main',
            disabled: current ? 'disabled' : null,
            onclick: guarded(async () => {
              await openSession(x.id);
              closeSheet('sessionsSheet');
            }),
          },
          h('div', { class: 'srow-title' }, h('span', { text: x.title || 'Bez nazwy' }), current ? h('span', { class: 'pill accent', text: 'Otwarta' }) : null),
          h('div', { class: 'srow-meta', text: sessionMeta(x) })
        ),
        h('div', { class: 'srow-actions' }, save, del)
      )
    );
  }

  const trash = trashedSessions();
  $('trashBox').hidden = !trash.length;
  const tl = $('trashList');
  tl.textContent = '';
  for (const x of trash) {
    const purge = h('button', { class: 'btn link small', text: 'Usuń na stałe' });
    purge.addEventListener('click', () => confirmClick(purge, 'Na pewno? Nie da się cofnąć', guarded(() => purgeSession(x.id))));
    tl.append(
      h(
        'li',
        { class: 'srow' },
        h('div', { class: 'srow-main' }, h('div', { class: 'srow-title' }, h('span', { text: x.title || 'Bez nazwy' })), h('div', { class: 'srow-meta', text: `usunięta ${fmtDay(x.deletedAt)} · ${sessionMeta(x)}` })),
        h('div', { class: 'srow-actions' }, h('button', { class: 'btn link small', text: 'Przywróć', onclick: guarded(() => restoreSession(x.id)) }), purge)
      )
    );
  }
}

function renderHistory() {
  const ol = $('historyList');
  ol.textContent = '';
  const entries = [...state.history].reverse();
  $('historyEmpty').hidden = entries.length > 0;
  entries.forEach((e) => {
    const n = e.snap.notes.length;
    ol.append(
      h(
        'li',
        { class: 'hrow' },
        h('span', { class: 't', text: fmtTime(e.at) }),
        h('div', { class: 'l' }, h('div', { text: e.label }), h('div', { class: 's', text: `przed zmianą: ${n} ${plural(n, 'uwaga', 'uwagi', 'uwag')}` })),
        h('button', { class: 'btn link small', text: 'Przywróć', onclick: guarded(() => restoreHistory(e.id)) })
      )
    );
  });
}

// --- Zdarzenia przeglądarki --------------------------------------------------------------------

function isFocusTab(tabId) {
  return state.focus && state.focus.tabId === tabId;
}

function viaFrom(d) {
  const q = d.transitionQualifiers || [];
  if (q.includes('forward_back')) return 'back_forward';
  return d.transitionType || 'link';
}

function bindBrowserEvents() {
  chrome.tabs.onActivated.addListener(async ({ tabId, windowId }) => {
    if (windowId !== state.windowId || !state.session) return;
    try {
      const tab = await chrome.tabs.get(tabId);
      onFocusPage(tab.id, tab.url || tab.pendingUrl || '', tab.title, 'tab_switch');
      primeAgent(tab);
    } catch (_) {}
  });

  chrome.webNavigation.onCommitted.addListener((d) => {
    if (d.frameId !== 0 || !isFocusTab(d.tabId) || !state.session) return;
    onFocusPage(d.tabId, d.url, '', viaFrom(d));
  });

  const spa = (via) => (d) => {
    if (d.frameId !== 0 || !isFocusTab(d.tabId) || !state.session) return;
    if (state.focus.url === d.url) return;
    onFocusPage(d.tabId, d.url, state.focus.title, via);
    const d2 = draft();
    const p = findPage(d2, d.tabId, d.url);
    if (p && !isEmpty(d2)) setTimeout(() => fillContext(p, false), 900);
  };
  chrome.webNavigation.onHistoryStateUpdated.addListener(spa('spa'));
  chrome.webNavigation.onReferenceFragmentUpdated.addListener(spa('hash'));

  chrome.webNavigation.onCompleted.addListener((d) => {
    if (d.frameId !== 0 || !state.session) return;
    const d2 = draft();
    if (isEmpty(d2)) return;
    const p = findPage(d2, d.tabId, d.url);
    if (p && !p.context) setTimeout(() => fillContext(p, false), 500);
  });

  chrome.tabs.onUpdated.addListener((tabId, change, tab) => {
    if (!change.title || !state.session) return;
    if (isFocusTab(tabId) && state.focus.url === tab.url) state.focus.title = change.title;
    const p = findPage(draft(), tabId, tab.url);
    if (p && p.url === tab.url && p.title !== change.title) {
      p.title = change.title;
      renderScope();
      scheduleSave();
    }
  });

  chrome.runtime.onMessage.addListener((msg, sender) => {
    if (!sender.tab || !state.session) return;
    if (msg.type === 'uifb:run-tool') {
      // Narzędziownik na stronie (przytrzymany prawy przycisk) w aktywnej karcie okna tego panelu.
      if (sender.tab.windowId === state.windowId && sender.tab.active && MENU_TOOLS.includes(msg.tool)) runTool(msg.tool, toolPreset(msg));
      return;
    }
    const d = draft();
    if (isEmpty(d)) return;
    if (msg.type === 'uifb:page-logs') {
      let touched = false;
      for (const e of msg.entries || []) {
        const p = findPage(d, sender.tab.id, e.url);
        if (!p) continue;
        mergeLogs(p, [e]);
        touched = true;
      }
      if (touched) {
        renderScope();
        scheduleSave();
      }
    } else if (msg.type === 'uifb:page-click') {
      const p = findPage(d, sender.tab.id, msg.click.url);
      if (p && p.clicks.length < MAX_CLICKS_PER_PAGE) {
        p.clicks.push(msg.click);
        scheduleSave();
      }
    }
  });
}

// --- UI ------------------------------------------------------------------------------------------

function bindUI() {
  $('openSessions').addEventListener('click', () => openSheet('sessionsSheet'));
  $('openHistory').addEventListener('click', () => openSheet('historySheet'));
  $('undoBtn').addEventListener('click', guarded(undo));
  document.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', () => closeSheet(b.dataset.close)));

  $('newSession').addEventListener('click', guarded(async () => {
    await saveNow();
    await openSession(await createSession());
    closeSheet('sessionsSheet');
    $('sessionTitle').focus();
    $('sessionTitle').select();
  }));
  $('importSession').addEventListener('click', () => $('importFile').click());
  $('importFile').addEventListener('change', guarded(async (e) => {
    const file = e.target.files && e.target.files[0];
    e.target.value = '';
    if (file) await importSessionFile(file);
  }));

  $('sessionTitle').addEventListener('input', (e) => {
    historyBurst('title', 'Zmiana nazwy sesji');
    state.session.title = e.target.value;
    scheduleSave();
  });
  $('text').addEventListener('input', (e) => setDraftText(e.target.value));
  $('text').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      guarded(commitDraft)();
    }
  });
  $('commit').addEventListener('click', guarded(commitDraft));
  $('clearDraft').addEventListener('click', guarded(async () => {
    if (!isEmpty(draft())) await clearDraft();
  }));

  // Bez argumentów: zdarzenie kliknięcia nie może trafić do narzędzia jako wskazane miejsce.
  const tools = { visible: toolVisible, full: toolFull, area: toolArea, element: () => toolElement(), pin: () => toolPin(), record: toolRecord };
  document.querySelectorAll('.tools button').forEach((b) => b.addEventListener('click', guarded(tools[b.dataset.tool])));
  chrome.commands.onCommand.addListener((command, tab) => {
    if (!TOOL_COMMANDS[command] || !state.session) return;
    if (tab && tab.windowId !== state.windowId) return;
    runTool(TOOL_COMMANDS[command]);
  });
  renderShortcuts().catch(() => {});
  $('busyCancel').addEventListener('click', () => {
    if (busyCancelFn) busyCancelFn();
    clearBusy();
  });

  $('exportZip').addEventListener('click', guarded(exportZip));
  $('exportMd').addEventListener('click', guarded(exportMarkdown));
  $('copyMd').addEventListener('click', guarded(copyMarkdown));
  $('deleteSession').addEventListener('click', guarded(() => trashSession(state.session.id)));
  $('toastAction').addEventListener('click', () => {
    $('toast').hidden = true;
    if (toastActionFn) toastActionFn();
  });

  // ⌘Z / Ctrl+Z poza polami tekstowymi = cofnij krok sesji (w polach działa zwykłe cofanie tekstu).
  document.addEventListener('keydown', (e) => {
    const inField = e.target.closest && e.target.closest('textarea, input');
    if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === 'z' && !inField) {
      e.preventDefault();
      guarded(undo)();
    }
    if (e.key === 'Escape') {
      // Po kliknięciu narzędzia fokus zostaje w panelu, więc Esc trafia tutaj, a nie do strony.
      if (busyCancelFn) {
        e.preventDefault();
        $('busyCancel').click();
        return;
      }
      ['sessionsSheet', 'historySheet'].forEach(closeSheet);
    }
    // Same litery działają tylko poza polami tekstowymi; z każdego miejsca działają skróty z manifestu.
    const tool = TOOL_KEYS[e.key.toLowerCase()];
    const sheetOpen = !$('sessionsSheet').hidden || !$('historySheet').hidden;
    if (tool && !inField && !sheetOpen && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey && !e.repeat) {
      e.preventDefault();
      runTool(tool);
    }
  });

  window.addEventListener('pagehide', () => saveNow());
}

function connectPort() {
  try {
    const port = chrome.runtime.connect({ name: 'uifb-panel' });
    port.onDisconnect.addListener(() => setTimeout(connectPort, 1000));
  } catch (_) {}
  chrome.storage.local.set({ uifbCollect: true });
}

async function cleanupV01() {
  const all = await chrome.storage.local.get(null);
  const old = Object.keys(all).filter((k) => k === 'notesIndex' || k === 'currentNoteId' || k === 'tracking' || k.startsWith('note:') || k.startsWith('steps:'));
  if (old.length) await chrome.storage.local.remove(old);
}

async function init() {
  bindUI();
  bindBrowserEvents();
  connectPort();
  await cleanupV01();
  state.windowId = (await chrome.windows.getCurrent()).id;
  try {
    const tab = await activeTab();
    state.focus = { tabId: tab.id, url: tab.url || '', title: tab.title || '' };
    primeAgent(tab);
  } catch (_) {}
  state.index = (await store.get('sessionsIndex')) || [];
  await purgeOldTrash();
  let id = await store.get('currentSessionId');
  const live = activeSessions();
  if (!id || !live.find((s) => s.id === id)) id = live[0] && live[0].id;
  if (!id) id = await createSession();
  await openSession(id);
  gcBlobs().catch(() => {});
}

init().catch((e) => toast(friendlyError(e), true));
