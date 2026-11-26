import { getBlob } from '../lib/db.js';
import { TYPE_LABELS, fmtDateTime } from '../lib/report.js';

const params = new URLSearchParams(location.search);
const sessionId = params.get('s');
const noteId = params.get('n');
const attId = params.get('a');
const content = document.getElementById('content');

function ext(mime) {
  if (!mime) return 'bin';
  if (mime.includes('png')) return 'png';
  if (mime.includes('jpeg')) return 'jpg';
  if (mime.includes('webm')) return 'webm';
  return 'bin';
}

async function main() {
  const key = 'session:' + sessionId;
  const session = (await chrome.storage.local.get(key))[key];
  const notes = session ? [...session.notes, session.draft].filter(Boolean) : [];
  const note = notes.find((n) => n.id === noteId);
  const a = note && note.attachments.find((x) => x.id === attId);
  if (!a) {
    content.textContent = 'Nie znaleziono załącznika (mógł zostać usunięty).';
    return;
  }
  const label = TYPE_LABELS[a.type] || a.type;
  document.title = `${label} · ${session.title}`;
  document.getElementById('title').textContent = `${label}${a.caption ? ': ' + a.caption : ''}`;
  document.getElementById('meta').textContent = `${session.title} · ${fmtDateTime(a.at)}${a.url ? ' · ' + a.url : ''}`;

  const dl = document.getElementById('download');

  const blob = a.blobKey ? await getBlob(a.blobKey) : null;
  if (!blob) {
    content.textContent = 'Plik załącznika nie jest dostępny.';
    return;
  }
  const url = URL.createObjectURL(blob);
  const media = document.createElement(a.type === 'video' ? 'video' : 'img');
  media.src = url;
  if (a.type === 'video') media.controls = true;
  content.append(media);

  if (a.meta && a.meta.element) {
    const pre = document.createElement('pre');
    pre.textContent = JSON.stringify(a.meta.element, null, 2);
    const wrap = document.createElement('div');
    wrap.style.cssText = 'display:flex;flex-direction:column;gap:16px;align-items:center;width:100%';
    content.textContent = '';
    wrap.append(media, pre);
    content.append(wrap);
  }

  dl.href = url;
  dl.download = `${a.type}-${a.id}.${ext(blob.type)}`;
  dl.hidden = false;
}

main().catch((e) => {
  content.textContent = 'Błąd: ' + e.message;
});
