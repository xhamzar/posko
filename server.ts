import express, { Request, Response } from "express";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const ROOT = process.cwd();

interface FirebaseCfg {
  projectId?: string;
  firestoreDatabaseId?: string;
}

interface FsValue {
  stringValue?: string;
  integerValue?: string;
  doubleValue?: number;
  booleanValue?: boolean;
  timestampValue?: string;
  arrayValue?: { values?: FsValue[] };
  mapValue?: { fields?: Record<string, FsValue> };
}

interface FsDoc {
  name?: string;
  fields?: Record<string, FsValue>;
  createTime?: string;
  updateTime?: string;
}

interface SsrTopic {
  id: string;
  node: string;
  author: string;
  title: string;
  content: string;
  excerpt: string;
  tags: string[];
  isQuestion: boolean;
  solutionReplyId: string;
  hidden: boolean;
  replyCount: number;
  views: number;
  createdIso: string;
  updatedIso: string;
  lastIso: string;
}

interface SsrReply {
  id: string;
  topicId: string;
  author: string;
  content: string;
  excerpt: string;
  hidden: boolean;
  createdIso: string;
}

interface SsrNode {
  id: string;
  name: string;
  desc: string;
  topicsCount: number;
  updatedIso: string;
}

interface SsrProfile {
  username: string;
  displayName: string;
  headline: string;
  bio: string;
  location: string;
  joined: string;
  topicsCount: number;
  repliesCount: number;
  visibility: string;
}

const BUILTIN_NODES: SsrNode[] = [
  { id: "umum", name: "Umum", desc: "Obrolan santai dan kabar harian warga POSKO.", topicsCount: 0, updatedIso: "" },
  { id: "teknologi", name: "Teknologi", desc: "Pemrograman, AI, perangkat keras, dan serba-serbi digital.", topicsCount: 0, updatedIso: "" },
  { id: "santai", name: "Santai", desc: "Hobi, musik, film, kopi, dan cerita ringan.", topicsCount: 0, updatedIso: "" },
  { id: "tanya", name: "Tanya Jawab", desc: "Ajukan pertanyaan dan dapatkan Jawaban Terbaik dari warga.", topicsCount: 0, updatedIso: "" },
];

