"use strict";

/* ============ POSKO SPA — Firebase Auth + Firestore via window.PoskoAPI ============ */

const store = {
  unread: 0,
  unreadDm: 0,
  ownsNode: false,
  get me() {
    return window.PoskoAPI ? window.PoskoAPI.getSession() : null;
  },
  get pending() {
    return window.PoskoAPI ? window.PoskoAPI.getPendingOnboarding() : null;
  },
};

const UI_PREFS_KEY = "posko_ui_prefs";
const DEFAULT_UI_SETTINGS = {
  theme: "light",
  density: "comfortable",
  textSize: "normal",
  profileVisibility: "public",
  allowTip: true,
  allowReply: "everyone",
  hideJualPreview: false,
  notifReply: true,
  notifMention: true,
  notifFollow: true,
};

function readStoredUiPrefs() {
  try {
    const raw = localStorage.getItem(UI_PREFS_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch (e) {
    return null;
  }
}

function getEffectiveSettings() {
  const fromMe = store.me && store.me.settings ? store.me.settings : null;
  const fromLocal = readStoredUiPrefs();
  return { ...DEFAULT_UI_SETTINGS, ...(fromLocal || {}), ...(fromMe || {}) };
}

function applyViewerSettings(settings, persistLocal = true) {
  const s = { ...DEFAULT_UI_SETTINGS, ...(settings || {}) };
  const prefersDark = Boolean(window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches);
  const isDark = s.theme === "dark" || (s.theme === "system" && prefersDark);
  const root = document.documentElement;
  root.classList.toggle("theme-dark", isDark);
  root.classList.toggle("density-compact", s.density === "compact");
  root.classList.toggle("text-large", s.textSize === "large");
  const metaTheme = document.querySelector('meta[name="theme-color"]');
  if (metaTheme) metaTheme.setAttribute("content", isDark ? "#0f1419" : "#0b5a34");
  if (persistLocal) {
    try {
      localStorage.setItem(
        UI_PREFS_KEY,
        JSON.stringify({
          theme: s.theme,
          density: s.density,
          textSize: s.textSize,
          hideJualPreview: Boolean(s.hideJualPreview),
        })
      );
    } catch (e) {}
  }
  return s;
}

if (window.matchMedia) {
  const _osDarkMq = window.matchMedia("(prefers-color-scheme: dark)");
  const _onOsDarkChange = () => {
    const cur = getEffectiveSettings();
    if (cur.theme === "system") applyViewerSettings(cur, false);
  };
  if (_osDarkMq.addEventListener) _osDarkMq.addEventListener("change", _onOsDarkChange);
}

let _apiInFlight = 0;
let _lbTimer = null;
function loadStart() {
  _apiInFlight++;
  if (_apiInFlight === 1) {
    clearTimeout(_lbTimer);
    _lbTimer = setTimeout(() => {
      const b = document.getElementById("loadbar");
      if (b) b.classList.add("on");
    }, 120);
  }
}
function loadEnd() {
  _apiInFlight = Math.max(0, _apiInFlight - 1);
  if (_apiInFlight === 0) {
    clearTimeout(_lbTimer);
    const b = document.getElementById("loadbar");
    if (b) b.classList.remove("on");
  }
}
async function runTask(fn) {
  loadStart();
  try {
    return await fn();
  } finally {
    loadEnd();
  }
}

const $view = document.getElementById("view");
const $side = document.getElementById("side");
const $modalRoot = document.getElementById("modal-root");
const esc = s =>
  String(s ?? "").replace(/[&<>"']/g, c => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  }[c]));

function flash(msg, isErr = false) {
  const f = document.getElementById("flash");
  if (!f) return;
  f.innerHTML = msg ? `<div class="flash${isErr ? " error" : ""}">${esc(msg)}</div>` : "";
}

/* ---------- Accessible Inline Modals ---------- */
function closeModal() {
  if ($modalRoot) $modalRoot.innerHTML = "";
}
function showModal({ title, bodyHtml, confirmText = "OK", cancelText = "Batal", danger = false, wide = false, onConfirm }) {
  if (!$modalRoot) return;
  $modalRoot.innerHTML = `
    <div class="modal-backdrop" id="posko-modal-bg" role="dialog" aria-modal="true">
      <div class="modal-card${wide ? " wide" : ""}">
        <div class="modal-head">${esc(title)}</div>
        <div class="modal-body${wide ? " scroll" : ""}">${bodyHtml}</div>
        <div class="modal-foot">
          ${cancelText ? `<button type="button" class="btn" id="pm-cancel">${esc(cancelText)}</button>` : ""}
          ${confirmText ? `<button type="button" class="btn ${danger ? "danger" : "primary"}" id="pm-ok">${esc(confirmText)}</button>` : ""}
        </div>
      </div>
    </div>`;
  const bg = document.getElementById("posko-modal-bg");
  const cancelBtn = document.getElementById("pm-cancel");
  const okBtn = document.getElementById("pm-ok");
  if (cancelBtn) cancelBtn.onclick = closeModal;
  bg.onclick = e => {
    if (e.target === bg) closeModal();
  };
  if (okBtn) {
    okBtn.onclick = async () => {
      if (onConfirm) {
        const keepOpen = await onConfirm();
        if (keepOpen === false) return;
      }
      closeModal();
    };
  }
}
function showConfirmModal(title, message, onYes, danger = false) {
  showModal({
    title,
    bodyHtml: `<p style="margin:0">${esc(message)}</p>`,
    confirmText: danger ? "Hapus" : "Lanjutkan",
    cancelText: "Batal",
    danger,
    onConfirm: onYes,
  });
}

/* ---------- Stickers & Upload ---------- */
const STICKER_CDN = "https://cdn.jsdelivr.net/gh/xhamzar/posko-stickers@main/";
let _stikCache = null;

function insertTextToTextarea(ta, text, wrapBefore = "", wrapAfter = "") {
  if (!ta) return;
  const st = ta.selectionStart ?? ta.value.length;
  const en = ta.selectionEnd ?? ta.value.length;
  const sel = ta.value.slice(st, en);
  let inserted = "";
  if (wrapBefore || wrapAfter) {
    inserted = wrapBefore + (sel || text) + wrapAfter;
  } else {
    const before = ta.value.slice(0, st);
    const pad = before && !/\n$/.test(before) && text.startsWith("[stiker:") ? "\n" : "";
    inserted = pad + text;
  }
  ta.value = ta.value.slice(0, st) + inserted + ta.value.slice(en);
  ta.focus();
  const pos = st + inserted.length;
  try {
    ta.setSelectionRange(pos, pos);
  } catch (e) {}
}

function prettyStik(x) {
  return String(x).replace(/[-_]+/g, " ").replace(/\b\w/g, c => c.toUpperCase());
}

async function loadStikPacks() {
  if (_stikCache) return _stikCache;
  let manifest = null;
  try {
    const r = await fetch(STICKER_CDN + "manifest.json");
    if (r.ok) manifest = await r.json();
  } catch (e) {}
  let paths = [];
  try {
    const r = await fetch("https://api.github.com/repos/xhamzar/posko-stickers/git/trees/main?recursive=1");
    if (r.ok) {
      const j = await r.json();
      paths = (j.tree || []).filter(x => x.type === "blob").map(x => x.path);
    }
  } catch (e) {}
  const IMG_RE = /\.(webp|png|gif|jpe?g|apng|avif)$/i;
  const packs = new Map();
  const ensure = id => {
    if (!packs.has(id)) packs.set(id, { id, name: prettyStik(id), stickers: [], seen: new Set() });
    return packs.get(id);
  };
  if (manifest && Array.isArray(manifest.packs)) {
    for (const p of manifest.packs) {
      const pack = ensure(p.id);
      if (p.name) pack.name = p.name;
      for (const st of p.stickers || []) {
        if (st.file && !pack.seen.has(st.file)) {
          pack.seen.add(st.file);
          pack.stickers.push({
            file: st.file,
            label: st.label || prettyStik(st.file.split("/").pop().replace(/\.[^.]+$/, "")),
          });
        }
      }
    }
  }
  for (const path of paths) {
    const m = path.match(/^packs\/([^/]+)\/([^/]+)$/);
    if (!m || !IMG_RE.test(m[2])) continue;
    const pack = ensure(m[1]);
    if (!pack.seen.has(path)) {
      pack.seen.add(path);
      pack.stickers.push({ file: path, label: prettyStik(m[2].replace(/\.[^.]+$/, "")) });
    }
  }
  const out = [...packs.values()]
    .filter(p => p.stickers.length)
    .map(p => ({ id: p.id, name: p.name, stickers: p.stickers }));
  if (!out.length) throw new Error("Tidak ada stiker");
  _stikCache = { packs: out };
  return _stikCache;
}

async function toggleStiker(target) {
  const panel = document.querySelector(`.stik-panel[data-panel="${target}"]`);
  if (!panel) return;
  if (!panel.hidden) {
    panel.hidden = true;
    return;
  }
  panel.hidden = false;
  if (panel.dataset.loaded) return;
  panel.innerHTML = `<div class="muted">Memuat stiker…</div>`;
  try {
    const data = await loadStikPacks();
    panel.innerHTML = data.packs
      .map(
        pack => `
      <div class="stik-pack">${esc(pack.name)}</div>
      <div class="stik-grid">${pack.stickers
        .map(
          st => `
        <button type="button" class="stik-item" title="${esc(st.label)}" onclick="pickStiker('${target}', '${esc(st.file)}')"><img src="${STICKER_CDN}${esc(st.file)}" alt="${esc(st.label)}" loading="lazy"></button>`
        )
        .join("")}
      </div>`
      )
      .join("");
    panel.dataset.loaded = "1";
  } catch (e) {
    panel.innerHTML = `<div class="muted">Stiker belum bisa dimuat. Coba lagi nanti.</div>`;
  }
}

function pickStiker(target, file) {
  const ta = document.getElementById(target);
  if (ta) insertTextToTextarea(ta, `[stiker:${STICKER_CDN}${file}]`);
  const panel = document.querySelector(`.stik-panel[data-panel="${target}"]`);
  if (panel) panel.hidden = true;
}

function fileToB64(blob) {
  return new Promise((res, rej) => {
    const fr = new FileReader();
    fr.onload = () => res(String(fr.result).split(",")[1]);
    fr.onerror = rej;
    fr.readAsDataURL(blob);
  });
}

async function compressImage(file) {
  if (file.type === "image/gif") {
    if (file.size > 2_500_000) throw new Error("GIF terlalu besar (maks 2,5MB)");
    return await fileToB64(file);
  }
  const bmp = await createImageBitmap(file);
  const scale = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
  const cv = document.createElement("canvas");
  cv.width = Math.round(bmp.width * scale);
  cv.height = Math.round(bmp.height * scale);
  cv.getContext("2d").drawImage(bmp, 0, 0, cv.width, cv.height);
  const blob = await new Promise(res => cv.toBlob(res, "image/jpeg", 0.82));
  if (!blob) throw new Error("Gagal memproses gambar");
  return await fileToB64(blob);
}

const IMGBB_KEY = "0c269acc21a39ba4cbe043fc6eb9df43";
async function uploadImage(input, targetId) {
  const file = input.files && input.files[0];
  const row = input.closest(".uprow");
  const status = row ? row.querySelector(".up-status") : null;
  input.value = "";
  if (!file) return;
  loadStart();
  try {
    if (status) status.textContent = "Menyiapkan gambar…";
    const b64 = await compressImage(file);
    if (status) status.textContent = "Mengupload…";
    const fd = new FormData();
    fd.append("image", b64);
    const resp = await fetch("https://api.imgbb.com/1/upload?key=" + IMGBB_KEY, { method: "POST", body: fd });
    const dj = await resp.json().catch(() => null);
    if (!resp.ok || !dj || !dj.data || !dj.data.url) {
      throw new Error((dj && dj.error && dj.error.message) || "Upload gambar gagal");
    }
    const ta = document.getElementById(targetId);
    if (ta) {
      ta.value += (ta.value && !ta.value.endsWith("\n") ? "\n" : "") + dj.data.url + "\n";
      ta.focus();
    }
    if (status) status.textContent = "Gambar terupload — tautan masuk ke editor.";
  } catch (e) {
    if (status) status.textContent = "";
    flash(e.message || "Upload gagal", true);
  } finally {
    loadEnd();
  }
}

/* ---------- Safe XSS-Proof Markdown + POSKO Rich Renderer ---------- */
const URL_RE = /(https?:\/\/[^\s<>"']+)/g;
const STIKER_RE = /\[stiker:(https:\/\/[^\]\s]+)\]/g;
const DRIVE_RE = /\[drive:([A-Za-z0-9_-]{4,128})\|([^|\n\]]{1,180})\|(\d{1,10})\|(public|private)\]/g;

function formatFileSize(bytes) {
  const n = Math.max(0, Number(bytes) || 0);
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10240 ? 1 : 0)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

function driveExtLabel(name, mime) {
  const m = String(name || "").toLowerCase().match(/\.([a-z0-9]{1,8})$/);
  if (m) return m[1].toUpperCase();
  if (String(mime || "").startsWith("image/")) return "IMG";
  if (String(mime || "").includes("pdf")) return "PDF";
  return "FILE";
}

function buildDriveToken(fileObj) {
  const driveId = String(fileObj?.driveFileId || "").trim();
  const cleanName = String(fileObj?.name || "lampiran")
    .replace(/[|\[\]\r\n]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 180) || "lampiran";
  const size = Math.max(1, Math.floor(Number(fileObj?.size || 0)));
  const vis = fileObj?.visibility === "private" ? "private" : "public";
  return `[drive:${driveId}|${cleanName}|${size}|${vis}]`;
}

function renderDriveCardHtml(driveId, name, sizeBytes, visibility) {
  if (!/^[A-Za-z0-9_-]{4,128}$/.test(driveId)) return esc(name || "Lampiran");
  const viewUrl = `https://drive.google.com/file/d/${encodeURIComponent(driveId)}/view`;
  const dlUrl = `https://drive.google.com/uc?export=download&id=${encodeURIComponent(driveId)}`;
  const ext = driveExtLabel(name, "");
  const isPriv = visibility === "private";
  return `<div class="drv-card">
    <span class="drv-ext">${esc(ext)}</span>
    <div class="drv-info">
      <div class="drv-name" title="${esc(name)}">${esc(name)}</div>
      <div class="drv-meta">
        <span>${esc(formatFileSize(sizeBytes))}</span>
        <span class="drv-vis ${isPriv ? "priv" : "pub"}">${isPriv ? "Pribadi" : "Publik"}</span>
        <span>Google Drive</span>
      </div>
    </div>
    <div class="drv-acts">
      <a class="btn small" href="${esc(viewUrl)}" target="_blank" rel="noopener noreferrer">Buka di Drive</a>
      ${!isPriv ? `<a class="btn small" href="${esc(dlUrl)}" target="_blank" rel="noopener noreferrer">Unduh</a>` : ""}
    </div>
  </div>`;
}

function embedFor(rawUrl) {
  let url = rawUrl;
  let trail = "";
  const tm = url.match(/[.,;:!?]+$/);
  if (tm) {
    trail = tm[0];
    url = url.slice(0, -trail.length);
  }
  if (url.endsWith(")") && !url.includes("(")) {
    trail = ")" + trail;
    url = url.slice(0, -1);
  }
  let html;
  const yt = url.match(/(?:youtube\.com\/(?:watch\?v=|shorts\/|embed\/)|youtu\.be\/)([A-Za-z0-9_-]{11})/);
  if (yt) {
    html = `<span class="yt-lite" data-yt="${yt[1]}" onclick="playYt(this)" title="Putar video"><img src="https://i.ytimg.com/vi/${yt[1]}/hqdefault.jpg" alt="Video YouTube" loading="lazy"></span>`;
  } else if (url.startsWith("https://") && /\.(png|jpe?g|gif|webp|avif)(\?[^\s]*)?$/i.test(url)) {
    html = `<a href="${esc(url)}" target="_blank" rel="noopener"><img class="post-img" src="${esc(url)}" alt="" loading="lazy"></a>`;
  } else {
    html = `<a href="${esc(url)}" target="_blank" rel="noopener nofollow">${esc(url)}</a>`;
  }
  return html + esc(trail);
}

function linkMentions(escaped) {
  return escaped.replace(/(^|[\s(])@([A-Za-z0-9_]{3,24})/g, '$1<a class="mention" href="#/member/$2">@$2</a>');
}

function renderInlineMd(rawText, tokens) {
  let s = String(rawText ?? "");
  // Protect inline code first
  s = s.replace(/`([^`\n]+)`/g, (_m, code) => {
    const k = `@@TOK${tokens.length}@@`;
    tokens.push(`<code>${esc(code)}</code>`);
    return k;
  });
  // Protect stickers
  s = s.replace(STIKER_RE, (_m, url) => {
    const k = `@@TOK${tokens.length}@@`;
    tokens.push(`<img class="post-sticker" src="${esc(url)}" alt="stiker" loading="lazy">`);
    return k;
  });
  // Protect Google Drive file cards
  s = s.replace(DRIVE_RE, (_m, driveId, name, sizeStr, vis) => {
    const k = `@@TOK${tokens.length}@@`;
    tokens.push(renderDriveCardHtml(driveId, name, Number(sizeStr), vis));
    return k;
  });
  // Protect Markdown links [text](https://...)
  s = s.replace(/\[([^\]\n]{1,100})\]\((https?:\/\/[^\s)]+)\)/g, (_m, label, url) => {
    const k = `@@TOK${tokens.length}@@`;
    tokens.push(`<a href="${esc(url)}" target="_blank" rel="noopener nofollow">${esc(label)}</a>`);
    return k;
  });
  // Protect bare URLs
  s = s.replace(URL_RE, rawUrl => {
    const k = `@@TOK${tokens.length}@@`;
    tokens.push(embedFor(rawUrl));
    return k;
  });

  // Escape remaining text
  s = esc(s);
  // Bold & italic
  s = s.replace(/\*\*([^\n*]{1,500}?)\*\*/g, "<strong>$1</strong>");
  s = s.replace(/(^|[\s(])\*([^\n*]{1,300}?)\*(?=[\s.,!?:;)]|$)/g, "$1<em>$2</em>");
  // Mentions
  s = linkMentions(s);

  return s.replace(/@@TOK(\d+)@@/g, (_m, i) => tokens[Number(i)] || "");
}

function renderMarkdown(rawText) {
  const tokens = [];
  let src = String(rawText ?? "").replace(/\r\n?/g, "\n");
  // Extract fenced code blocks before splitting blocks
  src = src.replace(/```([a-z0-9_-]*)\n([\s\S]*?)```/gi, (_m, _lang, code) => {
    const k = `@@BLOCK${tokens.length}@@`;
    tokens.push(`<pre><code>${esc(code.replace(/\n$/, ""))}</code></pre>`);
    return `\n${k}\n`;
  });

  const lines = src.split("\n");
  const out = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();
    if (!trimmed) {
      i++;
      continue;
    }
    const blockMatch = trimmed.match(/^@@BLOCK(\d+)@@$/);
    if (blockMatch) {
      out.push(tokens[Number(blockMatch[1])] || "");
      i++;
      continue;
    }
    const hMatch = trimmed.match(/^(#{1,3})\s+(.+)$/);
    if (hMatch) {
      const level = Math.min(4, hMatch[1].length + 1);
      out.push(`<h${level}>${renderInlineMd(hMatch[2], tokens)}</h${level}>`);
      i++;
      continue;
    }
    if (/^>\s?/.test(trimmed)) {
      const qLines = [];
      while (i < lines.length && /^>\s?/.test(lines[i].trim())) {
        qLines.push(lines[i].trim().replace(/^>\s?/, ""));
        i++;
      }
      out.push(`<blockquote>${qLines.map(l => renderInlineMd(l, tokens)).join("<br>")}</blockquote>`);
      continue;
    }
    if (/^[-*]\s+/.test(trimmed)) {
      const items = [];
      while (i < lines.length && /^[-*]\s+/.test(lines[i].trim())) {
        items.push(`<li>${renderInlineMd(lines[i].trim().replace(/^[-*]\s+/, ""), tokens)}</li>`);
        i++;
      }
      out.push(`<ul>${items.join("")}</ul>`);
      continue;
    }
    if (/^\d+\.\s+/.test(trimmed)) {
      const items = [];
      while (i < lines.length && /^\d+\.\s+/.test(lines[i].trim())) {
        items.push(`<li>${renderInlineMd(lines[i].trim().replace(/^\d+\.\s+/, ""), tokens)}</li>`);
        i++;
      }
      out.push(`<ol>${items.join("")}</ol>`);
      continue;
    }
    const pLines = [];
    while (
      i < lines.length &&
      lines[i].trim() !== "" &&
      !/^@@BLOCK\d+@@$/.test(lines[i].trim()) &&
      !/^(#{1,3})\s+/.test(lines[i].trim()) &&
      !/^>\s?/.test(lines[i].trim()) &&
      !/^[-*]\s+/.test(lines[i].trim()) &&
      !/^\d+\.\s+/.test(lines[i].trim())
    ) {
      pLines.push(lines[i]);
      i++;
    }
    out.push(`<p>${pLines.map(l => renderInlineMd(l, tokens)).join("<br>")}</p>`);
  }
  return `<div class="md-prose">${out.join("")}</div>`;
}

function jualLockHtml(kind, ref, idx, price) {
  const hidePreview = Boolean(getEffectiveSettings().hideJualPreview);
  if (hidePreview) {
    const uid = `jual-hid-${kind}-${ref}-${idx}`;
    return `<div class="jual-lock" id="${esc(uid)}">
      <span class="jual-ic">${ic("lock")}</span>
      <span class="jual-tx"><b>Konten Berbayar Disembunyikan</b><small>Filter pratinjau [jual] aktif di Pengaturan (${price} POSK)</small></span>
      <button class="btn small" type="button" data-reveal-jual="${esc(kind)}:${esc(ref)}:${idx}:${price}">Tampilkan</button>
    </div>`;
  }
  const btn = store.me
    ? `<button class="btn small primary" type="button" data-unlock="${kind}:${ref}:${idx}:${price}">Buka · ${price} POSK</button>`
    : `<a class="btn small" href="#/login">Masuk untuk Membuka</a>`;
  return `<div class="jual-lock"><span class="jual-ic">${ic("lock")}</span><span class="jual-tx"><b>Konten Berbayar</b><small>${price} POSK · buka sekali, kebuka selamanya</small></span>${btn}</div>`;
}

function rich(text) {
  const src = String(text ?? "");
  const re = /\[\[JUAL-(LOCKED|OPEN):(topic|reply):([A-Za-z0-9_-]+):(\d+):(\d+)\]\]/g;
  let out = "";
  let last = 0;
  let m;
  while ((m = re.exec(src))) {
    const before = src.slice(last, m.index);
    if (before.trim()) out += renderMarkdown(before);
    const st = m[1];
    const kind = m[2];
    const ref = m[3];
    const idx = +m[4];
    const price = +m[5];
    if (st === "LOCKED") {
      out += jualLockHtml(kind, ref, idx, price);
      last = re.lastIndex;
    } else {
      const closeTag = "[[/JUAL-OPEN]]";
      const close = src.indexOf(closeTag, re.lastIndex);
      const inner = close >= 0 ? src.slice(re.lastIndex, close) : "";
      out += `<div class="jual-open"><div class="jual-head">${ic("unlock")} Konten berbayar · ${price} POSK · sudah dibuka</div>${renderMarkdown(inner)}</div>`;
      last = close >= 0 ? close + closeTag.length : re.lastIndex;
      re.lastIndex = last;
    }
  }
  const rest = src.slice(last);
  if (rest.trim() || !out) out += renderMarkdown(rest);
  return out;
}

function playYt(el) {
  const id = el.getAttribute("data-yt");
  el.outerHTML = `<span class="yt-wrap"><iframe src="https://www.youtube-nocookie.com/embed/${id}?autoplay=1" title="Video YouTube" allow="accelerometer; autoplay; encrypted-media; picture-in-picture" allowfullscreen></iframe></span>`;
}

/* ---------- Reusable Markdown Editor with Tulis | Pratinjau Tabs ---------- */
function mdEditorHtml(id, placeholder = "Tulis pakai Markdown…", value = "", required = false) {
  return `
    <div class="md-editor" data-md-editor="${esc(id)}">
      <div class="md-bar">
        <div class="md-tabs">
          <button type="button" class="md-tab cur" data-md-mode="write">Tulis</button>
          <button type="button" class="md-tab" data-md-mode="preview">Pratinjau</button>
        </div>
        <div class="md-tools">
          <button type="button" class="md-tool" data-md-act="bold" title="Tebal (**teks**)"><b>B</b></button>
          <button type="button" class="md-tool" data-md-act="italic" title="Miring (*teks*)"><i>I</i></button>
          <button type="button" class="md-tool" data-md-act="code" title="Kode inline">Kode</button>
          <button type="button" class="md-tool" data-md-act="codeblock" title="Blok kode">Blok</button>
          <button type="button" class="md-tool" data-md-act="quote" title="Kutipan (> teks)">Kutip</button>
          <button type="button" class="md-tool" data-md-act="list" title="Daftar (- item)">List</button>
          <button type="button" class="md-tool" data-md-act="link" title="Tautan">Link</button>
          <button type="button" class="md-tool" data-md-act="jual" title="Konten berbayar">[jual]</button>
        </div>
      </div>
      <textarea id="${esc(id)}" placeholder="${esc(placeholder)}" ${required ? "required" : ""}>${esc(value)}</textarea>
      <div class="md-preview" id="${esc(id)}-preview" hidden></div>
    </div>`;
}

function bindMdEditors(root = document) {
  root.querySelectorAll(".md-editor").forEach(box => {
    const id = box.getAttribute("data-md-editor");
    const ta = document.getElementById(id);
    const pv = document.getElementById(id + "-preview");
    if (!ta || !pv) return;
    box.querySelectorAll("[data-md-mode]").forEach(btn => {
      btn.onclick = () => {
        const mode = btn.getAttribute("data-md-mode");
        box.querySelectorAll("[data-md-mode]").forEach(b => b.classList.toggle("cur", b === btn));
        if (mode === "preview") {
          const val = ta.value.trim();
          pv.innerHTML = val ? rich(val) : `<div class="muted">Belum ada isi untuk dipratinjau.</div>`;
          ta.hidden = true;
          pv.hidden = false;
        } else {
          pv.hidden = true;
          ta.hidden = false;
          ta.focus();
        }
      };
    });
    box.querySelectorAll("[data-md-act]").forEach(btn => {
      btn.onclick = () => {
        if (ta.hidden) {
          box.querySelector('[data-md-mode="write"]')?.click();
        }
        const act = btn.getAttribute("data-md-act");
        if (act === "bold") insertTextToTextarea(ta, "teks tebal", "**", "**");
        else if (act === "italic") insertTextToTextarea(ta, "teks miring", "*", "*");
        else if (act === "code") insertTextToTextarea(ta, "kode", "`", "`");
        else if (act === "codeblock") insertTextToTextarea(ta, "\n```\nkode di sini\n```\n");
        else if (act === "quote") insertTextToTextarea(ta, "\n> kutipan\n");
        else if (act === "list") insertTextToTextarea(ta, "\n- item pertama\n- item kedua\n");
        else if (act === "link") insertTextToTextarea(ta, "[teks tautan](https://contoh.com)");
        else if (act === "jual") insertTextToTextarea(ta, "\n[jual=10]\nIsi khusus untuk pembeli POSKOIN\n[/jual]\n");
      };
    });
  });
}

/* ---------- Avatar Aset ---------- */
const AVA_CDN = "https://cdn.jsdelivr.net/gh/xhamzar/posko-stickers@main/avatar/";
const AVA_CLASSIC_NAMES = {
  kucing: "Kucing",
  burunghantu: "Burung Hantu",
  rubah: "Rubah",
  panda: "Panda",
  kodok: "Kodok",
  harimau: "Harimau",
};
const AVA_CLASSIC_IDS = Object.keys(AVA_CLASSIC_NAMES);
const AVA_CATS = [
  ["model", "Model"],
  ["body", "Badan"],
  ["face", "Wajah"],
  ["mulut", "Mulut"],
  ["hair", "Rambut"],
  ["outfit", "Baju"],
  ["celana", "Celana"],
  ["spatu", "Sepatu"],
  ["acc", "Kepala"],
  ["back", "Punggung"],
  ["hand", "Tangan"],
  ["pet", "Peliharaan"],
  ["border", "Bingkai"],
  ["status", "Lencana"],
  ["klasik", "Klasik"],
];
const AVA_CAT_LABELS = Object.fromEntries(AVA_CATS);
const AVA_ORDER = ["back", "body", "spatu", "celana", "outfit", "hand", "face", "mulut", "hair", "acc"];
const AVA_DISABLED = ["back", "mulut"];
const AVA_ANCH = {
  back: { l: 22, t: 35.2, w: 56 },
  body: { l: 26.2, t: 15.9, w: 47.6 },
  spatu: { l: 29.8, t: 76.1, w: 40.5 },
  celana: { l: 31, t: 59.1, w: 38.1 },
  outfit: { l: 28.6, t: 48.9, w: 42.9 },
  hand: { l: 75, t: 56.8, h: 29.5 },
  face: { l: 31.5, t: 26.1, w: 36.9 },
  mulut: { l: 46.5, t: 48, w: 7 },
  hair: { l: 20.2, t: 5.7, w: 59.5 },
  acc: { l: 23.8, t: 1.1, w: 52.4 },
};
const AVA_RECT = {
  border_0: [11.1, 11.7, 83.8, 95.7],
  border_2: [11.5, 11, 88.5, 89],
  border_3: [10, 2.3, 86.7, 93.1],
  border_4: [11.5, 11, 88.5, 89],
};
const AVA_DEFAULT = { body: "body_1", face: "face_0", hair: "hair_2", outfit: "outfit_0", celana: "celana_0", spatu: "spatu_0" };
const AVA_CORE = ["body", "face", "hair", "outfit", "celana", "spatu"];

function avaParse(str) {
  if (str && String(str).startsWith("a:")) {
    try {
      const raw = JSON.parse(String(str).slice(2));
      if (raw && typeof raw === "object") {
        if (raw.model) return { model: raw.model };
        const clean = { ...AVA_DEFAULT, ...raw };
        for (const dc of AVA_DISABLED) delete clean[dc];
        return clean;
      }
    } catch (e) {}
  }
  return { ...AVA_DEFAULT };
}
function avaImg(cat, id) {
  if (cat === "klasik") return `/assets/avatars/${id}.webp`;
  return AVA_CDN + cat + "/" + id + (id.endsWith("_idle") ? ".gif" : ".png");
}
function avaLabel(cat, id) {
  if (!id) return "-";
  if (cat === "klasik") return AVA_CLASSIC_NAMES[id] || id;
  let short = String(id).replace(/^(?:backitem|handitem)_/, "").replace(new RegExp("^" + cat + "_"), "");
  if (/^\d+(?:_[a-z])?$/i.test(short)) return "#" + short.replace(/_/g, "");
  return short.replace(/_/g, " ").replace(/\b\w/g, m => m.toUpperCase());
}
function avaLayers(cfg) {
  return AVA_ORDER.filter(c => cfg[c] && !AVA_DISABLED.includes(c))
    .map(c => {
      const a = AVA_ANCH[c];
      const st = a.h
        ? `left:${a.l}%;top:${a.t}%;height:${a.h}%;transform:translateX(-50%)`
        : `left:${a.l}%;top:${a.t}%;width:${a.w}%`;
      return `<img class="avt-layer avt-layer-${c}" src="${avaImg(c, cfg[c])}" style="${st}" alt="" loading="lazy" draggable="false">`;
    })
    .join("");
}
function avaChar(cfg) {
  if (cfg.model) return `<img class="avt-model" src="${avaImg("model", cfg.model)}" alt="" draggable="false">`;
  return `<span class="avt">${avaLayers(cfg)}</span>`;
}
function avaCard(cfg) {
  const hasBorder = Boolean(cfg.border);
  const [l, t, r, b] = hasBorder ? (AVA_RECT[cfg.border] || [11, 11, 89, 89]) : [4, 4, 96, 96];
  return `<span class="avt-card${hasBorder ? "" : " avt-card-plain"}">
    ${hasBorder ? `<img class="avt-frame" src="${avaImg("border", cfg.border)}" alt="" draggable="false">` : ""}
    <span class="avt-window" style="left:${l}%;top:${t}%;width:${r - l}%;height:${b - t}%">
      <span class="avt"${hasBorder ? ' style="left:-11%;top:-5%;width:122%"' : ""}>${avaLayers(cfg)}</span>
    </span>
    ${cfg.pet ? `<img class="avt-pet" src="${avaImg("pet", cfg.pet)}" alt="" loading="lazy" draggable="false">` : ""}
    ${cfg.status ? `<img class="avt-status" src="${avaImg("status", cfg.status)}" alt="" loading="lazy" draggable="false">` : ""}
  </span>`;
}
function avatarHtml(name, avatarId, cls = "") {
  const classicList = window.PoskoAPI?.AVATAR_IDS?.length ? window.PoskoAPI.AVATAR_IDS : AVA_CLASSIC_IDS;
  if (avatarId && !String(avatarId).startsWith("a:") && classicList.includes(avatarId)) {
    return `<div class="avatar ${cls}"><img src="/assets/avatars/${esc(avatarId)}.webp" alt="${esc(name)}" loading="lazy"></div>`;
  }
  const cfg = avaParse(avatarId);
  if (cfg.model) {
    return `<div class="avatar ${cls} avt-wrap"><img class="avt-model" src="${avaImg("model", cfg.model)}" alt="${esc(name)}" loading="lazy" draggable="false"></div>`;
  }
  if (cls === "big" && (cfg.border || cfg.pet || cfg.status)) {
    return `<div class="avatar big avt-wrap">${avaCard(cfg)}</div>`;
  }
  return `<div class="avatar ${cls} avt-wrap">${avaChar(cfg)}</div>`;
}

function ago(iso) {
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  if (s < 60) return "baru saja";
  if (s < 3600) return Math.floor(s / 60) + " menit lalu";
  if (s < 86400) return Math.floor(s / 3600) + " jam lalu";
  return Math.floor(s / 86400) + " hari lalu";
}

const coinChip = n => `<span class="coin-chip"><span class="coin-badge">P</span>${Number(n || 0)} POSK</span>`;

async function refreshUnread() {
  if (!store.me) {
    store.unread = 0;
    store.unreadDm = 0;
    store.ownsNode = false;
    return;
  }
  try {
    const [r, dmUnread] = await Promise.all([
      window.PoskoAPI.getNotifs(),
      window.PoskoAPI.getUnreadDmCount ? window.PoskoAPI.getUnreadDmCount() : Promise.resolve(0),
    ]);
    const nextUnread = Number(r.unread || 0);
    const nextDm = Number(dmUnread || 0);
    if (store.unread !== nextUnread || store.unreadDm !== nextDm) {
      store.unread = nextUnread;
      store.unreadDm = nextDm;
      renderNav();
    }
  } catch (e) {}
}

async function tipUser(toName, topicId) {
  const me = store.me;
  if (!me) {
    location.hash = "#/login";
    return;
  }
  showModal({
    title: `Kasih Tip POSKOIN ke @${toName}`,
    bodyHtml: `
      <p class="muted" style="margin-top:0">Saldo kamu saat ini: <b>${me.coins ?? 0} POSK</b>.</p>
      <label for="tip-amount-input">Jumlah POSK (1 – 1.000)</label>
      <input type="number" id="tip-amount-input" min="1" max="1000" value="5">`,
    confirmText: "Kirim Tip",
    onConfirm: async () => {
      const val = parseInt(document.getElementById("tip-amount-input")?.value, 10);
      if (!val || val < 1 || val > 1000) {
        flash("Jumlah tip harus antara 1 sampai 1000 POSK.", true);
        return false;
      }
      try {
        await runTask(() => window.PoskoAPI.tipUser(toName, val));
        renderNav();
        renderSide();
        flash(`Berhasil kirim ${val} POSK ke @${toName}`);
        if (topicId) await pageTopic(topicId);
        else if (location.hash.startsWith("#/member/")) await route();
      } catch (err) {
        flash(err.message, true);
      }
    },
  });
}

function syncTopNavActive() {
  const h = currentRoutePage();
  document.querySelectorAll(".top-nav a[data-nav]").forEach(a => {
    const key = a.getAttribute("data-nav");
    const active =
      (key === "home" && (h === "" || h === "topic" || h === "tag" || h === "search")) ||
      (key === "pos" && (h === "pos" || h === "node")) ||
      (key === "new" && h === "new");
    a.classList.toggle("active", active);
  });
}

function renderNav() {
  const me = store.me;
  const pending = store.pending;
  const totalBadge = Number(store.unread || 0) + Number(store.unreadDm || 0);
  const el = document.getElementById("nav-user");
  if (el) {
    el.innerHTML = me
      ? `<button class="avatar-btn" id="avatar-btn" type="button" aria-label="Menu akun">${avatarHtml(me.username, me.avatar, "small")}${totalBadge ? `<span class="nbadge">${totalBadge > 99 ? "99+" : totalBadge}</span>` : ""}</button>
         <div class="usermenu" id="user-menu" hidden>
           <div class="um-head">${avatarHtml(me.username, me.avatar, "small")}<div class="um-id"><b>${esc(me.username)}</b><br><a href="#/koin">${coinChip(me.coins ?? 0)}</a></div></div>
           <a class="um-item" href="#/member/${esc(me.username)}"><span>Profil Saya</span></a>
           <a class="um-item" href="#/files"><span>File Saya</span></a>
           <a class="um-item" href="#/messages"><span>Pesan</span>${store.unreadDm ? `<span class="um-badge">${store.unreadDm > 99 ? "99+" : store.unreadDm}</span>` : ""}</a>
           <a class="um-item" href="#/notif"><span>Notifikasi</span>${store.unread ? `<span class="um-badge">${store.unread > 99 ? "99+" : store.unread}</span>` : ""}</a>
           <a class="um-item" href="#/settings"><span>Pengaturan</span></a>
           <div class="um-sep"></div>
           <a class="um-item um-item-danger" href="#/" id="logout"><span>Keluar</span></a>
         </div>`
      : pending
      ? `<a class="btn primary small" href="#/login">Pilih Username</a>`
      : `<a class="btn primary small" href="#/login">Masuk</a>`;
  }

  const fl = document.getElementById("foot-links");
  if (fl) {
    fl.innerHTML = `<a href="#/leaderboard">Peringkat</a>
      <a href="#/dokumen">Dokumen</a>
      <a href="#/about">Tentang</a>${me ? "" : `\n      <a href="#/login">Masuk</a>`}`;
  }

  const ab = document.getElementById("avatar-btn");
  if (ab) {
    ab.onclick = e => {
      e.stopPropagation();
      const twm = document.getElementById("tw-more-menu");
      const twb = document.getElementById("tw-more-btn");
      if (twm) twm.hidden = true;
      if (twb) twb.setAttribute("aria-expanded", "false");
      const m = document.getElementById("user-menu");
      if (m) m.hidden = !m.hidden;
    };
  }
  const lo = document.getElementById("logout");
  if (lo) {
    lo.onclick = async e => {
      e.preventDefault();
      cleanupRealtimeListeners();
      await window.PoskoAPI.signOut();
      location.hash = "#/";
      renderNav();
      renderSide();
      route();
    };
  }
  syncTopNavActive();
  renderMobileNav();
}

function renderMobileNav() {
  const mn = document.getElementById("mobile-nav");
  if (!mn) return;
  const h = currentRoutePage();
  const me = store.me;
  const onAccount = ["member", "login", "settings", "edit-profile", "avatar", "koin", "notif", "koleksi", "timeline", "messages", "mod"].includes(h);
  mn.innerHTML = `
    <a href="#/" class="${h === "" ? "cur" : ""}"><svg viewBox="0 0 24 24"><path d="M3 10.5L12 3l9 7.5V21a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z"/></svg><span>Beranda</span></a>
    <a href="#/pos" class="${h === "pos" || h === "node" ? "cur" : ""}"><svg viewBox="0 0 24 24"><rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/></svg><span>Pos</span></a>
    <a href="${me ? "#/new" : "#/login"}" class="${h === "new" ? "cur" : ""}"><svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 8v8M8 12h8"/></svg><span>Buat</span></a>
    <a href="${me ? `#/member/${esc(me.username)}` : "#/login"}" class="${onAccount ? "cur" : ""}"><svg viewBox="0 0 24 24"><circle cx="12" cy="8" r="4"/><path d="M4 20a8 8 0 0 1 16 0"/></svg><span>${me ? "Akun" : "Masuk"}</span></a>
  `;
}

function nodeTile(n, cls = "") {
  const words = (n.name || n.id || "?").trim().split(/\s+/);
  const ini = (words.length > 1 ? words[0][0] + words[1][0] : (words[0] || "?").slice(0, 2)).toUpperCase();
  return `<span class="node-tile ${cls}" style="background:${esc(n.color || "#0b5a34")}">${esc(ini)}</span>`;
}

let _popTags = null;
let _popTagsAt = 0;
async function popularTags() {
  if (_popTags && Date.now() - _popTagsAt < 45000) return _popTags;
  try {
    const r = await window.PoskoAPI.getTopics({ perPage: 50 });
    const cnt = {};
    (r.topics || []).forEach(t => (t.tags || []).forEach(x => { cnt[x] = (cnt[x] || 0) + 1; }));
    _popTags = Object.entries(cnt)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 8)
      .map(([tag, n]) => ({ tag, n }));
    _popTagsAt = Date.now();
  } catch (e) {
    _popTags = _popTags || [];
  }
  return _popTags;
}

let _lbMiniCache = null;
let _lbMiniAt = 0;
async function loadMiniLeaderboard() {
  if (_lbMiniCache && Date.now() - _lbMiniAt < 60000) return _lbMiniCache;
  try {
    if (window.PoskoAPI.getLeaderboardAndStats) {
      _lbMiniCache = await window.PoskoAPI.getLeaderboardAndStats();
      _lbMiniAt = Date.now();
    }
  } catch (e) {
    _lbMiniCache = _lbMiniCache || null;
  }
  return _lbMiniCache;
}

const FOCUS_PAGES = new Set([
  "topic", "new", "login", "register", "member", "edit-profile", "settings",
  "messages", "files", "leaderboard", "mod", "koin", "koleksi", "timeline", "notif",
  "avatar", "dokumen", "about", "search",
]);

function resolveRouteTarget() {
  const rawHash = location.hash || "";
  if (rawHash.startsWith("#/")) {
    const h = rawHash.replace(/^#\/?/, "");
    const [hpath, hquery] = h.split("?");
    const [page, arg] = hpath.split("/");
    return { page: (page || "").trim(), arg: arg || "", hquery: hquery || "", fromPath: false };
  }
  const p = (location.pathname || "/").replace(/\/+$/, "") || "/";
  const qs = location.search ? location.search.replace(/^\?/, "") : "";
  let m = p.match(/^\/t\/([^/]+)$/);
  if (m) return { page: "topic", arg: m[1], hquery: qs, fromPath: true };
  m = p.match(/^\/p\/([^/]+)$/);
  if (m) return { page: "node", arg: m[1], hquery: qs, fromPath: true };
  m = p.match(/^\/u\/([^/]+)$/);
  if (m) return { page: "member", arg: m[1], hquery: qs, fromPath: true };
  if (p === "/peringkat" || p === "/leaderboard") return { page: "leaderboard", arg: "", hquery: qs, fromPath: true };
  if (p === "/dokumen") return { page: "dokumen", arg: "", hquery: qs, fromPath: true };
  if (p === "/tentang" || p === "/about") return { page: "about", arg: "", hquery: qs, fromPath: true };
  return { page: "", arg: "", hquery: qs, fromPath: true };
}

function currentRoutePage() {
  return resolveRouteTarget().page;
}

function seoPlainExcerpt(raw, maxLen = 156) {
  const clean = String(raw || "")
    .replace(/\[jual(?:=\d+)?\][\s\S]*?\[\/jual\]/gi, " ")
    .replace(/\[\[JUAL-(?:LOCKED|OPEN):[^\]]+\]\][\s\S]*?(?:\[\[\/JUAL-OPEN\]\]|$)/g, " ")
    .replace(/\[stiker:[^\]]*\]/gi, " ")
    .replace(DRIVE_RE, " Lampiran: $2 ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g, "$1")
    .replace(/[`*_>#~]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (clean.length <= maxLen) return clean;
  const cut = clean.slice(0, maxLen - 1);
  const sp = cut.lastIndexOf(" ");
  return `${(sp > 70 ? cut.slice(0, sp) : cut).trim()}…`;
}

function setSeoMeta({
  title = "POSKO — Pusat Obrolan & Sharing Komunitas Online",
  description = "Forum warga Indonesia untuk berdiskusi, tanya jawab Q&A, poling opini, dan berbagi wawasan di berbagai Pos Jaga POSKO.",
  canonicalPath = "/",
  robots = "index, follow",
  ogType = "website",
  jsonLd = null,
} = {}) {
  document.title = title;
  const canonicalUrl = `${location.origin}${canonicalPath.startsWith("/") ? canonicalPath : "/" + canonicalPath}`;
  const setMeta = (selector, attr, val, createTag) => {
    let el = document.head.querySelector(selector);
    if (!el && createTag) {
      el = document.createElement(createTag.tag);
      Object.entries(createTag.attrs).forEach(([k, v]) => el.setAttribute(k, v));
      document.head.appendChild(el);
    }
    if (el) el.setAttribute(attr, val);
  };
  setMeta('meta[name="description"]', "content", description, { tag: "meta", attrs: { name: "description" } });
  setMeta('meta[name="robots"]', "content", robots, { tag: "meta", attrs: { name: "robots" } });
  setMeta('link[rel="canonical"]', "href", canonicalUrl, { tag: "link", attrs: { rel: "canonical" } });
  setMeta('meta[property="og:type"]', "content", ogType, { tag: "meta", attrs: { property: "og:type" } });
  setMeta('meta[property="og:title"]', "content", title, { tag: "meta", attrs: { property: "og:title" } });
  setMeta('meta[property="og:description"]', "content", description, { tag: "meta", attrs: { property: "og:description" } });
  setMeta('meta[property="og:url"]', "content", canonicalUrl, { tag: "meta", attrs: { property: "og:url" } });
  setMeta('meta[name="twitter:title"]', "content", title, { tag: "meta", attrs: { name: "twitter:title" } });
  setMeta('meta[name="twitter:description"]', "content", description, { tag: "meta", attrs: { name: "twitter:description" } });

  const ldEl = document.getElementById("posko-ld");
  if (ldEl && jsonLd) {
    ldEl.textContent = JSON.stringify(jsonLd);
  }
}

function isDiscoveryRoute(page = currentRoutePage()) {
  return !store.pending && !FOCUS_PAGES.has(page);
}

function syncWrapFocusMode(page = currentRoutePage()) {
  const wrap = document.getElementById("wrap");
  const showSide = isDiscoveryRoute(page);
  if (wrap) wrap.classList.toggle("focus-mode", !showSide);
  if (!showSide && $side) $side.innerHTML = "";
  return showSide;
}

async function renderSide() {
  const showSide = syncWrapFocusMode();
  const me = store.me;

  if (!showSide) {
    if (me) {
      try {
        const { nodes } = await window.PoskoAPI.getNodes();
        const ownsNow = Boolean(nodes.some(n => n.ownerUid === me.uid || (n.owner && n.owner === me.username && n.owner !== "admin")));
        if (ownsNow !== store.ownsNode) {
          store.ownsNode = ownsNow;
          renderNav();
        }
      } catch (e) {}
    }
    return;
  }

  const [{ nodes, favs }, popTags, lbData, checkin] = await Promise.all([
    window.PoskoAPI.getNodes(),
    popularTags(),
    loadMiniLeaderboard(),
    me && window.PoskoAPI.getCheckinStatus ? window.PoskoAPI.getCheckinStatus() : Promise.resolve(null),
  ]);

  const ownsNow = Boolean(me && nodes.some(n => n.ownerUid === me.uid || (n.owner && n.owner === me.username && n.owner !== "admin")));
  if (ownsNow !== store.ownsNode) {
    store.ownsNode = ownsNow;
    renderNav();
  }

  let row1Html = "";
  if (me) {
    const coinLink = `<a class="compact-coin" href="#/koin" title="Riwayat POSKOIN">${Number(me.coins ?? 0)} POSK</a>`;
    const streakTxt = checkin ? `<span aria-hidden="true">·</span><span>Streak <b class="num">${checkin.streak || 0}h</b></span>` : "";
    const actionBtn = checkin
      ? checkin.claimedToday
        ? `<span class="compact-claimed">Absen ✓</span>`
        : `<button type="button" class="btn primary small compact-claim-btn" id="btn-daily-checkin">Absen +${checkin.nextReward}</button>`
      : `<a class="compact-all" href="#/koin">Koin</a>`;
    row1Html = `<div class="compact-row1">
      <div class="compact-meta">${coinLink}${streakTxt}</div>
      ${actionBtn}
    </div>`;
  } else {
    row1Html = `<div class="compact-row1">
      <div class="compact-meta">Masuk untuk klaim POSKOIN</div>
      <a class="btn primary small compact-claim-btn" href="#/login">Masuk</a>
    </div>`;
  }

  const top3 = lbData && Array.isArray(lbData.topContributors) ? lbData.topContributors.slice(0, 3) : [];
  const row2Html = `<div class="compact-row2">
    <div class="compact-top-list">
      <span class="compact-top-lbl">Top:</span>
      ${
        top3.length
          ? top3
              .map(
                (m, idx) => `<a class="compact-top-item" href="#/member/${esc(m.username)}" title="@${esc(m.username)} (${Number(m.score || 0)} pt)"><span class="rk">#${idx + 1}</span><span class="nm">@${esc(m.username)}</span></a>`
              )
              .join("")
          : `<span class="muted">Belum ada peringkat</span>`
      }
    </div>
    <a class="compact-all" href="#/leaderboard">Semua</a>
  </div>`;

  $side.innerHTML = `
    <div class="box compact-hub">${row1Html}${row2Html}</div>
    ${me && favs.length ? `<div class="box"><div class="head"><b>Pos Saya</b></div><div class="body">
      ${nodes.filter(n => favs.includes(n.id)).map(n => `<a class="node-link" href="#/node/${esc(n.id)}">${nodeTile(n, "small")}<span>${esc(n.name)}</span></a>`).join("")}
    </div></div>` : ""}
    <div class="box"><div class="head side-head-flex"><b>Pos Jaga</b><a href="#/pos">Peta Pos</a></div><div class="body node-list">
      ${nodes.map(n => `<a class="node-link" href="#/node/${esc(n.id)}">${nodeTile(n, "small")}<span>${esc(n.name)}</span></a>`).join("")}
    </div></div>
    ${popTags.length ? `<div class="box"><div class="head"><b>Tag Populer</b></div><div class="body"><div class="tag-list" style="margin-top:0">
      ${popTags.map(p => `<a class="tag-link" href="#/tag/${esc(encodeURIComponent(p.tag))}">#${esc(p.tag)} <span class="num">(${p.n})</span></a>`).join("")}
    </div></div></div>` : ""}`;

  const chkBtn = document.getElementById("btn-daily-checkin");
  if (chkBtn) {
    chkBtn.onclick = async () => {
      chkBtn.disabled = true;
      try {
        const res = await runTask(() => window.PoskoAPI.dailyCheckin());
        _lbMiniCache = null;
        flash(`Absen berhasil! +${res.reward} POSK · Streak ${res.streak} hari.`);
        renderNav();
        await renderSide();
      } catch (err) {
        chkBtn.disabled = false;
        flash(err.message || "Gagal absen harian.", true);
      }
    };
  }
}

function tagLinks(t) {
  const tags = (t && t.tags) || [];
  if (!tags.length) return "";
  return `<div class="tag-list">${tags.map(x => `<a class="tag-link" href="#/tag/${esc(encodeURIComponent(x))}">#${esc(x)}</a>`).join("")}</div>`;
}

function topicCuesHtml(t) {
  const cues = [];
  if (t.hidden) cues.push('<span class="cue-tag hidden-post">Disembunyikan</span>');
  if (t.isQuestion) {
    cues.push(t.solutionReplyId ? '<span class="cue-tag solved">✓ Terjawab</span>' : '<span class="cue-tag qa">Q&amp;A</span>');
  }
  if (t.poll) cues.push('<span class="cue-tag poll">Poling</span>');
  return cues.length ? `<span class="topic-cues">${cues.join("")}</span>` : "";
}

function topicRow(t) {
  return `<div class="cell">
    ${avatarHtml(t.author, t.avatar)}
    <div style="min-width:0;flex:1">
      <a class="topic-title" href="#/topic/${esc(t.id)}">${esc(t.title)}</a>
      ${t.pinned ? '<span class="pin">★ PIN</span>' : ""} ${t.locked ? '<span class="lock">🔒 terkunci</span>' : ""}
      ${topicCuesHtml(t)}
      <div class="meta"><a class="node-tag" href="#/node/${esc(t.node)}">${esc(t.node)}</a>
      · oleh <a href="#/member/${esc(t.author)}"><b>${esc(t.author)}</b></a> · ${ago(t.last)} · <span class="num">${t.views ?? 0}</span> dilihat</div>
      ${tagLinks(t)}
    </div>
    <div class="count">${t.replies ?? 0}</div>
  </div>`;
}

function sortTabsHtml(baseHash, curSort, includeFollowing = false) {
  const modes = [
    ["latest", "Terbaru"],
    ...(includeFollowing ? [["following", "Mengikuti"]] : []),
    ["trending", "Trending"],
    ["popular", "Populer"],
    ["replies", "Banyak Balasan"],
    ["unanswered", "Belum Terjawab"],
  ];
  const sep = baseHash.includes("?") ? "&" : "?";
  return `<div class="sort-tabs">${modes
    .map(([key, label]) => `<a class="sort-tab${curSort === key ? " cur" : ""}" href="${baseHash}${sep}sort=${key}">${label}</a>`)
    .join("")}</div>`;
}

function pagerHTML(p, base) {
  if (!p || p.pages <= 1) return "";
  const link = pg => base + (base.includes("?") ? "&" : "?") + "page=" + pg;
  const btn = (pg, label, cls = "") =>
    cls === "cur" ? `<span class="pg-btn cur">${label}</span>` : `<a class="pg-btn" href="${link(pg)}">${label}</a>`;
  let nums = "";
  let last = 0;
  for (let i = 1; i <= p.pages; i++) {
    if (i === 1 || i === p.pages || Math.abs(i - p.page) <= 2) {
      if (last && i - last > 1) nums += `<span class="pg-gap">…</span>`;
      nums += btn(i, i, i === p.page ? "cur" : "");
      last = i;
    }
  }
  return `<div class="pg-wrap">${p.page > 1 ? btn(p.page - 1, "‹") : `<span class="pg-btn dis">‹</span>`}${nums}${p.page < p.pages ? btn(p.page + 1, "›") : `<span class="pg-btn dis">›</span>`}<span class="pg-info num">${p.total} topik</span></div>`;
}

/* ---------- Pages ---------- */
async function pageHome(page = 1, sort = "latest") {
  setSeoMeta({
    title: "POSKO — Pusat Obrolan & Sharing Komunitas Online",
    description: "Forum warga Indonesia untuk berdiskusi, tanya jawab Q&A, poling opini, dan berbagi wawasan di berbagai Pos Jaga POSKO.",
    canonicalPath: "/",
    robots: sort === "latest" && page === 1 ? "index, follow" : "noindex, follow",
    jsonLd: {
      "@context": "https://schema.org",
      "@type": "WebSite",
      name: "POSKO",
      url: `${location.origin}/`,
      inLanguage: "id-ID",
      potentialAction: {
        "@type": "SearchAction",
        target: `${location.origin}/#/search?q={search_term_string}`,
        "query-input": "required name=search_term_string",
      },
    },
  });
  const baseSort = "#/";
  const pagerBase = sort && sort !== "latest" ? `#/?sort=${encodeURIComponent(sort)}` : "#/";

  if (sort === "following" && !store.me) {
    $view.innerHTML = `<div class="box">
      <div class="head">
        ${sortTabsHtml(baseSort, sort, true)}
      </div>
      <div class="body">
        <div style="font-weight:700;color:var(--ink-strong);margin-bottom:4px">Feed Mengikuti</div>
        <div class="muted" style="margin-bottom:10px">Masuk dengan akun Google untuk melihat topik dari warga dan Pos Jaga yang kamu ikuti.</div>
        <a class="btn primary small" href="#/login">Masuk dengan Google</a>
      </div>
    </div>`;
    return;
  }

  const r = await runTask(() => window.PoskoAPI.getTopics({ page, sort, perPage: 20 }));
  const emptyHtml =
    sort === "following"
      ? `<div class="body"><div class="muted" style="margin-bottom:10px">Feed Mengikuti masih kosong karena kamu belum mengikuti warga atau Pos Jaga mana pun, atau belum ada topik baru dari mereka.</div>
         <div style="display:flex;gap:8px;flex-wrap:wrap"><a class="btn small primary" href="#/pos">Jelajahi Peta Pos</a><a class="btn small" href="#/leaderboard">Lihat Warga Aktif</a></div></div>`
      : '<div class="cell muted">Belum ada topik di kategori ini.</div>';

  $view.innerHTML = `<div class="box">
    <div class="head">
      ${sortTabsHtml(baseSort, sort, true)}
    </div>
    ${r.topics.map(topicRow).join("") || emptyHtml}
    ${pagerHTML(r, pagerBase)}</div>`;
}

async function pagePos() {
  setSeoMeta({
    title: "Peta Pos Jaga Komunitas — POSKO",
    description: "Jelajahi semua Pos Jaga diskusi di forum POSKO, mulai dari teknologi, obrolan santai, hingga tanya jawab Q&A.",
    canonicalPath: "/",
    robots: "index, follow",
  });
  const { nodes, favs } = await runTask(() => window.PoskoAPI.getNodes());
  const me = store.me;
  const colors = window.PoskoAPI.NODE_COLORS;
  let newColor = colors[0];

  const card = n => `<div class="pos-card">
    <div style="display:flex;gap:10px;align-items:flex-start">
      ${nodeTile(n)}
      <div style="min-width:0;flex:1">
        <a href="#/node/${esc(n.id)}"><b>${esc(n.name)}</b></a>
        <div class="muted" style="font-size:12.5px">${esc(n.desc || "")}</div>
        <div class="meta" style="margin-top:3px">@${esc(n.owner || "admin")} · <span class="num">${n.topics ?? 0}</span> topik · <span class="num">${n.followers ?? 0}</span> pengikut</div>
      </div>
    </div>
    <div class="act-row">
      <a class="btn small" href="#/node/${esc(n.id)}">Masuk Pos</a>
      ${me ? `<button class="btn small" type="button" data-follow="${esc(n.id)}">${favs.includes(n.id) ? "Berhenti Ikuti" : "Ikuti"}</button>` : ""}
    </div>
  </div>`;

  $view.innerHTML = `<div class="box"><div class="head"><b>Peta Pos</b>
    <div class="muted">Semua Pos Jaga di POSKO. Ikuti pos favoritmu biar muncul di sidebar "Pos Saya".</div></div>
    <div class="body">
      ${me ? `<button class="btn primary" id="btn-open-pos" type="button">Buka Pos Baru</button>
      <form id="pos-form" style="display:none;margin-top:12px">
        <label>Nama Pos (3–30 karakter)</label>
        <input type="text" id="pos-name" maxlength="30" placeholder="Misal: Memancing, Retro Game, Fotografi" required>
        <label>Deskripsi Singkat</label>
        <input type="text" id="pos-desc" maxlength="120" placeholder="Pos ini bahas apa?">
        <label>Warna Pos</label>
        <div class="av-swatches" id="pos-colors" style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:8px">${colors.map((c, i) => `<button type="button" class="color-sw${i === 0 ? " sel" : ""}" data-color="${c}" style="background:${c}" aria-label="${c}"></button>`).join("")}</div>
        <div class="muted" style="margin:8px 0">Biaya buka pos: <b>200 POSK</b> (admin gratis). Saldo kamu: <b>${me.coins ?? 0} POSK</b>.</div>
        <button class="btn primary" type="submit">Buka Pos</button>
        <button class="btn" type="button" id="pos-cancel">Batal</button>
      </form>` : `<div class="muted"><a href="#/login">Masuk</a> buat mengikuti pos atau membuka Pos Jaga baru.</div>`}
      <div class="pos-grid" style="margin-top:14px">${nodes.map(card).join("")}</div>
    </div></div>`;

  $view.querySelectorAll("[data-follow]").forEach(b => {
    b.onclick = async () => {
      try {
        const now = b.textContent.includes("Berhenti");
        await runTask(() => window.PoskoAPI.toggleFollowNode(b.dataset.follow, !now));
        await pagePos();
        renderSide();
        flash(!now ? "Pos diikuti." : "Berhenti mengikuti pos.");
      } catch (err) {
        flash(err.message, true);
      }
    };
  });
  const bo = document.getElementById("btn-open-pos");
  if (bo) bo.onclick = () => {
    const f = document.getElementById("pos-form");
    f.style.display = f.style.display === "none" ? "block" : "none";
  };
  const pc = document.getElementById("pos-cancel");
  if (pc) pc.onclick = () => (document.getElementById("pos-form").style.display = "none");
  $view.querySelectorAll("#pos-colors .color-sw").forEach(b => {
    b.onclick = () => {
      newColor = b.dataset.color;
      $view.querySelectorAll("#pos-colors .color-sw").forEach(x => x.classList.toggle("sel", x === b));
    };
  });
  const pf = document.getElementById("pos-form");
  if (pf) {
    pf.onsubmit = async e => {
      e.preventDefault();
      const name = document.getElementById("pos-name").value.trim();
      const desc = document.getElementById("pos-desc").value.trim();
      try {
        const r = await runTask(() => window.PoskoAPI.createNode({ name, desc, color: newColor }));
        renderNav();
        renderSide();
        flash("Pos Jaga baru dibuka!");
        location.hash = "#/node/" + r.node.id;
      } catch (err) {
        flash(err.message, true);
      }
    };
  }
}

async function pageNode(id, page = 1, sort = "latest") {
  const [{ nodes, favs }, r] = await runTask(() =>
    Promise.all([
      window.PoskoAPI.getNodes(),
      window.PoskoAPI.getTopics({ node: id, page, sort, perPage: 20 }),
    ])
  );
  const node = nodes.find(n => n.id === id) || {
    id,
    name: id,
    desc: "",
    color: "#0b5a34",
    owner: "admin",
    topics: r.total,
    followers: 0,
  };
  setSeoMeta({
    title: `${node.name} — Pos Jaga POSKO`,
    description: seoPlainExcerpt(`${node.desc || `Diskusi warga di Pos ${node.name}.`} Ikuti obrolan dan tanya jawab terbaru di forum POSKO.`, 156),
    canonicalPath: `/p/${encodeURIComponent(id)}`,
    robots: sort === "latest" && page === 1 ? "index, follow" : "noindex, follow",
    jsonLd: {
      "@context": "https://schema.org",
      "@type": "CollectionPage",
      name: `${node.name} — Pos Jaga POSKO`,
      url: `${location.origin}/p/${encodeURIComponent(id)}`,
    },
  });
  const me = store.me;
  const faved = favs.includes(id);
  const baseHash = "#/node/" + encodeURIComponent(id);
  const pagerBase = sort && sort !== "latest" ? `${baseHash}?sort=${encodeURIComponent(sort)}` : baseHash;

  $view.innerHTML = `<div class="box">
    <div class="head">
      <div style="display:flex;gap:12px;align-items:flex-start">
        ${nodeTile(node, "big")}
        <div style="min-width:0;flex:1">
          <b style="font-size:17px">${esc(node.name)}</b>
          <div class="muted">${esc(node.desc || "")}</div>
          <div class="meta" style="margin-top:3px">Penjaga: <a href="#/member/${esc(node.owner || "admin")}">@${esc(node.owner || "admin")}</a>
            · <span class="num">${r.total}</span> topik · <span class="num" id="node-followers">${node.followers ?? 0}</span> pengikut</div>
          <div class="act-row">
            ${me ? `<button class="btn small" type="button" id="btn-node-follow">${faved ? "Berhenti Ikuti" : "Ikuti Pos"}</button>
            <button class="btn primary small" type="button" id="btn-node-new">Buat Topik di Pos Ini</button>` : ""}
          </div>
        </div>
      </div>
      <div style="margin-top:10px;padding-top:10px;border-top:1px solid var(--line)">
        ${sortTabsHtml(baseHash, sort)}
      </div>
    </div>
    ${r.topics.map(topicRow).join("") || '<div class="cell muted">Belum ada topik di pos ini.</div>'}
    ${pagerHTML(r, pagerBase)}</div>`;

  const bf = document.getElementById("btn-node-follow");
  if (bf) {
    bf.onclick = async () => {
      try {
        const now = bf.textContent.includes("Berhenti");
        const res = await runTask(() => window.PoskoAPI.toggleFollowNode(id, !now));
        bf.textContent = !now ? "Berhenti Ikuti" : "Ikuti Pos";
        if (res && typeof res.followers === "number") {
          document.getElementById("node-followers").textContent = res.followers;
        }
        renderSide();
        flash(!now ? "Pos diikuti — muncul di Pos Saya." : "Berhenti mengikuti pos.");
      } catch (err) {
        flash(err.message, true);
      }
    };
  }
  const bn = document.getElementById("btn-node-new");
  if (bn) bn.onclick = () => { window._newNode = id; location.hash = "#/new"; };
}

/* ---------- Icons, Drafts, Reporting & Reactions ---------- */
const IC = {
  edit: '<svg viewBox="0 0 24 24"><path d="M17 3a2.83 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/></svg>',
  trash: '<svg viewBox="0 0 24 24"><path d="M3 6h18"/><path d="M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/></svg>',
  pin: '<svg viewBox="0 0 24 24"><path d="M9 3h6v5l2 4H7l2-4z"/><path d="M12 12v9"/></svg>',
  lock: '<svg viewBox="0 0 24 24"><rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>',
  unlock: '<svg viewBox="0 0 24 24"><rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 7.7-1.6"/></svg>',
  coin: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><text x="12" y="16.5" text-anchor="middle" font-size="11" font-weight="700" fill="currentColor" stroke="none">P</text></svg>',
  bookmark: '<svg viewBox="0 0 24 24"><path d="M6 3h12a1 1 0 0 1 1 1v17l-7-4.2L5 21V4a1 1 0 0 1 1-1z"/></svg>',
  reply: '<svg viewBox="0 0 24 24"><path d="M9 14 4 9l5-5"/><path d="M4 9h10a6 6 0 0 1 6 6v5"/></svg>',
  quote: '<svg viewBox="0 0 24 24"><path d="M10 11H6a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v6c0 3-1.5 5-4 6"/><path d="M20 11h-4a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v6c0 3-1.5 5-4 6"/></svg>',
  share: '<svg viewBox="0 0 24 24"><circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><path d="M8.6 13.5l6.8 4"/><path d="M15.4 6.5l-6.8 4"/></svg>',
  flag: '<svg viewBox="0 0 24 24"><path d="M4 22V4"/><path d="M4 4h11l-1.5 4L15 12H4"/></svg>',
  eyeOff: '<svg viewBox="0 0 24 24"><path d="M17.94 17.94A10.94 10.94 0 0 1 12 20C5 20 1 12 1 12a21.77 21.77 0 0 1 5.06-6.94"/><path d="M9.9 4.24A10.94 10.94 0 0 1 12 4c7 0 11 8 11 8a21.8 21.8 0 0 1-2.16 3.19"/><line x1="1" y1="1" x2="23" y2="23"/></svg>',
  check: '<svg viewBox="0 0 24 24"><polyline points="20 6 9 17 4 12"/></svg>',
  message: '<svg viewBox="0 0 24 24"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>',
  history: '<svg viewBox="0 0 24 24"><path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/><path d="M12 7v5l3 2"/></svg>',
};
const ic = n => IC[n] || "";

function readDraft(key) {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const obj = JSON.parse(raw);
    return obj && typeof obj === "object" ? obj : null;
  } catch (e) {
    return null;
  }
}
function writeDraft(key, payload) {
  try {
    localStorage.setItem(key, JSON.stringify({ ...payload, savedAt: Date.now() }));
  } catch (e) {}
}
function clearDraft(key) {
  try {
    localStorage.removeItem(key);
  } catch (e) {}
}

function openReportModal(targetKind, targetId) {
  if (!store.me) {
    location.hash = "#/login";
    flash("Masuk dulu untuk melaporkan konten.");
    return;
  }
  showModal({
    title: targetKind === "topic" ? "Laporkan Topik" : "Laporkan Balasan",
    bodyHtml: `
      <label for="rep-reason">Alasan Laporan</label>
      <select id="rep-reason">
        <option value="spam">Spam atau promosi berulang</option>
        <option value="abuse">Pelecehan, kata kasar, atau serangan pribadi</option>
        <option value="scam">Penipuan atau tautan berbahaya</option>
        <option value="offtopic">Di luar topik / salah Pos Jaga</option>
        <option value="other">Lainnya</option>
      </select>
      <label for="rep-note">Catatan tambahan (opsional)</label>
      <textarea id="rep-note" maxlength="400" placeholder="Jelaskan singkat kenapa konten ini perlu ditinjau moderator…"></textarea>`,
    confirmText: "Kirim Laporan",
    onConfirm: async () => {
      const reason = document.getElementById("rep-reason")?.value || "other";
      const note = document.getElementById("rep-note")?.value.trim() || "";
      try {
        await runTask(() => window.PoskoAPI.createReport({ targetKind, targetId, reason, note }));
        flash("Laporan terkirim ke moderator dan admin POSKO.");
      } catch (err) {
        flash(err.message || "Gagal mengirim laporan.", true);
        return false;
      }
    },
  });
}

async function openRevisionHistoryModal(topicId) {
  showModal({
    title: "Riwayat Edit Topik",
    wide: true,
    bodyHtml: `<div id="rev-modal-body" class="muted">Memuat riwayat revisi…</div>`,
    confirmText: "Tutup",
    cancelText: "",
  });
  try {
    const revs = await window.PoskoAPI.getTopicRevisions(topicId);
    const box = document.getElementById("rev-modal-body");
    if (!box) return;
    if (!revs.length) {
      box.textContent = "Belum ada arsip revisi sebelumnya.";
      return;
    }
    box.className = "";
    box.innerHTML = revs
      .map(
        (rv, i) => `<div class="rev-item">
          <div class="rev-head"><span>Versi sebelumnya #${revs.length - i} · oleh @${esc(rv.editedBy || "penulis")}</span><span class="num">${ago(rv.created)}</span></div>
          <div class="rev-title">${esc(rv.title)}</div>
          <div class="rev-body">${esc(rv.content)}</div>
        </div>`
      )
      .join("");
  } catch (err) {
    const box = document.getElementById("rev-modal-body");
    if (box) box.textContent = err.message || "Gagal memuat riwayat edit.";
  }
}

const REACTIONS = [
  { key: "like", icon: "👍", label: "Suka" },
  { key: "love", icon: "❤️", label: "Keren" },
  { key: "fire", icon: "🔥", label: "Mantap" },
  { key: "idea", icon: "💡", label: "Cerdas" },
  { key: "laugh", icon: "😂", label: "Lucu" },
];

function renderRxBar(kind, targetId, rx) {
  const counts = (rx && rx.counts) || {};
  const mine = (rx && rx.mine) || [];
  return `<div class="rx-bar" data-rx-wrap="${esc(kind)}:${esc(targetId)}">
    ${REACTIONS.map(em => {
      const cnt = Number(counts[em.key] || 0);
      const on = mine.includes(em.key);
      return `<button type="button" class="rx-btn${on ? " on" : ""}" data-rx="${esc(kind)}:${esc(targetId)}:${em.key}" title="${em.label}" aria-label="${em.label}">
        <span>${em.icon}</span>${cnt > 0 ? `<span class="rx-cnt">${cnt}</span>` : ""}
      </button>`;
    }).join("")}
  </div>`;
}

function renderPollHtml(t) {
  const poll = t.poll;
  if (!poll || !Array.isArray(poll.options) || poll.options.length < 2) return "";
  const isClosed = Boolean(poll.closesAt && Date.now() > Date.parse(poll.closesAt));
  const myVote = typeof t.myPollVote === "number" ? t.myPollVote : null;
  const showResults = myVote !== null || isClosed || !store.me;
  const total = Math.max(0, Number(poll.totalVotes || 0));
  const endInfo = poll.closesAt
    ? isClosed
      ? "Poling ditutup"
      : `Berakhir ${new Date(poll.closesAt).toLocaleDateString("id-ID", { day: "numeric", month: "short", year: "numeric" })}`
    : "Poling terbuka";

  if (!showResults) {
    return `<div class="poll-box" id="topic-poll-box">
      <div class="poll-q">Poling: ${esc(poll.question)}</div>
      <form id="poll-vote-form" class="poll-opts">
        ${poll.options
          .map(
            (opt, idx) => `<label class="poll-opt-label"><input type="radio" name="poll-opt" value="${idx}"><span>${esc(opt)}</span></label>`
          )
          .join("")}
        <div class="poll-foot">
          <span><span class="num">${total}</span> suara · ${esc(endInfo)}</span>
          <button type="submit" class="btn primary small">Kirim Suara</button>
        </div>
      </form>
    </div>`;
  }

  return `<div class="poll-box" id="topic-poll-box">
    <div class="poll-q">Poling: ${esc(poll.question)}</div>
    <div class="poll-opts">
      ${poll.options
        .map((opt, idx) => {
          const cnt = Number((poll.counts && poll.counts[idx]) || 0);
          const pct = total > 0 ? Math.round((cnt / total) * 100) : 0;
          const mine = myVote === idx;
          return `<div class="poll-bar-item${mine ? " mine" : ""}">
            <div class="poll-bar-head">
              <span class="poll-bar-text">${esc(opt)}${mine ? " (Suaramu)" : ""}</span>
              <span class="poll-pct">${pct}% · ${cnt}</span>
            </div>
            <div class="poll-bar-track"><div class="poll-bar-fill" style="width:${pct}%"></div></div>
          </div>`;
        })
        .join("")}
    </div>
    <div class="poll-foot">
      <span><span class="num">${total}</span> total suara · ${esc(endInfo)}</span>
      ${!store.me && !isClosed ? `<a href="#/login">Masuk untuk ikut memilih</a>` : ""}
    </div>
  </div>`;
}

let _replyQuote = null;
let _replyParent = null;

async function pageTopic(id) {
  let seen = false;
  try {
    seen = sessionStorage.getItem("pv:" + id) === "1";
    if (!seen) sessionStorage.setItem("pv:" + id, "1");
  } catch (e) {}

  const [{ topic: t, replies }, { nodes: allNodes }] = await runTask(() =>
    Promise.all([
      window.PoskoAPI.getTopic(id, !seen),
      window.PoskoAPI.getNodes(),
    ])
  );
  const topicDesc = seoPlainExcerpt(t.content, 120)
    ? `${seoPlainExcerpt(t.content, 120)} — Diskusi oleh @${t.author} di POSKO.`
    : `Diskusi "${t.title}" oleh @${t.author} di forum warga POSKO.`;
  setSeoMeta({
    title: `${t.title} — POSKO`,
    description: seoPlainExcerpt(topicDesc, 158),
    canonicalPath: `/t/${encodeURIComponent(id)}`,
    robots: t.hidden ? "noindex, nofollow" : "index, follow",
    ogType: "article",
    jsonLd: t.isQuestion
      ? {
          "@context": "https://schema.org",
          "@type": "QAPage",
          mainEntity: {
            "@type": "Question",
            name: t.title,
            text: seoPlainExcerpt(t.content, 400) || t.title,
            answerCount: replies.length,
            author: { "@type": "Person", name: `@${t.author}` },
          },
        }
      : {
          "@context": "https://schema.org",
          "@type": "DiscussionForumPosting",
          headline: t.title,
          articleBody: seoPlainExcerpt(t.content, 400) || t.title,
          url: `${location.origin}/t/${encodeURIComponent(id)}`,
          author: { "@type": "Person", name: `@${t.author}` },
        },
  });

  const me = store.me;
  const isAdmin = me && me.role === "admin";
  const nodeOwner = (allNodes.find(n => n.id === t.node) || {}).owner || "admin";
  const isPenjaga = !!(me && nodeOwner !== "admin" && me.username === nodeOwner);
  const canMod = !!(isAdmin || isPenjaga);
  const canEditTopic = !t.isShowcase && me && (me.uid === t.authorUid || me.username === t.author || isAdmin);
  const canDelTopic = !t.isShowcase && !!(canEditTopic || isPenjaga);
  const canPickBestAnswer = Boolean(t.isQuestion && !t.isShowcase && me && (me.uid === t.authorUid || me.username === t.author || isAdmin));
  const canEditReply = r => !t.isShowcase && me && (me.uid === r.authorUid || me.username === r.author || isAdmin);
  const canDelReply = r => !t.isShowcase && !!(canEditReply(r) || isPenjaga);

  _replyQuote = null;
  _replyParent = null;

  const solutionReply = t.solutionReplyId ? replies.find(r => r.id === t.solutionReplyId && !r.hidden && !r.mutedByViewer) : null;
  const solutionCardHtml = solutionReply
    ? `<div class="qa-solution-box">
         <div class="qa-solution-head">
           <span>✓ Jawaban Terbaik dipilih oleh @${esc(t.author)}</span>
           <a href="#rep-${esc(solutionReply.id)}" onclick="event.preventDefault();document.getElementById('rep-${esc(solutionReply.id)}')?.scrollIntoView({behavior:'smooth',block:'center'})">Lihat di thread</a>
         </div>
         <div class="qa-solution-body">
           <div class="meta" style="margin-top:0;margin-bottom:6px">Oleh <a href="#/member/${esc(solutionReply.author)}"><b>@${esc(solutionReply.author)}</b></a> · ${ago(solutionReply.created)}</div>
           ${rich(solutionReply.content)}
         </div>
       </div>`
    : "";

  const replyMap = new Map(replies.map(r => [r.id, r]));
  const childrenByParent = new Map();
  const rootReplies = [];
  for (const r of replies) {
    const pid = r.parentReplyId && replyMap.has(r.parentReplyId) && r.parentReplyId !== r.id ? r.parentReplyId : "";
    if (!pid) {
      rootReplies.push(r);
    } else {
      if (!childrenByParent.has(pid)) childrenByParent.set(pid, []);
      childrenByParent.get(pid).push(r);
    }
  }

  const renderReplyNode = (r, depth = 0) => {
    const kids = childrenByParent.get(r.id) || [];
    const isSolution = t.solutionReplyId && r.id === t.solutionReplyId;
    const masked = r.hidden || r.mutedByViewer;
    const bodyHtml = r.hidden
      ? `<div class="reply-hidden-msg">Balasan ini disembunyikan oleh moderator.</div>`
      : r.mutedByViewer
      ? `<div class="reply-hidden-msg">Balasan dari @${esc(r.author)} disembunyikan karena kamu membisukan atau memblokir akunnya.</div>`
      : `${r.quoteAuthor ? `<div class="reply-quote"><b>@${esc(r.quoteAuthor)}</b>: ${esc(r.quoteSnippet || "")}</div>` : ""}
         ${rich(r.content)}
         ${renderRxBar("reply", r.id, r.reactions)}`;

    const actionsHtml =
      !t.isShowcase &&
      (canEditReply(r) || canDelReply(r) || canMod || canPickBestAnswer || (me && me.username !== r.author) || (me && !t.locked))
        ? `<div class="act-row" style="margin-top:4px">
            ${canPickBestAnswer && !masked ? `<button class="icon-btn${isSolution ? " on" : ""}" type="button" data-best-answer="${esc(r.id)}" title="${isSolution ? "Batalkan Jawaban Terbaik" : "Tandai Jawaban Terbaik (+5 POSK)"}" aria-label="Jawaban Terbaik">${ic("check")}</button>` : ""}
            ${!masked && canEditReply(r) ? `<button class="icon-btn" type="button" data-redit="${esc(r.id)}" title="Edit Balasan" aria-label="Edit Balasan">${ic("edit")}</button>` : ""}
            ${canDelReply(r) ? `<button class="icon-btn danger" type="button" data-rdel="${esc(r.id)}" title="Hapus Balasan" aria-label="Hapus Balasan">${ic("trash")}</button>` : ""}
            ${canMod ? `<button class="icon-btn${r.hidden ? " on" : ""}" type="button" data-rhide="${esc(r.id)}:${r.hidden ? "0" : "1"}" title="${r.hidden ? "Tampilkan Balasan" : "Sembunyikan Balasan"}" aria-label="Moderasi Tampilan Balasan">${ic("eyeOff")}</button>` : ""}
            ${!masked && me && me.username !== r.author ? `<button class="icon-btn" type="button" data-tipuser="${esc(r.author)}" title="Kasih POSKOIN" aria-label="Kasih POSKOIN">${ic("coin")}</button>` : ""}
            ${!masked && me && !t.locked ? `<button class="icon-btn" type="button" data-nested-reply="${esc(r.id)}" data-nested-author="${esc(r.author)}" title="Balas Thread Ini" aria-label="Balas Thread Ini">${ic("reply")}</button>` : ""}
            ${!masked && me && !t.locked ? `<button class="icon-btn" type="button" data-quote-reply="${esc(r.id)}" data-quote-author="${esc(r.author)}" title="Kutip &amp; Balas ${esc(r.author)}" aria-label="Kutip &amp; Balas">${ic("quote")}</button>` : ""}
            ${!masked && me ? `<button class="icon-btn" type="button" data-report="reply:${esc(r.id)}" title="Laporkan Balasan" aria-label="Laporkan Balasan">${ic("flag")}</button>` : ""}
          </div>`
        : "";

    const childBlock = kids.length
      ? `<div class="reply-children${depth >= 4 ? " depth-cap" : ""}" id="rkids-${esc(r.id)}">${kids.map(k => renderReplyNode(k, depth + 1)).join("")}</div>`
      : "";

    return `<div class="reply-node">
      <div class="reply${isSolution ? " is-solution" : ""}" id="rep-${esc(r.id)}">
        <div class="rhead">
          ${avatarHtml(r.author, r.avatar, "small")}
          <div style="flex:1;min-width:0">
            <a href="#/member/${esc(r.author)}"><b>${esc(r.author)}</b></a>
            ${isSolution ? '<span class="reply-sol-label">✓ Jawaban Terbaik</span>' : ""}
            <span class="meta"> · ${ago(r.created)}${r.edited ? " · diedit" : ""}</span>
            ${kids.length ? `<button type="button" class="reply-collapse-btn" data-toggle-branch="${esc(r.id)}" data-cnt="${kids.length}">[−]</button>` : ""}
            ${actionsHtml}
          </div>
        </div>
        <div class="rbody" id="rbody-${esc(r.id)}">${bodyHtml}</div>
        ${canEditReply(r) ? `<form class="redit-form" id="rform-${esc(r.id)}" style="display:none">
          ${mdEditorHtml("rtext-" + r.id, "Edit balasan…", r.contentRaw || r.content, false)}
          <div class="uprow">
            <button type="button" class="btn small" onclick="openDrivePicker('rtext-${esc(r.id)}')">Upload File (Drive)</button>
            <button type="button" class="btn small" onclick="toggleStiker('rtext-${esc(r.id)}')">Stiker</button>
          </div>
          <div class="stik-panel" data-panel="rtext-${esc(r.id)}" hidden></div>
          <button class="btn primary" type="submit">Simpan</button>
          <button class="btn" type="button" data-rcancel="${esc(r.id)}">Batal</button></form>` : ""}
      </div>
      ${childBlock}
    </div>`;
  };

  const replyDraftKey = me && !t.isShowcase ? `posko_draft_reply:${me.uid}:${id}` : "";
  const savedReplyDraft = replyDraftKey ? readDraft(replyDraftKey) : null;

  $view.innerHTML = `
    ${t.hidden ? `<div class="flash error">Topik ini sedang disembunyikan oleh moderator${canMod ? " (kamu melihatnya sebagai moderator)" : ""}.</div>` : ""}
    <div class="box">
      <div class="head">
        <a href="#/node/${esc(t.node)}" class="node-tag">${esc(t.node)}</a>
        ${topicCuesHtml(t)}
        <div class="topic-h1">${esc(t.title)}</div>
        <div class="meta">
          <span style="display:inline-block;vertical-align:-7px;margin-right:5px">${avatarHtml(t.author, t.avatar, "small")}</span>
          oleh <a href="#/member/${esc(t.author)}"><b>${esc(t.author)}</b></a> · ${ago(t.created)} · <span class="num">${t.views ?? 0}</span> dilihat
          ${t.edited && !t.isShowcase ? ` · <button type="button" class="reply-collapse-btn" id="btn-rev-history" style="margin-left:0">diedit · lihat riwayat</button>` : t.edited ? " · diedit" : ""}
          ${t.pinned ? ' · <span class="pin">★ PIN</span>' : ""}
          ${t.locked ? ' · <span class="lock">🔒 terkunci</span>' : ""}
        </div>
        ${tagLinks(t)}
        <div class="act-row">
          ${canEditTopic ? `<button class="icon-btn" type="button" id="btn-edit-topic" title="Edit Topik" aria-label="Edit Topik">${ic("edit")}</button>` : ""}
          ${canDelTopic ? `<button class="icon-btn danger" type="button" id="btn-del-topic" title="Hapus Topik" aria-label="Hapus Topik">${ic("trash")}</button>` : ""}
          ${canMod && !t.isShowcase ? `<button class="icon-btn${t.pinned ? " on" : ""}" type="button" data-mod="pin" title="${t.pinned ? "Lepas Pin" : "Pin Topik"}" aria-label="Pin Topik">${ic("pin")}</button>
          <button class="icon-btn${t.locked ? " on" : ""}" type="button" data-mod="lock" title="${t.locked ? "Buka Kunci" : "Kunci Topik"}" aria-label="Kunci Topik">${ic(t.locked ? "unlock" : "lock")}</button>
          <button class="icon-btn${t.hidden ? " on" : ""}" type="button" data-mod="hide" title="${t.hidden ? "Tampilkan Topik" : "Sembunyikan Topik"}" aria-label="Sembunyikan Topik">${ic("eyeOff")}</button>` : ""}
          ${!t.isShowcase && me && me.username !== t.author ? `<button class="icon-btn" type="button" data-tipuser="${esc(t.author)}" title="Kasih POSKOIN" aria-label="Kasih POSKOIN">${ic("coin")}</button>` : ""}
          ${!t.isShowcase && me ? `<button class="icon-btn" type="button" id="btn-fav" title="Simpan ke Koleksi" aria-label="Koleksi">${ic("bookmark")}</button>` : ""}
          <button class="icon-btn" type="button" id="btn-share" title="Bagikan Topik" aria-label="Bagikan Topik">${ic("share")}</button>
          ${!t.isShowcase && me && !t.locked ? `<button class="icon-btn" type="button" id="btn-replyto" title="Kutip &amp; Balas" aria-label="Kutip &amp; Balas">${ic("quote")}</button>` : ""}
          ${!t.isShowcase && me ? `<button class="icon-btn" type="button" data-report="topic:${esc(t.id)}" title="Laporkan Topik" aria-label="Laporkan Topik">${ic("flag")}</button>` : ""}
        </div>
        ${canEditTopic ? `<form id="edit-topic-form" style="display:none;margin-top:12px">
          <label>Judul</label><input type="text" id="et-title" maxlength="160" value="${esc(t.title)}">
          <label>Isi</label>${mdEditorHtml("et-content", "Isi topik…", t.contentRaw || t.content, false)}
          <div class="uprow">
            <label class="btn small">Upload Gambar<input type="file" accept="image/*" hidden onchange="uploadImage(this, 'et-content')"></label>
            <button type="button" class="btn small" onclick="openDrivePicker('et-content')">Upload File (Drive)</button>
            <button type="button" class="btn small" onclick="toggleStiker('et-content')">Stiker</button>
            <span class="muted up-status"></span>
          </div>
          <div class="stik-panel" data-panel="et-content" hidden></div>
          <label>Tag (maks 5, pisahkan koma)</label><input type="text" id="et-tags" maxlength="140" value="${esc((t.tags || []).join(", "))}">
          <label class="check-row"><input type="checkbox" id="et-question" ${t.isQuestion ? "checked" : ""}> Tandai sebagai Pertanyaan (Q&amp;A)</label>
          <button class="btn primary" type="submit">Simpan Perubahan</button>
          <button class="btn" type="button" id="et-cancel">Batal</button></form>` : ""}
      </div>
      <div class="body">
        <div class="content">${rich(t.content)}</div>
        ${renderPollHtml(t)}
        ${solutionCardHtml}
        ${renderRxBar("topic", t.id, t.reactions)}
      </div>
    </div>

    <div class="box"><div class="head"><b><span class="num">${replies.length}</span> Balasan</b></div>
      ${rootReplies.map(r => renderReplyNode(r, 0)).join("") || '<div class="reply muted">Belum ada balasan.</div>'}
    </div>

    ${
      t.isShowcase
        ? `<div class="box"><div class="body muted">Ini topik contoh awal POSKO. ${me ? 'Silakan <a href="#/new">buat topik baru</a> untuk mulai berdiskusi di database permanen.' : '<a href="#/login">Masuk dengan Google</a> untuk membuat topik dan berdiskusi.'}</div></div>`
        : me && !t.locked
        ? `<div class="box"><div class="head"><div class="head-bar"><b>Tulis Balasan</b><span class="draft-status" id="reply-draft-status">${savedReplyDraft?.content ? "Draf dipulihkan" : ""}</span></div></div><div class="body">
            <div id="reply-parent-box"></div>
            <div id="reply-quote-box"></div>
            <form id="reply-form">
              ${mdEditorHtml("reply-content", "Tulis balasanmu pakai Markdown…", savedReplyDraft?.content || "", true)}
              <div class="uprow"><label class="btn small">Upload Gambar<input type="file" accept="image/*" hidden onchange="uploadImage(this, 'reply-content')"></label><button type="button" class="btn small" onclick="openDrivePicker('reply-content')">Upload File (Drive)</button><button type="button" class="btn small" onclick="toggleStiker('reply-content')">Stiker</button><span class="muted up-status"></span></div>
              <div class="stik-panel" data-panel="reply-content" hidden></div>
              <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
                <button class="btn primary" type="submit">Kirim Balasan</button>
                ${savedReplyDraft?.content ? `<button class="btn small" type="button" id="clear-reply-draft">Hapus Draf</button>` : ""}
              </div>
            </form></div></div>`
        : `<div class="box"><div class="body muted">${t.locked ? "Topik ini terkunci." : 'Kamu harus <a href="#/login">masuk</a> dulu buat membalas.'}</div></div>`
    }`;

  bindMdEditors($view);

  const pollForm = document.getElementById("poll-vote-form");
  if (pollForm) {
    pollForm.onsubmit = async e => {
      e.preventDefault();
      const chosen = pollForm.querySelector('input[name="poll-opt"]:checked');
      if (!chosen) {
        flash("Pilih salah satu opsi poling dulu.", true);
        return;
      }
      try {
        await runTask(() => window.PoskoAPI.votePoll(id, Number(chosen.value)));
        flash("Suara poling tercatat!");
        await pageTopic(id);
      } catch (err) {
        flash(err.message || "Gagal mengirim suara poling.", true);
      }
    };
  }

  const revBtn = document.getElementById("btn-rev-history");
  if (revBtn) revBtn.onclick = () => openRevisionHistoryModal(id);

  $view.querySelectorAll("[data-report]").forEach(btn => {
    btn.onclick = () => {
      const [tk, tid] = btn.getAttribute("data-report").split(":");
      openReportModal(tk, tid);
    };
  });

  $view.querySelectorAll("[data-toggle-branch]").forEach(btn => {
    btn.onclick = () => {
      const rid = btn.getAttribute("data-toggle-branch");
      const cnt = btn.getAttribute("data-cnt") || "0";
      const box = document.getElementById("rkids-" + rid);
      if (!box) return;
      box.hidden = !box.hidden;
      btn.textContent = box.hidden ? `[+${cnt} balasan]` : "[−]";
    };
  });

  $view.querySelectorAll("[data-best-answer]").forEach(btn => {
    btn.onclick = async () => {
      const rid = btn.getAttribute("data-best-answer");
      const nextId = t.solutionReplyId === rid ? "" : rid;
      try {
        const res = await runTask(() => window.PoskoAPI.markBestAnswer(id, nextId));
        flash(
          nextId
            ? res.rewarded
              ? `Jawaban Terbaik ditandai (+${res.rewarded} POSK untuk penjawab)!`
              : "Jawaban Terbaik diperbarui."
            : "Tanda Jawaban Terbaik dilepas."
        );
        await pageTopic(id);
      } catch (err) {
        flash(err.message || "Gagal menandai Jawaban Terbaik.", true);
      }
    };
  });

  $view.querySelectorAll("[data-rhide]").forEach(btn => {
    btn.onclick = async () => {
      const [rid, nextFlag] = btn.getAttribute("data-rhide").split(":");
      try {
        await runTask(() => window.PoskoAPI.toggleHideItem("reply", rid, nextFlag === "1"));
        flash(nextFlag === "1" ? "Balasan disembunyikan." : "Balasan ditampilkan kembali.");
        await pageTopic(id);
      } catch (err) {
        flash(err.message || "Gagal mengubah visibilitas balasan.", true);
      }
    };
  });

  const renderParentBanner = () => {
    const pBox = document.getElementById("reply-parent-box");
    if (!pBox) return;
    if (!_replyParent) {
      pBox.innerHTML = "";
      return;
    }
    pBox.innerHTML = `<div class="quote-banner">
      <div>Membalas thread milik <b>@${esc(_replyParent.author)}</b></div>
      <button type="button" class="quote-close" id="clear-parent-reply" aria-label="Batal balas thread">×</button>
    </div>`;
    const clr = document.getElementById("clear-parent-reply");
    if (clr) clr.onclick = () => { _replyParent = null; renderParentBanner(); };
  };

  const renderQuoteBanner = () => {
    const qBox = document.getElementById("reply-quote-box");
    if (!qBox) return;
    if (!_replyQuote) {
      qBox.innerHTML = "";
      return;
    }
    qBox.innerHTML = `<div class="quote-banner">
      <div>Mengutip <b>@${esc(_replyQuote.author)}</b>: <span class="muted">${esc(_replyQuote.snippet)}</span></div>
      <button type="button" class="quote-close" id="clear-quote" aria-label="Batal kutip">×</button>
    </div>`;
    const clr = document.getElementById("clear-quote");
    if (clr) clr.onclick = () => { _replyQuote = null; renderQuoteBanner(); };
  };

  const setQuote = (qid, qauthor, qtext) => {
    const snippet = String(qtext || "").replace(/\[\[JUAL-[^\]]+\]\]/g, "[konten berbayar]").replace(/\s+/g, " ").trim().slice(0, 140);
    _replyQuote = { id: qid, author: qauthor, snippet };
    renderQuoteBanner();
    const ta = document.getElementById("reply-content");
    if (ta) {
      if (!ta.value.includes("@" + qauthor)) ta.value = `@${qauthor} ${ta.value}`;
      ta.focus();
      ta.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  };

  $view.querySelectorAll("[data-nested-reply]").forEach(b => {
    b.onclick = () => {
      _replyParent = { id: b.getAttribute("data-nested-reply"), author: b.getAttribute("data-nested-author") };
      renderParentBanner();
      const ta = document.getElementById("reply-content");
      if (ta) {
        ta.focus();
        ta.scrollIntoView({ behavior: "smooth", block: "center" });
      }
    };
  });

  document.querySelectorAll("[data-quote-reply]").forEach(b => {
    b.onclick = () => {
      const rid = b.getAttribute("data-quote-reply");
      const rr = replies.find(x => x.id === rid);
      _replyParent = { id: rid, author: b.getAttribute("data-quote-author") };
      renderParentBanner();
      setQuote(rid, b.getAttribute("data-quote-author"), rr ? rr.content : "");
    };
  });
  const brt = document.getElementById("btn-replyto");
  if (brt) brt.onclick = () => setQuote(t.id, t.author, t.title);

  document.querySelectorAll("[data-mod]").forEach(b => {
    b.onclick = async () => {
      const action = b.dataset.mod;
      if (action === "delete") return;
      try {
        await runTask(() => window.PoskoAPI.moderateTopic(id, action));
        await pageTopic(id);
      } catch (err) {
        flash(err.message, true);
      }
    };
  });

  document.querySelectorAll("[data-tipuser]").forEach(b => {
    b.onclick = () => tipUser(b.dataset.tipuser, id);
  });

  const bf = document.getElementById("btn-fav");
  if (bf) {
    let faved = false;
    const paint = () => {
      bf.classList.toggle("on", faved);
      bf.title = faved ? "Hapus dari Koleksi" : "Simpan ke Koleksi";
    };
    window.PoskoAPI.getFavs().then(r => { faved = (r.ids || []).includes(id); paint(); }).catch(() => {});
    paint();
    bf.onclick = async () => {
      try {
        const res = await runTask(() => window.PoskoAPI.toggleFav(id));
        faved = !!res.fav;
        paint();
        flash(faved ? "Masuk Koleksi Tema." : "Dihapus dari Koleksi Tema.");
      } catch (err) {
        flash(err.message, true);
      }
    };
  }

  const bsh = document.getElementById("btn-share");
  if (bsh) {
    bsh.onclick = async () => {
      const url = location.origin + "/t/" + id;
      if (navigator.share) {
        try {
          await navigator.share({ title: t.title, url });
          return;
        } catch (e) {}
      }
      try {
        await navigator.clipboard.writeText(url);
        flash("Link topik tersalin. Tempel untuk bagikan kartu preview.");
      } catch (e) {
        showModal({
          title: "Bagikan Topik",
          bodyHtml: `<label>Salin link topik ini</label><input type="text" readonly value="${esc(url)}" onclick="this.select()">`,
          confirmText: "Tutup",
          cancelText: "",
        });
      }
    };
  }

  const bet = document.getElementById("btn-edit-topic");
  if (bet) {
    bet.onclick = () => {
      const f = document.getElementById("edit-topic-form");
      f.style.display = f.style.display === "none" ? "block" : "none";
    };
  }
  const etc = document.getElementById("et-cancel");
  if (etc) etc.onclick = () => (document.getElementById("edit-topic-form").style.display = "none");

  const etf = document.getElementById("edit-topic-form");
  if (etf) {
    etf.onsubmit = async e => {
      e.preventDefault();
      try {
        await runTask(() =>
          window.PoskoAPI.editItem({
            kind: "topic",
            id,
            title: document.getElementById("et-title").value.trim(),
            content: document.getElementById("et-content").value.trim(),
            tags: document.getElementById("et-tags").value,
            isQuestion: Boolean(document.getElementById("et-question")?.checked),
          })
        );
        await pageTopic(id);
        flash("Perubahan topik disimpan & versi lama diarsipkan.");
      } catch (err) {
        flash(err.message, true);
      }
    };
  }

  const bdt = document.getElementById("btn-del-topic");
  if (bdt) {
    bdt.onclick = () =>
      showConfirmModal("Hapus Topik", "Hapus topik ini beserta semua balasannya?", async () => {
        try {
          await runTask(() => window.PoskoAPI.removeItem("topic", id));
          location.hash = "#/";
        } catch (err) {
          flash(err.message, true);
        }
      }, true);
  }

  document.querySelectorAll("[data-redit]").forEach(b => {
    b.onclick = () => {
      const f = document.getElementById("rform-" + b.dataset.redit);
      f.style.display = f.style.display === "none" ? "block" : "none";
    };
  });
  document.querySelectorAll("[data-rcancel]").forEach(b => {
    b.onclick = () => (document.getElementById("rform-" + b.dataset.rcancel).style.display = "none");
  });
  document.querySelectorAll(".redit-form").forEach(f => {
    f.onsubmit = async e => {
      e.preventDefault();
      const rid = f.id.replace("rform-", "");
      const content = document.getElementById("rtext-" + rid).value.trim();
      try {
        await runTask(() => window.PoskoAPI.editItem({ kind: "reply", id: rid, content }));
        await pageTopic(id);
        flash("Balasan diperbarui.");
      } catch (err) {
        flash(err.message, true);
      }
    };
  });

  document.querySelectorAll("[data-rdel]").forEach(b => {
    b.onclick = () => {
      const rid = b.dataset.rdel;
      showConfirmModal("Hapus Balasan", "Hapus balasan ini secara permanen?", async () => {
        try {
          await runTask(() => window.PoskoAPI.removeItem("reply", rid));
          await pageTopic(id);
        } catch (err) {
          flash(err.message, true);
        }
      }, true);
    };
  });

  const rf = document.getElementById("reply-form");
  const rTa = document.getElementById("reply-content");
  const rStat = document.getElementById("reply-draft-status");
  if (rTa && replyDraftKey) {
    let rTimer = null;
    rTa.addEventListener("input", () => {
      clearTimeout(rTimer);
      rTimer = setTimeout(() => {
        const val = rTa.value;
        if (val.trim()) {
          writeDraft(replyDraftKey, { content: val });
          if (rStat) rStat.textContent = "Draf tersimpan";
        } else {
          clearDraft(replyDraftKey);
          if (rStat) rStat.textContent = "";
        }
      }, 380);
    });
  }
  const clrDraftBtn = document.getElementById("clear-reply-draft");
  if (clrDraftBtn && replyDraftKey) {
    clrDraftBtn.onclick = () => {
      clearDraft(replyDraftKey);
      if (rTa) rTa.value = "";
      if (rStat) rStat.textContent = "";
      clrDraftBtn.remove();
    };
  }
  if (rf) {
    rf.onsubmit = async e => {
      e.preventDefault();
      const content = document.getElementById("reply-content").value.trim();
      if (!content) return;
      try {
        const res = await runTask(() =>
          window.PoskoAPI.createReply({
            topicId: id,
            content,
            parentReplyId: _replyParent ? _replyParent.id : "",
            quoteId: _replyQuote ? _replyQuote.id : "",
            quoteAuthor: _replyQuote ? _replyQuote.author : "",
            quoteSnippet: _replyQuote ? _replyQuote.snippet : "",
          })
        );
        if (replyDraftKey) clearDraft(replyDraftKey);
        _replyQuote = null;
        _replyParent = null;
        await pageTopic(id);
        renderNav();
        renderSide();
        if (res.awarded) flash(`+${res.awarded} POSK buat balasanmu!`);
      } catch (err) {
        flash(err.message, true);
      }
    };
  }
}

async function pageTag(tag, page = 1, sort = "latest") {
  const tg = (tag || "").trim().toLowerCase();
  document.title = `#${tg} — POSKO`;
  const r = await runTask(() => window.PoskoAPI.getTopics({ tag: tg, page, sort, perPage: 20 }));
  const baseHash = "#/tag/" + encodeURIComponent(tg);
  const pagerBase = sort && sort !== "latest" ? `${baseHash}?sort=${encodeURIComponent(sort)}` : baseHash;
  $view.innerHTML = `<div class="box">
    <div class="head">
      <div><b>Tag: #${esc(tg)}</b></div>
      <div class="muted" style="margin-bottom:8px">Semua topik bertag ini dari Pos mana pun.</div>
      ${sortTabsHtml(baseHash, sort)}
    </div>
    ${r.topics.map(topicRow).join("") || '<div class="cell muted">Belum ada topik dengan tag ini.</div>'}
    ${pagerHTML(r, pagerBase)}</div>`;
}

async function pageNew() {
  const me = store.me;
  if (!me) {
    location.hash = "#/login";
    flash("Masuk dulu ya sebelum buat topik.");
    return;
  }
  document.title = "Buat Topik Baru — POSKO";
  const { nodes } = await runTask(() => window.PoskoAPI.getNodes());
  const preNode = window._newNode || "";
  window._newNode = "";

  const draftKey = `posko_draft_new:${me.uid}`;
  const draft = readDraft(draftKey);
  const hasSavedDraft = Boolean(draft && ((draft.title || "").trim() || (draft.content || "").trim()));
  const initNode = preNode || (draft && draft.node) || (nodes[0] ? nodes[0].id : "umum");
  const initTitle = (draft && draft.title) || "";
  const initContent = (draft && draft.content) || "";
  const initTags = (draft && draft.tags) || "";
  const initIsQuestion = Boolean(draft ? draft.isQuestion : initNode === "tanya");

  $view.innerHTML = `<div class="box">
    <div class="head"><div class="head-bar"><b>Buat Topik Baru</b><span class="draft-status" id="new-draft-status">${hasSavedDraft ? "Draf dipulihkan" : ""}</span></div></div>
    <div class="body">
      ${hasSavedDraft ? `<div class="draft-banner" id="new-draft-banner"><span>Draf topik terakhirmu dipulihkan otomatis.</span><button type="button" class="btn small" id="discard-new-draft">Buang Draf</button></div>` : ""}
      <form id="new-form">
        <label>Pos Jaga</label>
        <select id="new-node">${nodes.map(n => `<option value="${esc(n.id)}" ${n.id === initNode ? "selected" : ""}>${esc(n.name)}</option>`).join("")}</select>
        <label>Judul Topik</label>
        <input type="text" id="new-title" required maxlength="160" value="${esc(initTitle)}" placeholder="Tulis judul yang jelas…">
        <label>Isi Tulisan (Mendukung Markdown)</label>
        ${mdEditorHtml("new-content", "Tulis ceritamu, pertanyaan, kode, atau tips pakai Markdown…", initContent, true)}
        <label>Tag (opsional, maks 5, pisahkan koma)</label>
        <input type="text" id="new-tags" maxlength="140" value="${esc(initTags)}" placeholder="misal: deepseek, open-source, tips">
        <label class="check-row"><input type="checkbox" id="new-is-question" ${initIsQuestion ? "checked" : ""}> Tandai sebagai Pertanyaan (Q&amp;A) — bisa memilih Jawaban Terbaik (+5 POSK)</label>
        <label class="check-row"><input type="checkbox" id="new-has-poll"> Tambahkan Poling ke topik ini</label>
        <div class="poll-builder" id="poll-builder" hidden>
          <label>Pertanyaan Poling</label>
          <input type="text" id="poll-question" maxlength="160" placeholder="Misal: Framework frontend favoritmu di 2026?">
          <label>Pilihan Jawaban (2–6 opsi)</label>
          <div id="poll-opts-wrap">
            <div class="poll-opt-row"><input type="text" class="poll-opt-inp" maxlength="80" placeholder="Pilihan 1"></div>
            <div class="poll-opt-row"><input type="text" class="poll-opt-inp" maxlength="80" placeholder="Pilihan 2"></div>
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-bottom:10px">
            <button type="button" class="btn small" id="btn-add-poll-opt">+ Tambah Pilihan</button>
          </div>
          <label>Durasi Poling</label>
          <select id="poll-duration" style="margin-bottom:0">
            <option value="0">Tanpa batas waktu</option>
            <option value="1">1 hari</option>
            <option value="3">3 hari</option>
            <option value="7">7 hari</option>
          </select>
        </div>
        <div class="uprow">
          <label class="btn small">Upload Gambar<input type="file" accept="image/*" hidden onchange="uploadImage(this, 'new-content')"></label>
          <button type="button" class="btn small" onclick="openDrivePicker('new-content')">Upload File (Drive)</button>
          <button type="button" class="btn small" onclick="toggleStiker('new-content')">Stiker</button>
          <span class="muted up-status"></span>
        </div>
        <div class="stik-panel" data-panel="new-content" hidden></div>
        <button class="btn primary" type="submit">Terbitkan Topik</button>
      </form>
    </div>
  </div>`;

  bindMdEditors($view);

  const form = document.getElementById("new-form");
  const draftStat = document.getElementById("new-draft-status");
  let dTimer = null;
  const persistNewDraft = () => {
    const title = document.getElementById("new-title")?.value || "";
    const content = document.getElementById("new-content")?.value || "";
    const tags = document.getElementById("new-tags")?.value || "";
    const node = document.getElementById("new-node")?.value || "umum";
    const isQuestion = Boolean(document.getElementById("new-is-question")?.checked);
    if (title.trim() || content.trim() || tags.trim()) {
      writeDraft(draftKey, { node, title, content, tags, isQuestion });
      if (draftStat) draftStat.textContent = "Draf tersimpan";
    } else {
      clearDraft(draftKey);
      if (draftStat) draftStat.textContent = "";
    }
  };
  form.addEventListener("input", () => {
    clearTimeout(dTimer);
    dTimer = setTimeout(persistNewDraft, 400);
  });
  form.addEventListener("change", () => {
    clearTimeout(dTimer);
    persistNewDraft();
  });

  const discardBtn = document.getElementById("discard-new-draft");
  if (discardBtn) {
    discardBtn.onclick = () => {
      clearDraft(draftKey);
      document.getElementById("new-title").value = "";
      document.getElementById("new-content").value = "";
      document.getElementById("new-tags").value = "";
      document.getElementById("new-is-question").checked = false;
      document.getElementById("new-draft-banner")?.remove();
      if (draftStat) draftStat.textContent = "";
    };
  }

  const pollCheck = document.getElementById("new-has-poll");
  const pollBuilder = document.getElementById("poll-builder");
  const pollOptsWrap = document.getElementById("poll-opts-wrap");
  const addOptBtn = document.getElementById("btn-add-poll-opt");
  if (pollCheck && pollBuilder) {
    pollCheck.onchange = () => {
      pollBuilder.hidden = !pollCheck.checked;
    };
  }
  if (addOptBtn && pollOptsWrap) {
    addOptBtn.onclick = () => {
      const rows = pollOptsWrap.querySelectorAll(".poll-opt-row");
      if (rows.length >= 6) {
        flash("Maksimal 6 pilihan poling.", true);
        return;
      }
      const row = document.createElement("div");
      row.className = "poll-opt-row";
      row.innerHTML = `<input type="text" class="poll-opt-inp" maxlength="80" placeholder="Pilihan ${rows.length + 1}"><button type="button" class="btn small" onclick="this.parentElement.remove()">×</button>`;
      pollOptsWrap.appendChild(row);
    };
  }

  form.onsubmit = async e => {
    e.preventDefault();
    let pollPayload = null;
    if (pollCheck && pollCheck.checked) {
      const pq = document.getElementById("poll-question").value.trim();
      const opts = [...document.querySelectorAll(".poll-opt-inp")].map(i => i.value.trim()).filter(Boolean);
      const durationDays = Number(document.getElementById("poll-duration").value || 0);
      if (pq.length < 3) {
        flash("Pertanyaan poling minimal 3 karakter.", true);
        return;
      }
      if (opts.length < 2) {
        flash("Isi minimal 2 pilihan jawaban poling.", true);
        return;
      }
      pollPayload = { question: pq, options: opts, durationDays };
    }
    try {
      const r = await runTask(() =>
        window.PoskoAPI.createTopic({
          node: document.getElementById("new-node").value,
          title: document.getElementById("new-title").value.trim(),
          content: document.getElementById("new-content").value.trim(),
          tags: document.getElementById("new-tags").value,
          isQuestion: Boolean(document.getElementById("new-is-question")?.checked),
          poll: pollPayload,
        })
      );
      clearDraft(draftKey);
      if (r.awarded) window.__flash = `+${r.awarded} POSK buat topik barumu!`;
      _popTags = null;
      _lbMiniCache = null;
      renderNav();
      location.hash = "#/topic/" + r.id;
    } catch (err) {
      flash(err.message, true);
    }
  };
}

function googleIconSvg() {
  return `<svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true"><path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"/><path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"/><path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"/><path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"/></svg>`;
}

function pageLogin() {
  document.title = "Masuk — POSKO";
  const pending = store.pending;
  if (pending) {
    $view.innerHTML = `<div class="box"><div class="head"><b>Lengkapi Akun POSKO</b></div><div class="body">
      <p style="margin-top:0">Akun Google <b>${esc(pending.email)}</b> terhubung! Pilih username warga POSKO kamu (hanya satu kali di awal, langsung dapat bonus <b>+20 POSK</b>).</p>
      <form id="onboard-form">
        <label>Username (3–24 karakter: huruf, angka, garis bawah _)</label>
        <input type="text" id="ob-username" required minlength="3" maxlength="24" pattern="[A-Za-z0-9_]{3,24}" value="${esc(pending.suggestedUsername || "")}">
        <button class="btn primary" type="submit">Buat Profil &amp; Masuk</button>
        <button class="btn" type="button" id="ob-cancel">Ganti Akun Google</button>
      </form>
    </div></div>`;
    document.getElementById("onboard-form").onsubmit = async e => {
      e.preventDefault();
      const uname = document.getElementById("ob-username").value.trim();
      try {
        const s = await runTask(() => window.PoskoAPI.completeOnboarding(uname));
        renderNav();
        renderSide();
        location.hash = "#/";
        flash(`Selamat bergabung di POSKO, ${s.username}! Bonus +20 POSK masuk.`);
      } catch (err) {
        flash(err.message, true);
      }
    };
    document.getElementById("ob-cancel").onclick = async () => {
      await window.PoskoAPI.signOut();
      pageLogin();
    };
    return;
  }

  $view.innerHTML = `<div class="box"><div class="head"><b>Masuk / Daftar di POSKO</b></div><div class="body">
    <p style="margin-top:0">Gunakan akun Google kamu untuk masuk ke POSKO. Warga baru langsung mendapat bonus <b>+20 POSKOIN</b> dan bebas merakit avatar.</p>
    <button type="button" class="google-btn" id="btn-google-signin">${googleIconSvg()}<span>Masuk dengan Google</span></button>
  </div></div>`;

  document.getElementById("btn-google-signin").onclick = async () => {
    try {
      const res = await runTask(() => window.PoskoAPI.signInWithGoogle());
      renderNav();
      if (res.needsOnboarding) {
        pageLogin();
        return;
      }
      renderSide();
      location.hash = "#/";
      flash(`Selamat datang kembali, ${store.me?.username || "warga"}!`);
    } catch (err) {
      flash(err.message || "Gagal masuk dengan Google", true);
    }
  };
}

const PROFILE_LINK_META = [
  ["website", "Situs", '<circle cx="12" cy="12" r="9"/><path d="M3.6 9h16.8M3.6 15h16.8M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/>'],
  ["portfolio", "Portofolio", '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M8 5V3h8v2M3 11h18"/>'],
  ["github", "GitHub", '<path d="M9 19c-4.3 1.4-4.3-2.5-6-3m12 5v-3.5c0-1 .1-1.4-.5-2 2.8-.3 5.5-1.4 5.5-6a4.6 4.6 0 0 0-1.3-3.2 4.2 4.2 0 0 0-.1-3.2s-1.1-.3-3.5 1.3a12.3 12.3 0 0 0-6.2 0C6.5 2.8 5.4 3.1 5.4 3.1a4.2 4.2 0 0 0-.1 3.2A4.6 4.6 0 0 0 4 9.5c0 4.6 2.7 5.7 5.5 6-.6.6-.6 1.2-.5 2V21"/>'],
  ["x", "X", '<path d="M4 4l16 16M20 4L4 20"/>'],
  ["instagram", "Instagram", '<rect x="3" y="3" width="18" height="18" rx="5"/><circle cx="12" cy="12" r="4"/><circle cx="17.5" cy="6.5" r=".8"/>'],
  ["linkedin", "LinkedIn", '<rect x="3" y="3" width="18" height="18" rx="3"/><path d="M8 11v5M8 8v.5M12 16v-5m0 2a2 2 0 0 1 4 0v3"/>'],
];

function profileLinksHtml(links) {
  if (!links || typeof links !== "object") return "";
  const items = PROFILE_LINK_META.filter(([key]) => typeof links[key] === "string" && /^https?:\/\//i.test(links[key]));
  if (!items.length) return "";
  return `<div class="pf-links">${items
    .map(
      ([key, label, svgPath]) =>
        `<a class="pf-link" href="${esc(links[key])}" target="_blank" rel="noopener noreferrer"><svg viewBox="0 0 24 24" aria-hidden="true">${svgPath}</svg><span>${esc(label)}</span></a>`
    )
    .join("")}</div>`;
}

function profileRoleLabel(p) {
  if (p.role === "admin") return "Admin · Penjaga Utama";
  if (Array.isArray(p.ownedNodes) && p.ownedNodes.length > 0) return "Penjaga Pos";
  return "Warga POSKO";
}

const BANNER_PRESET_META = [
  ["emerald", "Emerald POSKO"],
  ["forest", "Hutan Teduh"],
  ["mint", "Mint Segar"],
  ["dusk", "Senja Biru"],
  ["slate", "Abu Modern"],
  ["night", "Malam Pos"],
];

function bannerPresetKey(raw) {
  const k = String(raw || "").trim().toLowerCase();
  return BANNER_PRESET_META.some(([id]) => id === k) ? k : "emerald";
}

function twitterProfileHeaderHtml(p, opts = {}) {
  const preview = Boolean(opts.preview);
  const own = Boolean(opts.own);
  const display = (p.displayName || "").trim();
  const skills = Array.isArray(p.skills) ? p.skills.filter(Boolean) : [];
  const ownedNodes = Array.isArray(p.ownedNodes) ? p.ownedNodes : [];
  const isVerifiedRole = p.role === "admin" || ownedNodes.length > 0;
  const preset = bannerPresetKey(p.bannerPreset);
  const rawBannerUrl = typeof p.bannerUrl === "string" ? p.bannerUrl.trim() : "";
  const safeBannerUrl = /^https?:\/\//i.test(rawBannerUrl) ? rawBannerUrl : "";
  const followersCount = Number(p.stats?.followers ?? 0);
  const followingCount = Number(p.stats?.following ?? 0);
  const topicsCount = Number(p.stats?.topics ?? 0);
  const isFollowing = Boolean(p.isFollowing);

  const metaItems = [];
  if (p.location) {
    metaItems.push(`<span class="tw-meta-item"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 21s-6-5.3-6-10a6 6 0 1 1 12 0c0 4.7-6 10-6 10z"/><circle cx="12" cy="11" r="2.2"/></svg><span>${esc(p.location)}</span></span>`);
  }
  const primaryLink = p.links && (p.links.website || p.links.portfolio || p.links.github || p.links.linkedin || p.links.x || p.links.instagram);
  if (primaryLink && /^https?:\/\//i.test(primaryLink)) {
    const cleanHost = primaryLink.replace(/^https?:\/\/(www\.)?/i, "").replace(/\/$/, "");
    metaItems.push(`<span class="tw-meta-item"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg><a href="${esc(primaryLink)}" target="_blank" rel="noopener noreferrer">${esc(cleanHost.slice(0, 34))}</a></span>`);
  }
  metaItems.push(`<span class="tw-meta-item"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/></svg><span>Bergabung ${esc(p.joined || "-")}</span></span>`);

  const allowTip = p.settings?.allowTip !== false;
  const blkMode = p.blockModeWithViewer || "none";
  const moreIconSvg = `<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="5" cy="12" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="19" cy="12" r="2"/></svg>`;
  const moreMenuItems = own
    ? `<a class="tw-more-item" role="menuitem" href="#/avatar" data-tw-close>Rakit Avatar</a>
       <a class="tw-more-item" role="menuitem" href="#/settings" data-tw-close>Pengaturan</a>
       <button class="tw-more-item" role="menuitem" type="button" id="pf-copy-link">Salin Tautan Profil</button>`
    : `${allowTip ? `<button class="tw-more-item" role="menuitem" type="button" id="pf-tip-btn">Tip POSK</button>` : ""}
       <button class="tw-more-item" role="menuitem" type="button" id="pf-copy-link">Salin Tautan Profil</button>
       ${
         !p.isShowcaseProfile
           ? `<div class="tw-more-sep"></div>
              <button class="tw-more-item danger" role="menuitem" type="button" id="pf-block-btn">${
                blkMode === "block"
                  ? "Kelola Blokir (Diblokir)"
                  : blkMode === "mute"
                  ? "Kelola Bisukan (Aktif)"
                  : "Bisukan / Blokir"
              }</button>`
           : ""
       }`;

  const actionButtons = preview
    ? ""
    : `<div class="tw-actions">
        ${
          own
            ? `<a class="btn primary small" href="#/edit-profile">Edit Profil</a>`
            : `<button class="tw-follow-btn${isFollowing ? " following" : ""}" type="button" id="tw-follow-btn" data-following="${isFollowing ? "1" : "0"}">
                 <span class="lbl-following">${isFollowing ? "Mengikuti" : "Ikuti"}</span>
                 ${isFollowing ? '<span class="lbl-unfollow">Berhenti</span>' : ""}
               </button>
               ${!p.isShowcaseProfile && blkMode !== "block" ? `<a class="btn small" href="#/messages?to=${encodeURIComponent(p.username)}">Pesan</a>` : ""}`
        }
        <div class="tw-more-wrap" id="tw-more-wrap">
          <button class="tw-more-btn" type="button" id="tw-more-btn" aria-haspopup="menu" aria-expanded="false" aria-label="Menu lainnya" title="Menu lainnya">${moreIconSvg}</button>
          <div class="tw-more-menu" id="tw-more-menu" role="menu" hidden>
            ${moreMenuItems}
          </div>
        </div>
      </div>`;

  const followRow = preview
    ? `<div class="tw-follow-row">
         <span class="tw-stat-static"><b>${followingCount}</b> Mengikuti</span>
         <span class="tw-stat-static"><b>${followersCount}</b> Pengikut</span>
       </div>`
    : `<div class="tw-follow-row">
         <button class="tw-follow-stat" type="button" id="tw-following-btn"><b id="tw-following-cnt">${followingCount}</b> <span>Mengikuti</span></button>
         <button class="tw-follow-stat" type="button" id="tw-followers-btn"><b id="tw-followers-cnt">${followersCount}</b> <span>Pengikut</span></button>
         <span class="tw-stat-static"><b>${topicsCount}</b> Postingan</span>
         <span class="tw-stat-static"><b>${Number(p.coins ?? 0)}</b> POSK</span>
       </div>`;

  return `
    <div class="tw-banner tw-bg-${esc(preset)}">
      ${safeBannerUrl ? `<img src="${esc(safeBannerUrl)}" alt="Banner profil @${esc(p.username)}" referrerpolicy="no-referrer" onerror="this.remove()">` : ""}
    </div>
    <div class="tw-head-body">
      <div class="tw-avatar-row">
        <div class="tw-avatar-slot">${avatarHtml(p.username, p.avatar, "big")}</div>
        ${actionButtons}
      </div>
      <div class="tw-name-block">
        <div class="tw-name-line">
          <span class="tw-display-name">${esc(display || p.username)}</span>
          ${isVerifiedRole ? `<span class="tw-verified" title="${esc(profileRoleLabel(p))}"><svg viewBox="0 0 24 24" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg></span>` : ""}
        </div>
        <div class="tw-handle-line">
          <span class="tw-handle-mono">@${esc(p.username)}</span>
          <span aria-hidden="true">·</span>
          <span class="tw-role-tag">${esc(profileRoleLabel(p))}</span>
        </div>
      </div>
      ${p.headline ? `<div class="tw-headline">${esc(p.headline)}</div>` : ""}
      <div class="tw-bio">${p.bio ? esc(p.bio) : '<span class="muted">Belum ada bio singkat.</span>'}</div>
      <div class="tw-meta-grid">${metaItems.join("")}</div>
      ${skills.length ? `<div class="pf-skills"><b>Keahlian:</b> ${skills.map(s => esc(s)).join(" · ")}</div>` : ""}
      ${!preview ? profileLinksHtml(p.links) : ""}
      ${followRow}
    </div>`;
}

function profileAchievements(p) {
  const topics = Number(p.stats?.topics ?? 0);
  const replies = Number(p.stats?.replies ?? 0);
  const bestAnswers = Number(p.bestAnswersCount ?? 0);
  const coins = Number(p.coins ?? 0);
  const ownedNodes = Array.isArray(p.ownedNodes) ? p.ownedNodes : [];
  const linkCount = p.links ? Object.values(p.links).filter(Boolean).length : 0;
  const hasCompleteProfile = Boolean((p.bio || "").trim() && ((p.headline || "").trim() || (p.skills || []).length > 0 || linkCount > 0));

  const list = [];
  if (p.role === "admin") {
    list.push({ title: "Penjaga Utama", desc: "Mengelola tata tertib dan operasional komunitas POSKO.", earned: true });
  }
  list.push(
    { title: "Penjaga Pos", desc: "Membuka dan merawat minimal 1 Pos Jaga komunitas.", earned: ownedNodes.length > 0 },
    { title: "Penjawab Terbaik", desc: "Dipilih pembuat pertanyaan sebagai Jawaban Terbaik (Q&A).", earned: bestAnswers >= 1 },
    { title: "Penulis Aktif", desc: "Sudah menerbitkan minimal 1 topik diskusi.", earned: topics >= 1 },
    { title: "Penggerak Obrolan", desc: "Aktif menanggapi warga dengan minimal 3 balasan.", earned: replies >= 3 },
    { title: "Kolektor POSKOIN", desc: "Mengumpulkan saldo minimal 100 POSKOIN.", earned: coins >= 100 },
    { title: "Profil Lengkap", desc: "Mengisi bio serta peran, keahlian, atau tautan profesional.", earned: hasCompleteProfile }
  );
  return list;
}

async function openFollowModal(username, kind) {
  const label = kind === "followers" ? `Pengikut @${username}` : `Diikuti oleh @${username}`;
  showModal({
    title: label,
    bodyHtml: `<div id="tw-follow-modal-body" class="muted">Memuat daftar warga…</div>`,
    confirmText: "Tutup",
    cancelText: "",
    onConfirm: async () => true,
  });
  try {
    const items = await window.PoskoAPI.getFollowList(username, kind);
    const box = document.getElementById("tw-follow-modal-body");
    if (!box) return;
    if (!items.length) {
      box.className = "muted";
      box.textContent = kind === "followers" ? "Belum ada pengikut." : "Belum mengikuti warga mana pun.";
      return;
    }
    box.className = "tw-follow-list";
    box.innerHTML = items
      .map(
        it => `<a class="tw-follow-item" href="#/member/${encodeURIComponent(it.username)}" data-follow-link>
          ${avatarHtml(it.username, it.avatar, "small")}
          <div class="tw-follow-item-meta">
            <div class="tw-follow-item-name">${esc(it.displayName || it.username)} <span class="pf-handle">@${esc(it.username)}</span></div>
            ${it.headline ? `<div class="tw-follow-item-sub">${esc(it.headline)}</div>` : ""}
          </div>
        </a>`
      )
      .join("");
    box.querySelectorAll("[data-follow-link]").forEach(a => {
      a.addEventListener("click", () => closeModal());
    });
  } catch (err) {
    const box = document.getElementById("tw-follow-modal-body");
    if (box) {
      box.className = "muted";
      box.textContent = err.message || "Gagal memuat daftar.";
    }
  }
}

async function copyProfileUrl(username) {
  const url = `${location.origin}/u/${encodeURIComponent(username)}`;
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(url);
    } else {
      const ta = document.createElement("textarea");
      ta.value = url;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      ta.remove();
    }
    flash(`Tautan profil @${username} disalin!`);
  } catch {
    flash("Gagal menyalin tautan profil.", true);
  }
}

async function pageMember(username, page = 1, qp = new URLSearchParams()) {
  document.title = `@${username} — POSKO`;
  const me = store.me;
  const isAdmin = me && me.role === "admin";
  const rawTab = qp.get("tab") || "posts";
  const tabAlias = { topics: "posts", summary: "highlights" };
  const resolvedTab = tabAlias[rawTab] || rawTab;
  const tab = ["posts", "replies", "highlights", "media"].includes(resolvedTab) ? resolvedTab : "posts";

  const [p, topicRes, replyList, mediaList] = await runTask(() =>
    Promise.all([
      window.PoskoAPI.getProfile(username),
      tab === "posts" || tab === "highlights"
        ? window.PoskoAPI.getTopics({ author: username, page: tab === "posts" ? page : 1, perPage: tab === "highlights" ? 50 : 20 })
        : Promise.resolve({ topics: [], total: 0, page: 1, pages: 1 }),
      tab === "replies" ? window.PoskoAPI.getMemberReplies(username) : Promise.resolve([]),
      tab === "media" ? window.PoskoAPI.getMemberMedia(username) : Promise.resolve([]),
    ])
  );
  if (!me && !p.isShowcaseProfile && p.settings?.profileVisibility === "members") {
    setSeoMeta({
      title: `@${p.username} — Profil Warga POSKO`,
      description: `Profil @${p.username} hanya terlihat untuk warga POSKO.`,
      canonicalPath: `/u/${encodeURIComponent(p.username)}`,
      robots: "noindex, nofollow",
    });
    $view.innerHTML = `<div class="box tw-card">
      <div class="tw-topbar">
        <button class="tw-back" type="button" id="tw-back-btn" aria-label="Kembali">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M19 12H5M12 19l-7-7 7-7"/></svg>
        </button>
        <div class="tw-topbar-meta">
          <div class="tw-topbar-name">@${esc(p.username)}</div>
          <div class="tw-topbar-sub">Profil dibatasi</div>
        </div>
      </div>
      <div class="body">
        <div class="pf-sec-title">Profil Ini Hanya untuk Warga POSKO</div>
        <p class="muted" style="margin:0 0 12px">@${esc(p.username)} memilih membatasi visibilitas profilnya hanya bagi warga yang sudah masuk.</p>
        <a class="btn primary" href="#/login">Masuk dengan Google</a>
      </div>
    </div>`;
    const bBtn = document.getElementById("tw-back-btn");
    if (bBtn) bBtn.onclick = () => { if (history.length > 1) history.back(); else location.hash = "#/"; };
    return;
  }
  const own = me && me.username.toLowerCase() === String(p.username).toLowerCase();
  const encUser = encodeURIComponent(p.username);
  const topicsCount = Number(p.stats?.topics ?? topicRes.total ?? 0);
  const repliesCount = Number(p.stats?.replies ?? 0);
  const ownedNodes = Array.isArray(p.ownedNodes) ? p.ownedNodes : [];
  const isVerifiedRole = p.role === "admin" || ownedNodes.length > 0;
  const display = (p.displayName || "").trim();
  const isPrivateProfile = p.settings?.profileVisibility === "members";
  setSeoMeta({
    title: `${display ? `${display} (@${p.username})` : `@${p.username}`} — POSKO`,
    description: seoPlainExcerpt(
      p.bio || p.headline || `Profil @${p.username} di POSKO — ${topicsCount} topik dan ${repliesCount} balasan.`,
      156
    ),
    canonicalPath: `/u/${encodeURIComponent(p.username)}`,
    robots: isPrivateProfile ? "noindex, nofollow" : "index, follow",
    ogType: "profile",
    jsonLd: {
      "@context": "https://schema.org",
      "@type": "ProfilePage",
      mainEntity: {
        "@type": "Person",
        name: display || p.username,
        alternateName: `@${p.username}`,
        url: `${location.origin}/u/${encodeURIComponent(p.username)}`,
      },
    },
  });

  let tabBodyHtml = "";
  if (tab === "posts") {
    const pinned = p.pinnedTopic;
    const pinnedHtml =
      pinned && page === 1
        ? `<div class="tw-pinned-wrap">
             <div class="tw-pin-label"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 17v5M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16h14v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V6a1 1 0 0 1 1-1h1V3H7v2h1a1 1 0 0 1 1 1z"/></svg><span>Topik Disematkan</span></div>
             ${topicRow({ ...pinned, avatar: pinned.avatar || p.avatar })}
           </div>`
        : "";
    const listTopics = (topicRes.topics || []).filter(t => !(pinned && page === 1 && t.id === pinned.id));
    tabBodyHtml = `${pinnedHtml}${listTopics.map(topicRow).join("") || (!pinnedHtml ? '<div class="cell muted">Belum ada postingan topik.</div>' : "")}
      ${pagerHTML(topicRes, `#/member/${encUser}?tab=posts`)}`;
  } else if (tab === "replies") {
    tabBodyHtml =
      (replyList || [])
        .map(
          rep => `<div class="cell">
            <div style="min-width:0;flex:1">
              <a class="pf-reply-topic" href="#/topic/${esc(rep.topicId)}">${esc(rep.topicTitle)}</a>
              <div class="pf-reply-snippet">${esc(rep.snippet || "(tanpa pratinjau teks)")}</div>
              <div class="meta">Dibalas ${ago(rep.created)}</div>
            </div>
          </div>`
        )
        .join("") || '<div class="cell muted">Belum ada balasan di topik mana pun.</div>';
  } else if (tab === "highlights") {
    const achs = profileAchievements(p);
    const topHighlights = [...(topicRes.topics || [])]
      .sort((a, b) => Number(b.views || 0) + Number(b.replies || 0) * 5 - (Number(a.views || 0) + Number(a.replies || 0) * 5))
      .slice(0, 4);
    tabBodyHtml = `
      ${
        topHighlights.length
          ? `<div>
               <div class="body" style="padding-bottom:6px"><div class="pf-sec-title" style="margin-bottom:0">Topik Sorotan Paling Ramai</div></div>
               ${topHighlights.map(topicRow).join("")}
             </div>`
          : ""
      }
      <div class="body" style="${topHighlights.length ? "border-top:1px solid var(--line)" : ""}">
        <div class="pf-sec-title">Lencana Peran &amp; Pencapaian Komunitas</div>
        <div class="pf-ach-grid">
          ${achs
            .map(
              a => `<div class="pf-ach-card ${a.earned ? "earned" : "locked"}">
                <div class="pf-ach-top"><span>${esc(a.title)}</span><span class="pf-ach-state">${a.earned ? "Tercapai" : "Belum"}</span></div>
                <div class="pf-ach-desc">${esc(a.desc)}</div>
              </div>`
            )
            .join("")}
        </div>
        ${
          ownedNodes.length
            ? `<div style="margin-top:16px">
                <div class="pf-sec-title">Pos Jaga yang Dijaga (${ownedNodes.length})</div>
                <div class="pf-nodes-list">${ownedNodes
                  .map(n => `<a class="pf-node-item" href="#/node/${esc(n.id)}">${nodeTile(n, "small")}<span>${esc(n.name)}</span></a>`)
                  .join("")}</div>
              </div>`
            : ""
        }
        <div style="margin-top:16px">
          <div class="pf-sec-title">Identitas Komunitas</div>
          <div class="muted" style="line-height:1.7">
            Peran: <b>${esc(profileRoleLabel(p))}</b> · Username: <b class="num">@${esc(p.username)}</b> · Bergabung: <b>${esc(p.joined || "-")}</b> · Jawaban Terbaik: <b class="num">${Number(p.bestAnswersCount || 0)}</b> · Streak Absen: <b class="num">${Number(p.checkinStreak || 0)} hari</b>
          </div>
        </div>
      </div>`;
  } else {
    tabBodyHtml = mediaList.length
      ? `<div class="tw-media-grid">
          ${mediaList
            .map(
              m => `<a class="tw-media-card${m.kind === "sticker" ? " sticker" : ""}" href="#/topic/${esc(m.topicId)}" title="${esc(m.topicTitle)}">
                <img src="${esc(m.thumbUrl)}" alt="${esc(m.topicTitle)}" referrerpolicy="no-referrer" loading="lazy" onerror="this.style.opacity='0.25'">
                ${m.kind === "youtube" ? '<span class="tw-yt-badge">YouTube</span>' : ""}
                <span class="tw-media-cap">${esc(m.topicTitle)}</span>
              </a>`
            )
            .join("")}
        </div>`
      : `<div class="cell muted">Belum ada gambar, stiker, atau video YouTube yang disematkan dalam postingan @${esc(p.username)}.</div>`;
  }

  $view.innerHTML = `
    ${p.blockModeWithViewer && p.blockModeWithViewer !== "none" ? `<div class="flash">Kamu sedang ${p.blockModeWithViewer === "block" ? "memblokir" : "membisukan"} @${esc(p.username)}. <button type="button" class="btn small" id="pf-unblock-quick" style="margin-left:8px">Cabut</button></div>` : ""}
    <div class="box tw-card">
      <div class="tw-topbar">
        <button class="tw-back" type="button" id="tw-back-btn" aria-label="Kembali">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M19 12H5M12 19l-7-7 7-7"/></svg>
        </button>
        <div class="tw-topbar-meta">
          <div class="tw-topbar-name">
            <span>${esc(display || p.username)}</span>
            ${isVerifiedRole ? `<span class="tw-verified"><svg viewBox="0 0 24 24" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg></span>` : ""}
          </div>
          <div class="tw-topbar-sub">${topicsCount} Postingan · ${repliesCount} Balasan</div>
        </div>
      </div>

      ${twitterProfileHeaderHtml(p, { own })}

      <div class="tw-tabs">
        <a class="tw-tab${tab === "posts" ? " cur" : ""}" href="#/member/${encUser}?tab=posts">Postingan <span class="tw-tab-cnt">${topicsCount}</span></a>
        <a class="tw-tab${tab === "replies" ? " cur" : ""}" href="#/member/${encUser}?tab=replies">Balasan <span class="tw-tab-cnt">${repliesCount}</span></a>
        <a class="tw-tab${tab === "highlights" ? " cur" : ""}" href="#/member/${encUser}?tab=highlights">Sorotan</a>
        <a class="tw-tab${tab === "media" ? " cur" : ""}" href="#/member/${encUser}?tab=media">Media</a>
      </div>

      ${tabBodyHtml}
    </div>

    ${isAdmin && !own ? `<div class="box"><div class="head"><b>Admin — Grant POSKOIN</b></div><div class="body">
      <form id="grant-form"><label>Jumlah POSK untuk ${esc(p.username)} (negatif = tarik saldo)</label>
      <input type="number" id="grant-amount" value="10">
      <button class="btn primary" type="submit">Proses</button></form></div></div>` : ""}`;

  const backBtn = document.getElementById("tw-back-btn");
  if (backBtn) {
    backBtn.onclick = () => {
      if (history.length > 1) history.back();
      else location.hash = "#/";
    };
  }

  const moreBtn = document.getElementById("tw-more-btn");
  const moreMenu = document.getElementById("tw-more-menu");
  const closeMoreMenu = () => {
    if (moreMenu) moreMenu.hidden = true;
    if (moreBtn) moreBtn.setAttribute("aria-expanded", "false");
  };
  if (moreBtn && moreMenu) {
    moreBtn.onclick = e => {
      e.stopPropagation();
      const um = document.getElementById("user-menu");
      if (um) um.hidden = true;
      const nextOpen = moreMenu.hidden;
      moreMenu.hidden = !nextOpen;
      moreBtn.setAttribute("aria-expanded", nextOpen ? "true" : "false");
    };
    moreMenu.querySelectorAll("[data-tw-close]").forEach(link => {
      link.addEventListener("click", () => closeMoreMenu());
    });
  }

  const copyBtn = document.getElementById("pf-copy-link");
  if (copyBtn) {
    copyBtn.onclick = () => {
      closeMoreMenu();
      copyProfileUrl(p.username);
    };
  }

  const tipBtn = document.getElementById("pf-tip-btn");
  if (tipBtn) {
    tipBtn.onclick = async () => {
      closeMoreMenu();
      await tipUser(p.username);
    };
  }

  const unblockQuick = document.getElementById("pf-unblock-quick");
  if (unblockQuick) {
    unblockQuick.onclick = async () => {
      try {
        await runTask(() => window.PoskoAPI.setUserBlock(p.username, "none"));
        flash(`@${p.username} tidak lagi dibisukan/diblokir.`);
        await pageMember(username, page, qp);
      } catch (err) {
        flash(err.message, true);
      }
    };
  }

  const blockBtn = document.getElementById("pf-block-btn");
  if (blockBtn) {
    blockBtn.onclick = () => {
      closeMoreMenu();
      if (!store.me) {
        location.hash = "#/login";
        flash("Masuk dulu untuk mengatur bisukan atau blokir.");
        return;
      }
      const curM = p.blockModeWithViewer || "none";
      showModal({
        title: `Kelola Interaksi @${p.username}`,
        bodyHtml: `
          <label for="blk-mode-sel">Pilih Mode</label>
          <select id="blk-mode-sel">
            <option value="none" ${curM === "none" ? "selected" : ""}>Normal — Tampilkan konten &amp; terima pesan</option>
            <option value="mute" ${curM === "mute" ? "selected" : ""}>Bisukan — Sembunyikan topik &amp; balasannya di feedku</option>
            <option value="block" ${curM === "block" ? "selected" : ""}>Blokir — Sembunyikan + tolak DM &amp; balasan ke topikku</option>
          </select>
          <div class="muted">Daftar warga yang dibisukan/diblokir bisa dicabut kapan saja lewat Pengaturan → Privasi &amp; Keamanan.</div>`,
        confirmText: "Simpan",
        onConfirm: async () => {
          const mode = document.getElementById("blk-mode-sel")?.value || "none";
          try {
            await runTask(() => window.PoskoAPI.setUserBlock(p.username, mode));
            flash(
              mode === "none"
                ? `Status interaksi @${p.username} kembali normal.`
                : mode === "mute"
                ? `@${p.username} dibisukan dari feedmu.`
                : `@${p.username} diblokir.`
            );
            await pageMember(username, page, qp);
          } catch (err) {
            flash(err.message || "Gagal memperbarui status.", true);
            return false;
          }
        },
      });
    };
  }

  const followBtn = document.getElementById("tw-follow-btn");
  if (followBtn) {
    followBtn.onclick = async () => {
      if (!store.me) {
        location.hash = "#/login";
        flash("Masuk dulu untuk mengikuti warga.");
        return;
      }
      const curState = followBtn.getAttribute("data-following") === "1";
      const nextState = !curState;
      const cntEl = document.getElementById("tw-followers-cnt");
      const prevCnt = cntEl ? Number(cntEl.textContent || 0) : 0;

      const applyBtnState = (state, count) => {
        followBtn.setAttribute("data-following", state ? "1" : "0");
        followBtn.className = "tw-follow-btn" + (state ? " following" : "");
        followBtn.innerHTML = state
          ? '<span class="lbl-following">Mengikuti</span><span class="lbl-unfollow">Berhenti</span>'
          : '<span class="lbl-following">Ikuti</span>';
        if (cntEl) cntEl.textContent = String(count);
      };

      applyBtnState(nextState, Math.max(0, prevCnt + (nextState ? 1 : -1)));
      followBtn.disabled = true;
      try {
        const res = await window.PoskoAPI.toggleFollowUser(p.username, nextState);
        applyBtnState(res.following, res.followersCount);
        flash(res.following ? `Sekarang kamu mengikuti @${p.username}` : `Berhenti mengikuti @${p.username}`);
      } catch (err) {
        applyBtnState(curState, prevCnt);
        flash(err.message || "Gagal memperbarui status ikuti.", true);
      } finally {
        followBtn.disabled = false;
      }
    };
  }

  const followersBtn = document.getElementById("tw-followers-btn");
  if (followersBtn) followersBtn.onclick = () => openFollowModal(p.username, "followers");

  const followingBtn = document.getElementById("tw-following-btn");
  if (followingBtn) followingBtn.onclick = () => openFollowModal(p.username, "following");

  const gf = document.getElementById("grant-form");
  if (gf) {
    gf.onsubmit = async e => {
      e.preventDefault();
      const amount = parseInt(document.getElementById("grant-amount").value, 10);
      if (!amount) {
        flash("Jumlah tidak valid.", true);
        return;
      }
      try {
        await runTask(() => window.PoskoAPI.grantCoins(username, amount));
        flash(`Grant ${amount} POSK ke @${username} berhasil.`);
        await pageMember(username, page, qp);
      } catch (err) {
        flash(err.message, true);
      }
    };
  }
}

async function pageEditProfile() {
  const me = store.me;
  if (!me) {
    location.hash = "#/login";
    flash("Masuk dulu ya sebelum mengedit profil.");
    return;
  }
  document.title = "Edit Profil — POSKO";
  const [p, myTopicsRes] = await runTask(() =>
    Promise.all([
      window.PoskoAPI.getProfile(me.username),
      window.PoskoAPI.getTopics({ author: me.username, page: 1, perPage: 50 }),
    ])
  );
  const initialLinks = p.links || {};
  const initialSkills = Array.isArray(p.skills) ? p.skills.join(", ") : "";
  const myTopics = Array.isArray(myTopicsRes?.topics) ? myTopicsRes.topics.filter(t => !t.isShowcase) : [];
  let selectedPreset = bannerPresetKey(p.bannerPreset);

  const parseDraftSkills = raw => {
    const seen = new Set();
    const out = [];
    for (const part of String(raw || "").split(",")) {
      const clean = part.trim().replace(/^#+/, "").replace(/\s+/g, " ").slice(0, 24);
      if (!clean) continue;
      const k = clean.toLowerCase();
      if (seen.has(k)) continue;
      seen.add(k);
      out.push(clean);
      if (out.length >= 8) break;
    }
    return out;
  };

  const normalizePreviewLink = raw => {
    const s = String(raw || "").trim();
    if (!s) return "";
    if (/^https?:\/\//i.test(s)) return s;
    if (/^[a-z0-9.-]+\.[a-z]{2,}/i.test(s)) return "https://" + s;
    return "";
  };

  const snapshot = () => ({
    displayName: document.getElementById("ep-name").value.trim().slice(0, 48),
    headline: document.getElementById("ep-headline").value.trim().slice(0, 80),
    location: document.getElementById("ep-location").value.trim().slice(0, 48),
    bio: document.getElementById("ep-bio").value.trim().slice(0, 160),
    bannerPreset: selectedPreset,
    bannerUrl: document.getElementById("ep-banner-url").value.trim().slice(0, 300),
    pinnedTopicId: document.getElementById("ep-pinned").value.trim(),
    skillsRaw: document.getElementById("ep-skills").value.trim(),
    linksRaw: {
      website: document.getElementById("ep-website").value.trim(),
      portfolio: document.getElementById("ep-portfolio").value.trim(),
      github: document.getElementById("ep-github").value.trim(),
      x: document.getElementById("ep-x").value.trim(),
      instagram: document.getElementById("ep-instagram").value.trim(),
      linkedin: document.getElementById("ep-linkedin").value.trim(),
    },
  });

  $view.innerHTML = `<div class="box">
    <div class="head">
      <div class="av-head-bar">
        <div>
          <b>Edit Profil Warga</b>
          <div class="muted">Sesuaikan banner sampul, topik sematan, identitas, keahlian, dan tautan profesional untuk @${esc(p.username)}.</div>
        </div>
        <span id="ep-dirty-badge" class="av-status-tag">Tersimpan</span>
      </div>
    </div>
    <div class="body">
      <div class="pf-studio">
        <form id="pf-edit-form" class="pf-studio-form">
          <div class="pf-form-sec">
            <div class="pf-sec-label">Banner Sampul &amp; Topik Disematkan</div>
            <label>Pilih Warna Gradien Banner</label>
            <div class="tw-banner-swatches" id="ep-banner-swatches">
              ${BANNER_PRESET_META.map(
                ([key, label]) =>
                  `<button type="button" class="tw-swatch tw-bg-${esc(key)}${selectedPreset === key ? " sel" : ""}" data-banner-preset="${esc(key)}" title="${esc(label)}" aria-label="${esc(label)}"></button>`
              ).join("")}
            </div>
            <label for="ep-banner-url">URL Gambar Banner (opsional, menimpa gradien)</label>
            <input type="text" id="ep-banner-url" maxlength="300" value="${esc(p.bannerUrl || "")}" placeholder="https://contoh.com/banner-kamu.jpg">
            <div class="uprow" style="margin-top:0;margin-bottom:10px">
              <label class="btn small">Upload Gambar Banner<input type="file" id="ep-banner-file" accept="image/*" hidden></label>
              <button class="btn small" type="button" id="ep-banner-clear">Pakai Gradien Saja</button>
              <span class="up-status muted" id="ep-banner-status"></span>
            </div>
            <label for="ep-pinned">Topik Disematkan di Puncak Profil</label>
            <select id="ep-pinned">
              <option value="">— Tanpa topik disematkan —</option>
              ${myTopics
                .map(
                  t => `<option value="${esc(t.id)}"${p.pinnedTopicId === t.id ? " selected" : ""}>${esc(t.title)}</option>`
                )
                .join("")}
            </select>
            ${!myTopics.length ? '<div class="muted" style="margin-top:-6px">Buat minimal 1 topik agar bisa menyematkannya di profil.</div>' : ""}
          </div>

          <div class="pf-form-sec">
            <div class="pf-sec-label">Identitas Dasar</div>
            <div class="pf-field-row">
              <div>
                <label for="ep-name">Nama Tampilan</label>
                <input type="text" id="ep-name" maxlength="48" value="${esc(p.displayName || "")}" placeholder="Misal: Driyan Pratama">
              </div>
              <div>
                <label for="ep-location">Domisili</label>
                <input type="text" id="ep-location" maxlength="48" value="${esc(p.location || "")}" placeholder="Misal: Bandung, Indonesia">
              </div>
            </div>
            <label for="ep-headline">Peran atau Headline Singkat</label>
            <input type="text" id="ep-headline" maxlength="80" value="${esc(p.headline || "")}" placeholder="Misal: Software Engineer · Pegiat Open Source">
            <div class="pf-label-row">
              <label for="ep-bio">Bio Singkat</label>
              <span class="pf-char-cnt" id="ep-bio-cnt">0 / 160</span>
            </div>
            <textarea id="ep-bio" maxlength="160" style="min-height:84px" placeholder="Ceritain dikit fokus, minat, atau proyekmu…">${esc(p.bio || "")}</textarea>
          </div>

          <div class="pf-form-sec">
            <div class="pf-label-row">
              <label for="ep-skills" style="font-family:var(--font-display);font-size:13.5px;color:#111827">Keahlian &amp; Minat</label>
              <span class="pf-char-cnt" id="ep-skills-cnt">0 / 8</span>
            </div>
            <input type="text" id="ep-skills" maxlength="200" value="${esc(initialSkills)}" placeholder="Pisahkan dengan koma, misal: TypeScript, Linux, UI Design, Arduino">
            <div class="muted">Maksimal 8 keahlian (masing-masing maks 24 karakter).</div>
          </div>

          <div class="pf-form-sec">
            <div class="pf-sec-label">Tautan Profesional &amp; Sosial</div>
            <div class="pf-field-row">
              <div>
                <label for="ep-website">Situs Pribadi</label>
                <input type="text" id="ep-website" maxlength="200" value="${esc(initialLinks.website || "")}" placeholder="https://namamu.com">
              </div>
              <div>
                <label for="ep-portfolio">Portofolio</label>
                <input type="text" id="ep-portfolio" maxlength="200" value="${esc(initialLinks.portfolio || "")}" placeholder="https://karya.namamu.com">
              </div>
              <div>
                <label for="ep-github">GitHub</label>
                <input type="text" id="ep-github" maxlength="200" value="${esc(initialLinks.github || "")}" placeholder="https://github.com/username">
              </div>
              <div>
                <label for="ep-linkedin">LinkedIn</label>
                <input type="text" id="ep-linkedin" maxlength="200" value="${esc(initialLinks.linkedin || "")}" placeholder="https://linkedin.com/in/username">
              </div>
              <div>
                <label for="ep-x">X / Twitter</label>
                <input type="text" id="ep-x" maxlength="200" value="${esc(initialLinks.x || "")}" placeholder="https://x.com/username">
              </div>
              <div>
                <label for="ep-instagram">Instagram</label>
                <input type="text" id="ep-instagram" maxlength="200" value="${esc(initialLinks.instagram || "")}" placeholder="https://instagram.com/username">
              </div>
            </div>
          </div>

          <div class="act-row">
            <button class="btn primary" type="submit" id="ep-save-btn">Simpan Profil</button>
            <a class="btn" href="#/member/${encodeURIComponent(p.username)}">Kembali ke Profil</a>
          </div>
        </form>

        <aside class="pf-studio-preview">
          <div class="pf-sec-label" style="margin-bottom:0">Pratinjau Kartu Gaya Twitter</div>
          <div class="pf-preview-card" id="ep-preview-card"></div>
          <a class="btn small" href="#/avatar">Ubah Avatar di Studio</a>
        </aside>
      </div>
    </div>
  </div>`;

  const savedSig = JSON.stringify(snapshot());
  const updatePreview = () => {
    const snap = snapshot();
    const dirty = JSON.stringify(snap) !== savedSig;
    const badge = document.getElementById("ep-dirty-badge");
    if (badge) {
      badge.className = "av-status-tag" + (dirty ? " dirty" : "");
      badge.textContent = dirty ? "Belum disimpan" : "Tersimpan";
    }
    const bioCnt = document.getElementById("ep-bio-cnt");
    if (bioCnt) bioCnt.textContent = `${snap.bio.length} / 160`;
    const parsedSkills = parseDraftSkills(snap.skillsRaw);
    const skCnt = document.getElementById("ep-skills-cnt");
    if (skCnt) skCnt.textContent = `${parsedSkills.length} / 8`;

    const previewLinks = {};
    for (const [k, v] of Object.entries(snap.linksRaw)) {
      const n = normalizePreviewLink(v);
      if (n) previewLinks[k] = n;
    }
    const pv = document.getElementById("ep-preview-card");
    if (pv) {
      pv.innerHTML = twitterProfileHeaderHtml(
        {
          ...p,
          displayName: snap.displayName,
          headline: snap.headline,
          location: snap.location,
          bio: snap.bio,
          bannerPreset: snap.bannerPreset,
          bannerUrl: snap.bannerUrl,
          pinnedTopicId: snap.pinnedTopicId,
          skills: parsedSkills,
          links: previewLinks,
        },
        { preview: true }
      );
    }
  };

  document.querySelectorAll("[data-banner-preset]").forEach(btn => {
    btn.addEventListener("click", () => {
      selectedPreset = btn.getAttribute("data-banner-preset") || "emerald";
      document.querySelectorAll("[data-banner-preset]").forEach(b => b.classList.toggle("sel", b === btn));
      updatePreview();
    });
  });

  const bannerClearBtn = document.getElementById("ep-banner-clear");
  if (bannerClearBtn) {
    bannerClearBtn.onclick = () => {
      const inp = document.getElementById("ep-banner-url");
      if (inp) inp.value = "";
      updatePreview();
    };
  }

  const bannerFileInp = document.getElementById("ep-banner-file");
  if (bannerFileInp) {
    bannerFileInp.addEventListener("change", async () => {
      const file = bannerFileInp.files && bannerFileInp.files[0];
      const stEl = document.getElementById("ep-banner-status");
      bannerFileInp.value = "";
      if (!file) return;
      loadStart();
      try {
        if (stEl) stEl.textContent = "Menyiapkan gambar…";
        const b64 = await compressImage(file);
        if (stEl) stEl.textContent = "Mengupload banner…";
        const fd = new FormData();
        fd.append("image", b64);
        const resp = await fetch("https://api.imgbb.com/1/upload?key=" + IMGBB_KEY, { method: "POST", body: fd });
        const dj = await resp.json().catch(() => null);
        if (!resp.ok || !dj || !dj.data || !dj.data.url) {
          throw new Error((dj && dj.error && dj.error.message) || "Upload banner gagal");
        }
        const urlInp = document.getElementById("ep-banner-url");
        if (urlInp) urlInp.value = dj.data.url;
        if (stEl) stEl.textContent = "Banner siap diterapkan.";
        updatePreview();
      } catch (err) {
        if (stEl) stEl.textContent = "";
        flash(err.message || "Upload banner gagal", true);
      } finally {
        loadEnd();
      }
    });
  }

  updatePreview();
  const form = document.getElementById("pf-edit-form");
  form.addEventListener("input", updatePreview);
  form.addEventListener("change", updatePreview);
  form.onsubmit = async e => {
    e.preventDefault();
    const snap = snapshot();
    try {
      await runTask(() =>
        window.PoskoAPI.updateProfile({
          displayName: snap.displayName,
          headline: snap.headline,
          location: snap.location,
          bio: snap.bio,
          bannerPreset: snap.bannerPreset,
          bannerUrl: snap.bannerUrl,
          pinnedTopicId: snap.pinnedTopicId,
          skills: parseDraftSkills(snap.skillsRaw),
          links: snap.linksRaw,
        })
      );
      renderNav();
      window.__flash = "Profil berhasil diperbarui!";
      location.hash = "#/member/" + encodeURIComponent(p.username);
    } catch (err) {
      flash(err.message, true);
    }
  };
}

async function pageKoin() {
  const me = store.me;
  if (!me) {
    location.hash = "#/login";
    flash("Masuk dulu ya buat lihat POSKOIN.");
    return;
  }
  document.title = "POSKOIN Saya — POSKO";
  const r = await runTask(() => window.PoskoAPI.getCoins());
  renderNav();

  const label = {
    welcome: "Bonus warga baru",
    checkin: "Absen harian POSKOIN",
    solution: "Jawaban Terbaik (Q&A)",
    reward: "Reward aktivitas",
    tip: "Tip warga",
    grant: "Grant admin",
    shop: "Belanja avatar",
    node: "Buka Pos Jaga",
    unlock: "Buka konten berbayar",
    fee: "Biaya pos",
  };
  const rows = r.history
    .map(x => {
      const incoming = x.to === me.username;
      const other = x.type === "tip" ? (incoming ? "dari " + esc(x.from || "") : "ke " + esc(x.to || "")) : "";
      return `<div class="cell"><div style="min-width:0;flex:1">
        <b>${esc(label[x.type] || x.type)}</b> ${other}
        ${x.note ? `<div class="meta">${esc(x.note)}</div>` : ""}
        <div class="meta">${ago(x.created)}</div></div>
        <div class="${incoming ? "tx-pos" : "tx-neg"}" style="margin-left:auto;align-self:center">${incoming ? "+" : "−"}${x.amount} POSK</div></div>`;
    })
    .join("");

  $view.innerHTML = `
    <div class="box"><div class="head"><b>POSKOIN Saya</b></div><div class="body">
      <div style="display:flex;align-items:center;gap:10px"><span class="coin-badge" style="width:32px;height:32px;font-size:18px">P</span>
      <span class="coin-big">${Number(r.balance)}</span><span class="muted">POSK — koin internal POSKO</span></div>
    </div></div>
    <div class="box"><div class="head"><b>Cara Dapat &amp; Pakai POSK</b></div><div class="body muted" style="font-size:13.5px">
      Dapat: bonus warga baru +20 · absen harian (+2 s/d +10) · bikin topik +5 · balasan +2 · jawaban terbaik +5.<br>
      Pakai: kasih tip ke penulis topik/balasan atau buka blok berbayar <code>[jual]</code>. POSK bersifat internal, tidak bisa dicairkan.
    </div></div>
    <div class="box"><div class="head"><b>Riwayat Transaksi</b></div>
      ${rows || '<div class="cell muted">Belum ada transaksi.</div>'}</div>`;
}

async function pageSearch(rawArg, page = 1, queryParams = new URLSearchParams()) {
  const qVal = (queryParams.get("q") ?? rawArg ?? "").trim();
  const nodeVal = (queryParams.get("node") ?? "").trim();
  const sortVal = (queryParams.get("sort") ?? "latest").trim();
  document.title = qVal ? `Cari: ${qVal} — POSKO` : "Pencarian Pintar — POSKO";

  const [{ nodes }, r] = await runTask(() =>
    Promise.all([
      window.PoskoAPI.getNodes(),
      window.PoskoAPI.getTopics({ q: qVal, node: nodeVal, sort: sortVal, page, perPage: 20 }),
    ])
  );

  const buildSearchHash = (pg = 1) => {
    const p = new URLSearchParams();
    if (qVal) p.set("q", qVal);
    if (nodeVal) p.set("node", nodeVal);
    if (sortVal && sortVal !== "latest") p.set("sort", sortVal);
    if (pg > 1) p.set("page", String(pg));
    return "#/search?" + p.toString();
  };

  $view.innerHTML = `<div class="box">
    <div class="head"><b>Pencarian Topik</b><div class="muted">Cari berdasarkan kata kunci (judul, isi, penulis, tag), Pos Jaga, dan urutan.</div></div>
    <div class="body" style="padding-bottom:6px">
      <form id="adv-search-form" class="search-filters">
        <div><label>Kata Kunci</label><input type="text" id="as-q" value="${esc(qVal)}" placeholder="Judul, isi, penulis, atau tag…"></div>
        <div><label>Pos Jaga</label><select id="as-node"><option value="">Semua Pos</option>${nodes.map(n => `<option value="${esc(n.id)}" ${n.id === nodeVal ? "selected" : ""}>${esc(n.name)}</option>`).join("")}</select></div>
        <div><label>Urutkan</label><select id="as-sort">
          <option value="latest" ${sortVal === "latest" ? "selected" : ""}>Terbaru</option>
          <option value="trending" ${sortVal === "trending" ? "selected" : ""}>Trending</option>
          <option value="popular" ${sortVal === "popular" ? "selected" : ""}>Populer</option>
          <option value="replies" ${sortVal === "replies" ? "selected" : ""}>Banyak Balasan</option>
          <option value="unanswered" ${sortVal === "unanswered" ? "selected" : ""}>Belum Terjawab</option>
        </select></div>
        <div><button class="btn primary" type="submit">Terapkan</button></div>
      </form>
    </div>
    ${r.topics.map(topicRow).join("") || '<div class="cell muted">Tidak ada topik yang cocok dengan filter ini.</div>'}
    ${pagerHTML(r, buildSearchHash(1).replace(/&?page=\d+/, ""))}</div>`;

  document.getElementById("adv-search-form").onsubmit = e => {
    e.preventDefault();
    const p = new URLSearchParams();
    const qn = document.getElementById("as-q").value.trim();
    const nn = document.getElementById("as-node").value;
    const sn = document.getElementById("as-sort").value;
    if (qn) p.set("q", qn);
    if (nn) p.set("node", nn);
    if (sn && sn !== "latest") p.set("sort", sn);
    location.hash = "#/search?" + p.toString();
  };
}

async function pageKoleksi() {
  const me = store.me;
  if (!me) {
    location.hash = "#/login";
    flash("Masuk dulu ya buat lihat Koleksi Tema.");
    return;
  }
  document.title = "Koleksi Tema — POSKO";
  const r = await runTask(() => window.PoskoAPI.getFavs());
  $view.innerHTML = `<div class="box"><div class="head"><b>Koleksi Tema</b><div class="muted">Topik yang kamu simpan.</div></div>
    ${(r.topics || []).map(topicRow).join("") || '<div class="cell muted">Belum ada topik di koleksimu.</div>'}</div>`;
}

async function pageTimeline() {
  const me = store.me;
  if (!me) {
    location.hash = "#/login";
    flash("Masuk dulu ya buat lihat Garis Waktu.");
    return;
  }
  document.title = "Garis Waktu — POSKO";
  const r = await runTask(() => window.PoskoAPI.getTimeline());
  const labels = {
    welcome: "Bonus warga baru",
    checkin: "Absen harian POSKOIN",
    solution: "Jawaban Terbaik (Q&A)",
    reward: "Reward aktivitas",
    tip: "Tip warga",
    grant: "Grant admin",
    shop: "Belanja avatar",
    node: "Buka Pos Jaga",
    unlock: "Buka konten berbayar",
    fee: "Biaya pos",
  };
  const row = e => {
    let html = "";
    if (e.kind === "topic") html = `kamu membuat topik <a href="#/topic/${esc(e.topic)}"><b>${esc(e.title)}</b></a>`;
    else if (e.kind === "reply") html = `kamu membalas di <a href="#/topic/${esc(e.topic)}"><b>${esc(e.title)}</b></a>${e.snippet ? `<div class="muted">&ldquo;${esc(e.snippet)}&rdquo;</div>` : ""}`;
    else if (e.kind === "coin") {
      const masuk = e.to === me.username;
      let s = labels[e.type] || e.type;
      if (e.type === "tip") s += masuk ? " dari " + (e.from || "") : " ke " + (e.to || "");
      if (e.note) s += " — " + e.note;
      html = `POSKOIN ${masuk ? "masuk" : "keluar"} <b class="num">${masuk ? "+" : "−"}${e.amount} POSK</b> · ${esc(s)}`;
    }
    return `<div class="cell"><div style="min-width:0">${html}<div class="meta">${ago(e.ts)}</div></div></div>`;
  };
  $view.innerHTML = `<div class="box"><div class="head"><b>Garis Waktu</b><div class="muted">Aktivitasmu di POSKO.</div></div>
    ${(r.events || []).map(row).join("") || '<div class="cell muted">Belum ada aktivitas.</div>'}</div>`;
}

/* ---------- Editor Avatar Aset ---------- */
let avState = null;
let _avaManifest = null;
async function loadAvaManifest() {
  if (_avaManifest) return _avaManifest;
  const r = await fetch(AVA_CDN + "manifest.json?v=4");
  if (!r.ok) throw new Error("Gagal memuat katalog avatar (HTTP " + r.status + ")");
  const man = await r.json();
  try {
    const rt = await fetch("https://api.github.com/repos/xhamzar/posko-stickers/git/trees/main?recursive=1");
    if (rt.ok) {
      const j = await rt.json();
      const have = new Set();
      Object.entries(man.items || {}).forEach(([c, arr]) => arr.forEach(it => have.add(c + "/" + it.id)));
      for (const x of j.tree || []) {
        if (x.type !== "blob") continue;
        const m = x.path.match(/^avatar\/([a-z]+)\/([a-z0-9_]+)\.png$/);
        if (m && man.items[m[1]] && !have.has(m[1] + "/" + m[2])) {
          man.items[m[1]].push({ id: m[2], file: m[1] + "/" + m[2] + ".png", price: 0 });
          have.add(m[1] + "/" + m[2]);
        }
      }
    }
  } catch (e) {}
  _avaManifest = man;
  return man;
}

function avaEnsureCore(cfg) {
  for (const c of AVA_CORE) {
    if (!cfg[c]) cfg[c] = AVA_DEFAULT[c];
  }
  for (const dc of AVA_DISABLED) delete cfg[dc];
  return cfg;
}

function avaDraftString(st) {
  if (st.mode === "classic") return st.classicId;
  const clean = { ...st.cfg };
  for (const dc of AVA_DISABLED) delete clean[dc];
  const sorted = {};
  Object.keys(clean)
    .sort()
    .forEach(k => {
      if (clean[k]) sorted[k] = clean[k];
    });
  return "a:" + JSON.stringify(sorted);
}

function avaStageHtml(st) {
  if (st.mode === "classic") {
    return `<span class="av-classic-stage"><img src="${avaImg("klasik", st.classicId)}" alt="${esc(AVA_CLASSIC_NAMES[st.classicId] || st.classicId)}" draggable="false"></span>`;
  }
  const cfg = st.cfg;
  if (!cfg.model && (cfg.border || cfg.pet || cfg.status)) {
    return `<span class="avt-cardbox">${avaCard(cfg)}</span>`;
  }
  return `<span class="avt-stagebox">${avaChar(cfg)}</span>`;
}

function avaStudioCats(st) {
  const base =
    st.man.categories && st.man.categories.length
      ? st.man.categories
      : AVA_CATS.map(([key, label]) => ({ key, label }));
  const filtered = base.filter(c => !AVA_DISABLED.includes(c.key) && c.key !== "klasik");
  const classicItems = (window.PoskoAPI?.AVATAR_IDS?.length ? window.PoskoAPI.AVATAR_IDS : AVA_CLASSIC_IDS).map(id => ({
    id,
    price: 0,
  }));
  return { cats: [...filtered, { key: "klasik", label: "Klasik" }], classicItems };
}

async function pageAvatar() {
  const me = store.me;
  if (!me) {
    location.hash = "#/login";
    flash("Masuk dulu ya buat ganti avatar.");
    return;
  }
  document.title = "Rakit Avatar — POSKO";
  $view.innerHTML = `<div class="box"><div class="body muted">Memuat katalog avatar…</div></div>`;
  let man;
  try {
    man = await runTask(() => loadAvaManifest());
  } catch (e) {
    $view.innerHTML = `<div class="flash error">${esc(e.message)}</div>`;
    return;
  }
  const classicList = window.PoskoAPI?.AVATAR_IDS?.length ? window.PoskoAPI.AVATAR_IDS : AVA_CLASSIC_IDS;
  const isClassic = Boolean(me.avatar && !String(me.avatar).startsWith("a:") && classicList.includes(me.avatar));
  const cfg = isClassic ? { ...AVA_DEFAULT } : avaParse(me.avatar);
  const mode = isClassic ? "classic" : "asset";
  const classicId = isClassic ? me.avatar : classicList[0];
  const tab = isClassic ? "klasik" : cfg.model ? "model" : "hair";
  avState = { mode, classicId, cfg, man, tab, savedSig: "" };
  avState.savedSig = avaDraftString(avState);
  mountAvatarEditor();
}

function updateAvatarPreviewUI() {
  const st = avState;
  const me = store.me;
  if (!st || !me) return;
  const draftStr = avaDraftString(st);
  const dirty = draftStr !== st.savedSig;

  const badge = document.getElementById("av-dirty-badge");
  if (badge) {
    badge.className = "av-status-tag" + (dirty ? " dirty" : "");
    badge.textContent = dirty ? "Belum disimpan" : "Tersimpan";
  }

  const stageLabel =
    st.mode === "classic"
      ? `Avatar Klasik · ${AVA_CLASSIC_NAMES[st.classicId] || st.classicId}`
      : st.cfg.model
      ? `Model Jadi · ${avaLabel("model", st.cfg.model)}`
      : "Rakitan Kustom";

  const stageBox = document.getElementById("av-stage-box");
  if (stageBox) {
    stageBox.innerHTML = `
      <div class="av-stage-top">
        <span class="av-stage-label">${esc(stageLabel)}</span>
      </div>
      ${avaStageHtml(st)}
      <div class="av-sizes">
        <div class="av-sizes-title"><span>Pratinjau di Forum</span><span class="muted">26 · 44 · 118px</span></div>
        <div class="av-sizes-row">
          <div class="av-size-item">${avatarHtml(me.username, draftStr, "small")}<span>Komentar</span></div>
          <div class="av-size-item">${avatarHtml(me.username, draftStr, "")}<span>Topik</span></div>
          <div class="av-size-item">${avatarHtml(me.username, draftStr, "big")}<span>Profil</span></div>
        </div>
      </div>`;
  }

  const eqBox = document.getElementById("av-equipped-box");
  if (eqBox) {
    let rowsHtml = "";
    let countText = "";
    if (st.mode === "classic") {
      countText = "1 aktif";
      rowsHtml = `<div class="av-eq-row">
        <button type="button" class="av-eq-go" data-avjump="klasik"><span class="av-eq-cat">Klasik</span><b class="av-eq-val">${esc(avaLabel("klasik", st.classicId))}</b></button>
        <button type="button" class="av-eq-rm" id="av-eq-to-custom" title="Ganti ke rakitan">×</button>
      </div>`;
    } else if (st.cfg.model) {
      countText = "1 aktif";
      rowsHtml = `<div class="av-eq-row">
        <button type="button" class="av-eq-go" data-avjump="model"><span class="av-eq-cat">Model</span><b class="av-eq-val">${esc(avaLabel("model", st.cfg.model))}</b></button>
        <button type="button" class="av-eq-rm" data-avrm="model" title="Lepas model">×</button>
      </div>`;
    } else {
      const slotOrder = ["body", "face", "hair", "outfit", "celana", "spatu", "acc", "hand", "pet", "border", "status"];
      const activeSlots = slotOrder.filter(k => st.cfg[k] && !AVA_DISABLED.includes(k));
      countText = `${activeSlots.length} bagian`;
      rowsHtml = activeSlots
        .map(k => {
          const removable = !AVA_CORE.includes(k);
          return `<div class="av-eq-row">
            <button type="button" class="av-eq-go" data-avjump="${esc(k)}"><span class="av-eq-cat">${esc(AVA_CAT_LABELS[k] || k)}</span><b class="av-eq-val">${esc(avaLabel(k, st.cfg[k]))}</b></button>
            ${removable ? `<button type="button" class="av-eq-rm" data-avrm="${esc(k)}" title="Lepas ${esc(AVA_CAT_LABELS[k] || k)}">×</button>` : ""}
          </div>`;
        })
        .join("");
    }
    eqBox.innerHTML = `<div class="av-equipped-head"><span>Sedang Dipakai</span><span class="num muted">${esc(countText)}</span></div><div class="av-eq-list">${rowsHtml}</div>`;
    eqBox.querySelectorAll("[data-avjump]").forEach(btn => {
      btn.onclick = () => {
        st.tab = btn.dataset.avjump;
        renderAvatarCatalog();
      };
    });
    eqBox.querySelectorAll("[data-avrm]").forEach(btn => {
      btn.onclick = () => {
        const key = btn.dataset.avrm;
        if (key === "model") {
          st.cfg = { ...AVA_DEFAULT };
          st.tab = "hair";
        } else {
          delete st.cfg[key];
        }
        updateAvatarPreviewUI();
        syncAvatarGridSelection();
      };
    });
    const toCustom = eqBox.querySelector("#av-eq-to-custom");
    if (toCustom) {
      toCustom.onclick = () => {
        st.mode = "asset";
        st.cfg = { ...AVA_DEFAULT };
        st.tab = "hair";
        updateAvatarPreviewUI();
        renderAvatarCatalog();
      };
    }
  }
}

function syncAvatarGridSelection() {
  const st = avState;
  const grid = document.getElementById("av-grid-wrap");
  if (!st || !grid) return;
  const cur =
    st.tab === "klasik"
      ? st.mode === "classic"
        ? st.classicId
        : ""
      : st.mode === "asset"
      ? st.cfg[st.tab] || ""
      : "";
  grid.querySelectorAll("[data-avid]").forEach(btn => {
    btn.classList.toggle("sel", btn.dataset.avid === cur);
  });
}

function renderAvatarCatalog() {
  const st = avState;
  const tabsWrap = document.getElementById("av-tabs-wrap");
  const gridWrap = document.getElementById("av-grid-wrap");
  const countNote = document.getElementById("av-grid-note");
  if (!st || !tabsWrap || !gridWrap) return;

  const { cats, classicItems } = avaStudioCats(st);
  if (!cats.some(c => c.key === st.tab)) st.tab = cats.length ? cats[0].key : "body";

  const countFor = key => (key === "klasik" ? classicItems.length : (st.man.items[key] || []).length);
  tabsWrap.innerHTML = cats
    .map(
      c =>
        `<button type="button" class="av-tab${st.tab === c.key ? " cur" : ""}" data-avtab="${esc(c.key)}"><span>${esc(c.label)}</span><span class="av-tab-cnt">${countFor(c.key)}</span></button>`
    )
    .join("");

  const rawItems =
    st.tab === "klasik"
      ? classicItems
      : (st.man.items[st.tab] || []).slice().sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true }));
  const cur =
    st.tab === "klasik"
      ? st.mode === "classic"
        ? st.classicId
        : ""
      : st.mode === "asset"
      ? st.cfg[st.tab] || ""
      : "";
  const optional = st.tab !== "klasik" && !AVA_CORE.includes(st.tab);

  gridWrap.innerHTML =
    (optional
      ? `<button type="button" class="av-opt${!cur ? " sel" : ""}" data-avid=""><span class="av-thumbwrap"><span class="av-none">Tidak<br>pakai</span></span><span class="av-opt-name">Kosong</span></button>`
      : "") +
    rawItems
      .map(
        it => `<button type="button" class="av-opt${cur === it.id ? " sel" : ""}" data-avid="${esc(it.id)}" title="${esc(it.id)}">
          <span class="av-thumbwrap${st.tab === "klasik" ? " classic" : ""}"><img src="${avaImg(st.tab, it.id)}" alt="${esc(avaLabel(st.tab, it.id))}" loading="lazy"></span>
          <span class="av-opt-name">${esc(avaLabel(st.tab, it.id))}</span>
          ${it.price > 0 ? `<span class="av-price">${it.price} POSK</span>` : ""}
        </button>`
      )
      .join("");

  if (countNote) {
    const catObj = cats.find(c => c.key === st.tab);
    countNote.textContent = `${rawItems.length} pilihan di kategori ${catObj ? catObj.label : st.tab}.`;
  }

  tabsWrap.querySelectorAll("[data-avtab]").forEach(b => {
    b.onclick = () => {
      st.tab = b.dataset.avtab;
      renderAvatarCatalog();
    };
  });
  gridWrap.querySelectorAll("[data-avid]").forEach(b => {
    b.onclick = () => {
      const id = b.dataset.avid;
      if (st.tab === "klasik") {
        st.mode = "classic";
        st.classicId = id;
      } else if (st.tab === "model") {
        st.mode = "asset";
        st.cfg = id ? { model: id } : { ...AVA_DEFAULT };
      } else {
        st.mode = "asset";
        delete st.cfg.model;
        avaEnsureCore(st.cfg);
        if (id) st.cfg[st.tab] = id;
        else if (!AVA_CORE.includes(st.tab)) delete st.cfg[st.tab];
      }
      updateAvatarPreviewUI();
      syncAvatarGridSelection();
    };
  });
}

function mountAvatarEditor() {
  const st = avState;
  const me = store.me;
  if (!st || !me) return;

  $view.innerHTML = `<div class="box">
    <div class="head">
      <div class="av-head-bar">
        <div>
          <b>Studio Rakit Avatar</b>
          <div class="muted">Susun karaktermu dengan pratinjau presisi di semua ukuran · Saldo: <b class="num">${me.coins ?? 0} POSK</b></div>
        </div>
        <span id="av-dirty-badge" class="av-status-tag">Tersimpan</span>
      </div>
    </div>
    <div class="body">
      <div class="av-studio">
        <aside class="av-studio-side">
          <div class="av-stage" id="av-stage-box"></div>
          <div class="av-actions">
            <button class="btn primary av-save-btn" id="av-save" type="button">Simpan Avatar</button>
            <button class="btn small" id="av-random" type="button">Acak Gaya</button>
            <button class="btn small" id="av-reset" type="button">Reset Bawaan</button>
            <a class="btn small" style="grid-column:1/-1" href="#/member/${esc(me.username)}">Kembali ke Profil Saya</a>
          </div>
          <div class="av-equipped" id="av-equipped-box"></div>
        </aside>
        <section class="av-studio-main">
          <div class="av-tabs" id="av-tabs-wrap"></div>
          <div class="av-grid" id="av-grid-wrap"></div>
          <div class="muted" id="av-grid-note"></div>
        </section>
      </div>
    </div>
  </div>`;

  updateAvatarPreviewUI();
  renderAvatarCatalog();

  document.getElementById("av-random").onclick = () => {
    const pick = arr => arr[Math.floor(Math.random() * arr.length)];
    const { cats } = avaStudioCats(st);
    st.mode = "asset";
    const next = {};
    for (const c of cats) {
      if (c.key === "model" || c.key === "klasik") continue;
      const arr = st.man.items[c.key] || [];
      if (!arr.length) continue;
      if (AVA_CORE.includes(c.key)) next[c.key] = pick(arr).id;
      else if (Math.random() < 0.45) next[c.key] = pick(arr).id;
    }
    st.cfg = avaEnsureCore(next);
    if (st.tab === "klasik" || st.tab === "model") st.tab = "hair";
    updateAvatarPreviewUI();
    renderAvatarCatalog();
  };

  document.getElementById("av-reset").onclick = () => {
    st.mode = "asset";
    st.cfg = { ...AVA_DEFAULT };
    if (st.tab === "klasik" || st.tab === "model") st.tab = "hair";
    updateAvatarPreviewUI();
    renderAvatarCatalog();
    flash("Setelan dikembalikan ke avatar bawaan (belum disimpan).");
  };

  document.getElementById("av-save").onclick = async () => {
    try {
      if (st.mode === "classic") {
        await runTask(() => window.PoskoAPI.updateProfile({ avatarPreset: st.classicId }));
      } else {
        const payload = { ...st.cfg };
        for (const dc of AVA_DISABLED) delete payload[dc];
        await runTask(() => window.PoskoAPI.updateProfile({ avatarConfig: payload }));
      }
      st.savedSig = avaDraftString(st);
      updateAvatarPreviewUI();
      renderNav();
      renderSide();
      flash("Avatar tersimpan permanen.");
    } catch (err) {
      flash(err.message, true);
    }
  };
}

async function pageSettings(qp = new URLSearchParams()) {
  document.title = "Pengaturan — POSKO";
  const me = store.me;
  const validSecs = ["account", "display", "privacy", "notifications", "about"];
  const rawSec = (qp.get("sec") || "").trim().toLowerCase();
  const sec = validSecs.includes(rawSec) ? rawSec : me ? "account" : "display";
  let cur = applyViewerSettings(getEffectiveSettings(), false);

  const navItems = [
    ["account", "Akun", '<circle cx="12" cy="8" r="4"/><path d="M4 20a8 8 0 0 1 16 0"/>'],
    ["display", "Tampilan", '<circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M4.93 4.93l1.41 1.41m11.32 11.32 1.41 1.41M2 12h2m16 0h2M4.93 19.07l1.41-1.41m11.32-11.32 1.41-1.41"/>'],
    ["privacy", "Privasi & Keamanan", '<path d="M12 3l7 3v5c0 4.5-3 8.5-7 10-4-1.5-7-5.5-7-10V6z"/>'],
    ["notifications", "Notifikasi & Feed", '<path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/>'],
    ["about", "Info & Bantuan", '<circle cx="12" cy="12" r="9"/><path d="M12 16v-4M12 8h.01"/>'],
  ];

  const chev = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 18l6-6-6-6"/></svg>';
  const segHtml = (key, curVal, opts) =>
    `<div class="set-seg" data-set-seg="${esc(key)}">${opts
      .map(
        ([v, label]) =>
          `<button type="button" class="set-seg-btn${curVal === v ? " cur" : ""}" data-set-key="${esc(key)}" data-set-val="${esc(v)}">${esc(label)}</button>`
      )
      .join("")}</div>`;

  const switchHtml = (key, checked, disabled = false) =>
    `<label class="set-switch">
      <input type="checkbox" data-set-toggle="${esc(key)}" ${checked ? "checked" : ""} ${disabled ? "disabled" : ""}>
      <span class="set-switch-track"></span>
    </label>`;

  const guestNotice = title =>
    `<div class="set-group">
       <div class="set-row">
         <div class="set-row-info">
           <div class="set-row-title">${esc(title)}</div>
           <div class="set-row-desc">Masuk dengan akun Google untuk mengelola pengaturan ini dan menyinkronkannya di semua perangkat.</div>
         </div>
         <div class="set-row-actions"><a class="btn primary small" href="#/login">Masuk</a></div>
       </div>
     </div>`;

  let panelHtml = "";
  if (sec === "account") {
    if (!me) {
      panelHtml = `<h2 class="set-sec-title">Akun</h2>
        <p class="set-sec-sub">Informasi akun warga POSKO dan akses cepat ke profil.</p>
        ${guestNotice("Kamu belum masuk ke POSKO")}`;
    } else {
      const roleTxt = me.role === "admin" ? "Admin · Penjaga Utama" : "Warga POSKO";
      panelHtml = `<h2 class="set-sec-title">Akun</h2>
        <p class="set-sec-sub">Identitas akun, email terhubung, dan akses cepat ke pengaturan profil.</p>
        <div class="set-group">
          <div class="set-group-title">Informasi Login</div>
          <div class="set-row">
            <div class="set-row-info">
              <div class="set-row-title">Username</div>
              <div class="set-row-desc">Identitas permanen untuk alamat profil dan sapaan @mention.</div>
            </div>
            <div class="set-row-val">@${esc(me.username)}</div>
          </div>
          <div class="set-row">
            <div class="set-row-info">
              <div class="set-row-title">Email Google</div>
              <div class="set-row-desc">Digunakan untuk masuk dan sinkronisasi lintas perangkat.</div>
            </div>
            <div class="set-row-val">${esc(me.email || "-")}</div>
          </div>
          <div class="set-row">
            <div class="set-row-info">
              <div class="set-row-title">Status &amp; Bergabung</div>
              <div class="set-row-desc">${esc(roleTxt)} · Bergabung ${esc(me.joined || "-")}</div>
            </div>
            <div class="set-row-actions"><a class="btn small" href="#/koin">${coinChip(me.coins ?? 0)}</a></div>
          </div>
        </div>

        <div class="set-group">
          <div class="set-group-title">Profil &amp; Identitas Publik</div>
          <a class="set-link-row" href="#/edit-profile">
            <div class="set-row-info">
              <div class="set-row-title">Edit Profil</div>
              <div class="set-row-desc">Atur banner sampul, topik sematan, bio, domisili, keahlian, dan tautan.</div>
            </div>
            ${chev}
          </a>
          <a class="set-link-row" href="#/avatar">
            <div class="set-row-info">
              <div class="set-row-title">Rakit Avatar</div>
              <div class="set-row-desc">Sesuaikan karakter avatar pixel atau klasik milikmu.</div>
            </div>
            ${chev}
          </a>
          <a class="set-link-row" href="#/member/${esc(me.username)}">
            <div class="set-row-info">
              <div class="set-row-title">Lihat Profil Publik</div>
              <div class="set-row-desc">Buka kartu profil gaya Twitter/X seperti yang dilihat warga lain.</div>
            </div>
            ${chev}
          </a>
        </div>

        <div class="set-group">
          <div class="set-group-title">Sesi</div>
          <div class="set-row">
            <div class="set-row-info">
              <div class="set-row-title">Keluar dari Akun</div>
              <div class="set-row-desc">Akhiri sesi di peramban ini. Preferensi tetap tersimpan di akunmu.</div>
            </div>
            <div class="set-row-actions">
              <button type="button" class="btn danger small" id="set-logout-btn">Keluar</button>
            </div>
          </div>
        </div>`;
    }
  } else if (sec === "display") {
    panelHtml = `<h2 class="set-sec-title">Tampilan</h2>
      <p class="set-sec-sub">Atur mode tema, kepadatan daftar topik, dan ukuran teks sesuai kenyamananmu.</p>
      <div class="set-group">
        <div class="set-group-title">Tema &amp; Kenyamanan Baca</div>
        <div class="set-row">
          <div class="set-row-info">
            <div class="set-row-title">Mode Tema</div>
            <div class="set-row-desc">Pilih tampilan terang, gelap ala X, atau ikuti preferensi sistem perangkat.</div>
          </div>
          ${segHtml("theme", cur.theme, [["system", "Sistem"], ["light", "Terang"], ["dark", "Gelap"]])}
        </div>
        <div class="set-row">
          <div class="set-row-info">
            <div class="set-row-title">Kepadatan Daftar</div>
            <div class="set-row-desc">Mode ringkas menampilkan lebih banyak topik dan balasan dalam satu layar.</div>
          </div>
          ${segHtml("density", cur.density, [["comfortable", "Nyaman"], ["compact", "Ringkas"]])}
        </div>
        <div class="set-row">
          <div class="set-row-info">
            <div class="set-row-title">Ukuran Teks</div>
            <div class="set-row-desc">Perbesar teks isi obrolan agar lebih lega dibaca.</div>
          </div>
          ${segHtml("textSize", cur.textSize, [["normal", "Normal"], ["large", "Besar"]])}
        </div>
      </div>
      ${!me ? `<div class="muted">Preferensi tampilan saat ini disimpan di peramban. <a href="#/login">Masuk</a> untuk menyinkronkannya antar perangkat.</div>` : ""}`;
  } else if (sec === "privacy") {
    panelHtml = `<h2 class="set-sec-title">Privasi &amp; Keamanan</h2>
      <p class="set-sec-sub">Kontrol siapa yang bisa melihat profil, membalas topikmu, dan mengirim tip POSKOIN.</p>
      ${
        !me
          ? guestNotice("Pengaturan privasi memerlukan akun")
          : `<div class="set-group">
              <div class="set-group-title">Kontrol Profil &amp; Interaksi</div>
              <div class="set-row">
                <div class="set-row-info">
                  <div class="set-row-title">Visibilitas Profil</div>
                  <div class="set-row-desc">Batasi halaman profilmu agar hanya bisa dilihat warga yang sudah masuk.</div>
                </div>
                ${segHtml("profileVisibility", cur.profileVisibility, [["public", "Publik"], ["members", "Warga Login"]])}
              </div>
              <div class="set-row">
                <div class="set-row-info">
                  <div class="set-row-title">Siapa Bisa Membalas Topikmu</div>
                  <div class="set-row-desc">Atur apakah semua warga boleh membalas topik barumu atau hanya pengikutmu.</div>
                </div>
                ${segHtml("allowReply", cur.allowReply, [["everyone", "Semua Warga"], ["followers", "Pengikut Saja"]])}
              </div>
              <div class="set-row">
                <div class="set-row-info">
                  <div class="set-row-title">Terima Tip POSKOIN</div>
                  <div class="set-row-desc">Izinkan warga lain mengirim tip POSK dari profil, topik, dan balasanmu.</div>
                </div>
                ${switchHtml("allowTip", cur.allowTip)}
              </div>
              <div class="set-row">
                <div class="set-row-info">
                  <div class="set-row-title">Lipat Pratinjau Konten Berbayar [jual]</div>
                  <div class="set-row-desc">Sembunyikan kartu penawaran blok [jual] hingga kamu klik Tampilkan.</div>
                </div>
                ${switchHtml("hideJualPreview", cur.hideJualPreview)}
              </div>
            </div>
            <div class="set-group">
              <div class="set-group-title">Warga Dibisukan &amp; Diblokir</div>
              <div id="set-blocks-list"><div class="set-row"><div class="muted">Memuat daftar blokir…</div></div></div>
            </div>`
      }`;
  } else if (sec === "notifications") {
    panelHtml = `<h2 class="set-sec-title">Notifikasi &amp; Feed</h2>
      <p class="set-sec-sub">Pilih jenis interaksi yang ingin muncul di daftar notifikasimu.</p>
      ${
        !me
          ? guestNotice("Filter notifikasi memerlukan akun")
          : `<div class="set-group">
              <div class="set-group-title">Filter Notifikasi</div>
              <div class="set-row">
                <div class="set-row-info">
                  <div class="set-row-title">Balasan di Topikmu</div>
                  <div class="set-row-desc">Tampilkan notifikasi saat ada warga membalas topik yang kamu buat.</div>
                </div>
                ${switchHtml("notifReply", cur.notifReply)}
              </div>
              <div class="set-row">
                <div class="set-row-info">
                  <div class="set-row-title">Sebutan @${esc(me.username)}</div>
                  <div class="set-row-desc">Tampilkan notifikasi saat username kamu disebut dalam topik atau balasan.</div>
                </div>
                ${switchHtml("notifMention", cur.notifMention)}
              </div>
              <div class="set-row">
                <div class="set-row-info">
                  <div class="set-row-title">Pengikut Baru</div>
                  <div class="set-row-desc">Simpan preferensi pemberitahuan saat ada warga mulai mengikutimu.</div>
                </div>
                ${switchHtml("notifFollow", cur.notifFollow)}
              </div>
            </div>
            <div class="set-group">
              <a class="set-link-row" href="#/notif">
                <div class="set-row-info">
                  <div class="set-row-title">Buka Kotak Notifikasi</div>
                  <div class="set-row-desc">Lihat semua sapaan dan balasan terbaru yang aktif.</div>
                </div>
                ${chev}
              </a>
            </div>`
      }`;
  } else {
    const canMod = Boolean(me && (me.role === "admin" || store.ownsNode));
    panelHtml = `<h2 class="set-sec-title">Info, Fitur Sekunder &amp; Bantuan</h2>
      <p class="set-sec-sub">Akses fitur komunitas lainnya, pesan langsung, peringkat warga, dokumentasi, dan reset setelan.</p>
      <div class="set-group">
        <div class="set-group-title">Fitur &amp; Aktivitas</div>
        <a class="set-link-row" href="#/messages">
          <div class="set-row-info">
            <div class="set-row-title">Pesan Langsung (DM)</div>
            <div class="set-row-desc">Obrolan pribadi real-time 1-on-1 antar warga POSKO.</div>
          </div>
          ${chev}
        </a>
        <a class="set-link-row" href="#/leaderboard">
          <div class="set-row-info">
            <div class="set-row-title">Papan Peringkat &amp; Statistik Forum</div>
            <div class="set-row-desc">Lihat Top POSKOIN, kontributor aktif, dan rekor streak absen harian.</div>
          </div>
          ${chev}
        </a>
        ${
          canMod
            ? `<a class="set-link-row" href="#/mod">
                <div class="set-row-info">
                  <div class="set-row-title">Panel Moderasi</div>
                  <div class="set-row-desc">Tinjau laporan konten dari warga untuk Pos Jaga atau seluruh forum.</div>
                </div>
                ${chev}
              </a>`
            : ""
        }
        <a class="set-link-row" href="#/koleksi">
          <div class="set-row-info">
            <div class="set-row-title">Koleksi Tema</div>
            <div class="set-row-desc">Daftar topik pilihan yang sudah kamu tandai dengan bookmark.</div>
          </div>
          ${chev}
        </a>
        <a class="set-link-row" href="#/timeline">
          <div class="set-row-info">
            <div class="set-row-title">Garis Waktu</div>
            <div class="set-row-desc">Catatan kronologis topik, balasan, dan transaksi POSKOIN milikmu.</div>
          </div>
          ${chev}
        </a>
        <a class="set-link-row" href="#/dokumen">
          <div class="set-row-info">
            <div class="set-row-title">Panduan &amp; Dokumen POSKO</div>
            <div class="set-row-desc">Cara memakai Markdown, POSKOIN, blok [jual], poling, Q&amp;A, dan mengelola Pos Jaga.</div>
          </div>
          ${chev}
        </a>
        <a class="set-link-row" href="#/about">
          <div class="set-row-info">
            <div class="set-row-title">Tentang POSKO</div>
            <div class="set-row-desc">Tata tertib komunitas dan ringkasan fitur forum warga POSKO.</div>
          </div>
          ${chev}
        </a>
      </div>
      <div class="set-group">
        <div class="set-group-title">Pemulihan</div>
        <div class="set-row">
          <div class="set-row-info">
            <div class="set-row-title">Reset Pengaturan ke Bawaan</div>
            <div class="set-row-desc">Kembalikan tema terang, kepadatan nyaman, privasi publik, dan semua notifikasi aktif.</div>
          </div>
          <div class="set-row-actions">
            <button type="button" class="btn danger small" id="set-reset-btn">Reset Bawaan</button>
          </div>
        </div>
      </div>`;
  }

  $view.innerHTML = `<div class="box" style="overflow:hidden">
    <div class="head">
      <div class="av-head-bar">
        <div>
          <b>Pengaturan</b>
          <div class="muted">${me ? `Preferensi disinkronkan ke akun @${esc(me.username)}` : "Preferensi tampilan lokal peramban"}</div>
        </div>
        <span id="set-save-tag" class="av-status-tag">${me ? "Tersimpan" : "Mode Tamu"}</span>
      </div>
    </div>
    <div class="set-shell">
      <nav class="set-nav" aria-label="Kategori pengaturan">
        ${navItems
          .map(
            ([k, lbl, svgPath]) =>
              `<a class="set-nav-item${sec === k ? " cur" : ""}" href="#/settings?sec=${esc(k)}"><svg viewBox="0 0 24 24" aria-hidden="true">${svgPath}</svg><span>${esc(lbl)}</span></a>`
          )
          .join("")}
      </nav>
      <div class="set-panel">${panelHtml}</div>
    </div>
  </div>`;

  const setStatusBadge = (text, dirty = false) => {
    const el = document.getElementById("set-save-tag");
    if (!el) return;
    el.className = "av-status-tag" + (dirty ? " dirty" : "");
    el.textContent = text;
  };

  const commitPatch = async patch => {
    const prev = { ...cur };
    cur = applyViewerSettings({ ...cur, ...patch }, true);
    if (!me) {
      setStatusBadge("Tersimpan Lokal", false);
      return true;
    }
    setStatusBadge("Menyimpan…", true);
    try {
      const saved = await window.PoskoAPI.updateSettings(patch);
      cur = applyViewerSettings(saved, true);
      setStatusBadge("Tersimpan", false);
      return true;
    } catch (err) {
      cur = applyViewerSettings(prev, true);
      setStatusBadge("Gagal menyimpan", true);
      flash(err.message || "Gagal menyimpan pengaturan.", true);
      return false;
    }
  };

  $view.querySelectorAll("[data-set-key]").forEach(btn => {
    btn.onclick = async () => {
      const key = btn.getAttribute("data-set-key");
      const val = btn.getAttribute("data-set-val");
      if (!key || !val || cur[key] === val) return;
      const wrap = btn.closest(".set-seg");
      const btns = wrap ? [...wrap.querySelectorAll(".set-seg-btn")] : [];
      btns.forEach(b => {
        b.classList.toggle("cur", b === btn);
        b.disabled = true;
      });
      const ok = await commitPatch({ [key]: val });
      btns.forEach(b => {
        b.disabled = false;
        if (!ok) b.classList.toggle("cur", b.getAttribute("data-set-val") === cur[key]);
      });
    };
  });

  $view.querySelectorAll("[data-set-toggle]").forEach(inp => {
    inp.onchange = async () => {
      const key = inp.getAttribute("data-set-toggle");
      if (!key) return;
      const nextVal = Boolean(inp.checked);
      inp.disabled = true;
      const ok = await commitPatch({ [key]: nextVal });
      inp.disabled = false;
      if (!ok) inp.checked = Boolean(cur[key]);
    };
  });

  const blocksListEl = document.getElementById("set-blocks-list");
  if (blocksListEl && me && window.PoskoAPI.getMyBlocks) {
    const loadBlocks = async () => {
      try {
        const list = await window.PoskoAPI.getMyBlocks();
        if (!list.length) {
          blocksListEl.innerHTML = `<div class="set-row"><div class="muted">Kamu belum membisukan atau memblokir warga mana pun.</div></div>`;
          return;
        }
        blocksListEl.innerHTML = list
          .map(
            b => `<div class="blk-row">
              <div><a href="#/member/${esc(b.targetUsername)}"><b>@${esc(b.targetUsername)}</b></a> · <span class="muted">${b.mode === "block" ? "Diblokir" : "Dibisukan"}</span></div>
              <button type="button" class="btn small" data-unblock-user="${esc(b.targetUsername)}">Cabut</button>
            </div>`
          )
          .join("");
        blocksListEl.querySelectorAll("[data-unblock-user]").forEach(btn => {
          btn.onclick = async () => {
            const uname = btn.getAttribute("data-unblock-user");
            try {
              await runTask(() => window.PoskoAPI.setUserBlock(uname, "none"));
              flash(`Status interaksi @${uname} kembali normal.`);
              await loadBlocks();
            } catch (err) {
              flash(err.message, true);
            }
          };
        });
      } catch (err) {
        blocksListEl.innerHTML = `<div class="set-row"><div class="muted">Gagal memuat daftar blokir.</div></div>`;
      }
    };
    void loadBlocks();
  }

  const logoutBtn = document.getElementById("set-logout-btn");
  if (logoutBtn) {
    logoutBtn.onclick = () =>
      showConfirmModal("Keluar dari Akun", "Akhiri sesi POSKO di peramban ini?", async () => {
        cleanupRealtimeListeners();
        await window.PoskoAPI.signOut();
        location.hash = "#/";
        renderNav();
        renderSide();
        await route();
      });
  }

  const resetBtn = document.getElementById("set-reset-btn");
  if (resetBtn) {
    resetBtn.onclick = () =>
      showConfirmModal("Reset Pengaturan", "Kembalikan semua pengaturan tampilan, privasi, dan notifikasi ke setelan bawaan?", async () => {
        await commitPatch({ ...DEFAULT_UI_SETTINGS });
        flash("Pengaturan dikembalikan ke bawaan.");
        await pageSettings(qp);
      }, true);
  }
}

async function pageNotif() {
  const me = store.me;
  if (!me) {
    location.hash = "#/login";
    flash("Masuk dulu ya buat lihat Notifikasi.");
    return;
  }
  document.title = "Notifikasi — POSKO";
  const r = await runTask(() => window.PoskoAPI.getNotifs());
  const items = r.items || [];
  $view.innerHTML = `<div class="box"><div class="head"><b>Notifikasi</b><div class="muted">Sapaan @${esc(me.username)} dan balasan baru di topikmu.</div></div>
    ${items
      .map(
        n => `<div class="cell${n.read ? "" : " notif-unread"}"><div style="min-width:0">
      <a href="#/member/${esc(n.from)}"><b>${esc(n.from)}</b></a> ${n.kind === "reply" ? "membalas topikmu" : "menyebutmu"}${n.title ? ` di <a href="#/topic/${esc(n.topic)}"><b>${esc(n.title)}</b></a>` : ""}
      ${n.snippet ? `<div class="muted">&ldquo;${esc(n.snippet)}&rdquo;</div>` : ""}
      <div class="meta">${ago(n.created)}${n.read ? "" : " · baru"}</div></div></div>`
      )
      .join("") || '<div class="cell muted">Belum ada notifikasi. Santai, pos aman.</div>'}</div>`;
  try {
    await window.PoskoAPI.markNotifsRead();
    store.unread = 0;
    renderNav();
  } catch (e) {}
}

/* ---------- Pesan Langsung (#/messages), Peringkat (#/leaderboard), Moderasi (#/mod) ---------- */
let _dmThreadsUnsub = null;
let _dmMsgsUnsub = null;
function cleanupRealtimeListeners() {
  if (_dmThreadsUnsub) {
    try { _dmThreadsUnsub(); } catch (e) {}
    _dmThreadsUnsub = null;
  }
  if (_dmMsgsUnsub) {
    try { _dmMsgsUnsub(); } catch (e) {}
    _dmMsgsUnsub = null;
  }
}

async function pageMessages(qp = new URLSearchParams()) {
  const me = store.me;
  if (!me) {
    location.hash = "#/login";
    flash("Masuk dulu untuk membuka Pesan Langsung.");
    return;
  }
  document.title = "Pesan Langsung — POSKO";
  cleanupRealtimeListeners();

  let activeThreadId = (qp.get("thread") || "").trim();
  const toUser = (qp.get("to") || "").trim();
  if (toUser && toUser.toLowerCase() !== me.username.toLowerCase()) {
    try {
      const opened = await runTask(() => window.PoskoAPI.openOrGetDmThread(toUser));
      activeThreadId = opened.id;
    } catch (err) {
      flash(err.message || "Gagal membuka percakapan.", true);
    }
  }

  $view.innerHTML = `<div class="box" style="overflow:hidden">
    <div class="dm-shell${activeThreadId ? " has-active" : ""}" id="dm-shell">
      <aside class="dm-sidebar">
        <div class="dm-side-head">
          <b>Pesan Langsung</b>
          <button type="button" class="btn primary small" id="dm-new-btn">+ Baru</button>
        </div>
        <div class="dm-thread-list" id="dm-thread-list"><div class="body muted">Memuat percakapan…</div></div>
      </aside>
      <section class="dm-pane" id="dm-pane">
        <div class="dm-empty">
          <b>Pilih percakapan</b>
          <div class="muted">Pilih obrolan di sebelah kiri atau mulai pesan baru ke warga POSKO.</div>
        </div>
      </section>
    </div>
  </div>`;

  let latestThreads = [];
  const shellEl = document.getElementById("dm-shell");
  const listEl = document.getElementById("dm-thread-list");
  const paneEl = document.getElementById("dm-pane");

  const openThreadPane = threadMeta => {
    if (!paneEl) return;
    if (_dmMsgsUnsub) {
      try { _dmMsgsUnsub(); } catch (e) {}
      _dmMsgsUnsub = null;
    }
    if (!threadMeta) {
      if (shellEl) shellEl.classList.remove("has-active");
      paneEl.innerHTML = `<div class="dm-empty"><b>Pilih percakapan</b><div class="muted">Mulai obrolan pribadi secara real-time dengan warga POSKO.</div></div>`;
      return;
    }
    activeThreadId = threadMeta.id;
    if (shellEl) shellEl.classList.add("has-active");
    paneEl.innerHTML = `
      <div class="dm-pane-head">
        <button type="button" class="btn small dm-back-btn" id="dm-mobile-back">‹ Kembali</button>
        ${avatarHtml(threadMeta.otherUsername, threadMeta.otherAvatar, "small")}
        <div style="min-width:0;flex:1">
          <a href="#/member/${encodeURIComponent(threadMeta.otherUsername)}"><b>${esc(threadMeta.otherDisplayName || threadMeta.otherUsername)}</b></a>
          <div class="muted">@${esc(threadMeta.otherUsername)}</div>
        </div>
      </div>
      <div class="dm-messages" id="dm-messages"><div class="muted">Memuat pesan…</div></div>
      <form class="dm-composer" id="dm-send-form">
        <input type="text" id="dm-msg-input" maxlength="2000" placeholder="Tulis pesan untuk @${esc(threadMeta.otherUsername)}…" required autocomplete="off">
        <button type="submit" class="btn primary small">Kirim</button>
      </form>`;

    const backBtn = document.getElementById("dm-mobile-back");
    if (backBtn) {
      backBtn.onclick = () => {
        activeThreadId = "";
        openThreadPane(null);
      };
    }

    const msgBox = document.getElementById("dm-messages");
    _dmMsgsUnsub = window.PoskoAPI.subscribeDmMessages(threadMeta.id, msgs => {
      if (!msgBox) return;
      if (!msgs.length) {
        msgBox.innerHTML = `<div class="dm-empty"><div class="muted">Belum ada pesan. Sapa @${esc(threadMeta.otherUsername)} sekarang!</div></div>`;
      } else {
        msgBox.innerHTML = msgs
          .map(m => {
            const mine = m.senderUid === me.uid;
            return `<div class="dm-msg-row${mine ? " mine" : ""}">
              <div class="dm-bubble">${esc(m.text)}</div>
              <div class="dm-time">${ago(m.created)}</div>
            </div>`;
          })
          .join("");
        msgBox.scrollTop = msgBox.scrollHeight;
      }
      window.PoskoAPI.markDmThreadRead(threadMeta.id).then(() => refreshUnread()).catch(() => {});
    });

    const sendForm = document.getElementById("dm-send-form");
    const msgInput = document.getElementById("dm-msg-input");
    if (sendForm && msgInput) {
      sendForm.onsubmit = async e => {
        e.preventDefault();
        const txt = msgInput.value.trim();
        if (!txt) return;
        msgInput.value = "";
        try {
          await window.PoskoAPI.sendDmMessage(threadMeta.id, txt);
        } catch (err) {
          msgInput.value = txt;
          flash(err.message || "Gagal mengirim pesan.", true);
        }
      };
    }
  };

  const paintThreads = () => {
    if (!listEl) return;
    if (!latestThreads.length) {
      listEl.innerHTML = `<div class="body muted">Belum ada percakapan. Klik <b>+ Baru</b> untuk mengirim pesan ke warga.</div>`;
      return;
    }
    listEl.innerHTML = latestThreads
      .map(
        th => `<button type="button" class="dm-thread-item${th.id === activeThreadId ? " cur" : ""}" data-dm-thread="${esc(th.id)}">
          ${avatarHtml(th.otherUsername, th.otherAvatar, "small")}
          <div class="dm-thread-meta">
            <div class="dm-thread-top">
              <span class="dm-thread-name">${esc(th.otherDisplayName || "@" + th.otherUsername)}</span>
              <span class="dm-thread-time">${ago(th.updated)}</span>
            </div>
            <div class="dm-thread-last">${th.lastSenderUid === me.uid ? "Kamu: " : ""}${esc(th.lastMessage || "Percakapan baru")}</div>
          </div>
          ${th.unread > 0 && th.id !== activeThreadId ? `<span class="dm-unread-badge">${th.unread}</span>` : ""}
        </button>`
      )
      .join("");
    listEl.querySelectorAll("[data-dm-thread]").forEach(btn => {
      btn.onclick = () => {
        const tid = btn.getAttribute("data-dm-thread");
        const found = latestThreads.find(x => x.id === tid);
        if (found) {
          openThreadPane(found);
          paintThreads();
        }
      };
    });
  };

  let initialPaneOpened = false;
  _dmThreadsUnsub = window.PoskoAPI.subscribeDmThreads(threads => {
    latestThreads = threads;
    if (activeThreadId && !initialPaneOpened) {
      const found = threads.find(x => x.id === activeThreadId);
      if (found) {
        initialPaneOpened = true;
        openThreadPane(found);
      }
    }
    paintThreads();
    refreshUnread();
  });

  if (activeThreadId && toUser) {
    // Wait briefly for snapshot or fallback immediately if new thread created
    const matched = latestThreads.find(x => x.id === activeThreadId);
    if (matched) openThreadPane(matched);
  }

  const newBtn = document.getElementById("dm-new-btn");
  if (newBtn) {
    newBtn.onclick = () => {
      showModal({
        title: "Pesan Baru",
        bodyHtml: `<label for="dm-target-user">Username Warga Tujuan</label>
          <input type="text" id="dm-target-user" maxlength="24" placeholder="Misal: budi_dev (tanpa @)">`,
        confirmText: "Buka Obrolan",
        onConfirm: async () => {
          const uname = (document.getElementById("dm-target-user")?.value || "").replace(/^@+/, "").trim();
          if (!uname) {
            flash("Masukkan username warga tujuan.", true);
            return false;
          }
          try {
            const opened = await runTask(() => window.PoskoAPI.openOrGetDmThread(uname));
            activeThreadId = opened.id;
            initialPaneOpened = true;
            openThreadPane(opened);
            paintThreads();
          } catch (err) {
            flash(err.message || "Gagal membuka obrolan.", true);
            return false;
          }
        },
      });
    };
  }
}

async function pageLeaderboard(qp = new URLSearchParams()) {
  setSeoMeta({
    title: "Peringkat Warga Aktif & Statistik Forum — POSKO",
    description: "Lihat kontributor teratas, kolektor POSKOIN, dan warga dengan streak absen harian terpanjang di komunitas POSKO.",
    canonicalPath: "/peringkat",
    robots: "index, follow",
  });
  const tab = ["coins", "contributors", "streaks"].includes(qp.get("tab")) ? qp.get("tab") : "contributors";
  const data = await runTask(() => window.PoskoAPI.getLeaderboardAndStats());
  const st = data.stats || {};
  const list = tab === "coins" ? data.topCoins : tab === "streaks" ? data.topStreaks : data.topContributors;

  $view.innerHTML = `
    <div class="box">
      <div class="head"><b>Statistik Komunitas POSKO</b></div>
      <div class="body">
        <div class="stat-grid-4">
          <div class="stat-card"><div class="stat-card-val">${Number(st.membersCount || 0)}</div><div class="stat-card-lbl">Warga Terdaftar</div></div>
          <div class="stat-card"><div class="stat-card-val">${Number(st.topicsCount || 0)}</div><div class="stat-card-lbl">Topik Aktif</div></div>
          <div class="stat-card"><div class="stat-card-val">${Number(st.repliesCount || 0)}</div><div class="stat-card-lbl">Total Balasan</div></div>
          <div class="stat-card"><div class="stat-card-val">${Number(st.solvedQuestionsCount || 0)}</div><div class="stat-card-lbl">Q&amp;A Terjawab</div></div>
        </div>
      </div>
    </div>
    <div class="box">
      <div class="head">
        <div class="head-bar">
          <b>Papan Peringkat Warga</b>
          <div class="sort-tabs">
            <a class="sort-tab${tab === "contributors" ? " cur" : ""}" href="#/leaderboard?tab=contributors">Kontributor</a>
            <a class="sort-tab${tab === "coins" ? " cur" : ""}" href="#/leaderboard?tab=coins">Top POSKOIN</a>
            <a class="sort-tab${tab === "streaks" ? " cur" : ""}" href="#/leaderboard?tab=streaks">Streak Absen</a>
          </div>
        </div>
      </div>
      ${
        list
          .map((m, idx) => {
            const rankCls = idx === 0 ? " top1" : idx === 1 ? " top2" : idx === 2 ? " top3" : "";
            const metric =
              tab === "coins"
                ? `${Number(m.coins || 0)} POSK`
                : tab === "streaks"
                ? `${Number(m.checkinStreak || 0)} hari`
                : `${Number(m.score || 0)} pt`;
            return `<div class="lb-row">
              <span class="lb-rank${rankCls}">#${idx + 1}</span>
              ${avatarHtml(m.username, m.avatar, "small")}
              <div class="lb-user">
                <a class="lb-name" href="#/member/${encodeURIComponent(m.username)}">${esc(m.displayName || "@" + m.username)}</a>
                <div class="lb-sub">@${esc(m.username)} · ${Number(m.topicsCount || 0)} topik · ${Number(m.repliesCount || 0)} balasan · ${Number(m.bestAnswersCount || 0)} solusi</div>
              </div>
              <div class="lb-metric">${metric}</div>
            </div>`;
          })
          .join("") || '<div class="cell muted">Belum ada data peringkat di kategori ini.</div>'
      }
    </div>`;
}

async function pageModeration(qp = new URLSearchParams()) {
  const me = store.me;
  if (!me) {
    location.hash = "#/login";
    flash("Masuk dulu untuk mengakses Panel Moderasi.");
    return;
  }
  document.title = "Panel Moderasi — POSKO";
  const statusFilter = ["open", "resolved", "dismissed", "all"].includes(qp.get("status")) ? qp.get("status") : "open";
  const res = await runTask(() => window.PoskoAPI.getReports());
  if (!res.isModerator) {
    $view.innerHTML = `<div class="box"><div class="head"><b>Panel Moderasi</b></div><div class="body muted">Halaman ini khusus untuk Admin dan Penjaga Pos Jaga.</div></div>`;
    return;
  }
  const filtered = (res.reports || []).filter(r => statusFilter === "all" || r.status === statusFilter);
  const reasonMap = {
    spam: "Spam / Promosi",
    abuse: "Pelecehan / Kasar",
    scam: "Penipuan",
    offtopic: "Salah Pos / Off-topic",
    other: "Lainnya",
  };

  $view.innerHTML = `<div class="box">
    <div class="head">
      <div class="head-bar">
        <b>Antrean Laporan Konten</b>
        <div class="sort-tabs">
          <a class="sort-tab${statusFilter === "open" ? " cur" : ""}" href="#/mod?status=open">Terbuka</a>
          <a class="sort-tab${statusFilter === "resolved" ? " cur" : ""}" href="#/mod?status=resolved">Selesai</a>
          <a class="sort-tab${statusFilter === "dismissed" ? " cur" : ""}" href="#/mod?status=dismissed">Ditolak</a>
          <a class="sort-tab${statusFilter === "all" ? " cur" : ""}" href="#/mod?status=all">Semua</a>
        </div>
      </div>
    </div>
    ${
      filtered
        .map(
          rep => `<div class="mod-card">
            <div class="mod-card-top">
              <div>
                <b>${rep.targetKind === "topic" ? "Topik" : "Balasan"}</b> di <a class="node-tag" href="#/node/${esc(rep.nodeId)}">${esc(rep.nodeId)}</a>
                · <span class="muted">Alasan: <b>${esc(reasonMap[rep.reason] || rep.reason)}</b></span>
              </div>
              <span class="mod-status ${esc(rep.status)}">${esc(rep.status)}</span>
            </div>
            <div class="mod-snippet">
              <div>Oleh <a href="#/member/${esc(rep.targetAuthor)}"><b>@${esc(rep.targetAuthor)}</b></a>: ${esc(rep.targetSnippet || "(tanpa cuplikan)")}</div>
              ${rep.note ? `<div class="muted" style="margin-top:4px">Catatan pelapor (@${esc(rep.reporterUsername)}): &ldquo;${esc(rep.note)}&rdquo;</div>` : `<div class="muted" style="margin-top:4px">Dilaporkan oleh @${esc(rep.reporterUsername)} · ${ago(rep.created)}</div>`}
            </div>
            <div class="act-row">
              ${rep.topicId ? `<a class="btn small" href="#/topic/${esc(rep.topicId)}">Buka Topik</a>` : ""}
              ${
                rep.status === "open"
                  ? `<button type="button" class="btn small primary" data-mod-act="${esc(rep.id)}:resolved:hide">Sembunyikan &amp; Selesai</button>
                     ${rep.topicId ? `<button type="button" class="btn small" data-mod-act="${esc(rep.id)}:resolved:lock">Kunci Topik &amp; Selesai</button>` : ""}
                     <button type="button" class="btn small danger" data-mod-act="${esc(rep.id)}:resolved:delete">Hapus Konten</button>
                     <button type="button" class="btn small" data-mod-act="${esc(rep.id)}:dismissed:none">Tolak Laporan</button>`
                  : `<span class="muted">Ditangani oleh @${esc(rep.handledBy || "moderator")} · ${ago(rep.updated)}</span>`
              }
            </div>
          </div>`
        )
        .join("") || '<div class="cell muted">Tidak ada laporan di filter ini. Pos aman terkendali!</div>'
    }
  </div>`;

  $view.querySelectorAll("[data-mod-act]").forEach(btn => {
    btn.onclick = async () => {
      const [reportId, status, contentAction] = btn.getAttribute("data-mod-act").split(":");
      const exec = async () => {
        try {
          await runTask(() => window.PoskoAPI.resolveReport({ reportId, status, contentAction }));
          flash(status === "dismissed" ? "Laporan ditolak." : "Tindakan moderasi diterapkan.");
          await pageModeration(qp);
        } catch (err) {
          flash(err.message || "Gagal memproses laporan.", true);
        }
      };
      if (contentAction === "delete") {
        showConfirmModal("Hapus Konten Terlapor", "Hapus permanen konten ini dan tandai laporan selesai?", exec, true);
      } else {
        await exec();
      }
    };
  });
}

function pageAbout() {
  setSeoMeta({
    title: "Tentang POSKO — Pusat Obrolan & Sharing Komunitas Online",
    description: "Mengenal POSKO, forum diskusi warga Indonesia yang dibagi ke dalam Pos Jaga tematik dengan Q&A, poling, pesan langsung, dan POSKOIN.",
    canonicalPath: "/tentang",
    robots: "index, follow",
    jsonLd: {
      "@context": "https://schema.org",
      "@type": "AboutPage",
      name: "Tentang POSKO",
      url: `${location.origin}/tentang`,
    },
  });
  $view.innerHTML = `<div class="box doc">
    <div class="cell" style="font-size:16px"><b>Tentang POSKO</b></div>
    <div class="doc-body">
      <p>POSKO (Pusat Obrolan &amp; Sharing Komunitas Online) adalah forum komunitas warga internet Indonesia gaya V2EX: obrolan dibagi ke dalam <b>Pos Jaga</b> sesuai minat, ringan, cepat, dan akrab.</p>
      <h3>Yang kami jaga di sini</h3>
      <ul>
        <li>Hargai karya orang lain — sertakan tautan sumber jika berbagi tulisan orang lain.</li>
        <li>Dilarang spam, konten bajakan, serangan pribadi, ujaran kebencian, dan membongkar privasi warga lain.</li>
        <li>Kalau nimbrung, bawa isi atau diskusi yang sehat — hindari komentar tanpa makna.</li>
      </ul>
      <h3>Fitur Utama POSKO</h3>
      <ul>
        <li><b>Diskusi Kaya, Poling &amp; Q&amp;A:</b> dukungan Markdown, balasan bersarang, poling opini, serta penandaan Jawaban Terbaik (+5 POSK).</li>
        <li><b>Pesan Langsung (DM) &amp; Feed Pintar:</b> obrolan pribadi real-time, feed Mengikuti &amp; Trending, serta filter bisukan/blokir warga.</li>
        <li><b>POSKOIN (POSK) &amp; Absen Harian:</b> reward check-in beruntun, tip antar warga, buka Pos Jaga baru, dan konten <code>[jual]</code>.</li>
        <li><b>Avatar Aset &amp; Stiker:</b> rakit karaktermu sendiri dan simpan secara permanen.</li>
      </ul>
      <p>Panduan lengkapnya ada di halaman <a href="#/dokumen"><b>Dokumen</b></a>.</p>
    </div>
  </div>`;
}

function pageDokumen() {
  setSeoMeta({
    title: "Panduan Forum & Sistem POSKOIN — Dokumen POSKO",
    description: "Pelajari aturan komunitas POSKO, cara kerja POSKOIN dan absen harian, fitur poling, Q&A Jawaban Terbaik, serta blok konten [jual].",
    canonicalPath: "/dokumen",
    robots: "index, follow",
    jsonLd: {
      "@context": "https://schema.org",
      "@type": "FAQPage",
      url: `${location.origin}/dokumen`,
    },
  });
  $view.innerHTML = `<div class="box doc">
    <div class="cell" style="font-size:16px"><b>Panduan POSKO</b></div>
    <div class="doc-body">
      <p>POSKO (Pusat Obrolan &amp; Sharing Komunitas Online) memakai koin internal <b>POSKOIN (POSK)</b> untuk menjaga interaksi komunitas.</p>
      <h3>1. POSKOIN — Koin Warga &amp; Absen Harian</h3>
      <ul>
        <li><b>Bonus pendaftaran +20 POSK</b> untuk setiap warga baru saat membuat profil.</li>
        <li><b>Absen harian:</b> klaim +2 hingga +10 POSK/hari dari sidebar sesuai streak kunjunganmu.</li>
        <li><b>Reward aktivitas:</b> membuat topik <b>+5 POSK</b>, menulis balasan <b>+2 POSK</b> (maks 20 POSK/hari), dan <b>+5 POSK</b> saat dipilih sebagai Jawaban Terbaik.</li>
        <li><b>Tip:</b> kirim 1–1.000 POSK ke penulis topik/balasan lewat tombol koin.</li>
      </ul>
      <h3>2. Poling, Q&amp;A, Thread Bersarang &amp; Markdown</h3>
      <ul>
        <li>Gunakan tab <b>Tulis</b> dan <b>Pratinjau</b> di editor — draf topik dan balasan tersimpan otomatis di peramban.</li>
        <li>Centang <b>Tandai sebagai Pertanyaan (Q&amp;A)</b> agar pembuat topik dapat memilih satu Jawaban Terbaik.</li>
        <li>Tambahkan <b>Poling</b> (2–6 pilihan) dengan batas waktu opsional di halaman buat topik.</li>
        <li>Gunakan tombol <b>Balas Thread</b> untuk membuat sub-balasan bersarang yang rapi atau <b>Kutip</b> untuk mengutip isi balasan.</li>
      </ul>
      <h3>3. Konten Berbayar — Kode [jual]</h3>
      <p>Kurung bagian eksklusif dengan <code>[jual=HARGA]</code> … <code>[/jual]</code>:</p>
      <div class="doc-pre">Bagian gratis untuk semua pembaca.
[jual=25]
Catatan eksklusif atau tautan unduhan untuk pembeli.
[/jual]</div>
      <ul>
        <li>Isi blok berbayar tidak dikirim ke pengguna yang belum membukanya.</li>
        <li>Penulis menerima <b>90%</b> harga; <b>10%</b> menjadi biaya pos.</li>
      </ul>
      <h3>4. Pos Jaga, Privasi &amp; Moderasi</h3>
      <ul>
        <li>Jelajahi semua Pos di <a href="#/pos"><b>Peta Pos</b></a> dan klik <b>Ikuti</b> agar tampil di "Pos Saya" dan feed Mengikuti.</li>
        <li>Gunakan tombol <b>Laporkan</b> bila menemukan spam/pelanggaran, atau <b>Bisukan/Blokir</b> di profil warga untuk menyaring feedmu.</li>
      </ul>
    </div>
  </div>`;
  window.scrollTo(0, 0);
}

/* ---------- Router ---------- */
let _curRoute = "";
function skeletonHtml() {
  const row = `<div class="cell"><div class="skl skl-av"></div><div style="flex:1;min-width:0"><div class="skl skl-line" style="width:65%"></div><div class="skl skl-line" style="width:40%"></div></div></div>`;
  return `<div class="box"><div class="head"><span class="skl skl-line" style="width:30%;margin:2px 0"></span></div>${row.repeat(3)}</div>`;
}

async function route() {
  flash("");
  const { page, arg, hquery } = resolveRouteTarget();
  if (page !== "messages") cleanupRealtimeListeners();
  syncWrapFocusMode(page);
  const qp = new URLSearchParams(hquery || "");
  const pg = Math.max(1, parseInt(qp.get("page"), 10) || 1);
  const sort = qp.get("sort") || "latest";
  const rkey = `${page}/${arg || ""}/p${pg}/s${sort}/${hquery || ""}`;
  if (rkey !== _curRoute) {
    _curRoute = rkey;
    $view.innerHTML = skeletonHtml();
  }
  renderMobileNav();

  // Default utility/private pages to noindex unless explicitly overridden by public pages
  if (["new", "login", "register", "edit-profile", "settings", "messages", "files", "mod", "koin", "koleksi", "timeline", "notif", "avatar", "search", "tag"].includes(page)) {
    setSeoMeta({
      title: "POSKO — Forum Warga Indonesia",
      canonicalPath: "/",
      robots: "noindex, nofollow",
    });
  }

  try {
    if (store.pending && page !== "dokumen" && page !== "about") {
      pageLogin();
    } else if (!page) await pageHome(pg, sort);
    else if (page === "node") await pageNode(decodeURIComponent(arg || ""), pg, sort);
    else if (page === "topic") await pageTopic(decodeURIComponent(arg || ""));
    else if (page === "new") await pageNew();
    else if (page === "login" || page === "register") pageLogin();
    else if (page === "member") await pageMember(decodeURIComponent(arg || ""), pg, qp);
    else if (page === "edit-profile") await pageEditProfile();
    else if (page === "settings") await pageSettings(qp);
    else if (page === "messages") await pageMessages(qp);
    else if (page === "files") await pageFiles();
    else if (page === "leaderboard") await pageLeaderboard(qp);
    else if (page === "mod") await pageModeration(qp);
    else if (page === "koin") await pageKoin();
    else if (page === "koleksi") await pageKoleksi();
    else if (page === "timeline") await pageTimeline();
    else if (page === "notif") await pageNotif();
    else if (page === "avatar") await pageAvatar();
    else if (page === "pos") await pagePos();
    else if (page === "dokumen") pageDokumen();
    else if (page === "about") pageAbout();
    else if (page === "search") await pageSearch(decodeURIComponent(arg || ""), pg, qp);
    else if (page === "tag") await pageTag(decodeURIComponent(arg || ""), pg, sort);
    else await pageHome(pg, sort);
    syncTopNavActive();
  } catch (e) {
    let msg = e.message || "Terjadi kesalahan";
    try {
      const parsed = JSON.parse(msg);
      if (parsed && parsed.error) msg = "Akses data dibatasi atau gagal: " + parsed.error;
    } catch (ignored) {}
    $view.innerHTML = `<div class="flash error">${esc(msg)}</div>`;
  }
  if (window.__flash) {
    flash(window.__flash);
    window.__flash = null;
  }
  renderSide();
  refreshUnread();
}

/* ---------- Global Event Listeners ---------- */
document.getElementById("search-form").onsubmit = e => {
  e.preventDefault();
  const q = document.getElementById("search-input").value.trim();
  location.hash = "#/search?q=" + encodeURIComponent(q);
};
document.getElementById("search-toggle").onclick = () => {
  const f = document.getElementById("search-form");
  f.classList.toggle("open");
  if (f.classList.contains("open")) document.getElementById("search-input").focus();
};
document.addEventListener("click", e => {
  const m = document.getElementById("user-menu");
  if (m && !m.hidden && !e.target.closest("#nav-user")) m.hidden = true;
  const twm = document.getElementById("tw-more-menu");
  const twb = document.getElementById("tw-more-btn");
  if (twm && !twm.hidden && !e.target.closest("#tw-more-wrap")) {
    twm.hidden = true;
    if (twb) twb.setAttribute("aria-expanded", "false");
  }
});
document.addEventListener("keydown", e => {
  if (e.key !== "Escape") return;
  const m = document.getElementById("user-menu");
  if (m && !m.hidden) m.hidden = true;
  const twm = document.getElementById("tw-more-menu");
  const twb = document.getElementById("tw-more-btn");
  if (twm && !twm.hidden) {
    twm.hidden = true;
    if (twb) twb.setAttribute("aria-expanded", "false");
  }
});
window.addEventListener("hashchange", () => {
  if (location.hash.startsWith("#/") && location.pathname !== "/") {
    history.replaceState(null, "", "/" + location.hash);
  }
  const m = document.getElementById("user-menu");
  if (m) m.hidden = true;
  const twm = document.getElementById("tw-more-menu");
  const twb = document.getElementById("tw-more-btn");
  if (twm) twm.hidden = true;
  if (twb) twb.setAttribute("aria-expanded", "false");
  document.getElementById("search-form").classList.remove("open");
  window.scrollTo(0, 0);
  route();
});

document.addEventListener("click", async e => {
  const unlockBtn = e.target.closest("[data-unlock]");
  if (unlockBtn) {
    const [kind, ref, idx, price] = unlockBtn.dataset.unlock.split(":");
    const pNum = Number(price);
    const fee = Math.floor(pNum / 10);
    showConfirmModal(
      "Buka Konten Berbayar",
      `Buka blok ini seharga ${pNum} POSK? Penulis menerima ${pNum - fee} POSK (biaya pos ${fee} POSK).`,
      async () => {
        try {
          await runTask(() => window.PoskoAPI.unlockJual(kind, ref, +idx));
          renderNav();
          renderSide();
          flash("Konten terbuka permanen. Selamat menikmati!");
          await route();
        } catch (err) {
          flash(err.message, true);
        }
      }
    );
    return;
  }

  const revealJual = e.target.closest("[data-reveal-jual]");
  if (revealJual) {
    const [kind, ref, idx, price] = revealJual.dataset.revealJual.split(":");
    const box = revealJual.closest(".jual-lock");
    if (box) {
      const btn = store.me
        ? `<button class="btn small primary" type="button" data-unlock="${esc(kind)}:${esc(ref)}:${Number(idx)}:${Number(price)}">Buka · ${Number(price)} POSK</button>`
        : `<a class="btn small" href="#/login">Masuk untuk Membuka</a>`;
      box.innerHTML = `<span class="jual-ic">${ic("lock")}</span><span class="jual-tx"><b>Konten Berbayar</b><small>${Number(price)} POSK · buka sekali, kebuka selamanya</small></span>${btn}`;
    }
    return;
  }

  const rxBtn = e.target.closest("[data-rx]");
  if (rxBtn) {
    const [kind, targetId, emoji] = rxBtn.dataset.rx.split(":");
    try {
      const updated = await window.PoskoAPI.toggleReaction(kind, targetId, emoji);
      const wrap = document.querySelector(`[data-rx-wrap="${kind}:${targetId}"]`);
      if (wrap) {
        wrap.outerHTML = renderRxBar(kind, targetId, updated);
      }
    } catch (err) {
      flash(err.message, true);
    }
  }
});

/* ---------- Google Drive File Picker & Halaman File Saya (#/files) ---------- */
function friendlyDriveErr(err) {
  const msg = String(err?.message || err || "");
  if (msg.includes("popup-blocked") || msg.includes("popup_blocked")) {
    return "Popup izin Google Drive diblokir peramban. Izinkan popup lalu coba lagi.";
  }
  if (msg.includes("popup-closed-by-user") || msg.includes("cancelled-popup-request")) {
    return "Konfirmasi izin Google Drive dibatalkan.";
  }
  if (msg === "DRIVE_AUTH_REQUIRED") {
    return "Sesi izin Google Drive diperlukan. Silakan klik Hubungkan Google Drive.";
  }
  return msg || "Gagal memproses file Google Drive.";
}

function openDrivePicker(targetId = "", onDone = null) {
  if (!store.me) {
    flash("Masuk dengan Google dulu untuk mengunggah file ke Google Drive.", true);
    location.hash = "#/login";
    return;
  }
  const hasTarget = Boolean(targetId && document.getElementById(targetId));
  let activeTab = "upload";
  let selectedFile = null;
  let myFilesCache = null;

  showModal({
    title: hasTarget ? "Lampirkan File Google Drive" : "Upload File ke Google Drive",
    wide: true,
    confirmText: "",
    cancelText: "Tutup",
    bodyHtml: `
      <div class="drv-modal">
        <div class="drv-conn-bar" id="drv-conn-bar"></div>
        ${hasTarget ? `
          <div class="drv-tabs">
            <button type="button" class="drv-tab cur" data-drv-tab="upload">Unggah File Baru</button>
            <button type="button" class="drv-tab" data-drv-tab="pick">Pilih dari File Saya</button>
          </div>
        ` : ""}
        <div id="drv-pane-upload">
          <div class="drv-drop" id="drv-drop-zone">
            <input type="file" id="drv-file-input" accept=".jpg,.jpeg,.png,.gif,.webp,.avif,.pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.txt,.md,.csv,.json,.zip,.rar,.7z,.tar,.gz" hidden>
            <div class="drv-drop-title" id="drv-file-label">Pilih file dari perangkat (maks 15 MB)</div>
            <div class="drv-drop-sub">Mendukung gambar, dokumen (PDF, Office, TXT, MD, CSV, JSON), &amp; arsip (ZIP, RAR, 7Z, TAR, GZ).</div>
            <button type="button" class="btn small" id="drv-choose-btn" style="margin-top:8px">Pilih File</button>
          </div>
          <div class="drv-vis-box">
            <div class="drv-vis-title">Pengaturan Akses File</div>
            <label class="drv-vis-opt">
              <input type="radio" name="drv-vis" value="public" checked>
              <div>
                <b>Publik baca (Direkomendasikan)</b>
                <small>Pembaca forum dapat melihat &amp; mengunduh lampiran lewat tautan Google Drive.</small>
              </div>
            </label>
            <label class="drv-vis-opt">
              <input type="radio" name="drv-vis" value="private">
              <div>
                <b>Pribadi pemilik</b>
                <small>Hanya akun Google Drive kamu sendiri yang bisa membuka file ini.</small>
              </div>
            </label>
          </div>
          <div id="drv-upload-err" class="flash error" hidden style="margin:10px 0 0"></div>
          <div style="display:flex;align-items:center;justify-content:flex-end;gap:8px;margin-top:14px">
            <button type="button" class="btn primary" id="drv-submit-upload">Unggah ke Drive${hasTarget ? " &amp; Sisipkan" : ""}</button>
          </div>
        </div>
        ${hasTarget ? `
          <div id="drv-pane-pick" hidden>
            <input type="search" id="drv-pick-search" placeholder="Cari file di File Saya…" style="margin-bottom:10px">
            <div id="drv-pick-list" class="drv-pick-list"><div class="muted">Memuat daftar file…</div></div>
          </div>
        ` : ""}
      </div>
    `,
  });

  const renderConnBar = () => {
    const bar = document.getElementById("drv-conn-bar");
    if (!bar) return;
    const st = window.PoskoAPI.getDriveStatus();
    bar.innerHTML = st.connected
      ? `<span class="drv-conn-ok">● Google Drive sesi ini aktif (folder <b>POSKO Forum Uploads</b>)</span>`
      : `<span class="muted">Google Drive belum tersambung di sesi browser ini.</span>
         <button type="button" class="btn small" id="drv-btn-connect">Hubungkan Google Drive</button>`;
    const btn = document.getElementById("drv-btn-connect");
    if (btn) {
      btn.onclick = async () => {
        btn.disabled = true;
        btn.textContent = "Menghubungkan…";
        try {
          await window.PoskoAPI.connectGoogleDrive();
          renderConnBar();
          flash("Google Drive berhasil terhubung.");
        } catch (err) {
          const errBox = document.getElementById("drv-upload-err");
          if (errBox) {
            errBox.hidden = false;
            errBox.textContent = friendlyDriveErr(err);
          }
          renderConnBar();
        }
      };
    }
  };
  renderConnBar();

  const fileInp = document.getElementById("drv-file-input");
  const chooseBtn = document.getElementById("drv-choose-btn");
  const fileLbl = document.getElementById("drv-file-label");
  const errBox = document.getElementById("drv-upload-err");
  const setErr = msg => {
    if (!errBox) return;
    errBox.hidden = !msg;
    errBox.textContent = msg || "";
  };

  if (chooseBtn && fileInp) {
    chooseBtn.onclick = () => fileInp.click();
    fileInp.onchange = () => {
      setErr("");
      const f = fileInp.files && fileInp.files[0];
      selectedFile = f || null;
      if (!f) {
        if (fileLbl) fileLbl.textContent = "Pilih file dari perangkat (maks 15 MB)";
        return;
      }
      if (f.size > 15 * 1024 * 1024) {
        selectedFile = null;
        fileInp.value = "";
        setErr("Ukuran file melebihi batas maksimal 15 MB.");
        if (fileLbl) fileLbl.textContent = "Pilih file dari perangkat (maks 15 MB)";
        return;
      }
      if (fileLbl) fileLbl.textContent = `${f.name} (${formatFileSize(f.size)})`;
    };
  }

  const submitBtn = document.getElementById("drv-submit-upload");
  if (submitBtn) {
    submitBtn.onclick = async () => {
      setErr("");
      if (!selectedFile) {
        setErr("Pilih file yang ingin diunggah terlebih dahulu.");
        return;
      }
      const vis = document.querySelector('input[name="drv-vis"]:checked')?.value === "private" ? "private" : "public";
      submitBtn.disabled = true;
      const origTxt = submitBtn.textContent;
      submitBtn.textContent = "Mengunggah…";
      try {
        if (!window.PoskoAPI.getDriveStatus().connected) {
          submitBtn.textContent = "Meminta izin Drive…";
          await window.PoskoAPI.connectGoogleDrive();
          renderConnBar();
        }
        submitBtn.textContent = "Mengunggah ke Drive…";
        const uploaded = await runTask(() => window.PoskoAPI.uploadFileToDrive(selectedFile, vis));
        if (hasTarget) {
          const ta = document.getElementById(targetId);
          if (ta) {
            const token = buildDriveToken(uploaded);
            const pad = ta.value && !ta.value.endsWith("\n") ? "\n" : "";
            insertTextToTextarea(ta, `${pad}${token}\n`);
            ta.dispatchEvent(new Event("input", { bubbles: true }));
          }
        }
        closeModal();
        flash(hasTarget ? "File terunggah ke Google Drive & disisipkan ke editor." : "File berhasil diunggah ke Google Drive.");
        if (typeof onDone === "function") await onDone(uploaded);
      } catch (err) {
        setErr(friendlyDriveErr(err));
        renderConnBar();
      } finally {
        if (submitBtn) {
          submitBtn.disabled = false;
          submitBtn.textContent = origTxt;
        }
      }
    };
  }

  if (hasTarget) {
    const renderPickList = (qText = "") => {
      const box = document.getElementById("drv-pick-list");
      if (!box) return;
      const qLow = qText.trim().toLowerCase();
      const rows = (myFilesCache || []).filter(f => !qLow || String(f.name || "").toLowerCase().includes(qLow));
      if (!rows.length) {
        box.innerHTML = `<div class="muted" style="padding:12px 0">${(myFilesCache || []).length ? "Tidak ada file yang cocok." : "Belum ada file yang diunggah ke Google Drive."}</div>`;
        return;
      }
      box.innerHTML = rows.map(f => `
        <div class="drv-pick-row">
          <span class="drv-ext">${esc(driveExtLabel(f.name, f.mimeType))}</span>
          <div class="drv-info">
            <div class="drv-name">${esc(f.name)}</div>
            <div class="drv-meta"><span>${esc(formatFileSize(f.size))}</span><span class="drv-vis ${f.visibility === "private" ? "priv" : "pub"}">${f.visibility === "private" ? "Pribadi" : "Publik"}</span></div>
          </div>
          <button type="button" class="btn small primary" data-pick-file="${esc(f.id)}">Sisipkan</button>
        </div>
      `).join("");
      box.querySelectorAll("[data-pick-file]").forEach(btn => {
        btn.onclick = () => {
          const fid = btn.getAttribute("data-pick-file");
          const f = (myFilesCache || []).find(x => x.id === fid);
          const ta = document.getElementById(targetId);
          if (f && ta) {
            const pad = ta.value && !ta.value.endsWith("\n") ? "\n" : "";
            insertTextToTextarea(ta, `${pad}${buildDriveToken(f)}\n`);
            ta.dispatchEvent(new Event("input", { bubbles: true }));
          }
          closeModal();
          flash("Lampiran Drive disisipkan ke editor.");
        };
      });
    };

    document.querySelectorAll("[data-drv-tab]").forEach(tabBtn => {
      tabBtn.onclick = async () => {
        activeTab = tabBtn.getAttribute("data-drv-tab");
        document.querySelectorAll("[data-drv-tab]").forEach(b => b.classList.toggle("cur", b === tabBtn));
        const pUp = document.getElementById("drv-pane-upload");
        const pPk = document.getElementById("drv-pane-pick");
        if (pUp) pUp.hidden = activeTab !== "upload";
        if (pPk) pPk.hidden = activeTab !== "pick";
        if (activeTab === "pick" && myFilesCache === null) {
          try {
            myFilesCache = await window.PoskoAPI.listMyFiles();
            renderPickList(document.getElementById("drv-pick-search")?.value || "");
          } catch (err) {
            const box = document.getElementById("drv-pick-list");
            if (box) box.innerHTML = `<div class="flash error">${esc(friendlyDriveErr(err))}</div>`;
          }
        }
      };
    });
    const searchInp = document.getElementById("drv-pick-search");
    if (searchInp) {
      searchInp.oninput = () => renderPickList(searchInp.value);
    }
  }
}

async function pageFiles() {
  const me = store.me;
  if (!me) {
    $view.innerHTML = `<div class="box"><div class="head"><b>File Saya (Google Drive)</b></div><div class="body"><p class="muted" style="margin-top:0">Masuk dengan akun Google untuk mengunggah dan mengelola file lampiran di Google Drive pribadimu.</p><a class="btn primary" href="#/login">Masuk dengan Google</a></div></div>`;
    return;
  }

  let files = [];
  let loadErr = "";
  try {
    files = await runTask(() => window.PoskoAPI.listMyFiles());
  } catch (err) {
    loadErr = friendlyDriveErr(err);
  }

  let filterVis = "all";
  let searchQ = "";

  const renderPage = () => {
    const driveStatus = window.PoskoAPI.getDriveStatus();
    const totalBytes = files.reduce((s, f) => s + Number(f.size || 0), 0);
    const pubCount = files.filter(f => f.visibility !== "private").length;
    const privCount = files.length - pubCount;
    const qLow = searchQ.trim().toLowerCase();
    const filtered = files.filter(f => {
      if (filterVis === "public" && f.visibility === "private") return false;
      if (filterVis === "private" && f.visibility !== "private") return false;
      if (qLow && !String(f.name || "").toLowerCase().includes(qLow)) return false;
      return true;
    });

    $view.innerHTML = `
      <div class="box">
        <div class="head">
          <div class="head-bar">
            <div>
              <b style="font-size:16px">File Saya (Google Drive)</b>
              <div class="muted" style="font-size:12.5px;margin-top:2px">${files.length} file · ${esc(formatFileSize(totalBytes))} terpakai di folder <b>POSKO Forum Uploads</b></div>
            </div>
            <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">
              ${driveStatus.connected
                ? `<span class="drv-conn-ok">● Drive Aktif</span>`
                : `<button type="button" class="btn small" id="btn-files-connect">Hubungkan Google Drive</button>`}
              <button type="button" class="btn primary small" id="btn-files-upload">+ Upload File Baru</button>
            </div>
          </div>
        </div>
        <div class="body" style="padding:12px 16px;border-bottom:1px solid var(--line);display:flex;gap:10px;flex-wrap:wrap;align-items:center;justify-content:space-between">
          <div class="sort-tabs" style="margin:0">
            <button type="button" class="sort-tab${filterVis === "all" ? " cur" : ""}" data-fvis="all">Semua (${files.length})</button>
            <button type="button" class="sort-tab${filterVis === "public" ? " cur" : ""}" data-fvis="public">Publik (${pubCount})</button>
            <button type="button" class="sort-tab${filterVis === "private" ? " cur" : ""}" data-fvis="private">Pribadi (${privCount})</button>
          </div>
          <input type="search" id="files-search" value="${esc(searchQ)}" placeholder="Cari nama file…" style="margin:0;max-width:240px">
        </div>
        ${loadErr ? `<div class="body"><div class="flash error" style="margin:0">${esc(loadErr)}</div></div>` : ""}
        ${filtered.length
          ? filtered.map(f => {
              const isPriv = f.visibility === "private";
              const viewUrl = f.webViewLink || `https://drive.google.com/file/d/${encodeURIComponent(f.driveFileId)}/view`;
              return `
                <div class="drv-file-row">
                  <span class="drv-ext">${esc(driveExtLabel(f.name, f.mimeType))}</span>
                  <div class="drv-info">
                    <div class="drv-name">${esc(f.name)}</div>
                    <div class="drv-meta">
                      <span>${esc(formatFileSize(f.size))}</span>
                      <span class="drv-vis ${isPriv ? "priv" : "pub"}">${isPriv ? "Pribadi" : "Publik"}</span>
                      <span>${ago(f.created)}</span>
                    </div>
                  </div>
                  <div class="drv-file-acts">
                    <button type="button" class="btn small" data-drv-copy="${esc(f.id)}">Salin Lampiran</button>
                    <a class="btn small" href="${esc(viewUrl)}" target="_blank" rel="noopener noreferrer">Buka di Drive</a>
                    <button type="button" class="btn small" data-drv-toggle="${esc(f.id)}">${isPriv ? "Jadikan Publik" : "Jadikan Pribadi"}</button>
                    <button type="button" class="btn small danger" data-drv-del="${esc(f.id)}">Hapus</button>
                  </div>
                </div>
              `;
            }).join("")
          : `<div class="body muted">${files.length ? "Tidak ada file yang cocok dengan filter." : "Belum ada file yang diunggah ke Google Drive. Klik \"+ Upload File Baru\" untuk mulai mengunggah."}</div>`}
      </div>`;

    const connBtn = document.getElementById("btn-files-connect");
    if (connBtn) {
      connBtn.onclick = async () => {
        try {
          await runTask(() => window.PoskoAPI.connectGoogleDrive());
          flash("Google Drive berhasil terhubung.");
          renderPage();
        } catch (err) {
          flash(friendlyDriveErr(err), true);
        }
      };
    }

    const upBtn = document.getElementById("btn-files-upload");
    if (upBtn) {
      upBtn.onclick = () => openDrivePicker("", async () => {
        await pageFiles();
      });
    }

    $view.querySelectorAll("[data-fvis]").forEach(b => {
      b.onclick = () => {
        filterVis = b.getAttribute("data-fvis") || "all";
        renderPage();
      };
    });
    const sInp = document.getElementById("files-search");
    if (sInp) {
      sInp.oninput = () => {
        searchQ = sInp.value;
        renderPage();
        const nextInp = document.getElementById("files-search");
        if (nextInp) {
          nextInp.focus();
          nextInp.setSelectionRange(nextInp.value.length, nextInp.value.length);
        }
      };
    }

    $view.querySelectorAll("[data-drv-copy]").forEach(btn => {
      btn.onclick = async () => {
        const fid = btn.getAttribute("data-drv-copy");
        const f = files.find(x => x.id === fid);
        if (!f) return;
        const token = buildDriveToken(f);
        try {
          await navigator.clipboard.writeText(token);
          flash("Format lampiran disalin — tempel ke editor topik atau balasan.");
        } catch {
          showModal({
            title: "Salin Format Lampiran",
            bodyHtml: `<p class="muted" style="margin-top:0">Salin teks berikut lalu tempel ke editor topik atau balasan:</p><textarea readonly style="width:100%;min-height:76px">${esc(token)}</textarea>`,
            confirmText: "",
            cancelText: "Tutup",
          });
        }
      };
    });

    $view.querySelectorAll("[data-drv-toggle]").forEach(btn => {
      btn.onclick = () => {
        const fid = btn.getAttribute("data-drv-toggle");
        const f = files.find(x => x.id === fid);
        if (!f) return;
        const nextVis = f.visibility === "private" ? "public" : "private";
        const msg = nextVis === "public"
          ? `Ubah akses "${f.name}" menjadi Publik baca agar semua pembaca forum bisa membuka tautan Google Drive-nya?`
          : `Ubah akses "${f.name}" menjadi Pribadi pemilik? Izin baca publik di Google Drive akan dicabut.`;
        showConfirmModal("Ubah Akses File Drive", msg, async () => {
          try {
            if (!window.PoskoAPI.getDriveStatus().connected) {
              await window.PoskoAPI.connectGoogleDrive();
            }
            await runTask(() => window.PoskoAPI.updateUserFileVisibility(fid, nextVis));
            flash(`Akses "${f.name}" diubah ke ${nextVis === "public" ? "Publik" : "Pribadi"}.`);
            await pageFiles();
          } catch (err) {
            flash(friendlyDriveErr(err), true);
          }
        });
      };
    });

    $view.querySelectorAll("[data-drv-del]").forEach(btn => {
      btn.onclick = () => {
        const fid = btn.getAttribute("data-drv-del");
        const f = files.find(x => x.id === fid);
        if (!f) return;
        showConfirmModal(
          "Hapus File dari Google Drive",
          `Hapus permanen "${f.name}" dari Google Drive pribadimu dan dari daftar File Saya?`,
          async () => {
            try {
              if (!window.PoskoAPI.getDriveStatus().connected) {
                await window.PoskoAPI.connectGoogleDrive();
              }
              await runTask(() => window.PoskoAPI.deleteUserFile(fid));
              flash(`"${f.name}" dihapus dari Google Drive.`);
              await pageFiles();
            } catch (err) {
              flash(friendlyDriveErr(err), true);
            }
          },
          true
        );
      };
    });
  };

  renderPage();
  window.scrollTo(0, 0);
}

window.uploadImage = uploadImage;
window.openDrivePicker = openDrivePicker;
window.toggleStiker = toggleStiker;
window.pickStiker = pickStiker;
window.playYt = playYt;

function waitForPoskoAPI() {
  if (window.PoskoAPI) return Promise.resolve(window.PoskoAPI);
  return new Promise(resolve => {
    window.addEventListener("posko-api-ready", () => resolve(window.PoskoAPI), { once: true });
  });
}

(async function boot() {
  applyViewerSettings(getEffectiveSettings(), false);
  const api = await waitForPoskoAPI();
  await api.ready;
  applyViewerSettings(getEffectiveSettings(), Boolean(store.me));
  api.subscribeAuth(() => {
    applyViewerSettings(getEffectiveSettings(), Boolean(store.me));
    renderNav();
    renderSide();
  });
  renderNav();
  await route();
})();