function escapeHtml(s: string): string {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function safeJsonLd(obj: unknown): string {
  return JSON.stringify(obj).replace(/</g, "\\u003c").replace(/>/g, "\\u003e").replace(/&/g, "\\u0026");
}

function resolveBaseUrl(req: Request): string {
  const envUrl = String(process.env.APP_URL || "").trim().replace(/\/+$/, "");
  if (envUrl && /^https?:\/\//i.test(envUrl)) return envUrl;
  const host = String(req.headers["x-forwarded-host"] || req.headers.host || `localhost:${PORT}`).split(",")[0].trim();
  const protoHeader = String(req.headers["x-forwarded-proto"] || req.protocol || "https").split(",")[0].trim();
  const proto = protoHeader === "http" || protoHeader === "https" ? protoHeader : "https";
  return `${proto}://${host}`;
}

function readFirebaseConfig(): FirebaseCfg {
  try {
    const p = path.join(ROOT, "firebase-applet-config.json");
    if (fs.existsSync(p)) {
      return JSON.parse(fs.readFileSync(p, "utf8")) as FirebaseCfg;
    }
  } catch {
    // ignore
  }
  return {};
}

function firestoreBaseUrl(): string | null {
  const cfg = readFirebaseConfig();
  const dbId = cfg.firestoreDatabaseId || "ai-studio-posko-54b28a1b-0aec-492f-a775-395ac19ed76d";
  if (!cfg.projectId || !dbId) return null;
  return `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(cfg.projectId)}/databases/${encodeURIComponent(dbId)}/documents`;
}

function fsStr(f: Record<string, FsValue> | undefined, k: string, fallback = ""): string {
  return String(f?.[k]?.stringValue ?? fallback);
}

function fsNum(f: Record<string, FsValue> | undefined, k: string, fallback = 0): number {
  const v = f?.[k];
  if (!v) return fallback;
  if (v.integerValue !== undefined) return Number(v.integerValue) || 0;
  if (v.doubleValue !== undefined) return Number(v.doubleValue) || 0;
  return fallback;
}

function fsBool(f: Record<string, FsValue> | undefined, k: string, fallback = false): boolean {
  return typeof f?.[k]?.booleanValue === "boolean" ? Boolean(f[k].booleanValue) : fallback;
}

function fsTs(f: Record<string, FsValue> | undefined, k: string, fallback = ""): string {
  return String(f?.[k]?.timestampValue ?? fallback);
}

function fsStrList(f: Record<string, FsValue> | undefined, k: string): string[] {
  const vals = f?.[k]?.arrayValue?.values;
  if (!Array.isArray(vals)) return [];
  return vals.map((v) => String(v.stringValue || "")).filter(Boolean);
}

function docIdFromName(name?: string): string {
  if (!name) return "";
  const parts = name.split("/");
  return parts[parts.length - 1] || "";
}

function cleanForumText(raw: string): string {
  return String(raw || "")
    .replace(/\[jual(?:=\d+)?\][\s\S]*?\[\/jual\]/gi, " [konten eksklusif] ")
    .replace(/\[\[JUAL-(?:LOCKED|OPEN):[^\]]+\]\][\s\S]*?(?:\[\[\/JUAL-OPEN\]\]|$)/g, " [konten eksklusif] ")
    .replace(/\[stiker:[^\]]*\]/gi, "")
    .replace(/\[drive:[A-Za-z0-9_-]{4,128}\|([^|\n\]]{1,180})\|\d{1,10}\|(?:public|private)\]/g, " [Lampiran: $1] ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g, "$1")
    .replace(/[`*_>#~]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function truncateText(text: string, maxLen = 158): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length <= maxLen) return clean;
  const cut = clean.slice(0, maxLen - 1);
  const lastSpace = cut.lastIndexOf(" ");
  return `${(lastSpace > 80 ? cut.slice(0, lastSpace) : cut).trim()}…`;
}

function parseTopicDoc(doc: FsDoc): SsrTopic | null {
  const f = doc.fields;
  if (!f) return null;
  const id = fsStr(f, "id") || docIdFromName(doc.name);
  if (!id) return null;
  const rawContent = fsStr(f, "content");
  const clean = cleanForumText(rawContent);
  const createdIso = fsTs(f, "createdAt") || doc.createTime || new Date().toISOString();
  const updatedIso = fsTs(f, "updatedAt") || fsTs(f, "lastAt") || doc.updateTime || createdIso;
  const lastIso = fsTs(f, "lastAt") || updatedIso;
  return {
    id,
    node: fsStr(f, "node", "umum"),
    author: fsStr(f, "author", "warga"),
    title: fsStr(f, "title", "Topik di POSKO"),
    content: rawContent,
    excerpt: clean,
    tags: fsStrList(f, "tags"),
    isQuestion: fsBool(f, "isQuestion", false),
    solutionReplyId: fsStr(f, "solutionReplyId"),
    hidden: fsBool(f, "hidden", false),
    replyCount: fsNum(f, "replyCount", 0),
    views: fsNum(f, "views", 0),
    createdIso,
    updatedIso,
    lastIso,
  };
}

function parseReplyDoc(doc: FsDoc): SsrReply | null {
  const f = doc.fields;
  if (!f) return null;
  const id = fsStr(f, "id") || docIdFromName(doc.name);
  if (!id) return null;
  const raw = fsStr(f, "content");
  return {
    id,
    topicId: fsStr(f, "topicId"),
    author: fsStr(f, "author", "warga"),
    content: raw,
    excerpt: cleanForumText(raw),
    hidden: fsBool(f, "hidden", false),
    createdIso: fsTs(f, "createdAt") || doc.createTime || new Date().toISOString(),
  };
}

function parseNodeDoc(doc: FsDoc): SsrNode | null {
  const f = doc.fields;
  if (!f) return null;
  const id = fsStr(f, "id") || docIdFromName(doc.name);
  if (!id) return null;
  return {
    id,
    name: fsStr(f, "name", id),
    desc: fsStr(f, "desc"),
    topicsCount: fsNum(f, "topicsCount", 0),
    updatedIso: doc.updateTime || fsTs(f, "createdAt") || "",
  };
}

async function fetchJsonWithTimeout(url: string, init?: RequestInit, timeoutMs = 2400): Promise<unknown | null> {
  try {
    const resp = await fetch(url, {
      ...init,
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!resp.ok) return null;
    return await resp.json();
  } catch {
    return null;
  }
}

let _nodesCache: { at: number; items: SsrNode[] } = { at: 0, items: BUILTIN_NODES };
async function fetchAllNodes(): Promise<SsrNode[]> {
  if (Date.now() - _nodesCache.at < 120_000 && _nodesCache.items.length > 0) {
    return _nodesCache.items;
  }
  const base = firestoreBaseUrl();
  if (!base) return BUILTIN_NODES;
  const data = (await fetchJsonWithTimeout(`${base}/nodes?pageSize=100`)) as { documents?: FsDoc[] } | null;
  const map = new Map<string, SsrNode>();
  BUILTIN_NODES.forEach((n) => map.set(n.id, n));
  if (data && Array.isArray(data.documents)) {
    for (const d of data.documents) {
      const parsed = parseNodeDoc(d);
      if (parsed) map.set(parsed.id, parsed);
    }
  }
  const items = Array.from(map.values());
  _nodesCache = { at: Date.now(), items };
  return items;
}

let _latestTopicsCache: { at: number; items: SsrTopic[] } = { at: 0, items: [] };
async function fetchLatestPublicTopics(limit = 30): Promise<SsrTopic[]> {
  if (Date.now() - _latestTopicsCache.at < 60_000 && _latestTopicsCache.items.length > 0 && limit <= _latestTopicsCache.items.length) {
    return _latestTopicsCache.items.slice(0, limit);
  }
  const base = firestoreBaseUrl();
  if (!base) return [];

  const qData = (await fetchJsonWithTimeout(
    `${base}:runQuery`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        structuredQuery: {
          from: [{ collectionId: "topics" }],
          orderBy: [{ field: { fieldPath: "lastAt" }, direction: "DESCENDING" }],
          limit: Math.max(limit, 80),
        },
      }),
    },
    2600
  )) as Array<{ document?: FsDoc }> | null;

  let items: SsrTopic[] = [];
  if (Array.isArray(qData)) {
    items = qData
      .map((row) => (row.document ? parseTopicDoc(row.document) : null))
      .filter((t): t is SsrTopic => Boolean(t && !t.hidden));
  }

  if (!items.length) {
    const lData = (await fetchJsonWithTimeout(`${base}/topics?pageSize=100`)) as { documents?: FsDoc[] } | null;
    if (lData && Array.isArray(lData.documents)) {
      items = lData.documents
        .map(parseTopicDoc)
        .filter((t): t is SsrTopic => Boolean(t && !t.hidden))
        .sort((a, b) => Date.parse(b.lastIso) - Date.parse(a.lastIso));
    }
  }

  if (items.length > 0) {
    _latestTopicsCache = { at: Date.now(), items };
  }
  return items.slice(0, limit);
}

async function fetchTopicsByNode(nodeId: string, limit = 30): Promise<SsrTopic[]> {
  const base = firestoreBaseUrl();
  if (!base) return [];
  const qData = (await fetchJsonWithTimeout(
    `${base}:runQuery`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        structuredQuery: {
          from: [{ collectionId: "topics" }],
          where: {
            fieldFilter: {
              field: { fieldPath: "node" },
              op: "EQUAL",
              value: { stringValue: nodeId },
            },
          },
          limit: 60,
        },
      }),
    },
    2400
  )) as Array<{ document?: FsDoc }> | null;

  if (!Array.isArray(qData)) return [];
  return qData
    .map((row) => (row.document ? parseTopicDoc(row.document) : null))
    .filter((t): t is SsrTopic => Boolean(t && !t.hidden))
    .sort((a, b) => Date.parse(b.lastIso) - Date.parse(a.lastIso))
    .slice(0, limit);
}

async function fetchTopicWithReplies(tid: string): Promise<{ topic: SsrTopic; replies: SsrReply[] } | null> {
  const base = firestoreBaseUrl();
  if (!base) return null;
  const [tDoc, rData] = await Promise.all([
    fetchJsonWithTimeout(`${base}/topics/${encodeURIComponent(tid)}`) as Promise<FsDoc | null>,
    fetchJsonWithTimeout(`${base}:runQuery`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        structuredQuery: {
          from: [{ collectionId: "replies" }],
          where: {
            fieldFilter: {
              field: { fieldPath: "topicId" },
              op: "EQUAL",
              value: { stringValue: tid },
            },
          },
          limit: 50,
        },
      }),
    }) as Promise<Array<{ document?: FsDoc }> | null>,
  ]);

  if (!tDoc || !tDoc.fields) return null;
  const topic = parseTopicDoc(tDoc);
  if (!topic) return null;

  const replies = Array.isArray(rData)
    ? rData
        .map((row) => (row.document ? parseReplyDoc(row.document) : null))
        .filter((r): r is SsrReply => Boolean(r && !r.hidden && r.excerpt))
        .sort((a, b) => Date.parse(a.createdIso) - Date.parse(b.createdIso))
    : [];

  return { topic, replies };
}

async function fetchPublicProfile(username: string): Promise<SsrProfile | null> {
  const base = firestoreBaseUrl();
  if (!base) return null;
  const qData = (await fetchJsonWithTimeout(`${base}:runQuery`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      structuredQuery: {
        from: [{ collectionId: "profiles" }],
        where: {
          fieldFilter: {
            field: { fieldPath: "username" },
            op: "EQUAL",
            value: { stringValue: username },
          },
        },
        limit: 1,
      },
    }),
  })) as Array<{ document?: FsDoc }> | null;

  const doc = Array.isArray(qData) && qData[0]?.document ? qData[0].document : null;
  if (!doc || !doc.fields) return null;
  const f = doc.fields;
  const vis = String(f.settings?.mapValue?.fields?.profileVisibility?.stringValue || "public");
  return {
    username: fsStr(f, "username", username),
    displayName: fsStr(f, "displayName"),
    headline: fsStr(f, "headline"),
    bio: fsStr(f, "bio"),
    location: fsStr(f, "location"),
    joined: fsStr(f, "joined"),
    topicsCount: fsNum(f, "topicsCount", 0),
    repliesCount: fsNum(f, "repliesCount", 0),
    visibility: vis,
  };
}

let _indexTemplate: { mtimeMs: number; html: string } = { mtimeMs: 0, html: "" };
function getIndexHtmlTemplate(): string {
  const p = path.join(ROOT, "index.html");
  const st = fs.statSync(p);
  if (_indexTemplate.html && _indexTemplate.mtimeMs === st.mtimeMs) {
    return _indexTemplate.html;
  }
  const html = fs.readFileSync(p, "utf8");
  _indexTemplate = { mtimeMs: st.mtimeMs, html };
  return html;
}

function sendCompressedText(
  req: Request,
  res: Response,
  status: number,
  contentType: string,
  body: string | Buffer,
  cacheControl: string
) {
  const buf = typeof body === "string" ? Buffer.from(body, "utf8") : body;
  const etag = `"${crypto.createHash("sha1").update(buf).digest("hex").slice(0, 16)}"`;
  res.setHeader("Cache-Control", cacheControl);
  res.setHeader("ETag", etag);
  res.setHeader("Vary", "Accept-Encoding");
  res.type(contentType);

  if (req.headers["if-none-match"] === etag) {
    return res.status(304).end();
  }

  const acceptEnc = String(req.headers["accept-encoding"] || "");
  if (buf.length >= 1024 && /\bgzip\b/i.test(acceptEnc)) {
    zlib.gzip(buf, (err, zipped) => {
      if (err) {
        return res.status(status).send(buf);
      }
      res.setHeader("Content-Encoding", "gzip");
      return res.status(status).send(zipped);
    });
    return;
  }
  return res.status(status).send(buf);
}

function buildHeadInjection(opts: {
  title: string;
  description: string;
  canonicalUrl: string;
  robots: string;
  ogType: string;
  ogImage: string;
  extraMeta?: string;
  jsonLd: unknown;
}): string {
  return [
    `<title>${escapeHtml(opts.title)}</title>`,
    `<meta name="description" content="${escapeHtml(opts.description)}">`,
    `<meta name="robots" content="${escapeHtml(opts.robots)}">`,
    `<meta name="theme-color" content="#0b5a34">`,
    `<link rel="icon" type="image/png" href="/assets/poskoin-logo.png">`,
    `<link rel="canonical" href="${escapeHtml(opts.canonicalUrl)}">`,
    `<meta property="og:type" content="${escapeHtml(opts.ogType)}">`,
    `<meta property="og:site_name" content="POSKO">`,
    `<meta property="og:locale" content="id_ID">`,
    `<meta property="og:title" content="${escapeHtml(opts.title)}">`,
    `<meta property="og:description" content="${escapeHtml(opts.description)}">`,
    `<meta property="og:url" content="${escapeHtml(opts.canonicalUrl)}">`,
    `<meta property="og:image" content="${escapeHtml(opts.ogImage)}">`,
    `<meta property="og:image:type" content="image/jpeg">`,
    `<meta property="og:image:width" content="1200">`,
    `<meta property="og:image:height" content="630">`,
    `<meta property="og:image:alt" content="${escapeHtml(opts.title)}">`,
    `<meta name="twitter:card" content="summary_large_image">`,
    `<meta name="twitter:title" content="${escapeHtml(opts.title)}">`,
    `<meta name="twitter:description" content="${escapeHtml(opts.description)}">`,
    `<meta name="twitter:image" content="${escapeHtml(opts.ogImage)}">`,
    opts.extraMeta || "",
    `<script type="application/ld+json" id="posko-ld">${safeJsonLd(opts.jsonLd)}</script>`,
  ]
    .filter(Boolean)
    .join("\n");
}

function renderSsrPage(
  req: Request,
  res: Response,
  opts: {
    status?: number;
    title: string;
    description: string;
    canonicalPath: string;
    robots?: string;
    ogType?: string;
    extraMeta?: string;
    jsonLd: unknown;
    ssrViewHtml: string;
    cacheControl?: string;
  }
) {
  const base = resolveBaseUrl(req);
  const canonicalUrl = `${base}${opts.canonicalPath}`;
  const ogImage = `${base}/assets/og-posko.jpg`;
  const tpl = getIndexHtmlTemplate();

  const headTags = buildHeadInjection({
    title: opts.title,
    description: opts.description,
    canonicalUrl,
    robots: opts.robots || "index, follow",
    ogType: opts.ogType || "website",
    ogImage,
    extraMeta: opts.extraMeta,
    jsonLd: opts.jsonLd,
  });

  // Replace the SEO block between <meta name="viewport"...> and <link rel="preconnect"...>
  let html = tpl.replace(
    /<title>[\s\S]*?<script type="application\/ld\+json" id="posko-ld">[\s\S]*?<\/script>/i,
    headTags
  );
  html = html.replace('<div id="view"></div>', `<div id="view">${opts.ssrViewHtml}</div>`);

  sendCompressedText(
    req,
    res,
    opts.status || 200,
    "text/html; charset=utf-8",
    html,
    opts.cacheControl || "public, max-age=60, stale-while-revalidate=120"
  );
}

function formatIdDate(iso: string): string {
  const ts = Date.parse(iso);
  if (!ts) return "";
  try {
    return new Date(ts).toLocaleDateString("id-ID", { day: "numeric", month: "short", year: "numeric" });
  } catch {
    return iso.slice(0, 10);
  }
}

/* ---------- Compressed Static Assets & Favicon ---------- */
const _assetCache = new Map<string, { mtimeMs: number; buf: Buffer; mime: string }>();
const GZIP_ASSETS: Record<string, string> = {
  "/assets/app.css": "text/css; charset=utf-8",
  "/assets/app.js": "application/javascript; charset=utf-8",
  "/assets/firebase-client.js": "application/javascript; charset=utf-8",
};

app.get(Object.keys(GZIP_ASSETS), (req, res, next) => {
  const mime = GZIP_ASSETS[req.path];
  if (!mime) return next();
  const fullPath = path.join(ROOT, req.path.replace(/^\/+/, ""));
  try {
    const st = fs.statSync(fullPath);
    let cached = _assetCache.get(req.path);
    if (!cached || cached.mtimeMs !== st.mtimeMs) {
      cached = { mtimeMs: st.mtimeMs, buf: fs.readFileSync(fullPath), mime };
      _assetCache.set(req.path, cached);
    }
    return sendCompressedText(req, res, 200, mime, cached.buf, "public, max-age=300, stale-while-revalidate=3600");
  } catch {
    return next();
  }
});

app.use(
  "/assets",
  express.static(path.join(ROOT, "assets"), {
    maxAge: "1h",
    etag: true,
  })
);

app.get("/favicon.ico", (_req, res) => {
  res.setHeader("Cache-Control", "public, max-age=86400");
  res.sendFile(path.join(ROOT, "assets", "poskoin-logo.png"));
});

app.get("/gdirect-ss.jpg", (_req, res) => {
  res.setHeader("Cache-Control", "public, max-age=3600");
  res.sendFile(path.join(ROOT, "gdirect-ss.jpg"));
});

/* ---------- Robots.txt & Dynamic Sitemap.xml ---------- */
app.get("/robots.txt", (req, res) => {
  const base = resolveBaseUrl(req);
  const txt = [
    "User-agent: *",
    "Allow: /",
    "Disallow: /api/",
    "",
    `Sitemap: ${base}/sitemap.xml`,
    "",
  ].join("\n");
  sendCompressedText(req, res, 200, "text/plain; charset=utf-8", txt, "public, max-age=3600");
});

const _sitemapCache = new Map<string, { at: number; xml: string }>();
app.get("/sitemap.xml", async (req, res) => {
  const base = resolveBaseUrl(req);
  const cached = _sitemapCache.get(base);
  if (cached && Date.now() - cached.at < 180_000) {
    return sendCompressedText(req, res, 200, "application/xml; charset=utf-8", cached.xml, "public, max-age=300, stale-while-revalidate=600");
  }

  const [nodes, topics] = await Promise.all([fetchAllNodes(), fetchLatestPublicTopics(200)]);
  const urls: Array<{ loc: string; lastmod?: string; changefreq: string; priority: string }> = [
    { loc: `${base}/`, changefreq: "hourly", priority: "1.0" },
    { loc: `${base}/peringkat`, changefreq: "daily", priority: "0.7" },
    { loc: `${base}/dokumen`, changefreq: "weekly", priority: "0.6" },
    { loc: `${base}/tentang`, changefreq: "monthly", priority: "0.6" },
  ];

  for (const n of nodes) {
    urls.push({
      loc: `${base}/p/${encodeURIComponent(n.id)}`,
      lastmod: n.updatedIso ? n.updatedIso.slice(0, 10) : undefined,
      changefreq: "daily",
      priority: "0.8",
    });
  }

  for (const t of topics) {
    const lm = t.updatedIso || t.lastIso || t.createdIso;
    urls.push({
      loc: `${base}/t/${encodeURIComponent(t.id)}`,
      lastmod: lm ? new Date(lm).toISOString() : undefined,
      changefreq: "daily",
      priority: "0.9",
    });
  }

  const xml =
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n` +
    urls
      .map(
        (u) =>
          `  <url><loc>${escapeHtml(u.loc)}</loc>${u.lastmod ? `<lastmod>${escapeHtml(u.lastmod)}</lastmod>` : ""}<changefreq>${u.changefreq}</changefreq><priority>${u.priority}</priority></url>`
      )
      .join("\n") +
    `\n</urlset>\n`;

  _sitemapCache.set(base, { at: Date.now(), xml });
  sendCompressedText(req, res, 200, "application/xml; charset=utf-8", xml, "public, max-age=300, stale-while-revalidate=600");
});

/* ---------- Crawler-Friendly SSR Routes ---------- */
app.get(["/", "/index.html"], async (req, res) => {
  const base = resolveBaseUrl(req);
  const [topics, nodes] = await Promise.all([fetchLatestPublicTopics(15), fetchAllNodes()]);
  const nodeMap = new Map(nodes.map((n) => [n.id, n.name]));

  const listHtml = topics.length
    ? topics
        .map(
          (t) => `<article class="cell">
            <div style="min-width:0;flex:1">
              <a class="topic-title" href="/t/${encodeURIComponent(t.id)}">${escapeHtml(t.title)}</a>
              <div class="meta">
                <a class="node-tag" href="/p/${encodeURIComponent(t.node)}">${escapeHtml(nodeMap.get(t.node) || t.node)}</a>
                · oleh <a href="/u/${encodeURIComponent(t.author)}"><b>@${escapeHtml(t.author)}</b></a>
                · <time datetime="${escapeHtml(t.lastIso)}">${escapeHtml(formatIdDate(t.lastIso))}</time>
                · ${t.views} dilihat
              </div>
              ${t.excerpt ? `<p class="muted" style="margin:4px 0 0">${escapeHtml(truncateText(t.excerpt, 140))}</p>` : ""}
            </div>
            <div class="count">${t.replyCount}</div>
          </article>`
        )
        .join("")
    : `<div class="cell muted">Memuat topik diskusi warga POSKO…</div>`;

  const ssrViewHtml = `<div class="box">
    <div class="head"><h1 class="topic-h1" style="margin:0;font-size:16px">Diskusi Terbaru Warga POSKO</h1></div>
    ${listHtml}
  </div>`;

  const jsonLd = {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "Organization",
        name: "POSKO",
        alternateName: "Pusat Obrolan & Sharing Komunitas Online",
        url: `${base}/`,
        logo: `${base}/assets/og-posko.jpg`,
      },
      {
        "@type": "WebSite",
        name: "POSKO",
        url: `${base}/`,
        inLanguage: "id-ID",
        potentialAction: {
          "@type": "SearchAction",
          target: `${base}/#/search?q={search_term_string}`,
          "query-input": "required name=search_term_string",
        },
      },
      {
        "@type": "ItemList",
        name: "Diskusi Terbaru POSKO",
        itemListElement: topics.slice(0, 10).map((t, idx) => ({
          "@type": "ListItem",
          position: idx + 1,
          url: `${base}/t/${encodeURIComponent(t.id)}`,
          name: t.title,
        })),
      },
    ],
  };

  renderSsrPage(req, res, {
    title: "POSKO — Pusat Obrolan & Sharing Komunitas Online",
    description: "Forum warga Indonesia untuk berdiskusi, tanya jawab Q&A, poling opini, dan berbagi wawasan di berbagai Pos Jaga POSKO.",
    canonicalPath: "/",
    ogType: "website",
    jsonLd,
    ssrViewHtml,
    cacheControl: "public, max-age=60, stale-while-revalidate=120",
  });
});

app.get("/t/:id", async (req, res) => {
  const tid = String(req.params.id || "").trim();
  const base = resolveBaseUrl(req);
  const [data, nodes] = await Promise.all([fetchTopicWithReplies(tid), fetchAllNodes()]);
  const nodeMap = new Map(nodes.map((n) => [n.id, n.name]));

  if (!data || data.topic.hidden) {
    return renderSsrPage(req, res, {
      status: 404,
      title: "Topik Tidak Ditemukan — POSKO",
      description: "Topik diskusi tidak ditemukan atau telah disembunyikan oleh moderator POSKO.",
      canonicalPath: `/t/${encodeURIComponent(tid)}`,
      robots: "noindex, nofollow",
      jsonLd: { "@context": "https://schema.org", "@type": "WebPage", name: "Topik Tidak Ditemukan" },
      ssrViewHtml: `<div class="box"><div class="body"><h1>Topik tidak ditemukan</h1><p class="muted">Topik mungkin sudah dihapus atau disembunyikan. <a href="/">Kembali ke Beranda POSKO</a>.</p></div></div>`,
      cacheControl: "no-store",
    });
  }

  const { topic: t, replies } = data;
  const nodeName = nodeMap.get(t.node) || t.node;
  const topicUrl = `${base}/t/${encodeURIComponent(t.id)}`;
  const descSource = t.excerpt
    ? `${t.excerpt} — Diskusi di Pos ${nodeName} oleh @${t.author}.`
    : `Diskusi "${t.title}" oleh @${t.author} di Pos ${nodeName} forum warga POSKO.`;
  const description = truncateText(descSource, 158);
  const title = `${truncateText(t.title, 62)} — POSKO`;

  const bodyParagraphs = t.excerpt
    ? t.excerpt
        .split(/\n+/)
        .filter(Boolean)
        .slice(0, 10)
        .map((p) => `<p>${escapeHtml(p)}</p>`)
        .join("")
    : "";

  const repliesHtml = replies.length
    ? `<section class="box" aria-label="Balasan warga">
        <div class="head"><b>${replies.length} Balasan</b></div>
        ${replies
          .slice(0, 25)
          .map(
            (r) => `<article class="cell">
              <div style="min-width:0;flex:1">
                <div class="meta"><a href="/u/${encodeURIComponent(r.author)}"><b>@${escapeHtml(r.author)}</b></a> · <time datetime="${escapeHtml(r.createdIso)}">${escapeHtml(formatIdDate(r.createdIso))}</time>${t.solutionReplyId === r.id ? " · Jawaban Terbaik" : ""}</div>
                <p style="margin:6px 0 0">${escapeHtml(r.excerpt)}</p>
              </div>
            </article>`
          )
          .join("")}
      </section>`
    : "";

  const ssrViewHtml = `
    <article class="box">
      <div class="head">
        <nav class="muted" aria-label="Breadcrumb" style="margin-bottom:6px">
          <a href="/">Beranda</a> › <a href="/p/${encodeURIComponent(t.node)}">${escapeHtml(nodeName)}</a>
        </nav>
        <h1 class="topic-h1">${escapeHtml(t.title)}</h1>
        <div class="meta">
          Oleh <a href="/u/${encodeURIComponent(t.author)}"><b>@${escapeHtml(t.author)}</b></a>
          · <time datetime="${escapeHtml(t.createdIso)}">${escapeHtml(formatIdDate(t.createdIso))}</time>
          · ${t.views} dilihat · ${t.replyCount} balasan
        </div>
      </div>
      <div class="body post-body">${bodyParagraphs || `<p>${escapeHtml(t.title)}</p>`}</div>
    </article>
    ${repliesHtml}`;

  const acceptedReply = t.solutionReplyId ? replies.find((r) => r.id === t.solutionReplyId) : undefined;
  const jsonLd = t.isQuestion
    ? {
        "@context": "https://schema.org",
        "@type": "QAPage",
        mainEntity: {
          "@type": "Question",
          name: t.title,
          text: t.excerpt || t.title,
          answerCount: replies.length,
          dateCreated: t.createdIso,
          author: { "@type": "Person", name: `@${t.author}`, url: `${base}/u/${encodeURIComponent(t.author)}` },
          ...(acceptedReply
            ? {
                acceptedAnswer: {
                  "@type": "Answer",
                  text: acceptedReply.excerpt,
                  dateCreated: acceptedReply.createdIso,
                  url: `${topicUrl}#rep-${acceptedReply.id}`,
                  author: { "@type": "Person", name: `@${acceptedReply.author}`, url: `${base}/u/${encodeURIComponent(acceptedReply.author)}` },
                },
              }
            : {}),
          ...(replies.length && !acceptedReply
            ? {
                suggestedAnswer: replies.slice(0, 3).map((r) => ({
                  "@type": "Answer",
                  text: r.excerpt,
                  dateCreated: r.createdIso,
                  author: { "@type": "Person", name: `@${r.author}` },
                })),
              }
            : {}),
        },
      }
    : {
        "@context": "https://schema.org",
        "@type": "DiscussionForumPosting",
        headline: t.title,
        articleBody: t.excerpt || t.title,
        url: topicUrl,
        datePublished: t.createdIso,
        dateModified: t.updatedIso || t.lastIso,
        inLanguage: "id-ID",
        author: { "@type": "Person", name: `@${t.author}`, url: `${base}/u/${encodeURIComponent(t.author)}` },
        interactionStatistic: [
          {
            "@type": "InteractionCounter",
            interactionType: "https://schema.org/CommentAction",
            userInteractionCount: t.replyCount,
          },
          {
            "@type": "InteractionCounter",
            interactionType: "https://schema.org/ViewAction",
            userInteractionCount: t.views,
          },
        ],
        comment: replies.slice(0, 8).map((r) => ({
          "@type": "Comment",
          text: r.excerpt,
          dateCreated: r.createdIso,
          author: { "@type": "Person", name: `@${r.author}` },
        })),
      };

  const extraMeta = [
    `<meta property="article:published_time" content="${escapeHtml(t.createdIso)}">`,
    `<meta property="article:modified_time" content="${escapeHtml(t.updatedIso || t.lastIso)}">`,
    `<meta property="article:section" content="${escapeHtml(nodeName)}">`,
  ].join("\n");

  renderSsrPage(req, res, {
    title,
    description,
    canonicalPath: `/t/${encodeURIComponent(t.id)}`,
    ogType: "article",
    extraMeta,
    jsonLd,
    ssrViewHtml,
    cacheControl: "public, max-age=120, stale-while-revalidate=300",
  });
});

app.get("/p/:id", async (req, res) => {
  const nodeId = String(req.params.id || "").trim();
  const base = resolveBaseUrl(req);
  const [nodes, topics] = await Promise.all([fetchAllNodes(), fetchTopicsByNode(nodeId, 25)]);
  const node = nodes.find((n) => n.id === nodeId) || { id: nodeId, name: nodeId, desc: "", topicsCount: topics.length, updatedIso: "" };

  const description = truncateText(
    `${node.desc || `Diskusi warga di Pos Jaga ${node.name}.`} Ikuti obrolan, tanya jawab, dan poling terbaru di Pos ${node.name} POSKO.`,
    158
  );

  const listHtml = topics.length
    ? topics
        .map(
          (t) => `<article class="cell">
            <div style="min-width:0;flex:1">
              <a class="topic-title" href="/t/${encodeURIComponent(t.id)}">${escapeHtml(t.title)}</a>
              <div class="meta">oleh <a href="/u/${encodeURIComponent(t.author)}"><b>@${escapeHtml(t.author)}</b></a> · <time datetime="${escapeHtml(t.lastIso)}">${escapeHtml(formatIdDate(t.lastIso))}</time></div>
            </div>
            <div class="count">${t.replyCount}</div>
          </article>`
        )
        .join("")
    : `<div class="cell muted">Belum ada topik di Pos ${escapeHtml(node.name)}.</div>`;

  const ssrViewHtml = `<div class="box">
    <div class="head">
      <nav class="muted" style="margin-bottom:4px"><a href="/">Beranda</a> › Pos Jaga</nav>
      <h1 class="topic-h1" style="margin:0">${escapeHtml(node.name)}</h1>
      ${node.desc ? `<p class="muted" style="margin:4px 0 0">${escapeHtml(node.desc)}</p>` : ""}
    </div>
    ${listHtml}
  </div>`;

  const jsonLd = {
    "@context": "https://schema.org",
    "@type": "CollectionPage",
    name: `${node.name} — Pos Jaga POSKO`,
    description,
    url: `${base}/p/${encodeURIComponent(nodeId)}`,
    mainEntity: {
      "@type": "ItemList",
      itemListElement: topics.slice(0, 15).map((t, idx) => ({
        "@type": "ListItem",
        position: idx + 1,
        url: `${base}/t/${encodeURIComponent(t.id)}`,
        name: t.title,
      })),
    },
  };

  renderSsrPage(req, res, {
    title: `${node.name} — Pos Jaga POSKO`,
    description,
    canonicalPath: `/p/${encodeURIComponent(nodeId)}`,
    jsonLd,
    ssrViewHtml,
    cacheControl: "public, max-age=120, stale-while-revalidate=300",
  });
});

app.get("/u/:username", async (req, res) => {
  const uname = String(req.params.username || "").trim();
  const base = resolveBaseUrl(req);
  const profile = await fetchPublicProfile(uname);

  if (!profile || profile.visibility === "members") {
    return renderSsrPage(req, res, {
      status: profile ? 200 : 404,
      title: `@${uname} — Profil Warga POSKO`,
      description: `Profil warga @${uname} di komunitas POSKO.`,
      canonicalPath: `/u/${encodeURIComponent(uname)}`,
      robots: "noindex, nofollow",
      jsonLd: { "@context": "https://schema.org", "@type": "WebPage", name: `Profil @${uname}` },
      ssrViewHtml: `<div class="box"><div class="body"><h1>@${escapeHtml(uname)}</h1><p class="muted">${profile ? "Profil warga ini hanya terlihat untuk warga yang masuk." : "Profil warga tidak ditemukan."}</p></div></div>`,
      cacheControl: "public, max-age=60",
    });
  }

  const label = profile.displayName ? `${profile.displayName} (@${profile.username})` : `@${profile.username}`;
  const description = truncateText(
    profile.bio || profile.headline || `Profil @${profile.username} di POSKO — ${profile.topicsCount} topik dan ${profile.repliesCount} balasan.`,
    158
  );

  const jsonLd = {
    "@context": "https://schema.org",
    "@type": "ProfilePage",
    mainEntity: {
      "@type": "Person",
      name: profile.displayName || profile.username,
      alternateName: `@${profile.username}`,
      description,
      url: `${base}/u/${encodeURIComponent(profile.username)}`,
    },
  };

  const ssrViewHtml = `<article class="box">
    <div class="head">
      <h1 class="topic-h1" style="margin:0">${escapeHtml(label)}</h1>
      <div class="meta">${profile.topicsCount} topik · ${profile.repliesCount} balasan · Bergabung ${escapeHtml(profile.joined || "-")}</div>
    </div>
    <div class="body">
      ${profile.headline ? `<p><b>${escapeHtml(profile.headline)}</b></p>` : ""}
      <p>${escapeHtml(profile.bio || "Warga aktif komunitas POSKO.")}</p>
    </div>
  </article>`;

  renderSsrPage(req, res, {
    title: `${label} — POSKO`,
    description,
    canonicalPath: `/u/${encodeURIComponent(profile.username)}`,
    ogType: "profile",
    jsonLd,
    ssrViewHtml,
    cacheControl: "public, max-age=120, stale-while-revalidate=300",
  });
});

app.get(["/peringkat", "/leaderboard"], (req, res) => {
  const base = resolveBaseUrl(req);
  const title = "Peringkat Warga Aktif & Statistik Forum — POSKO";
  const description = "Lihat kontributor teratas, kolektor POSKOIN, dan warga dengan streak absen harian terpanjang di komunitas POSKO.";
  renderSsrPage(req, res, {
    title,
    description,
    canonicalPath: "/peringkat",
    jsonLd: { "@context": "https://schema.org", "@type": "WebPage", name: title, description, url: `${base}/peringkat` },
    ssrViewHtml: `<div class="box"><div class="head"><h1 class="topic-h1" style="margin:0">Papan Peringkat &amp; Statistik POSKO</h1></div><div class="body"><p class="muted">${escapeHtml(description)}</p></div></div>`,
    cacheControl: "public, max-age=180",
  });
});

app.get("/dokumen", (req, res) => {
  const base = resolveBaseUrl(req);
  const title = "Panduan Forum & Sistem POSKOIN — Dokumen POSKO";
  const description = "Pelajari aturan komunitas POSKO, cara kerja POSKOIN dan absen harian, fitur poling, Q&A Jawaban Terbaik, serta blok konten [jual].";
  const jsonLd = {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: [
      {
        "@type": "Question",
        name: "Apa itu POSKOIN (POSK)?",
        acceptedAnswer: {
          "@type": "Answer",
          text: "POSKOIN adalah koin internal komunitas POSKO dari bonus pendaftaran (+20 POSK), absen harian (+2 hingga +10 POSK), membuat topik (+5 POSK), balasan (+2 POSK), serta Jawaban Terbaik (+5 POSK).",
        },
      },
      {
        "@type": "Question",
        name: "Bagaimana cara kerja Q&A dan Poling di POSKO?",
        acceptedAnswer: {
          "@type": "Answer",
          text: "Pembuat topik dapat menandai topik sebagai pertanyaan Q&A dan memilih satu balasan terbaik, serta menambahkan poling 2 sampai 6 pilihan saat membuat topik.",
        },
      },
    ],
    url: `${base}/dokumen`,
  };
  renderSsrPage(req, res, {
    title,
    description,
    canonicalPath: "/dokumen",
    jsonLd,
    ssrViewHtml: `<article class="box doc"><div class="head"><h1 class="topic-h1" style="margin:0">Panduan Forum POSKO</h1></div><div class="doc-body"><p>${escapeHtml(description)}</p></div></article>`,
    cacheControl: "public, max-age=300",
  });
});

app.get(["/tentang", "/about"], (req, res) => {
  const base = resolveBaseUrl(req);
  const title = "Tentang POSKO — Pusat Obrolan & Sharing Komunitas Online";
  const description = "Mengenal POSKO, forum diskusi warga Indonesia yang dibagi ke dalam Pos Jaga tematik dengan Q&A, poling, pesan langsung, dan POSKOIN.";
  renderSsrPage(req, res, {
    title,
    description,
    canonicalPath: "/tentang",
    jsonLd: { "@context": "https://schema.org", "@type": "AboutPage", name: title, description, url: `${base}/tentang` },
    ssrViewHtml: `<article class="box doc"><div class="head"><h1 class="topic-h1" style="margin:0">Tentang POSKO</h1></div><div class="doc-body"><p>${escapeHtml(description)}</p></div></article>`,
    cacheControl: "public, max-age=300",
  });
});

/* ---------- SPA Fallback (utility/unknown routes marked noindex) ---------- */
app.use((req, res) => {
  if (req.method !== "GET" && req.method !== "HEAD") {
    return res.status(405).end();
  }
  return renderSsrPage(req, res, {
    title: "POSKO — Pusat Obrolan & Sharing Komunitas Online",
    description: "Forum warga Indonesia untuk berdiskusi, tanya jawab Q&A, poling opini, dan berbagi wawasan di berbagai Pos Jaga POSKO.",
    canonicalPath: "/",
    robots: "noindex, nofollow",
    jsonLd: { "@context": "https://schema.org", "@type": "WebSite", name: "POSKO" },
    ssrViewHtml: `<div class="box"><div class="body muted">Memuat halaman POSKO…</div></div>`,
    cacheControl: "no-store",
  });
});

app.listen(PORT, "0.0.0.0", () => {
  console.log(`POSKO server listening on http://0.0.0.0:${PORT}`);
});
