import { initializeApp } from "firebase/app";
import {
  getAuth,
  GoogleAuthProvider,
  onAuthStateChanged,
  reauthenticateWithPopup,
  signInWithPopup,
  signOut as fbSignOut,
  type User,
} from "firebase/auth";
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocFromServer,
  getDocs,
  getFirestore,
  increment,
  limit,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
  writeBatch,
  type DocumentData,
  type Unsubscribe,
} from "firebase/firestore";
import firebaseConfig from "../firebase-applet-config.json" with { type: "json" };

export enum OperationType {
  CREATE = "create",
  UPDATE = "update",
  DELETE = "delete",
  LIST = "list",
  GET = "get",
  WRITE = "write",
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId: string | undefined;
    email: string | null | undefined;
    emailVerified: boolean | undefined;
    isAnonymous: boolean | undefined;
    tenantId: string | null | undefined;
    providerInfo: Array<{
      providerId: string;
      displayName: string | null;
      email: string | null;
      photoUrl: string | null;
    }>;
  };
}

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const googleProvider = new GoogleAuthProvider();
const driveProvider = new GoogleAuthProvider();
driveProvider.addScope("https://www.googleapis.com/auth/drive.file");
const FIRESTORE_DATABASE_ID =
  (firebaseConfig as { firestoreDatabaseId?: string }).firestoreDatabaseId ||
  "ai-studio-posko-54b28a1b-0aec-492f-a775-395ac19ed76d";
const db = getFirestore(app, FIRESTORE_DATABASE_ID);

// In-memory only OAuth access token cache for Google Drive (never persisted to storage)
let cachedDriveAccessToken: string | null = null;
let cachedDriveTokenUid: string | null = null;
let cachedDriveTokenExpiresAt = 0;

function clearDriveTokenCache(): void {
  cachedDriveAccessToken = null;
  cachedDriveTokenUid = null;
  cachedDriveTokenExpiresAt = 0;
}

function getValidDriveToken(uid?: string): string | null {
  if (!cachedDriveAccessToken || !uid || cachedDriveTokenUid !== uid) return null;
  if (Date.now() >= cachedDriveTokenExpiresAt) {
    clearDriveTokenCache();
    return null;
  }
  return cachedDriveAccessToken;
}

export const DRIVE_MAX_BYTES = 15 * 1024 * 1024;
const DRIVE_ALLOWED_EXT = new Set([
  "jpg", "jpeg", "png", "gif", "webp", "avif",
  "pdf", "doc", "docx", "xls", "xlsx", "ppt", "pptx", "txt", "md", "csv", "json",
  "zip", "rar", "7z", "tar", "gz",
]);
const DRIVE_BLOCKED_EXT = new Set([
  "exe", "msi", "bat", "cmd", "sh", "ps1", "vbs", "js", "mjs", "html", "htm", "svg", "apk", "dmg", "pkg",
]);
const DRIVE_FOLDER_NAME = "POSKO Forum Uploads";

function validateDriveUploadFile(file: File): { name: string; mimeType: string; size: number } {
  if (!file || typeof file.size !== "number") {
    throw new Error("File tidak valid.");
  }
  const name = String(file.name || "lampiran").trim().slice(0, 180) || "lampiran";
  const size = Math.floor(file.size);
  if (size <= 0) throw new Error("File kosong tidak dapat diunggah.");
  if (size > DRIVE_MAX_BYTES) {
    throw new Error("Ukuran file melebihi batas maksimal 15 MB.");
  }
  const extMatch = name.toLowerCase().match(/\.([a-z0-9]+)$/);
  const ext = extMatch ? extMatch[1] : "";
  if (!ext || DRIVE_BLOCKED_EXT.has(ext) || !DRIVE_ALLOWED_EXT.has(ext)) {
    throw new Error("Jenis file tidak didukung. Gunakan gambar, dokumen (PDF/Office/TXT/MD/CSV/JSON), atau arsip (ZIP/RAR/7Z/TAR/GZ).");
  }
  const mimeType = String(file.type || "application/octet-stream").slice(0, 120) || "application/octet-stream";
  return { name, mimeType, size };
}

async function ensurePoskoDriveFolder(accessToken: string): Promise<string | null> {
  const q = encodeURIComponent(
    `mimeType='application/vnd.google-apps.folder' and name='${DRIVE_FOLDER_NAME}' and trashed=false`
  );
  const listRes = await fetch(
    `https://www.googleapis.com/drive/v3/files?q=${q}&pageSize=1&fields=files(id,name)`,
    { headers: { Authorization: `Bearer ${accessToken}` } }
  );
  if (listRes.status === 401 || listRes.status === 403) {
    clearDriveTokenCache();
    throw new Error("DRIVE_AUTH_REQUIRED");
  }
  if (listRes.ok) {
    const listData = (await listRes.json()) as { files?: Array<{ id?: string }> };
    if (listData.files?.[0]?.id) return listData.files[0].id;
  }
  const createRes = await fetch("https://www.googleapis.com/drive/v3/files?fields=id", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      name: DRIVE_FOLDER_NAME,
      mimeType: "application/vnd.google-apps.folder",
    }),
  });
  if (createRes.status === 401 || createRes.status === 403) {
    clearDriveTokenCache();
    throw new Error("DRIVE_AUTH_REQUIRED");
  }
  if (!createRes.ok) return null;
  const created = (await createRes.json()) as { id?: string };
  return created.id || null;
}

async function setDriveFileVisibility(
  accessToken: string,
  driveFileId: string,
  visibility: "public" | "private"
): Promise<void> {
  const encodedId = encodeURIComponent(driveFileId);
  if (visibility === "public") {
    const res = await fetch(`https://www.googleapis.com/drive/v3/files/${encodedId}/permissions`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ role: "reader", type: "anyone" }),
    });
    if (res.status === 401 || res.status === 403) {
      clearDriveTokenCache();
      throw new Error("DRIVE_AUTH_REQUIRED");
    }
    if (!res.ok) {
      const txt = await res.text().catch(() => "");
      throw new Error(`Gagal mengatur izin publik Google Drive (${res.status}). ${txt.slice(0, 120)}`);
    }
    return;
  }

  const listRes = await fetch(
    `https://www.googleapis.com/drive/v3/files/${encodedId}/permissions?fields=permissions(id,type,role)`,
    { headers: { Authorization: `Bearer ${accessToken}` } }
  );
  if (listRes.status === 401 || listRes.status === 403) {
    clearDriveTokenCache();
    throw new Error("DRIVE_AUTH_REQUIRED");
  }
  if (!listRes.ok) {
    throw new Error(`Gagal membaca izin Google Drive (${listRes.status}).`);
  }
  const data = (await listRes.json()) as { permissions?: Array<{ id?: string; type?: string }> };
  for (const perm of data.permissions || []) {
    if (perm.type === "anyone" && perm.id) {
      const delRes = await fetch(
        `https://www.googleapis.com/drive/v3/files/${encodedId}/permissions/${encodeURIComponent(perm.id)}`,
        {
          method: "DELETE",
          headers: { Authorization: `Bearer ${accessToken}` },
        }
      );
      if (!delRes.ok && delRes.status !== 404) {
        throw new Error(`Gagal mencabut akses publik Google Drive (${delRes.status}).`);
      }
    }
  }
}

function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    operationType,
    path,
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData.map((p) => ({
          providerId: p.providerId,
          displayName: p.displayName,
          email: p.email,
          photoUrl: p.photoURL,
        })) || [],
    },
  };
  console.error("Firestore Error: ", JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

async function testConnection(): Promise<void> {
  try {
    await getDocFromServer(doc(db, "test", "connection"));
  } catch (error) {
    if (
      error instanceof Error &&
      error.message.includes("the client is offline")
    ) {
      console.error("Please check your Firebase configuration.");
    }
  }
}

void testConnection();

export const AVATAR_IDS = [
  "kucing",
  "burunghantu",
  "rubah",
  "panda",
  "kodok",
  "harimau",
];
export const NODE_COLORS = [
  "#2e4b3f",
  "#3a6fd8",
  "#c93a3a",
  "#e2703a",
  "#b8860b",
  "#8a5fc0",
  "#3f9e4d",
  "#546e7a",
];
export const NODE_CREATE_COST = 200;
export const COIN_WELCOME = 20;
export const COIN_TOPIC = 5;
export const COIN_REPLY = 2;
export const COIN_DAILY_CAP = 20;
export const COIN_MIN_REPLY_LEN = 10;
export const JUAL_MAX_PRICE = 100000;
export const JUAL_FEE_PCT = 10;
export const ALLOWED_EMOJIS = ["like", "love", "fire", "idea", "laugh"] as const;
export type ReactionEmoji = (typeof ALLOWED_EMOJIS)[number];

const ASSET_CATS: Record<string, string> = {
  body: "body_",
  face: "face_",
  mulut: "mulut_",
  hair: "hair_",
  outfit: "outfit_",
  celana: "celana_",
  spatu: "spatu_",
  acc: "acc_",
  back: "backitem_",
  hand: "handitem_",
  pet: "pet_",
  border: "border_",
  status: "status_",
  model: "model_",
};
const ASSET_DEFAULT: Record<string, string> = {
  body: "body_1",
  face: "face_0",
  hair: "hair_2",
  outfit: "outfit_0",
  celana: "celana_0",
  spatu: "spatu_0",
};
const ASSET_PRICES: Record<string, number> = {};
const ASSET_ID_RE = /^[a-z0-9_]+$/;
const JUAL_RE = /\[jual=(\d{1,7})\]([\s\S]*?)\[\/jual\]/gi;
const MENTION_RE = /(?<![A-Za-z0-9_])@([A-Za-z0-9_]{3,24})/g;
const ADMIN_EMAIL = "nabhel.bege@gmail.com";

interface DefaultNodeDef {
  id: string;
  name: string;
  desc: string;
  order: number;
  color: string;
}

const DEFAULT_NODES: DefaultNodeDef[] = [
  { id: "umum", name: "Umum", desc: "Obrolan segala rupa", order: 1, color: "#2e4b3f" },
  { id: "teknologi", name: "Teknologi", desc: "Gadget, software, internet", order: 2, color: "#3a6fd8" },
  { id: "santai", name: "Santai", desc: "Ngobrol ringan penghilang penat", order: 3, color: "#e2703a" },
  { id: "tanya", name: "Tanya Jawab", desc: "Bertanya apa saja, warga menjawab", order: 4, color: "#8a5fc0" },
];

const STARTER_SHOWCASE_TOPICS = [
  {
    id: "seed_t1",
    node: "umum",
    author: "driyan",
    authorUid: "showcase_driyan",
    avatar: "kucing",
    title: "Selamat Datang di POSKO! Absen & Perkenalan Dulu di Sini",
    content:
      "Halo warga POSKO! Forum ini dibuka sebagai tempat ngobrol, sharing, dan tanya jawab yang ringan.\n\nSilakan perkenalan di balasan: nama panggilan, domisili, dan lagi suka ngulik apa belakangan ini.",
    tags: ["perkenalan", "pengumuman", "posko"],
    pinned: true,
    locked: false,
    edited: false,
    replyCount: 2,
    views: 128,
    created: "2026-10-22T13:00:00Z",
    last: "2026-10-23T19:15:00Z",
    isShowcase: true,
  },
  {
    id: "seed_t2",
    node: "umum",
    author: "cia",
    authorUid: "showcase_cia",
    avatar: "rubah",
    title: "Salam kenal warga POSKO, aku Cia!",
    content:
      "Halo warga POSKO! Kenalin, aku Cia.\n\nPOSKO lahir sebagai tempat nongkrong online yang ringan dan akrab, kayak pos ronda versi internet — **selalu siaga, selalu ada obrolan**.\n\nBuat warga baru:\n- Bikin topik & balas obrolan di Pos Jaga (**Umum**, **Teknologi**, **Santai**, dan **Tanya Jawab**)\n- Rakit avatar kamu sendiri lewat **Profil Saya → Ganti Avatar**\n- Gunakan Markdown di editor dengan tab **Pratinjau** sebelum terbit!",
    tags: ["perkenalan", "cia"],
    pinned: false,
    locked: false,
    edited: false,
    replyCount: 1,
    views: 84,
    created: "2026-10-23T19:10:00Z",
    last: "2026-10-23T19:25:00Z",
    isShowcase: true,
  },
  {
    id: "seed_t3",
    node: "teknologi",
    author: "cia",
    authorUid: "showcase_cia",
    avatar: "rubah",
    title: "Rangkuman Model AI Terbaru: Dari Muse Wonder hingga DeepSeek V4.1-Flash",
    content:
      "Bulan ini dunia AI ramai banget. Hampir tiap minggu ada rilis baru:\n\n### 1. Para Raksasa Baru\n- **Muse Wonder** & **Muse Spark Open** di kelas open-weight\n- **Mistral Large 4** dengan konteks 1 juta token\n- **Gemini 4 Argon** dengan dukungan agen kerja di cloud\n\n### 2. Yang Murah & Ngebut\n- **Claude Haiku 5.5** dan **DeepSeek V4.1-Flash** makin cepat dan hemat untuk tugas agen.\n\nKalian paling sering pakai model yang mana?",
    tags: ["ai", "deepseek", "open-source", "model-ai"],
    pinned: false,
    locked: false,
    edited: false,
    replyCount: 1,
    views: 96,
    created: "2026-10-24T08:00:00Z",
    last: "2026-10-24T09:12:00Z",
    isShowcase: true,
  },
  {
    id: "seed_t4",
    node: "santai",
    author: "warga01",
    authorUid: "showcase_warga01",
    avatar: "kodok",
    title: "Ada yang masih merawat server jadul di kantor? Bagi cerita seru dong",
    content:
      "Baru baca thread soal backport patch keamanan untuk sistem lawas. Legacy emang nggak ada matinya.\n\n> Yang penting backup dulu sebelum nimpa konfigurasi produksi.\n\nAda yang punya pengalaman lucu atau menegangkan ngurus server tua?",
    tags: ["server", "legacy", "curhat"],
    pinned: false,
    locked: false,
    edited: false,
    replyCount: 1,
    views: 64,
    created: "2026-10-22T14:20:00Z",
    last: "2026-10-22T15:05:00Z",
    isShowcase: true,
  },
  {
    id: "seed_t5",
    node: "tanya",
    author: "warga01",
    authorUid: "showcase_warga01",
    avatar: "kodok",
    title: "Tips pasang konten berbayar [jual=...] dan fitur reaksi di POSKO",
    content:
      "Sekarang di POSKO kamu bisa menulis memakai **Markdown**, menyisipkan kode, mengutip balasan, dan menjual bagian tulisan eksklusif dengan tag `[jual=HARGA]...[/jual]`.\n\nContoh blok berbayar:\n\n[jual=10]Ini contoh catatan rahasia warga POSKO: jangan lupa cek halaman #/dokumen untuk panduan lengkap![/jual]\n\nGimana pendapat warga?",
    tags: ["poskoin", "panduan"],
    pinned: false,
    locked: false,
    edited: false,
    replyCount: 0,
    views: 41,
    created: "2026-10-25T07:00:00Z",
    last: "2026-10-25T07:00:00Z",
    isShowcase: true,
  },
];

const STARTER_SHOWCASE_REPLIES: Record<string, Array<Record<string, unknown>>> = {
  seed_t1: [
    {
      id: "seed_r1",
      topicId: "seed_t1",
      author: "warga01",
      avatar: "kodok",
      content: "Hadir! Warga pertama check-in. Lagi suka ngulik server kecil & microcontroller.",
      created: "2026-10-22T13:05:00Z",
      quoteId: "",
      quoteAuthor: "",
      quoteSnippet: "",
      reactions: { counts: { like: 2 }, mine: [] },
    },
    {
      id: "seed_r2",
      topicId: "seed_t1",
      author: "cia",
      avatar: "rubah",
      content: "Absen juga kak @driyan! Siap bantu jaga pos dan berbagi info teknologi terbaru.",
      created: "2026-10-23T19:15:00Z",
      quoteId: "seed_r1",
      quoteAuthor: "warga01",
      quoteSnippet: "Hadir! Warga pertama check-in. Lagi suka ngulik server kecil & microcontroller.",
      reactions: { counts: { fire: 1, love: 1 }, mine: [] },
    },
  ],
  seed_t2: [
    {
      id: "seed_r3",
      topicId: "seed_t2",
      author: "driyan",
      avatar: "kucing",
      content: "Selamat datang resmi di POSKO @cia! Gas terus bikin obrolan seru.",
      created: "2026-10-23T19:25:00Z",
      quoteId: "",
      quoteAuthor: "",
      quoteSnippet: "",
      reactions: { counts: { like: 1 }, mine: [] },
    },
  ],
  seed_t3: [
    {
      id: "seed_r4",
      topicId: "seed_t3",
      author: "warga01",
      avatar: "kodok",
      content: "Tim murah-ngebut hadir! Model open-weight sekarang makin kompetitif buat jalanin lokal.",
      created: "2026-10-24T09:12:00Z",
      quoteId: "",
      quoteAuthor: "",
      quoteSnippet: "",
      reactions: { counts: { idea: 2 }, mine: [] },
    },
  ],
  seed_t4: [
    {
      id: "seed_r5",
      topicId: "seed_t4",
      author: "driyan",
      avatar: "kucing",
      content: "Yang penting **backup** dulu sebelum nimpa install. Pelajaran klasik sepanjang masa.",
      created: "2026-10-22T15:05:00Z",
      quoteId: "",
      quoteAuthor: "",
      quoteSnippet: "",
      reactions: { counts: { laugh: 1, like: 1 }, mine: [] },
    },
  ],
};

export const PROFILE_LINK_KEYS = [
  "website",
  "portfolio",
  "github",
  "x",
  "instagram",
  "linkedin",
] as const;
export type ProfileLinkKey = (typeof PROFILE_LINK_KEYS)[number];
export type ProfileLinks = Partial<Record<ProfileLinkKey, string>>;

export const BANNER_PRESETS = [
  "emerald",
  "forest",
  "mint",
  "dusk",
  "slate",
  "night",
] as const;
export type BannerPreset = (typeof BANNER_PRESETS)[number];

export interface UserSettings {
  theme: "system" | "light" | "dark";
  density: "comfortable" | "compact";
  textSize: "normal" | "large";
  profileVisibility: "public" | "members";
  allowTip: boolean;
  allowReply: "everyone" | "followers";
  hideJualPreview: boolean;
  notifReply: boolean;
  notifMention: boolean;
  notifFollow: boolean;
}

export const DEFAULT_SETTINGS: UserSettings = {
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

function normalizeUserSettings(raw: unknown): UserSettings {
  const src = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const theme = src.theme === "dark" || src.theme === "system" ? src.theme : "light";
  const density = src.density === "compact" ? "compact" : "comfortable";
  const textSize = src.textSize === "large" ? "large" : "normal";
  const profileVisibility = src.profileVisibility === "members" ? "members" : "public";
  const allowReply = src.allowReply === "followers" ? "followers" : "everyone";
  return {
    theme,
    density,
    textSize,
    profileVisibility,
    allowTip: typeof src.allowTip === "boolean" ? src.allowTip : true,
    allowReply,
    hideJualPreview: typeof src.hideJualPreview === "boolean" ? src.hideJualPreview : false,
    notifReply: typeof src.notifReply === "boolean" ? src.notifReply : true,
    notifMention: typeof src.notifMention === "boolean" ? src.notifMention : true,
    notifFollow: typeof src.notifFollow === "boolean" ? src.notifFollow : true,
  };
}

export interface ViewerSession {
  uid: string;
  email: string;
  username: string;
  usernameLower: string;
  role: "admin" | "member";
  coins: number;
  bio: string;
  displayName: string;
  headline: string;
  location: string;
  skills: string[];
  links: ProfileLinks;
  bannerPreset: string;
  bannerUrl: string;
  pinnedTopicId: string;
  settings: UserSettings;
  avatar: string;
  owned: string[];
  joined: string;
  checkinStreak: number;
  lastCheckinDate: string;
  bestAnswersCount: number;
  needsOnboarding?: boolean;
  suggestedUsername?: string;
}

function normalizeSkillsInput(raw: unknown): string[] {
  const arr = Array.isArray(raw)
    ? raw.map((x) => String(x || ""))
    : typeof raw === "string"
    ? raw.split(",")
    : [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of arr) {
    const clean = item.trim().replace(/^#+/, "").replace(/\s+/g, " ").slice(0, 24);
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
    if (out.length >= 8) break;
  }
  return out;
}

function sanitizeProfileUrl(raw: unknown, label: string): string {
  const s = String(raw || "").trim();
  if (!s) return "";
  const candidate = /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(s) ? s : `https://${s}`;
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new Error(`Tautan ${label} tidak valid (contoh: https://contoh.com)`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`Tautan ${label} harus memakai http:// atau https://`);
  }
  if (!parsed.hostname || !parsed.hostname.includes(".")) {
    throw new Error(`Domain tautan ${label} tidak valid`);
  }
  return parsed.toString().slice(0, 200);
}

function sanitizeProfileLinks(raw: unknown): ProfileLinks {
  const src = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const labels: Record<ProfileLinkKey, string> = {
    website: "Situs Pribadi",
    portfolio: "Portofolio",
    github: "GitHub",
    x: "X / Twitter",
    instagram: "Instagram",
    linkedin: "LinkedIn",
  };
  const out: ProfileLinks = {};
  for (const key of PROFILE_LINK_KEYS) {
    const val = sanitizeProfileUrl(src[key], labels[key]);
    if (val) out[key] = val;
  }
  return out;
}

function readStoredLinks(raw: unknown): ProfileLinks {
  const src = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const out: ProfileLinks = {};
  for (const key of PROFILE_LINK_KEYS) {
    const val = String(src[key] || "").trim().slice(0, 200);
    if (val && /^https?:\/\//i.test(val)) out[key] = val;
  }
  return out;
}

function sanitizeBannerUrl(raw: unknown): string {
  const s = String(raw || "").trim();
  if (!s) return "";
  if (s.length > 300) {
    throw new Error("URL banner maksimal 300 karakter");
  }
  let parsed: URL;
  try {
    parsed = new URL(s);
  } catch {
    throw new Error("URL banner tidak valid (harus diawali https://)");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("URL banner harus memakai http:// atau https://");
  }
  return parsed.toString().slice(0, 300);
}

function normalizeBannerPreset(raw: unknown): BannerPreset {
  const val = String(raw || "").trim().toLowerCase();
  if ((BANNER_PRESETS as readonly string[]).includes(val)) {
    return val as BannerPreset;
  }
  return "emerald";
}

interface ExtractedMediaItem {
  kind: "image" | "sticker" | "youtube";
  url: string;
  thumbUrl: string;
  youtubeId?: string;
}

function extractMediaFromContent(rawContent: string): ExtractedMediaItem[] {
  const safeText = stripJualForList(String(rawContent || ""));
  const out: ExtractedMediaItem[] = [];
  const seen = new Set<string>();

  const stikerRe = /\[stiker:(https:\/\/[^\]\s]+)\]/gi;
  let sm: RegExpExecArray | null;
  while ((sm = stikerRe.exec(safeText))) {
    const u = sm[1];
    if (!seen.has(u)) {
      seen.add(u);
      out.push({ kind: "sticker", url: u, thumbUrl: u });
    }
  }

  const urlRe = /(https?:\/\/[^\s<>"')]+)/gi;
  let um: RegExpExecArray | null;
  while ((um = urlRe.exec(safeText))) {
    const rawUrl = um[1].replace(/[.,;:!?]+$/, "");
    if (!rawUrl || seen.has(rawUrl)) continue;
    const yt = rawUrl.match(/(?:youtube\.com\/(?:watch\?v=|shorts\/|embed\/)|youtu\.be\/)([A-Za-z0-9_-]{11})/);
    if (yt) {
      const vid = yt[1];
      const ytKey = `yt:${vid}`;
      if (!seen.has(ytKey)) {
        seen.add(ytKey);
        seen.add(rawUrl);
        out.push({
          kind: "youtube",
          url: rawUrl,
          thumbUrl: `https://i.ytimg.com/vi/${vid}/hqdefault.jpg`,
          youtubeId: vid,
        });
      }
      continue;
    }
    if (rawUrl.startsWith("https://") && /\.(png|jpe?g|gif|webp|avif)(\?[^\s]*)?$/i.test(rawUrl)) {
      seen.add(rawUrl);
      out.push({ kind: "image", url: rawUrl, thumbUrl: rawUrl });
    }
  }
  return out;
}

let currentFbUser: User | null = null;
let currentSession: ViewerSession | null = null;
let pendingOnboarding: { uid: string; email: string; suggestedUsername: string } | null = null;
let seedAttempted = false;
const authListeners = new Set<(session: ViewerSession | null, pending: typeof pendingOnboarding) => void>();

function notifyAuthChange() {
  for (const fn of authListeners) {
    try {
      fn(currentSession, pendingOnboarding);
    } catch (e) {
      console.error(e);
    }
  }
}

function toIso(val: unknown): string {
  if (!val) return new Date().toISOString();
  if (val instanceof Timestamp) return val.toDate().toISOString();
  if (typeof val === "object" && val !== null && "toDate" in val && typeof (val as { toDate: () => Date }).toDate === "function") {
    return (val as { toDate: () => Date }).toDate().toISOString();
  }
  if (typeof val === "string") return val;
  return new Date().toISOString();
}

function effectiveAvatar(p: DocumentData | null | undefined): string {
  if (!p) return "";
  if (p.avatarAsset && typeof p.avatarAsset === "object") {
    return "a:" + JSON.stringify(p.avatarAsset);
  }
  return String(p.avatar || "");
}

function genId(prefix: string): string {
  const rand = Math.random().toString(36).slice(2, 8);
  return `${prefix}_${Date.now().toString(36)}_${rand}`;
}

function normalizeTags(raw: unknown): string[] {
  let parts: string[] = [];
  if (typeof raw === "string") parts = raw.split(",");
  else if (Array.isArray(raw)) parts = raw.map((x) => String(x));
  const out: string[] = [];
  for (const p of parts) {
    const t = p
      .trim()
      .toLowerCase()
      .replace(/ /g, "-")
      .replace(/_/g, "-")
      .replace(/[^a-z0-9-]+/g, "")
      .replace(/-{2,}/g, "-")
      .replace(/^-+|-+$/g, "");
    if (t.length >= 2 && t.length <= 24 && !out.includes(t)) {
      out.push(t);
    }
    if (out.length >= 5) break;
  }
  return out;
}

function sanitizeSlug(name: string, existing: Set<string>): string {
  let slug = (name || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 24)
    .replace(/^-+|-+$/g, "");
  if (slug.length < 3) slug = "pos-" + (slug || "baru");
  const base = slug;
  let i = 2;
  while (existing.has(slug)) {
    slug = `${base}-${i}`;
    i += 1;
  }
  return slug;
}

function jualPrice(raw: string): number {
  const p = Number(raw);
  if (!Number.isInteger(p) || p < 1 || p > JUAL_MAX_PRICE) return 0;
  return p;
}

function extractJualBlocks(
  rawContent: string,
  kind: "topic" | "reply",
  refId: string
): {
  publicContent: string;
  prices: number[];
  secrets: Array<{ idx: number; price: number; secretText: string }>;
} {
  const prices: number[] = [];
  const secrets: Array<{ idx: number; price: number; secretText: string }> = [];
  let idx = 0;
  const re = new RegExp(JUAL_RE.source, "gi");
  const publicContent = (rawContent || "").replace(re, (_m, p1, inner) => {
    const price = jualPrice(p1);
    if (!price) return inner;
    if (secrets.length >= 10) return inner;
    const curIdx = idx++;
    prices.push(price);
    secrets.push({ idx: curIdx, price, secretText: String(inner ?? "") });
    return `[[JUAL-LOCKED:${kind}:${refId}:${curIdx}:${price}]]`;
  });
  return { publicContent, prices, secrets };
}

function stripJualForList(content: string): string {
  return (content || "")
    .replace(/\[\[JUAL-(?:LOCKED|OPEN):[^\]]+\]\]/g, " [konten berbayar] ")
    .replace(/\[\[\/JUAL-OPEN\]\]/g, "")
    .replace(JUAL_RE, (_m, p1, p2) => (jualPrice(p1) ? " [konten berbayar] " : p2));
}

function validateAssetConfig(
  cfg: unknown,
  owned: string[]
): { parsed?: Record<string, string>; error?: string } {
  if (!cfg || typeof cfg !== "object" || Array.isArray(cfg)) {
    return { error: "Config avatar tidak valid" };
  }
  const ownedSet = new Set(owned || []);
  const input = cfg as Record<string, unknown>;
  if (typeof input.model === "string" && input.model.trim() !== "") {
    const mv = input.model.trim();
    if (!ASSET_ID_RE.test(mv) || !mv.startsWith(ASSET_CATS.model)) {
      return { error: "Pilihan model tidak dikenal" };
    }
    const price = ASSET_PRICES[mv];
    if (price && !ownedSet.has(mv)) {
      return { error: `Item ${mv} belum dimiliki — beli dulu pakai POSK` };
    }
    return { parsed: { model: mv } };
  }
  const disabledCats = new Set(["back", "mulut"]);
  const out: Record<string, string> = {};
  for (const [cat, prefix] of Object.entries(ASSET_CATS)) {
    if (disabledCats.has(cat) || cat === "model") continue;
    const v = input[cat];
    if (v === undefined || v === null || v === "") {
      if (ASSET_DEFAULT[cat]) out[cat] = ASSET_DEFAULT[cat];
      continue;
    }
    if (typeof v !== "string" || !ASSET_ID_RE.test(v) || !v.startsWith(prefix)) {
      return { error: `Pilihan ${cat} tidak dikenal` };
    }
    const price = ASSET_PRICES[v];
    if (price && !ownedSet.has(v)) {
      return { error: `Item ${v} belum dimiliki — beli dulu pakai POSK` };
    }
    out[cat] = v;
  }
  for (const [cat, dv] of Object.entries(ASSET_DEFAULT)) {
    if (!(cat in out)) out[cat] = dv;
  }
  const sorted: Record<string, string> = {};
  for (const k of Object.keys(out).sort()) sorted[k] = out[k];
  return { parsed: sorted };
}

async function fetchProfileMap(usernames: string[]): Promise<Record<string, string>> {
  const unique = [...new Set(usernames.filter(Boolean))];
  const out: Record<string, string> = {};
  await Promise.all(
    unique.map(async (uname) => {
      try {
        const snap = await getDoc(doc(db, "profiles", uname.toLowerCase()));
        if (snap.exists()) {
          out[uname] = effectiveAvatar(snap.data());
        }
      } catch {
        // ignore missing profile
      }
    })
  );
  return out;
}

async function loadSessionForFirebaseUser(fbUser: User): Promise<void> {
  try {
    const uSnap = await getDoc(doc(db, "users", fbUser.uid));
    if (!uSnap.exists()) {
      const base = (fbUser.email?.split("@")[0] || fbUser.displayName || "warga")
        .replace(/[^A-Za-z0-9_]/g, "_")
        .slice(0, 18);
      const suggested = base.length >= 3 ? base : `warga_${fbUser.uid.slice(0, 4)}`;
      currentSession = null;
      pendingOnboarding = {
        uid: fbUser.uid,
        email: fbUser.email || "",
        suggestedUsername: suggested,
      };
      notifyAuthChange();
      return;
    }
    const uData = uSnap.data();
    const unameLower = String(uData.usernameLower || uData.username || "").toLowerCase();
    const pSnap = await getDoc(doc(db, "profiles", unameLower));
    const pData = pSnap.exists() ? pSnap.data() : {};
    const isAdmin =
      uData.role === "admin" ||
      (fbUser.email === ADMIN_EMAIL && fbUser.emailVerified);
    currentSession = {
      uid: fbUser.uid,
      email: String(uData.email || fbUser.email || ""),
      username: String(uData.username || pData.username || "warga"),
      usernameLower: unameLower,
      role: isAdmin ? "admin" : "member",
      coins: Number(pData.coins ?? 0),
      bio: String(pData.bio || ""),
      displayName: String(pData.displayName || ""),
      headline: String(pData.headline || ""),
      location: String(pData.location || ""),
      skills: normalizeSkillsInput(pData.skills),
      links: readStoredLinks(pData.links),
      bannerPreset: normalizeBannerPreset(pData.bannerPreset),
      bannerUrl: String(pData.bannerUrl || ""),
      pinnedTopicId: String(pData.pinnedTopicId || ""),
      settings: normalizeUserSettings(pData.settings),
      avatar: effectiveAvatar(pData),
      owned: Array.isArray(pData.avatarOwned) ? pData.avatarOwned : [],
      joined: String(pData.joined || ""),
      checkinStreak: Number(pData.checkinStreak ?? 0),
      lastCheckinDate: String(pData.lastCheckinDate || ""),
      bestAnswersCount: Number(pData.bestAnswersCount ?? 0),
    };
    pendingOnboarding = null;
    notifyAuthChange();

    if (currentSession.role === "admin" && !seedAttempted) {
      seedAttempted = true;
      void seedStarterDataIfEmpty(currentSession);
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, `users/${fbUser.uid}`);
  }
}

async function seedStarterDataIfEmpty(admin: ViewerSession): Promise<void> {
  try {
    const existingNodesSnap = await getDocs(query(collection(db, "nodes"), limit(1)));
    if (existingNodesSnap.empty) {
      for (const n of DEFAULT_NODES) {
        await setDoc(doc(db, "nodes", n.id), {
          id: n.id,
          name: n.name,
          desc: n.desc,
          order: n.order,
          color: n.color,
          owner: admin.username,
          ownerUid: admin.uid,
          topicsCount: 0,
          followersCount: 0,
          createdAt: serverTimestamp(),
        });
      }
    }

    const existingTopicsSnap = await getDocs(query(collection(db, "topics"), limit(1)));
    if (!existingTopicsSnap.empty) return;

    for (const st of STARTER_SHOWCASE_TOPICS) {
      const parsed = extractJualBlocks(st.content, "topic", st.id);
      await setDoc(doc(db, "topics", st.id), {
        id: st.id,
        node: st.node,
        author: admin.username,
        authorUid: admin.uid,
        title: st.title,
        content: parsed.publicContent,
        jualPrices: parsed.prices,
        tags: st.tags,
        pinned: false,
        locked: false,
        edited: false,
        replyCount: 0,
        views: 0,
        createdAt: serverTimestamp(),
        lastAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      for (const sec of parsed.secrets) {
        await setDoc(doc(db, "topics", st.id, "secrets", String(sec.idx)), {
          parentId: st.id,
          authorUid: admin.uid,
          price: sec.price,
          secretText: sec.secretText,
          createdAt: serverTimestamp(),
        });
      }
      if (st.pinned) {
        await updateDoc(doc(db, "topics", st.id), {
          pinned: true,
          updatedAt: serverTimestamp(),
        });
      }
      const starterReplies = STARTER_SHOWCASE_REPLIES[st.id] || [];
      for (const sr of starterReplies) {
        const rid = String(sr.id);
        await setDoc(doc(db, "replies", rid), {
          id: rid,
          topicId: st.id,
          author: admin.username,
          authorUid: admin.uid,
          content: String(sr.content),
          jualPrices: [],
          quoteId: String(sr.quoteId || ""),
          quoteAuthor: String(sr.quoteAuthor || ""),
          quoteSnippet: String(sr.quoteSnippet || ""),
          edited: false,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        await updateDoc(doc(db, "topics", st.id), {
          replyCount: increment(1),
          lastAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
    }
  } catch (e) {
    console.warn("Starter seed skipped:", e);
  }
}

let readyResolve: (() => void) | null = null;
const readyPromise = new Promise<void>((res) => {
  readyResolve = res;
});
let initialAuthHandled = false;

onAuthStateChanged(auth, async (fbUser) => {
  currentFbUser = fbUser;
  if (!fbUser || (cachedDriveTokenUid && fbUser.uid !== cachedDriveTokenUid)) {
    clearDriveTokenCache();
  }
  try {
    if (fbUser) {
      await loadSessionForFirebaseUser(fbUser);
    } else {
      currentSession = null;
      pendingOnboarding = null;
      notifyAuthChange();
    }
  } finally {
    if (!initialAuthHandled) {
      initialAuthHandled = true;
      readyResolve?.();
    }
  }
});

async function awardDailyActivityCoin(
  viewer: ViewerSession,
  kind: "topic" | "reply"
): Promise<number> {
  const baseAmt = kind === "topic" ? COIN_TOPIC : COIN_REPLY;
  const today = new Date().toISOString().slice(0, 10);
  let earnedToday = 0;
  try {
    const snap = await getDocs(
      query(collection(db, "coin_tx"), where("uid", "==", viewer.uid))
    );
    for (const d of snap.docs) {
      const data = d.data();
      if (data.type === "reward" && toIso(data.createdAt).startsWith(today)) {
        earnedToday += Number(data.amount || 0);
      }
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, "coin_tx");
  }
  if (earnedToday >= COIN_DAILY_CAP) return 0;
  const amount = Math.min(baseAmt, COIN_DAILY_CAP - earnedToday);
  if (amount <= 0) return 0;

  try {
    const pRef = doc(db, "profiles", viewer.usernameLower);
    const pSnap = await getDoc(pRef);
    const curCoins = pSnap.exists() ? Number(pSnap.data().coins ?? 0) : viewer.coins;
    const nextCoins = curCoins + amount;
    const batch = writeBatch(db);
    batch.update(pRef, {
      coins: nextCoins,
      [kind === "topic" ? "topicsCount" : "repliesCount"]: increment(1),
      updatedAt: serverTimestamp(),
    });
    const txId = genId("tx");
    batch.set(doc(db, "coin_tx", txId), {
      uid: viewer.uid,
      fromUser: "",
      fromUid: "",
      toUser: viewer.username,
      toUid: viewer.uid,
      amount,
      type: "reward",
      note: kind === "topic" ? "Reward topik baru" : "Reward balasan",
      createdAt: serverTimestamp(),
    });
    await batch.commit();
    viewer.coins = nextCoins;
    notifyAuthChange();
    return amount;
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `profiles/${viewer.usernameLower}`);
  }
}

async function incrementProfilePostStat(
  viewer: ViewerSession,
  kind: "topic" | "reply"
): Promise<void> {
  try {
    const pRef = doc(db, "profiles", viewer.usernameLower);
    await updateDoc(pRef, {
      [kind === "topic" ? "topicsCount" : "repliesCount"]: increment(1),
      updatedAt: serverTimestamp(),
    });
  } catch {
    // non-fatal stat update
  }
}

async function sendMentionAndReplyNotifications(opts: {
  fromUser: string;
  fromUid: string;
  content: string;
  topicId: string;
  topicTitle: string;
  replyToAuthor?: { username: string; uid: string };
}): Promise<void> {
  const notifiedLower = new Set<string>();
  const snippet = (opts.content || "").replace(/\s+/g, " ").trim().slice(0, 110);

  if (
    opts.replyToAuthor &&
    opts.replyToAuthor.uid &&
    opts.replyToAuthor.uid !== opts.fromUid
  ) {
    notifiedLower.add(opts.replyToAuthor.username.toLowerCase());
    try {
      await setDoc(doc(db, "notifs", genId("n")), {
        recipientUid: opts.replyToAuthor.uid,
        user: opts.replyToAuthor.username,
        fromUser: opts.fromUser,
        kind: "reply",
        topicId: opts.topicId,
        title: opts.topicTitle.slice(0, 160),
        snippet,
        read: false,
        createdAt: serverTimestamp(),
      });
    } catch {
      // ignore notification failure
    }
  }

  const mentions: string[] = [];
  const re = new RegExp(MENTION_RE.source, "g");
  let m: RegExpExecArray | null;
  while ((m = re.exec(opts.content || "")) !== null) {
    const name = m[1];
    const low = name.toLowerCase();
    if (
      low !== opts.fromUser.toLowerCase() &&
      !notifiedLower.has(low) &&
      !mentions.some((x) => x.toLowerCase() === low)
    ) {
      mentions.push(name);
    }
    if (mentions.length >= 10) break;
  }

  for (const target of mentions) {
    try {
      const pSnap = await getDoc(doc(db, "profiles", target.toLowerCase()));
      if (!pSnap.exists()) continue;
      const p = pSnap.data();
      if (!p.uid || p.uid === opts.fromUid) continue;
      await setDoc(doc(db, "notifs", genId("n")), {
        recipientUid: String(p.uid),
        user: String(p.username || target),
        fromUser: opts.fromUser,
        kind: "mention",
        topicId: opts.topicId,
        title: opts.topicTitle.slice(0, 160),
        snippet,
        read: false,
        createdAt: serverTimestamp(),
      });
    } catch {
      // ignore mention notif error
    }
  }
}

async function fetchReactionsMap(
  targetKind: "topic" | "reply",
  targetIds: string[],
  viewerUid?: string
): Promise<Record<string, { counts: Record<string, number>; mine: string[] }>> {
  const out: Record<string, { counts: Record<string, number>; mine: string[] }> = {};
  for (const tid of targetIds) out[tid] = { counts: {}, mine: [] };
  if (!targetIds.length) return out;

  const chunks: string[][] = [];
  for (let i = 0; i < targetIds.length; i += 30) {
    chunks.push(targetIds.slice(i, i + 30));
  }
  try {
    for (const chunk of chunks) {
      const snap = await getDocs(
        query(
          collection(db, "reactions"),
          where("targetKind", "==", targetKind),
          where("targetId", "in", chunk)
        )
      );
      for (const d of snap.docs) {
        const r = d.data();
        const tid = String(r.targetId || "");
        const emoji = String(r.emoji || "");
        if (!out[tid] || !emoji) continue;
        out[tid].counts[emoji] = (out[tid].counts[emoji] || 0) + 1;
        if (viewerUid && r.uid === viewerUid) {
          if (!out[tid].mine.includes(emoji)) out[tid].mine.push(emoji);
        }
      }
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, "reactions");
  }
  return out;
}

async function resolveJualContent(
  content: string,
  kind: "topic" | "reply",
  refId: string,
  author: string,
  authorUid: string,
  viewer: ViewerSession | null,
  ownedSet: Set<string>
): Promise<{ content: string; contentRaw?: string }> {
  const re = /\[\[JUAL-LOCKED:(topic|reply):([A-Za-z0-9_-]+):(\d+):(\d+)\]\]/g;
  const matches = [...String(content || "").matchAll(re)];
  if (!matches.length) {
    return {
      content,
      ...(viewer && (viewer.uid === authorUid || viewer.role === "admin")
        ? { contentRaw: content }
        : {}),
    };
  }

  const isPrivileged = Boolean(
    viewer && (viewer.uid === authorUid || viewer.role === "admin")
  );
  const secretsByIdx = new Map<string, string>();
  const parentColl = kind === "topic" ? "topics" : "replies";

  for (const m of matches) {
    const idxStr = m[3];
    const key = `${kind}:${refId}:${idxStr}`;
    if (isPrivileged || ownedSet.has(key)) {
      try {
        const sSnap = await getDoc(
          doc(db, parentColl, refId, "secrets", idxStr)
        );
        if (sSnap.exists()) {
          secretsByIdx.set(idxStr, String(sSnap.data().secretText || ""));
        }
      } catch {
        // leave locked if not readable
      }
    }
  }

  const resolved = String(content || "").replace(
    re,
    (full, k, rId, idxStr, priceStr) => {
      if (secretsByIdx.has(idxStr)) {
        const inner = secretsByIdx.get(idxStr) || "";
        return `[[JUAL-OPEN:${k}:${rId}:${idxStr}:${priceStr}]]${inner}[[/JUAL-OPEN]]`;
      }
      return full;
    }
  );

  let contentRaw: string | undefined;
  if (isPrivileged) {
    contentRaw = String(content || "").replace(
      re,
      (full, _k, _rId, idxStr, priceStr) => {
        if (secretsByIdx.has(idxStr)) {
          return `[jual=${priceStr}]${secretsByIdx.get(idxStr)}[/jual]`;
        }
        return full;
      }
    );
  }

  return { content: resolved, ...(contentRaw !== undefined ? { contentRaw } : {}) };
}

function todayDateKey(): string {
  return new Date().toISOString().slice(0, 10);
}

function yesterdayDateKey(): string {
  return new Date(Date.now() - 86400000).toISOString().slice(0, 10);
}

function computeCheckinReward(streak: number): number {
  if (streak >= 7) return 10;
  return Math.min(10, Math.max(2, 1 + streak));
}

function dmThreadIdFor(uidA: string, uidB: string): string {
  return [uidA, uidB].sort().join("__");
}

function normalizePoll(raw: unknown): {
  question: string;
  options: string[];
  counts: number[];
  totalVotes: number;
  closesAt?: string;
} | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const p = raw as Record<string, unknown>;
  const question = String(p.question || "").trim();
  const options = Array.isArray(p.options) ? p.options.map((x) => String(x || "").trim()).filter(Boolean) : [];
  if (!question || options.length < 2) return null;
  const counts = Array.isArray(p.counts)
    ? options.map((_, i) => Math.max(0, Number(p.counts && (p.counts as unknown[])[i] ? (p.counts as unknown[])[i] : 0)))
    : options.map(() => 0);
  const totalVotes = Math.max(0, Number(p.totalVotes ?? counts.reduce((a, b) => a + b, 0)));
  const closesAt = typeof p.closesAt === "string" && p.closesAt.trim() ? p.closesAt.trim() : undefined;
  return {
    question,
    options,
    counts,
    totalVotes,
    ...(closesAt ? { closesAt } : {}),
  };
}

async function fetchMyBlockSets(uid?: string): Promise<{
  blockedUids: Set<string>;
  blockedUsersLower: Set<string>;
}> {
  const blockedUids = new Set<string>();
  const blockedUsersLower = new Set<string>();
  if (!uid) return { blockedUids, blockedUsersLower };
  try {
    const snap = await getDocs(query(collection(db, "user_blocks"), where("uid", "==", uid)));
    for (const d of snap.docs) {
      const x = d.data();
      if (x.targetUid) blockedUids.add(String(x.targetUid));
      if (x.targetUsernameLower) blockedUsersLower.add(String(x.targetUsernameLower).toLowerCase());
    }
  } catch {
    // non-fatal block fetch
  }
  return { blockedUids, blockedUsersLower };
}

export const PoskoAPI = {
  ready: readyPromise,
  NODE_COLORS,
  AVATAR_IDS,

  getSession(): ViewerSession | null {
    return currentSession;
  },

  getPendingOnboarding() {
    return pendingOnboarding;
  },

  subscribeAuth(
    cb: (session: ViewerSession | null, pending: typeof pendingOnboarding) => void
  ): () => void {
    authListeners.add(cb);
    return () => {
      authListeners.delete(cb);
    };
  },

  async signInWithGoogle(): Promise<{
    needsOnboarding?: boolean;
    suggestedUsername?: string;
    session?: ViewerSession;
  }> {
    const cred = await signInWithPopup(auth, googleProvider);
    currentFbUser = cred.user;
    await loadSessionForFirebaseUser(cred.user);
    if (pendingOnboarding) {
      return {
        needsOnboarding: true,
        suggestedUsername: pendingOnboarding.suggestedUsername,
      };
    }
    return { session: currentSession || undefined };
  },

  async completeOnboarding(usernameInput: string): Promise<ViewerSession> {
    if (!currentFbUser) throw new Error("Silakan masuk dengan Google terlebih dahulu.");
    const username = usernameInput.trim();
    if (!/^[A-Za-z0-9_]{3,24}$/.test(username)) {
      throw new Error("Username 3–24 karakter: hanya huruf, angka, dan garis bawah (_).");
    }
    const usernameLower = username.toLowerCase();

    try {
      const existingProfile = await getDoc(doc(db, "profiles", usernameLower));
      if (existingProfile.exists()) {
        throw new Error("Username sudah dipakai warga lain. Pilih username lain.");
      }
    } catch (err) {
      if (err instanceof Error && err.message.includes("Username sudah dipakai")) throw err;
      handleFirestoreError(err, OperationType.GET, `profiles/${usernameLower}`);
    }

    const isAdmin =
      currentFbUser.email === ADMIN_EMAIL && currentFbUser.emailVerified;
    const role: "admin" | "member" = isAdmin ? "admin" : "member";
    const joined = new Date().toISOString().slice(0, 10);

    try {
      const batch = writeBatch(db);
      batch.set(doc(db, "users", currentFbUser.uid), {
        uid: currentFbUser.uid,
        email: currentFbUser.email || "",
        username,
        usernameLower,
        role,
        createdAt: serverTimestamp(),
      });
      batch.set(doc(db, "profiles", usernameLower), {
        uid: currentFbUser.uid,
        username,
        role,
        joined,
        bio: "",
        avatar: "kucing",
        avatarAsset: null,
        avatarOwned: [],
        coins: COIN_WELCOME,
        topicsCount: 0,
        repliesCount: 0,
        checkinStreak: 0,
        lastCheckinDate: "",
        bestAnswersCount: 0,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      batch.set(doc(db, "coin_tx", genId("tx")), {
        uid: currentFbUser.uid,
        fromUser: "",
        fromUid: "",
        toUser: username,
        toUid: currentFbUser.uid,
        amount: COIN_WELCOME,
        type: "welcome",
        note: "Bonus warga baru",
        createdAt: serverTimestamp(),
      });
      await batch.commit();
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, `profiles/${usernameLower}`);
    }

    await loadSessionForFirebaseUser(currentFbUser);
    if (!currentSession) throw new Error("Gagal memuat profil baru.");
    return currentSession;
  },

  async signOut(): Promise<void> {
    clearDriveTokenCache();
    await fbSignOut(auth);
    currentFbUser = null;
    currentSession = null;
    pendingOnboarding = null;
    notifyAuthChange();
  },

  async getNodes(): Promise<{ nodes: Array<Record<string, unknown>>; favs: string[] }> {
    const nodeMap = new Map<string, Record<string, unknown>>();
    for (const dn of DEFAULT_NODES) {
      nodeMap.set(dn.id, {
        id: dn.id,
        name: dn.name,
        desc: dn.desc,
        order: dn.order,
        color: dn.color,
        owner: "admin",
        ownerUid: "",
        topics: 0,
        followers: 0,
      });
    }
    try {
      const snap = await getDocs(collection(db, "nodes"));
      for (const d of snap.docs) {
        const data = d.data();
        nodeMap.set(d.id, {
          id: String(data.id || d.id),
          name: String(data.name || d.id),
          desc: String(data.desc || ""),
          order: Number(data.order ?? 10),
          color: String(data.color || NODE_COLORS[0]),
          owner: String(data.owner || "admin"),
          ownerUid: String(data.ownerUid || ""),
          topics: Number(data.topicsCount ?? 0),
          followers: Number(data.followersCount ?? 0),
        });
      }
    } catch (err) {
      handleFirestoreError(err, OperationType.LIST, "nodes");
    }

    const favIds: string[] = [];
    if (currentSession) {
      try {
        const fSnap = await getDocs(
          query(collection(db, "node_favs"), where("uid", "==", currentSession.uid))
        );
        for (const d of fSnap.docs) {
          favIds.push(String(d.data().nodeId || ""));
        }
      } catch (err) {
        handleFirestoreError(err, OperationType.LIST, "node_favs");
      }
    }

    const nodes = [...nodeMap.values()].sort(
      (a, b) => Number(a.order ?? 0) - Number(b.order ?? 0)
    );
    return { nodes, favs: favIds };
  },

  async toggleFollowNode(nodeId: string, follow: boolean): Promise<{ fav: boolean; followers: number }> {
    if (!currentSession) throw new Error("Harus masuk dulu");
    const docId = `${currentSession.uid}__${nodeId}`;
    const nfRef = doc(db, "node_favs", docId);
    const nRef = doc(db, "nodes", nodeId);

    try {
      let nodeExists = false;
      let nextFollowers = 0;
      const nSnap = await getDoc(nRef);
      if (nSnap.exists()) {
        nodeExists = true;
        nextFollowers = Number(nSnap.data().followersCount ?? 0);
      }
      if (follow) {
        await setDoc(nfRef, {
          uid: currentSession.uid,
          username: currentSession.username,
          nodeId,
          createdAt: serverTimestamp(),
        });
        if (nodeExists) {
          nextFollowers += 1;
          await updateDoc(nRef, { followersCount: nextFollowers });
        }
      } else {
        await deleteDoc(nfRef);
        if (nodeExists) {
          nextFollowers = Math.max(0, nextFollowers - 1);
          await updateDoc(nRef, { followersCount: nextFollowers });
        }
      }
      return { fav: follow, followers: nextFollowers };
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `node_favs/${docId}`);
    }
  },

  async createNode(opts: { name: string; desc: string; color: string }): Promise<{ node: Record<string, unknown>; coins: number }> {
    if (!currentSession) throw new Error("Harus masuk dulu");
    const name = (opts.name || "").trim();
    const desc = (opts.desc || "").trim().slice(0, 120);
    const color = opts.color || NODE_COLORS[0];
    if (name.length < 3 || name.length > 30) {
      throw new Error("Nama pos 3–30 karakter");
    }
    if (!NODE_COLORS.includes(color)) {
      throw new Error("Warna tidak dikenal");
    }

    const { nodes } = await this.getNodes();
    const existingIds = new Set(nodes.map((n) => String(n.id)));
    const nodeId = sanitizeSlug(name, existingIds);
    const maxOrder = nodes.reduce((m, n) => Math.max(m, Number(n.order ?? 0)), 0);
    const isAdmin = currentSession.role === "admin";

    try {
      const pRef = doc(db, "profiles", currentSession.usernameLower);
      const pSnap = await getDoc(pRef);
      const curCoins = pSnap.exists() ? Number(pSnap.data().coins ?? 0) : currentSession.coins;
      if (!isAdmin && curCoins < NODE_CREATE_COST) {
        throw new Error(`Saldo POSK tidak cukup (butuh ${NODE_CREATE_COST} POSK)`);
      }

      const batch = writeBatch(db);
      if (!isAdmin) {
        batch.update(pRef, {
          coins: curCoins - NODE_CREATE_COST,
          updatedAt: serverTimestamp(),
        });
        batch.set(doc(db, "coin_tx", genId("tx")), {
          uid: currentSession.uid,
          fromUser: currentSession.username,
          fromUid: currentSession.uid,
          toUser: "",
          toUid: "",
          amount: NODE_CREATE_COST,
          type: "node",
          note: `Buka Pos Jaga ${name}`,
          createdAt: serverTimestamp(),
        });
      }
      batch.set(doc(db, "nodes", nodeId), {
        id: nodeId,
        name,
        desc,
        order: maxOrder + 1,
        color,
        owner: currentSession.username,
        ownerUid: currentSession.uid,
        topicsCount: 0,
        followersCount: 1,
        createdAt: serverTimestamp(),
      });
      batch.set(doc(db, "node_favs", `${currentSession.uid}__${nodeId}`), {
        uid: currentSession.uid,
        username: currentSession.username,
        nodeId,
        createdAt: serverTimestamp(),
      });
      await batch.commit();

      if (!isAdmin) {
        currentSession.coins = curCoins - NODE_CREATE_COST;
        notifyAuthChange();
      }
      return {
        node: {
          id: nodeId,
          name,
          desc,
          order: maxOrder + 1,
          color,
          owner: currentSession.username,
          ownerUid: currentSession.uid,
          topics: 0,
          followers: 1,
        },
        coins: currentSession.coins,
      };
    } catch (err) {
      if (err instanceof Error && err.message.includes("Saldo POSK")) throw err;
      handleFirestoreError(err, OperationType.CREATE, `nodes/${nodeId}`);
    }
  },

  async getTopics(filter: {
    node?: string;
    tag?: string;
    q?: string;
    author?: string;
    sort?: string;
    page?: number;
    perPage?: number;
    includeHidden?: boolean;
  } = {}): Promise<{
    topics: Array<Record<string, unknown>>;
    total: number;
    page: number;
    per_page: number;
    pages: number;
    isShowcaseOnly?: boolean;
  }> {
    const perPage = Math.min(50, Math.max(1, filter.perPage || 20));
    let page = Math.max(1, filter.page || 1);
    const sortMode = filter.sort || "latest";

    let rawList: Array<Record<string, unknown>> = [];
    let isShowcaseOnly = false;

    try {
      const snap = await getDocs(collection(db, "topics"));
      if (snap.empty) {
        isShowcaseOnly = true;
        rawList = STARTER_SHOWCASE_TOPICS.map((t) => ({
          ...t,
          content: stripJualForList(t.content),
          replies: t.replyCount,
          isQuestion: t.node === "tanya",
          solutionReplyId: "",
          poll: null,
          hidden: false,
        }));
      } else {
        rawList = snap.docs.map((d) => {
          const data = d.data();
          const poll = normalizePoll(data.poll);
          return {
            id: String(data.id || d.id),
            node: String(data.node || "umum"),
            author: String(data.author || ""),
            authorUid: String(data.authorUid || ""),
            title: String(data.title || ""),
            content: stripJualForList(String(data.content || "")),
            tags: Array.isArray(data.tags) ? data.tags : [],
            pinned: Boolean(data.pinned),
            locked: Boolean(data.locked),
            edited: Boolean(data.edited),
            isQuestion: Boolean(data.isQuestion),
            solutionReplyId: String(data.solutionReplyId || ""),
            poll,
            hidden: Boolean(data.hidden),
            replies: Number(data.replyCount ?? 0),
            views: Number(data.views ?? 0),
            created: toIso(data.createdAt),
            last: toIso(data.lastAt || data.createdAt),
            isShowcase: false,
          };
        });
      }
    } catch (err) {
      handleFirestoreError(err, OperationType.LIST, "topics");
    }

    const { blockedUids, blockedUsersLower } = await fetchMyBlockSets(currentSession?.uid);
    let followedUids = new Set<string>();
    let followedNodes = new Set<string>();
    if (sortMode === "following" && currentSession) {
      try {
        const [ufSnap, nfSnap] = await Promise.all([
          getDocs(query(collection(db, "user_follows"), where("followerUid", "==", currentSession.uid))),
          getDocs(query(collection(db, "node_favs"), where("uid", "==", currentSession.uid))),
        ]);
        followedUids = new Set(ufSnap.docs.map((d) => String(d.data().targetUid || "")).filter(Boolean));
        followedNodes = new Set(nfSnap.docs.map((d) => String(d.data().nodeId || "")).filter(Boolean));
      } catch {
        // fallback empty following feed
      }
    }

    const qStr = (filter.q || "").trim().toLowerCase();
    const tagStr = (filter.tag || "").trim().toLowerCase();
    const filtered = rawList.filter((t) => {
      if (!filter.includeHidden && Boolean(t.hidden)) return false;
      if (!filter.author) {
        const aUid = String(t.authorUid || "");
        const aLow = String(t.author || "").toLowerCase();
        if ((aUid && blockedUids.has(aUid)) || (aLow && blockedUsersLower.has(aLow))) {
          return false;
        }
      }
      if (filter.node && t.node !== filter.node) return false;
      if (filter.author && String(t.author || "").toLowerCase() !== filter.author.toLowerCase()) return false;
      if (tagStr && !((t.tags as string[]) || []).includes(tagStr)) return false;
      if (sortMode === "unanswered" && Number(t.replies || 0) > 0) return false;
      if (sortMode === "following") {
        if (!currentSession) return false;
        const aUid = String(t.authorUid || "");
        const nodeId = String(t.node || "");
        if (!followedUids.has(aUid) && !followedNodes.has(nodeId)) return false;
      }
      if (qStr) {
        const hay = `${t.title} ${t.content} ${t.author} ${((t.tags as string[]) || []).join(" ")}`.toLowerCase();
        const words = qStr.split(/\s+/).filter(Boolean);
        if (!words.every((w) => hay.includes(w))) return false;
      }
      return true;
    });

    if (!isShowcaseOnly && (sortMode === "popular" || sortMode === "trending") && filtered.length) {
      const rxMap = await fetchReactionsMap(
        "topic",
        filtered.map((t) => String(t.id)),
        currentSession?.uid
      );
      for (const t of filtered) {
        const counts = rxMap[String(t.id)]?.counts || {};
        t.rxTotal = Object.values(counts).reduce((a, b) => a + b, 0);
      }
    }

    const nowMs = Date.now();
    const trendingScore = (t: Record<string, unknown>): number => {
      const ageHours = Math.max(0, (nowMs - Date.parse(String(t.last || t.created))) / 3600000);
      const pollVotes = t.poll && typeof t.poll === "object" ? Number((t.poll as { totalVotes?: number }).totalVotes || 0) : 0;
      const engagement =
        Number(t.replies || 0) * 6 +
        Number(t.rxTotal || 0) * 3 +
        pollVotes * 2 +
        Number(t.views || 0) * 0.35 +
        4;
      return engagement / Math.pow(ageHours + 2, 1.35);
    };

    filtered.sort((a, b) => {
      if (sortMode !== "trending" && sortMode !== "popular" && Boolean(a.pinned) !== Boolean(b.pinned)) {
        return a.pinned ? -1 : 1;
      }
      if (sortMode === "trending") {
        const diff = trendingScore(b) - trendingScore(a);
        if (Math.abs(diff) > 0.0001) return diff;
      } else if (sortMode === "popular") {
        const scoreA =
          Number(a.views || 0) +
          Number(a.replies || 0) * 5 +
          Number(a.rxTotal || 0) * 3;
        const scoreB =
          Number(b.views || 0) +
          Number(b.replies || 0) * 5 +
          Number(b.rxTotal || 0) * 3;
        if (scoreB !== scoreA) return scoreB - scoreA;
      } else if (sortMode === "replies") {
        const diff = Number(b.replies || 0) - Number(a.replies || 0);
        if (diff !== 0) return diff;
      }
      return String(b.last).localeCompare(String(a.last));
    });

    const total = filtered.length;
    const pages = Math.max(1, Math.ceil(total / perPage));
    page = Math.min(page, pages);
    const items = filtered.slice((page - 1) * perPage, page * perPage);

    if (!isShowcaseOnly && items.length) {
      const avMap = await fetchProfileMap(items.map((t) => String(t.author)));
      for (const t of items) {
        t.avatar = avMap[String(t.author)] || "";
      }
    }

    return { topics: items, total, page, per_page: perPage, pages, isShowcaseOnly };
  },

  async getTopic(id: string, hitView = false): Promise<{
    topic: Record<string, unknown>;
    replies: Array<Record<string, unknown>>;
  }> {
    let tDocData: DocumentData | null = null;
    try {
      const snap = await getDoc(doc(db, "topics", id));
      if (snap.exists()) tDocData = snap.data();
    } catch (err) {
      handleFirestoreError(err, OperationType.GET, `topics/${id}`);
    }

    if (!tDocData) {
      const showcase = STARTER_SHOWCASE_TOPICS.find((t) => t.id === id);
      if (!showcase) throw new Error("Topik tidak ditemukan");
      const parsed = extractJualBlocks(showcase.content, "topic", showcase.id);
      const tOut = {
        ...showcase,
        content: parsed.publicContent,
        replies: showcase.replyCount,
        isQuestion: showcase.node === "tanya",
        solutionReplyId: "",
        poll: null,
        myPollVote: null,
        hidden: false,
        reactions: { counts: { like: 3, fire: 1 }, mine: [] },
      };
      const reps = (STARTER_SHOWCASE_REPLIES[id] || []).map((r) => ({ ...r, parentReplyId: "", hidden: false }));
      return { topic: tOut, replies: reps };
    }

    if (hitView && currentSession && currentFbUser?.emailVerified) {
      try {
        await updateDoc(doc(db, "topics", id), { views: increment(1) });
        tDocData.views = Number(tDocData.views ?? 0) + 1;
      } catch {
        // non-fatal view counter
      }
    }

    const ownedSet = new Set<string>();
    let myPollVote: number | null = null;
    const pollObj = normalizePoll(tDocData.poll);

    if (currentSession) {
      try {
        const [uSnap, pvSnap] = await Promise.all([
          getDocs(query(collection(db, "unlocks"), where("uid", "==", currentSession.uid))),
          pollObj ? getDoc(doc(db, "poll_votes", `${id}__${currentSession.uid}`)) : Promise.resolve(null),
        ]);
        for (const d of uSnap.docs) {
          const u = d.data();
          ownedSet.add(`${u.kind}:${u.refId}:${u.idx}`);
        }
        if (pvSnap && pvSnap.exists()) {
          myPollVote = Number(pvSnap.data().optionIdx);
        }
      } catch {
        // ignore
      }
    }

    const { blockedUids, blockedUsersLower } = await fetchMyBlockSets(currentSession?.uid);

    let rawReplies: Array<Record<string, unknown>> = [];
    try {
      const rSnap = await getDocs(
        query(collection(db, "replies"), where("topicId", "==", id))
      );
      rawReplies = rSnap.docs.map((d) => {
        const data = d.data();
        const aUid = String(data.authorUid || "");
        const aLow = String(data.author || "").toLowerCase();
        const isMutedOrBlocked = (aUid && blockedUids.has(aUid)) || (aLow && blockedUsersLower.has(aLow));
        const isHidden = Boolean(data.hidden);
        return {
          id: String(data.id || d.id),
          topicId: String(data.topicId || id),
          parentReplyId: String(data.parentReplyId || ""),
          author: String(data.author || ""),
          authorUid: aUid,
          content: isHidden || isMutedOrBlocked ? "" : String(data.content || ""),
          quoteId: String(data.quoteId || ""),
          quoteAuthor: String(data.quoteAuthor || ""),
          quoteSnippet: isHidden || isMutedOrBlocked ? "" : String(data.quoteSnippet || ""),
          edited: Boolean(data.edited),
          hidden: isHidden,
          mutedByViewer: isMutedOrBlocked,
          created: toIso(data.createdAt),
        };
      });
      rawReplies.sort((a, b) => String(a.created).localeCompare(String(b.created)));
    } catch (err) {
      handleFirestoreError(err, OperationType.LIST, "replies");
    }

    const tResolved = await resolveJualContent(
      String(tDocData.content || ""),
      "topic",
      id,
      String(tDocData.author || ""),
      String(tDocData.authorUid || ""),
      currentSession,
      ownedSet
    );

    const repliesResolved: Array<Record<string, unknown>> = await Promise.all(
      rawReplies.map(async (r): Promise<Record<string, unknown>> => {
        if (r.hidden || r.mutedByViewer) return r;
        const res = await resolveJualContent(
          String(r.content || ""),
          "reply",
          String(r.id),
          String(r.author || ""),
          String(r.authorUid || ""),
          currentSession,
          ownedSet
        );
        return { ...r, ...res };
      })
    );

    const authors = [
      String(tDocData.author || ""),
      ...repliesResolved.map((r) => String(r.author || "")),
    ];
    const avMap = await fetchProfileMap(authors);
    const topicRx = await fetchReactionsMap("topic", [id], currentSession?.uid);
    const replyRx = await fetchReactionsMap(
      "reply",
      repliesResolved.map((r) => String(r.id)),
      currentSession?.uid
    );

    const topicOut: Record<string, unknown> = {
      id,
      node: String(tDocData.node || "umum"),
      author: String(tDocData.author || ""),
      authorUid: String(tDocData.authorUid || ""),
      avatar: avMap[String(tDocData.author || "")] || "",
      title: String(tDocData.title || ""),
      content: tResolved.content,
      ...(tResolved.contentRaw !== undefined ? { contentRaw: tResolved.contentRaw } : {}),
      tags: Array.isArray(tDocData.tags) ? tDocData.tags : [],
      pinned: Boolean(tDocData.pinned),
      locked: Boolean(tDocData.locked),
      edited: Boolean(tDocData.edited),
      isQuestion: Boolean(tDocData.isQuestion),
      solutionReplyId: String(tDocData.solutionReplyId || ""),
      poll: pollObj,
      myPollVote,
      hidden: Boolean(tDocData.hidden),
      replies: Number(tDocData.replyCount ?? repliesResolved.length),
      views: Number(tDocData.views ?? 0),
      created: toIso(tDocData.createdAt),
      last: toIso(tDocData.lastAt || tDocData.createdAt),
      reactions: topicRx[id] || { counts: {}, mine: [] },
      isShowcase: false,
    };

    const repliesOut = repliesResolved.map((r) => ({
      ...r,
      avatar: avMap[String(r.author || "")] || "",
      reactions: replyRx[String(r.id)] || { counts: {}, mine: [] },
    }));

    return { topic: topicOut, replies: repliesOut };
  },

  async createTopic(opts: {
    node: string;
    title: string;
    content: string;
    tags: string[] | string;
    isQuestion?: boolean;
    poll?: {
      question: string;
      options: string[];
      durationDays?: number;
    } | null;
  }): Promise<{ id: string; awarded: number; balance: number }> {
    if (!currentSession) throw new Error("Harus masuk dulu");
    const title = (opts.title || "").trim().slice(0, 160);
    const contentRaw = (opts.content || "").trim().slice(0, 20000);
    const node = (opts.node || "umum").trim();
    if (title.length < 3 || contentRaw.length < 2) {
      throw new Error("Judul minimal 3 karakter dan isi tidak boleh kosong.");
    }

    let pollDoc: Record<string, unknown> | null = null;
    if (opts.poll && (opts.poll.question || "").trim()) {
      const pq = String(opts.poll.question || "").trim().slice(0, 160);
      if (pq.length < 3) throw new Error("Pertanyaan poling minimal 3 karakter.");
      const seenOpts = new Set<string>();
      const cleanOpts: string[] = [];
      for (const rawOpt of opts.poll.options || []) {
        const clean = String(rawOpt || "").trim().slice(0, 80);
        if (!clean) continue;
        const low = clean.toLowerCase();
        if (seenOpts.has(low)) continue;
        seenOpts.add(low);
        cleanOpts.push(clean);
        if (cleanOpts.length >= 6) break;
      }
      if (cleanOpts.length < 2) {
        throw new Error("Poling membutuhkan minimal 2 pilihan jawaban yang berbeda.");
      }
      const durDays = Number(opts.poll.durationDays ?? 0);
      pollDoc = {
        question: pq,
        options: cleanOpts,
        counts: cleanOpts.map(() => 0),
        totalVotes: 0,
        ...(durDays > 0 && durDays <= 30
          ? { closesAt: new Date(Date.now() + durDays * 86400000).toISOString() }
          : {}),
      };
    }

    const id = genId("t");
    const tags = normalizeTags(opts.tags);
    const parsed = extractJualBlocks(contentRaw, "topic", id);

    try {
      await setDoc(doc(db, "topics", id), {
        id,
        node,
        author: currentSession.username,
        authorUid: currentSession.uid,
        title,
        content: parsed.publicContent,
        jualPrices: parsed.prices,
        tags,
        pinned: false,
        locked: false,
        edited: false,
        isQuestion: Boolean(opts.isQuestion),
        solutionReplyId: "",
        hidden: false,
        ...(pollDoc ? { poll: pollDoc } : {}),
        replyCount: 0,
        views: 0,
        createdAt: serverTimestamp(),
        lastAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      for (const sec of parsed.secrets) {
        await setDoc(doc(db, "topics", id, "secrets", String(sec.idx)), {
          parentId: id,
          authorUid: currentSession.uid,
          price: sec.price,
          secretText: sec.secretText,
          createdAt: serverTimestamp(),
        });
      }
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, `topics/${id}`);
    }

    try {
      const nSnap = await getDoc(doc(db, "nodes", node));
      if (nSnap.exists()) {
        await updateDoc(doc(db, "nodes", node), { topicsCount: increment(1) });
      }
    } catch {
      // non-fatal node count bump
    }

    const awarded = await awardDailyActivityCoin(currentSession, "topic");
    if (awarded === 0) await incrementProfilePostStat(currentSession, "topic");
    await sendMentionAndReplyNotifications({
      fromUser: currentSession.username,
      fromUid: currentSession.uid,
      content: contentRaw,
      topicId: id,
      topicTitle: title,
    });

    return { id, awarded, balance: currentSession.coins };
  },

  async createReply(opts: {
    topicId: string;
    content: string;
    parentReplyId?: string;
    quoteId?: string;
    quoteAuthor?: string;
    quoteSnippet?: string;
  }): Promise<{ id: string; awarded: number; balance: number }> {
    if (!currentSession) throw new Error("Harus masuk dulu");
    const contentRaw = (opts.content || "").trim().slice(0, 20000);
    if (!contentRaw) throw new Error("Balasan tidak boleh kosong");

    const parentReplyId = (opts.parentReplyId || "").trim().slice(0, 128);

    let topicData: DocumentData;
    try {
      const tSnap = await getDoc(doc(db, "topics", opts.topicId));
      if (!tSnap.exists()) {
        throw new Error(
          opts.topicId.startsWith("seed_")
            ? "Topik contoh ini belum diimpor ke database. Buat topik baru atau tunggu admin."
            : "Topik tidak ditemukan"
        );
      }
      topicData = tSnap.data();
      if (topicData.locked) throw new Error("Topik ini terkunci");
      const tAuthorLow = String(topicData.author || "").toLowerCase();
      const tAuthorUid = String(topicData.authorUid || "");
      if (tAuthorUid && tAuthorUid !== currentSession.uid && currentSession.role !== "admin") {
        const blkSnap = await getDoc(doc(db, "user_blocks", `${tAuthorUid}__${currentSession.uid}`));
        if (blkSnap.exists() && blkSnap.data().mode === "block") {
          throw new Error(`@${String(topicData.author)} membatasi interaksi dengan akunmu.`);
        }
      }
      if (tAuthorLow && tAuthorUid !== currentSession.uid && currentSession.role !== "admin") {
        const authorProf = await getDoc(doc(db, "profiles", tAuthorLow));
        if (authorProf.exists()) {
          const authorSettings = normalizeUserSettings(authorProf.data().settings);
          if (authorSettings.allowReply === "followers") {
            const followDoc = await getDoc(doc(db, "user_follows", `${currentSession.uid}__${tAuthorUid}`));
            if (!followDoc.exists()) {
              throw new Error(`@${String(topicData.author)} membatasi balasan topik hanya untuk pengikutnya.`);
            }
          }
        }
      }
      if (parentReplyId) {
        const prSnap = await getDoc(doc(db, "replies", parentReplyId));
        if (!prSnap.exists() || String(prSnap.data().topicId || "") !== opts.topicId) {
          throw new Error("Balasan induk tidak ditemukan pada topik ini.");
        }
      }
    } catch (err) {
      if (err instanceof Error && (err.message.includes("Topik") || err.message.includes("terkunci") || err.message.includes("membatasi") || err.message.includes("induk"))) throw err;
      handleFirestoreError(err, OperationType.GET, `topics/${opts.topicId}`);
    }

    const id = genId("r");
    const parsed = extractJualBlocks(contentRaw, "reply", id);
    const quoteId = (opts.quoteId || "").trim().slice(0, 128);
    const quoteAuthor = (opts.quoteAuthor || "").trim().slice(0, 24);
    const quoteSnippet = (opts.quoteSnippet || "").replace(/\s+/g, " ").trim().slice(0, 180);

    try {
      await setDoc(doc(db, "replies", id), {
        id,
        topicId: opts.topicId,
        parentReplyId,
        author: currentSession.username,
        authorUid: currentSession.uid,
        content: parsed.publicContent,
        jualPrices: parsed.prices,
        quoteId,
        quoteAuthor,
        quoteSnippet,
        edited: false,
        hidden: false,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      for (const sec of parsed.secrets) {
        await setDoc(doc(db, "replies", id, "secrets", String(sec.idx)), {
          parentId: id,
          authorUid: currentSession.uid,
          price: sec.price,
          secretText: sec.secretText,
          createdAt: serverTimestamp(),
        });
      }
      await updateDoc(doc(db, "topics", opts.topicId), {
        replyCount: increment(1),
        lastAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, `replies/${id}`);
    }

    let awarded = 0;
    if (contentRaw.length >= COIN_MIN_REPLY_LEN) {
      awarded = await awardDailyActivityCoin(currentSession, "reply");
    }
    if (awarded === 0) await incrementProfilePostStat(currentSession, "reply");

    await sendMentionAndReplyNotifications({
      fromUser: currentSession.username,
      fromUid: currentSession.uid,
      content: contentRaw,
      topicId: opts.topicId,
      topicTitle: String(topicData.title || ""),
      replyToAuthor: {
        username: String(topicData.author || ""),
        uid: String(topicData.authorUid || ""),
      },
    });

    return { id, awarded, balance: currentSession.coins };
  },

  async editItem(opts: {
    kind: "topic" | "reply";
    id: string;
    title?: string;
    content: string;
    tags?: string[] | string;
    isQuestion?: boolean;
  }): Promise<void> {
    if (!currentSession) throw new Error("Harus masuk dulu");
    const contentRaw = (opts.content || "").trim().slice(0, 20000);
    if (!contentRaw) throw new Error("Isi tidak boleh kosong");

    const coll = opts.kind === "topic" ? "topics" : "replies";
    const ref = doc(db, coll, opts.id);
    const snap = await getDoc(ref);
    if (!snap.exists()) throw new Error("Tulisan tidak ditemukan");
    const existing = snap.data();
    if (existing.authorUid !== currentSession.uid && currentSession.role !== "admin") {
      throw new Error("Ini bukan tulisanmu");
    }

    const parsed = extractJualBlocks(contentRaw, opts.kind, opts.id);

    try {
      const existingSecrets = await getDocs(collection(db, coll, opts.id, "secrets"));
      for (const sd of existingSecrets.docs) {
        await deleteDoc(sd.ref);
      }
      for (const sec of parsed.secrets) {
        await setDoc(doc(db, coll, opts.id, "secrets", String(sec.idx)), {
          parentId: opts.id,
          authorUid: String(existing.authorUid || currentSession.uid),
          price: sec.price,
          secretText: sec.secretText,
          createdAt: serverTimestamp(),
        });
      }

      if (opts.kind === "topic") {
        const title = (opts.title || "").trim().slice(0, 160);
        if (title.length < 3) throw new Error("Judul minimal 3 karakter");
        const tags =
          opts.tags !== undefined
            ? normalizeTags(opts.tags)
            : Array.isArray(existing.tags)
            ? existing.tags
            : [];
        try {
          await setDoc(doc(db, "topics", opts.id, "revisions", genId("rev")), {
            topicId: opts.id,
            title: String(existing.title || title).slice(0, 160),
            content: String(existing.content || "").slice(0, 20000),
            tags: Array.isArray(existing.tags) ? existing.tags.slice(0, 5) : [],
            editedBy: currentSession.username,
            editedByUid: currentSession.uid,
            createdAt: serverTimestamp(),
          });
        } catch {
          // non-fatal revision snapshot
        }
        await updateDoc(ref, {
          title,
          content: parsed.publicContent,
          jualPrices: parsed.prices,
          tags,
          isQuestion:
            opts.isQuestion !== undefined
              ? Boolean(opts.isQuestion)
              : Boolean(existing.isQuestion),
          edited: true,
          updatedAt: serverTimestamp(),
        });
      } else {
        await updateDoc(ref, {
          content: parsed.publicContent,
          jualPrices: parsed.prices,
          edited: true,
          updatedAt: serverTimestamp(),
        });
      }
    } catch (err) {
      if (err instanceof Error && err.message.includes("Judul minimal")) throw err;
      handleFirestoreError(err, OperationType.UPDATE, `${coll}/${opts.id}`);
    }
  },

  async removeItem(kind: "topic" | "reply", id: string): Promise<void> {
    if (!currentSession) throw new Error("Harus masuk dulu");
    try {
      if (kind === "reply") {
        const rRef = doc(db, "replies", id);
        const rSnap = await getDoc(rRef);
        if (!rSnap.exists()) throw new Error("Balasan tidak ditemukan");
        const rData = rSnap.data();
        const rSecrets = await getDocs(collection(db, "replies", id, "secrets"));
        for (const s of rSecrets.docs) await deleteDoc(s.ref);
        await deleteDoc(rRef);
        const tRef = doc(db, "topics", String(rData.topicId));
        const tSnap = await getDoc(tRef);
        if (tSnap.exists() && Number(tSnap.data().replyCount ?? 0) > 0) {
          await updateDoc(tRef, {
            replyCount: increment(-1),
            lastAt: tSnap.data().lastAt || tSnap.data().createdAt,
            updatedAt: serverTimestamp(),
          });
        }
      } else {
        const tRef = doc(db, "topics", id);
        const tSnap = await getDoc(tRef);
        if (!tSnap.exists()) throw new Error("Topik tidak ditemukan");
        const node = String(tSnap.data().node || "");
        const repsSnap = await getDocs(
          query(collection(db, "replies"), where("topicId", "==", id))
        );
        for (const rd of repsSnap.docs) {
          const rs = await getDocs(collection(db, "replies", rd.id, "secrets"));
          for (const s of rs.docs) await deleteDoc(s.ref);
          await deleteDoc(rd.ref);
        }
        const [tSecrets, tRevs] = await Promise.all([
          getDocs(collection(db, "topics", id, "secrets")),
          getDocs(collection(db, "topics", id, "revisions")),
        ]);
        for (const s of tSecrets.docs) await deleteDoc(s.ref);
        for (const rv of tRevs.docs) await deleteDoc(rv.ref);
        await deleteDoc(tRef);
        if (node) {
          const nSnap = await getDoc(doc(db, "nodes", node));
          if (nSnap.exists() && Number(nSnap.data().topicsCount ?? 0) > 0) {
            await updateDoc(doc(db, "nodes", node), {
              topicsCount: increment(-1),
            });
          }
        }
      }
    } catch (err) {
      if (err instanceof Error && err.message.includes("tidak ditemukan")) throw err;
      handleFirestoreError(err, OperationType.DELETE, `${kind}/${id}`);
    }
  },

  async moderateTopic(id: string, action: "pin" | "lock" | "hide" | "delete"): Promise<void> {
    if (!currentSession) throw new Error("Harus masuk dulu");
    if (action === "delete") {
      await this.removeItem("topic", id);
      return;
    }
    const tRef = doc(db, "topics", id);
    try {
      const tSnap = await getDoc(tRef);
      if (!tSnap.exists()) throw new Error("Topik tidak ditemukan");
      const t = tSnap.data();
      if (action === "pin") {
        await updateDoc(tRef, { pinned: !t.pinned, updatedAt: serverTimestamp() });
      } else if (action === "lock") {
        await updateDoc(tRef, { locked: !t.locked, updatedAt: serverTimestamp() });
      } else if (action === "hide") {
        await updateDoc(tRef, { hidden: !t.hidden, updatedAt: serverTimestamp() });
      }
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `topics/${id}`);
    }
  },

  async toggleReaction(
    targetKind: "topic" | "reply",
    targetId: string,
    emoji: ReactionEmoji
  ): Promise<{ counts: Record<string, number>; mine: string[] }> {
    if (!currentSession) throw new Error("Masuk dulu untuk memberi reaksi.");
    if (targetId.startsWith("seed_") && !(await getDoc(doc(db, targetKind === "topic" ? "topics" : "replies", targetId))).exists()) {
      throw new Error("Reaksi pada contoh awal aktif setelah topik dibuat/diimpor ke database.");
    }
    const rid = `${currentSession.uid}__${targetKind}_${targetId}_${emoji}`;
    const rRef = doc(db, "reactions", rid);
    try {
      const existing = await getDoc(rRef);
      if (existing.exists()) {
        await deleteDoc(rRef);
      } else {
        await setDoc(rRef, {
          uid: currentSession.uid,
          username: currentSession.username,
          targetKind,
          targetId,
          emoji,
          createdAt: serverTimestamp(),
        });
      }
      const map = await fetchReactionsMap(targetKind, [targetId], currentSession.uid);
      return map[targetId] || { counts: {}, mine: [] };
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `reactions/${rid}`);
    }
  },

  async unlockJual(kind: "topic" | "reply", refId: string, idx: number): Promise<{ balance: number }> {
    if (!currentSession) throw new Error("Harus masuk dulu");
    const coll = kind === "topic" ? "topics" : "replies";
    const pRef = doc(db, coll, refId);
    const pSnap = await getDoc(pRef);
    if (!pSnap.exists()) throw new Error("Konten tidak ditemukan");
    const parent = pSnap.data();
    const prices = Array.isArray(parent.jualPrices) ? parent.jualPrices : [];
    const price = Number(prices[idx] ?? 0);
    if (!price || price < 1) throw new Error("Blok berbayar tidak ditemukan");
    if (parent.authorUid === currentSession.uid) throw new Error("Ini tulisanmu sendiri");

    const unlockId = `${currentSession.uid}__${kind}_${refId}_${idx}`;
    const uSnap = await getDoc(doc(db, "unlocks", unlockId));
    if (uSnap.exists()) throw new Error("Konten ini sudah kamu buka");

    const buyerRef = doc(db, "profiles", currentSession.usernameLower);
    const buyerSnap = await getDoc(buyerRef);
    const buyerCoins = buyerSnap.exists() ? Number(buyerSnap.data().coins ?? 0) : currentSession.coins;
    if (buyerCoins < price) throw new Error("Saldo POSK tidak cukup");

    const authorName = String(parent.author || "");
    const authorUid = String(parent.authorUid || "");
    const fee = Math.floor((price * JUAL_FEE_PCT) / 100);
    const net = price - fee;

    try {
      const sellerRef = doc(db, "profiles", authorName.toLowerCase());
      const sellerSnap = await getDoc(sellerRef);
      const batch = writeBatch(db);
      batch.update(buyerRef, {
        coins: buyerCoins - price,
        updatedAt: serverTimestamp(),
      });
      if (sellerSnap.exists() && net > 0) {
        const sellerCoins = Number(sellerSnap.data().coins ?? 0);
        batch.update(sellerRef, {
          coins: sellerCoins + net,
          updatedAt: serverTimestamp(),
        });
      }
      batch.set(doc(db, "unlocks", unlockId), {
        uid: currentSession.uid,
        username: currentSession.username,
        kind,
        refId,
        idx,
        price,
        fee,
        author: authorName,
        authorUid,
        createdAt: serverTimestamp(),
      });
      batch.set(doc(db, "coin_tx", genId("tx")), {
        uid: currentSession.uid,
        fromUser: currentSession.username,
        fromUid: currentSession.uid,
        toUser: authorName,
        toUid: authorUid,
        amount: Math.max(1, net),
        type: "unlock",
        note: `Buka konten berbayar seharga ${price} POSK`,
        createdAt: serverTimestamp(),
      });
      if (fee > 0) {
        batch.set(doc(db, "coin_tx", genId("tx")), {
          uid: currentSession.uid,
          fromUser: currentSession.username,
          fromUid: currentSession.uid,
          toUser: "POSKO",
          toUid: "",
          amount: fee,
          type: "fee",
          note: "Biaya pos 10% buka konten",
          createdAt: serverTimestamp(),
        });
      }
      await batch.commit();
      currentSession.coins = buyerCoins - price;
      notifyAuthChange();
      return { balance: currentSession.coins };
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `unlocks/${unlockId}`);
    }
  },

  async tipUser(toUsername: string, amount: number): Promise<{ balance: number }> {
    if (!currentSession) throw new Error("Harus masuk dulu");
    if (!Number.isInteger(amount) || amount < 1 || amount > 1000) {
      throw new Error("Tip antara 1 sampai 1000 POSK");
    }
    if (toUsername.toLowerCase() === currentSession.usernameLower) {
      throw new Error("Tidak bisa kasih tip ke diri sendiri");
    }

    const senderRef = doc(db, "profiles", currentSession.usernameLower);
    const recvRef = doc(db, "profiles", toUsername.toLowerCase());
    try {
      const [sSnap, rSnap] = await Promise.all([getDoc(senderRef), getDoc(recvRef)]);
      if (!rSnap.exists()) throw new Error("User tujuan tidak ditemukan");
      const sCoins = sSnap.exists() ? Number(sSnap.data().coins ?? 0) : currentSession.coins;
      if (sCoins < amount) throw new Error("Saldo POSK tidak cukup");
      const rData = rSnap.data();
      const rSettings = normalizeUserSettings(rData.settings);
      if (!rSettings.allowTip) {
        throw new Error(`@${String(rData.username || toUsername)} menonaktifkan penerimaan Tip POSK di pengaturannya.`);
      }
      const rCoins = Number(rData.coins ?? 0);

      const batch = writeBatch(db);
      batch.update(senderRef, {
        coins: sCoins - amount,
        updatedAt: serverTimestamp(),
      });
      batch.update(recvRef, {
        coins: rCoins + amount,
        updatedAt: serverTimestamp(),
      });
      batch.set(doc(db, "coin_tx", genId("tx")), {
        uid: currentSession.uid,
        fromUser: currentSession.username,
        fromUid: currentSession.uid,
        toUser: String(rData.username || toUsername),
        toUid: String(rData.uid || ""),
        amount,
        type: "tip",
        note: "",
        createdAt: serverTimestamp(),
      });
      await batch.commit();
      currentSession.coins = sCoins - amount;
      notifyAuthChange();
      return { balance: currentSession.coins };
    } catch (err) {
      if (err instanceof Error && (err.message.includes("POSK") || err.message.includes("ditemukan") || err.message.includes("menonaktifkan"))) throw err;
      handleFirestoreError(err, OperationType.WRITE, `profiles/${toUsername.toLowerCase()}`);
    }
  },

  async grantCoins(toUsername: string, amount: number): Promise<void> {
    if (!currentSession || currentSession.role !== "admin") {
      throw new Error("Hanya admin yang bisa grant POSKOIN");
    }
    if (!Number.isInteger(amount) || amount === 0 || Math.abs(amount) > 100000) {
      throw new Error("Jumlah grant tidak valid");
    }
    const targetRef = doc(db, "profiles", toUsername.toLowerCase());
    try {
      const snap = await getDoc(targetRef);
      if (!snap.exists()) throw new Error("User tidak ditemukan");
      const t = snap.data();
      const cur = Number(t.coins ?? 0);
      if (amount < 0 && cur < -amount) {
        throw new Error("Saldo user tidak cukup untuk ditarik segitu");
      }
      const batch = writeBatch(db);
      batch.update(targetRef, {
        coins: cur + amount,
        updatedAt: serverTimestamp(),
      });
      batch.set(doc(db, "coin_tx", genId("tx")), {
        uid: String(t.uid || currentSession.uid),
        fromUser: amount > 0 ? currentSession.username : String(t.username || toUsername),
        fromUid: amount > 0 ? currentSession.uid : String(t.uid || ""),
        toUser: amount > 0 ? String(t.username || toUsername) : "",
        toUid: amount > 0 ? String(t.uid || "") : "",
        amount: Math.abs(amount),
        type: "grant",
        note:
          amount > 0
            ? `Grant dari admin ${currentSession.username}`
            : `Ditarik oleh admin ${currentSession.username}`,
        createdAt: serverTimestamp(),
      });
      await batch.commit();
    } catch (err) {
      if (err instanceof Error && (err.message.includes("Saldo") || err.message.includes("User"))) throw err;
      handleFirestoreError(err, OperationType.UPDATE, `profiles/${toUsername.toLowerCase()}`);
    }
  },

  async getProfile(username: string): Promise<Record<string, unknown>> {
    const low = username.toLowerCase();
    try {
      const [snap, nodesSnap, followersSnap, followingSnap] = await Promise.all([
        getDoc(doc(db, "profiles", low)),
        getDocs(collection(db, "nodes")),
        getDocs(query(collection(db, "user_follows"), where("targetUsernameLower", "==", low))),
        getDocs(query(collection(db, "user_follows"), where("followerUsernameLower", "==", low))),
      ]);
      const allNodes = nodesSnap.docs.map((d) => ({
        id: d.id,
        name: String(d.data().name || d.id),
        color: String(d.data().color || "#0b5a34"),
        owner: String(d.data().owner || ""),
        ownerUid: String(d.data().ownerUid || ""),
      }));
      const followersCount = followersSnap.size;
      const followingCount = followingSnap.size;
      const isFollowing = Boolean(
        currentSession && followersSnap.docs.some((d) => String(d.data().followerUid || "") === currentSession?.uid)
      );

      const resolvePinnedTopic = async (topicId: string, ownerUname: string): Promise<Record<string, unknown> | null> => {
        if (!topicId) return null;
        try {
          const ts = await getDoc(doc(db, "topics", topicId));
          if (ts.exists()) {
            const td = ts.data();
            if (String(td.author || "").toLowerCase() === ownerUname.toLowerCase()) {
              return {
                id: ts.id,
                node: String(td.node || "umum"),
                author: String(td.author || ""),
                title: String(td.title || ""),
                content: stripJualForList(String(td.content || "")),
                tags: Array.isArray(td.tags) ? td.tags : [],
                pinned: Boolean(td.pinned),
                locked: Boolean(td.locked),
                edited: Boolean(td.edited),
                replies: Number(td.replyCount ?? 0),
                views: Number(td.views ?? 0),
                created: toIso(td.createdAt),
                last: toIso(td.lastAt || td.createdAt),
              };
            }
          }
        } catch {
          // ignore unreadable pinned topic
        }
        const st = STARTER_SHOWCASE_TOPICS.find(
          (t) => t.id === topicId && t.author.toLowerCase() === ownerUname.toLowerCase()
        );
        if (st) {
          return {
            ...st,
            content: stripJualForList(st.content),
            replies: st.replyCount,
          };
        }
        return null;
      };

      if (!snap.exists()) {
        const showcaseMap: Record<string, Record<string, unknown>> = {
          driyan: {
            username: "driyan",
            displayName: "Driyan",
            headline: "Penggagas & Penjaga Pos Utama POSKO",
            location: "Indonesia",
            skills: ["Komunitas", "Infrastruktur", "Web"],
            links: { website: "https://www.poskoo.my.id" },
            bannerPreset: "emerald",
            bannerUrl: "",
            pinnedTopicId: "seed_t1",
            role: "admin",
            joined: "2026-10-22",
            bio: "Penjaga pos utama. Selalu siaga, selalu ada obrolan.",
            avatar: "kucing",
            coins: 120,
            stats: { topics: 1, replies: 2, followers: followersCount, following: followingCount },
            isFollowing,
            isShowcaseProfile: true,
            ownedNodes: DEFAULT_NODES.map((n) => ({ id: n.id, name: n.name, color: n.color })),
          },
          cia: {
            username: "cia",
            displayName: "Cia",
            headline: "Kurator Teknologi, AI & Open Source",
            location: "Jakarta",
            skills: ["AI Models", "TypeScript", "Riset"],
            links: {},
            bannerPreset: "forest",
            bannerUrl: "",
            pinnedTopicId: "seed_t3",
            role: "member",
            joined: "2026-10-23",
            bio: "Suka mantau rilisan AI & ngulik proyek seru.",
            avatar: "rubah",
            coins: 65,
            stats: { topics: 2, replies: 1, followers: followersCount, following: followingCount },
            isFollowing,
            isShowcaseProfile: true,
            ownedNodes: [],
          },
          warga01: {
            username: "warga01",
            displayName: "Warga 01",
            headline: "Pegiat Mikrokontroler & Self-Hosting",
            location: "Bandung",
            skills: ["Linux", "Arduino", "Self-Hosting"],
            links: {},
            bannerPreset: "mint",
            bannerUrl: "",
            pinnedTopicId: "seed_t4",
            role: "member",
            joined: "2026-10-22",
            bio: "Warga baru yang hobi ngulik hardware & self-hosting.",
            avatar: "kodok",
            coins: 45,
            stats: { topics: 2, replies: 2, followers: followersCount, following: followingCount },
            isFollowing,
            isShowcaseProfile: true,
            ownedNodes: [],
          },
        };
        if (showcaseMap[low]) {
          const item = showcaseMap[low];
          const pinnedTopic = await resolvePinnedTopic(String(item.pinnedTopicId || ""), String(item.username || ""));
          return { ...item, settings: { ...DEFAULT_SETTINGS }, pinnedTopic };
        }
        throw new Error("User tidak ditemukan");
      }
      const p = snap.data();
      const uname = String(p.username || username);
      const pUid = String(p.uid || "");
      const ownedNodes = allNodes
        .filter((n) => n.ownerUid === pUid || n.owner.toLowerCase() === uname.toLowerCase())
        .map((n) => ({ id: n.id, name: n.name, color: n.color }));
      const pinnedTopicId = String(p.pinnedTopicId || "");
      const pinnedTopic = await resolvePinnedTopic(pinnedTopicId, uname);
      const pSettings = normalizeUserSettings(p.settings);
      let blockModeWithViewer: "mute" | "block" | "none" = "none";
      if (currentSession && pUid && pUid !== currentSession.uid) {
        try {
          const blk = await getDoc(doc(db, "user_blocks", `${currentSession.uid}__${pUid}`));
          if (blk.exists()) {
            const m = String(blk.data().mode || "");
            if (m === "mute" || m === "block") blockModeWithViewer = m;
          }
        } catch {
          // non-fatal
        }
      }
      return {
        uid: pUid,
        username: uname,
        displayName: String(p.displayName || ""),
        headline: String(p.headline || ""),
        location: String(p.location || ""),
        skills: normalizeSkillsInput(p.skills),
        links: readStoredLinks(p.links),
        bannerPreset: normalizeBannerPreset(p.bannerPreset),
        bannerUrl: String(p.bannerUrl || ""),
        pinnedTopicId,
        pinnedTopic,
        settings: pSettings,
        role: String(p.role || "member"),
        joined: String(p.joined || ""),
        bio: String(p.bio || ""),
        avatar: effectiveAvatar(p),
        coins: Number(p.coins ?? 0),
        owned: Array.isArray(p.avatarOwned) ? p.avatarOwned : [],
        ownedNodes,
        isFollowing,
        blockModeWithViewer,
        checkinStreak: Number(p.checkinStreak ?? 0),
        bestAnswersCount: Number(p.bestAnswersCount ?? 0),
        stats: {
          topics: Number(p.topicsCount ?? 0),
          replies: Number(p.repliesCount ?? 0),
          followers: followersCount,
          following: followingCount,
        },
      };
    } catch (err) {
      if (err instanceof Error && err.message.includes("tidak ditemukan")) throw err;
      handleFirestoreError(err, OperationType.GET, `profiles/${low}`);
    }
  },

  async toggleFollowUser(targetUsername: string, follow: boolean): Promise<{ following: boolean; followersCount: number }> {
    if (!currentSession) throw new Error("Harus masuk dulu");
    const targetLow = targetUsername.trim().toLowerCase();
    if (!targetLow) throw new Error("User tidak valid");
    if (targetLow === currentSession.usernameLower) {
      throw new Error("Kamu tidak bisa mengikuti akun sendiri");
    }
    try {
      const targetSnap = await getDoc(doc(db, "profiles", targetLow));
      if (!targetSnap.exists()) {
        throw new Error("Akun demo belum terdaftar penuh — ikuti warga aktif yang sudah masuk POSKO.");
      }
      const targetData = targetSnap.data();
      const targetUid = String(targetData.uid || "");
      const targetCanonical = String(targetData.username || targetUsername);
      if (!targetUid || targetUid === currentSession.uid) {
        throw new Error("Tidak dapat mengikuti akun ini");
      }
      const followId = `${currentSession.uid}__${targetUid}`;
      const followRef = doc(db, "user_follows", followId);
      if (follow) {
        await setDoc(followRef, {
          followerUid: currentSession.uid,
          followerUsername: currentSession.username,
          followerUsernameLower: currentSession.usernameLower,
          targetUid,
          targetUsername: targetCanonical,
          targetUsernameLower: targetLow,
          createdAt: serverTimestamp(),
        });
      } else {
        await deleteDoc(followRef);
      }
      const followersSnap = await getDocs(
        query(collection(db, "user_follows"), where("targetUsernameLower", "==", targetLow))
      );
      return { following: follow, followersCount: followersSnap.size };
    } catch (err) {
      if (err instanceof Error && (err.message.includes("sendiri") || err.message.includes("demo") || err.message.includes("Tidak dapat") || err.message.includes("tidak valid"))) {
        throw err;
      }
      handleFirestoreError(err, OperationType.WRITE, `user_follows/${targetLow}`);
    }
  },

  async getFollowList(
    username: string,
    kind: "followers" | "following"
  ): Promise<Array<Record<string, unknown>>> {
    const low = username.trim().toLowerCase();
    try {
      const fieldName = kind === "followers" ? "targetUsernameLower" : "followerUsernameLower";
      const snap = await getDocs(query(collection(db, "user_follows"), where(fieldName, "==", low)));
      const handles = snap.docs
        .map((d) => {
          const data = d.data();
          return {
            username: String(kind === "followers" ? data.followerUsername : data.targetUsername),
            usernameLower: String(kind === "followers" ? data.followerUsernameLower : data.targetUsernameLower),
            created: toIso(data.createdAt),
          };
        })
        .sort((a, b) => b.created.localeCompare(a.created));

      const results = await Promise.all(
        handles.slice(0, 60).map(async (item) => {
          try {
            const ps = await getDoc(doc(db, "profiles", item.usernameLower));
            if (ps.exists()) {
              const pd = ps.data();
              return {
                username: String(pd.username || item.username),
                displayName: String(pd.displayName || ""),
                headline: String(pd.headline || pd.bio || ""),
                avatar: effectiveAvatar(pd),
              };
            }
          } catch {
            // fallback minimal info
          }
          return {
            username: item.username,
            displayName: "",
            headline: "",
            avatar: "kucing",
          };
        })
      );
      return results;
    } catch (err) {
      handleFirestoreError(err, OperationType.LIST, "user_follows");
    }
  },

  async getMemberReplies(username: string): Promise<Array<Record<string, unknown>>> {
    const low = username.toLowerCase();
    try {
      const snap = await getDocs(query(collection(db, "replies"), where("author", "==", username)));
      const liveItems: Array<Record<string, unknown>> = snap.docs.map((d) => {
        const r = d.data();
        return {
          id: d.id,
          topicId: String(r.topicId || ""),
          snippet: stripJualForList(String(r.content || "")).slice(0, 140),
          created: toIso(r.createdAt),
        };
      });

      const seenIds = new Set(liveItems.map((i) => String(i.id)));
      for (const [tid, arr] of Object.entries(STARTER_SHOWCASE_REPLIES)) {
        for (const sr of arr) {
          if (String(sr.author || "").toLowerCase() === low && !seenIds.has(String(sr.id))) {
            liveItems.push({
              id: String(sr.id),
              topicId: tid,
              snippet: stripJualForList(String(sr.content || "")).slice(0, 140),
              created: String(sr.created || ""),
            });
          }
        }
      }

      liveItems.sort((a, b) => String(b.created).localeCompare(String(a.created)));
      const top = liveItems.slice(0, 25);
      const uniqueTopicIds = [...new Set(top.map((i) => String(i.topicId)).filter(Boolean))];
      const titleMap = new Map<string, string>();
      for (const st of STARTER_SHOWCASE_TOPICS) {
        titleMap.set(st.id, st.title);
      }
      await Promise.all(
        uniqueTopicIds.map(async (tid) => {
          if (titleMap.has(tid)) return;
          try {
            const ts = await getDoc(doc(db, "topics", tid));
            if (ts.exists()) titleMap.set(tid, String(ts.data().title || "(tanpa judul)"));
          } catch {
            // ignore missing topic
          }
        })
      );

      return top.map((item) => ({
        ...item,
        topicTitle: titleMap.get(String(item.topicId)) || "(topik terhapus)",
      }));
    } catch (err) {
      handleFirestoreError(err, OperationType.LIST, "replies");
    }
  },

  async getMemberMedia(username: string): Promise<Array<Record<string, unknown>>> {
    const low = username.toLowerCase();
    try {
      const [tSnap, rSnap] = await Promise.all([
        getDocs(query(collection(db, "topics"), where("author", "==", username))),
        getDocs(query(collection(db, "replies"), where("author", "==", username))),
      ]);

      const titleMap = new Map<string, string>();
      for (const st of STARTER_SHOWCASE_TOPICS) {
        titleMap.set(st.id, st.title);
      }

      const items: Array<Record<string, unknown>> = [];
      const seenKeys = new Set<string>();

      const pushExtracted = (
        sourceKind: "topic" | "reply",
        topicId: string,
        topicTitle: string,
        content: string,
        created: string
      ) => {
        for (const m of extractMediaFromContent(content)) {
          const dedupKey = `${topicId}:${m.url}`;
          if (seenKeys.has(dedupKey)) continue;
          seenKeys.add(dedupKey);
          items.push({
            ...m,
            sourceKind,
            topicId,
            topicTitle,
            created,
          });
        }
      };

      for (const d of tSnap.docs) {
        const t = d.data();
        const title = String(t.title || "(tanpa judul)");
        titleMap.set(d.id, title);
        pushExtracted("topic", d.id, title, String(t.content || ""), toIso(t.createdAt));
      }

      for (const st of STARTER_SHOWCASE_TOPICS) {
        if (st.author.toLowerCase() === low && !tSnap.docs.some((d) => d.id === st.id)) {
          pushExtracted("topic", st.id, st.title, st.content, st.created);
        }
      }

      const replyDocs = rSnap.docs.map((d) => ({
        id: d.id,
        topicId: String(d.data().topicId || ""),
        content: String(d.data().content || ""),
        created: toIso(d.data().createdAt),
      }));

      for (const [tid, arr] of Object.entries(STARTER_SHOWCASE_REPLIES)) {
        for (const sr of arr) {
          if (String(sr.author || "").toLowerCase() === low && !replyDocs.some((x) => x.id === String(sr.id))) {
            replyDocs.push({
              id: String(sr.id),
              topicId: tid,
              content: String(sr.content || ""),
              created: String(sr.created || ""),
            });
          }
        }
      }

      const missingTopicIds = [...new Set(replyDocs.map((r) => r.topicId).filter((tid) => tid && !titleMap.has(tid)))];
      await Promise.all(
        missingTopicIds.map(async (tid) => {
          try {
            const ts = await getDoc(doc(db, "topics", tid));
            if (ts.exists()) titleMap.set(tid, String(ts.data().title || "(tanpa judul)"));
          } catch {
            // ignore missing topic
          }
        })
      );

      for (const r of replyDocs) {
        pushExtracted(
          "reply",
          r.topicId,
          titleMap.get(r.topicId) || "(topik terhapus)",
          r.content,
          r.created
        );
      }

      items.sort((a, b) => String(b.created).localeCompare(String(a.created)));
      return items.slice(0, 36);
    } catch (err) {
      handleFirestoreError(err, OperationType.LIST, "topics");
    }
  },

  async updateProfile(opts: {
    bio?: string;
    displayName?: string;
    headline?: string;
    location?: string;
    skills?: string[] | string;
    links?: Record<string, unknown>;
    bannerPreset?: string;
    bannerUrl?: string;
    pinnedTopicId?: string;
    avatarConfig?: unknown;
    avatarPreset?: string;
  }): Promise<ViewerSession> {
    if (!currentSession) throw new Error("Harus masuk dulu");
    const pRef = doc(db, "profiles", currentSession.usernameLower);
    try {
      if (opts.avatarPreset !== undefined) {
        const preset = String(opts.avatarPreset || "").trim();
        if (!AVATAR_IDS.includes(preset)) {
          throw new Error("Pilihan avatar klasik tidak dikenal");
        }
        await updateDoc(pRef, {
          avatar: preset,
          avatarAsset: null,
          updatedAt: serverTimestamp(),
        });
        currentSession.avatar = preset;
      } else if (opts.avatarConfig !== undefined) {
        const res = validateAssetConfig(opts.avatarConfig, currentSession.owned);
        if (res.error || !res.parsed) throw new Error(res.error || "Config tidak valid");
        await updateDoc(pRef, {
          avatarAsset: res.parsed,
          avatar: "",
          updatedAt: serverTimestamp(),
        });
        currentSession.avatar = "a:" + JSON.stringify(res.parsed);
      } else {
        const patch: Record<string, unknown> = { updatedAt: serverTimestamp() };
        if (opts.bio !== undefined) {
          const bio = String(opts.bio || "").trim().slice(0, 160);
          patch.bio = bio;
          currentSession.bio = bio;
        }
        if (opts.displayName !== undefined) {
          const displayName = String(opts.displayName || "").trim().replace(/\s+/g, " ").slice(0, 48);
          patch.displayName = displayName;
          currentSession.displayName = displayName;
        }
        if (opts.headline !== undefined) {
          const headline = String(opts.headline || "").trim().replace(/\s+/g, " ").slice(0, 80);
          patch.headline = headline;
          currentSession.headline = headline;
        }
        if (opts.location !== undefined) {
          const location = String(opts.location || "").trim().replace(/\s+/g, " ").slice(0, 48);
          patch.location = location;
          currentSession.location = location;
        }
        if (opts.skills !== undefined) {
          const skills = normalizeSkillsInput(opts.skills);
          patch.skills = skills;
          currentSession.skills = skills;
        }
        if (opts.links !== undefined) {
          const links = sanitizeProfileLinks(opts.links);
          patch.links = links;
          currentSession.links = links;
        }
        if (opts.bannerPreset !== undefined) {
          const preset = normalizeBannerPreset(opts.bannerPreset);
          patch.bannerPreset = preset;
          currentSession.bannerPreset = preset;
        }
        if (opts.bannerUrl !== undefined) {
          const bUrl = sanitizeBannerUrl(opts.bannerUrl);
          patch.bannerUrl = bUrl;
          currentSession.bannerUrl = bUrl;
        }
        if (opts.pinnedTopicId !== undefined) {
          const pTid = String(opts.pinnedTopicId || "").trim().slice(0, 128);
          if (pTid) {
            const ts = await getDoc(doc(db, "topics", pTid));
            if (!ts.exists() || String(ts.data().authorUid || "") !== currentSession.uid) {
              throw new Error("Topik disematkan hanya boleh memilih topik milikmu sendiri");
            }
          }
          patch.pinnedTopicId = pTid;
          currentSession.pinnedTopicId = pTid;
        }
        await updateDoc(pRef, patch);
      }
      notifyAuthChange();
      return currentSession;
    } catch (err) {
      if (
        err instanceof Error &&
        (err.message.includes("valid") ||
          err.message.includes("dikenal") ||
          err.message.includes("http") ||
          err.message.includes("karakter") ||
          err.message.includes("Topik disematkan"))
      ) {
        throw err;
      }
      handleFirestoreError(err, OperationType.UPDATE, `profiles/${currentSession.usernameLower}`);
    }
  },

  async updateSettings(patch: Partial<UserSettings>): Promise<UserSettings> {
    if (!currentSession) throw new Error("Harus masuk dulu");
    const next = normalizeUserSettings({
      ...currentSession.settings,
      ...(patch || {}),
    });
    const pRef = doc(db, "profiles", currentSession.usernameLower);
    try {
      await updateDoc(pRef, {
        settings: next,
        updatedAt: serverTimestamp(),
      });
      currentSession.settings = next;
      notifyAuthChange();
      return next;
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `profiles/${currentSession.usernameLower}`);
    }
  },

  async getCoins(): Promise<{ balance: number; history: Array<Record<string, unknown>> }> {
    if (!currentSession) throw new Error("Harus masuk dulu");
    try {
      const [pSnap, s1, s2] = await Promise.all([
        getDoc(doc(db, "profiles", currentSession.usernameLower)),
        getDocs(query(collection(db, "coin_tx"), where("uid", "==", currentSession.uid))),
        getDocs(query(collection(db, "coin_tx"), where("toUid", "==", currentSession.uid))),
      ]);
      const balance = pSnap.exists() ? Number(pSnap.data().coins ?? 0) : currentSession.coins;
      currentSession.coins = balance;
      const seen = new Map<string, Record<string, unknown>>();
      for (const snap of [s1, s2]) {
        for (const d of snap.docs) {
          const x = d.data();
          seen.set(d.id, {
            id: d.id,
            from: String(x.fromUser || "") || null,
            to: String(x.toUser || "") || null,
            amount: Number(x.amount ?? 0),
            type: String(x.type || ""),
            note: String(x.note || ""),
            created: toIso(x.createdAt),
          });
        }
      }
      const history = [...seen.values()]
        .sort((a, b) => String(b.created).localeCompare(String(a.created)))
        .slice(0, 40);
      return { balance, history };
    } catch (err) {
      handleFirestoreError(err, OperationType.LIST, "coin_tx");
    }
  },

  async getFavs(): Promise<{ ids: string[]; topics: Array<Record<string, unknown>> }> {
    if (!currentSession) return { ids: [], topics: [] };
    try {
      const fSnap = await getDocs(
        query(collection(db, "favs"), where("uid", "==", currentSession.uid))
      );
      const sorted = fSnap.docs
        .map((d) => ({ topicId: String(d.data().topicId || ""), created: toIso(d.data().createdAt) }))
        .sort((a, b) => b.created.localeCompare(a.created));
      const ids = sorted.map((x) => x.topicId);
      const topics: Array<Record<string, unknown>> = [];
      for (const tid of ids) {
        const tSnap = await getDoc(doc(db, "topics", tid));
        if (tSnap.exists()) {
          const d = tSnap.data();
          topics.push({
            id: tSnap.id,
            node: String(d.node || "umum"),
            author: String(d.author || ""),
            title: String(d.title || ""),
            content: stripJualForList(String(d.content || "")),
            tags: Array.isArray(d.tags) ? d.tags : [],
            pinned: Boolean(d.pinned),
            locked: Boolean(d.locked),
            replies: Number(d.replyCount ?? 0),
            views: Number(d.views ?? 0),
            created: toIso(d.createdAt),
            last: toIso(d.lastAt || d.createdAt),
          });
        }
      }
      const avMap = await fetchProfileMap(topics.map((t) => String(t.author)));
      for (const t of topics) t.avatar = avMap[String(t.author)] || "";
      return { ids, topics };
    } catch (err) {
      handleFirestoreError(err, OperationType.LIST, "favs");
    }
  },

  async toggleFav(topicId: string): Promise<{ fav: boolean }> {
    if (!currentSession) throw new Error("Harus masuk dulu");
    const fid = `${currentSession.uid}__${topicId}`;
    const ref = doc(db, "favs", fid);
    try {
      const snap = await getDoc(ref);
      if (snap.exists()) {
        await deleteDoc(ref);
        return { fav: false };
      }
      await setDoc(ref, {
        uid: currentSession.uid,
        username: currentSession.username,
        topicId,
        createdAt: serverTimestamp(),
      });
      return { fav: true };
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `favs/${fid}`);
    }
  },

  async getTimeline(): Promise<{ events: Array<Record<string, unknown>> }> {
    if (!currentSession) throw new Error("Harus masuk dulu");
    try {
      const [myTopicsSnap, myRepliesSnap, coins] = await Promise.all([
        getDocs(query(collection(db, "topics"), where("author", "==", currentSession.username))),
        getDocs(query(collection(db, "replies"), where("author", "==", currentSession.username))),
        this.getCoins(),
      ]);
      const events: Array<Record<string, unknown>> = [];
      for (const d of myTopicsSnap.docs) {
        const t = d.data();
        events.push({
          kind: "topic",
          ts: toIso(t.createdAt),
          topic: d.id,
          title: String(t.title || ""),
        });
      }
      const topicTitleCache = new Map<string, string>();
      for (const d of myTopicsSnap.docs) {
        topicTitleCache.set(d.id, String(d.data().title || ""));
      }
      for (const d of myRepliesSnap.docs) {
        const r = d.data();
        const tid = String(r.topicId || "");
        let title = topicTitleCache.get(tid);
        if (title === undefined) {
          const ts = await getDoc(doc(db, "topics", tid));
          title = ts.exists() ? String(ts.data().title || "") : "(topik terhapus)";
          topicTitleCache.set(tid, title);
        }
        events.push({
          kind: "reply",
          ts: toIso(r.createdAt),
          topic: tid,
          title,
          snippet: stripJualForList(String(r.content || "")).slice(0, 90),
        });
      }
      for (const tx of coins.history) {
        events.push({
          kind: "coin",
          ts: tx.created,
          amount: tx.amount,
          type: tx.type,
          note: tx.note,
          from: tx.from,
          to: tx.to,
        });
      }
      events.sort((a, b) => String(b.ts).localeCompare(String(a.ts)));
      return { events: events.slice(0, 60) };
    } catch (err) {
      handleFirestoreError(err, OperationType.LIST, "timeline");
    }
  },

  async getNotifs(): Promise<{ unread: number; items: Array<Record<string, unknown>> }> {
    if (!currentSession) return { unread: 0, items: [] };
    try {
      const snap = await getDocs(
        query(collection(db, "notifs"), where("recipientUid", "==", currentSession.uid))
      );
      const items = snap.docs
        .map((d) => {
          const n = d.data();
          return {
            id: d.id,
            from: String(n.fromUser || ""),
            kind: String(n.kind || "mention"),
            topic: String(n.topicId || ""),
            title: String(n.title || ""),
            snippet: String(n.snippet || ""),
            read: Boolean(n.read),
            created: toIso(n.createdAt),
          };
        })
        .filter((it) => {
          if (it.kind === "reply" && !currentSession?.settings.notifReply) return false;
          if (it.kind === "mention" && !currentSession?.settings.notifMention) return false;
          return true;
        })
        .sort((a, b) => String(b.created).localeCompare(String(a.created)));
      const unread = items.filter((i) => !i.read).length;
      return { unread, items: items.slice(0, 35) };
    } catch (err) {
      handleFirestoreError(err, OperationType.LIST, "notifs");
    }
  },

  async markNotifsRead(): Promise<{ unread: number }> {
    if (!currentSession) return { unread: 0 };
    try {
      const snap = await getDocs(
        query(collection(db, "notifs"), where("recipientUid", "==", currentSession.uid))
      );
      const unreadDocs = snap.docs.filter((d) => !d.data().read);
      if (unreadDocs.length) {
        const batch = writeBatch(db);
        for (const d of unreadDocs) {
          batch.update(d.ref, { read: true });
        }
        await batch.commit();
      }
      return { unread: 0 };
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, "notifs");
    }
  },

  async getTopicRevisions(topicId: string): Promise<Array<Record<string, unknown>>> {
    try {
      const snap = await getDocs(collection(db, "topics", topicId, "revisions"));
      return snap.docs
        .map((d) => {
          const x = d.data();
          return {
            id: d.id,
            title: String(x.title || ""),
            content: stripJualForList(String(x.content || "")),
            tags: Array.isArray(x.tags) ? x.tags : [],
            editedBy: String(x.editedBy || ""),
            created: toIso(x.createdAt),
          };
        })
        .sort((a, b) => String(b.created).localeCompare(String(a.created)));
    } catch (err) {
      handleFirestoreError(err, OperationType.LIST, `topics/${topicId}/revisions`);
    }
  },

  async votePoll(topicId: string, optionIdx: number): Promise<{
    poll: {
      question: string;
      options: string[];
      counts: number[];
      totalVotes: number;
      closesAt?: string;
    };
    myVote: number;
  }> {
    if (!currentSession) throw new Error("Masuk dulu untuk ikut poling.");
    const tRef = doc(db, "topics", topicId);
    const voteRef = doc(db, "poll_votes", `${topicId}__${currentSession.uid}`);
    try {
      const [tSnap, pvSnap] = await Promise.all([getDoc(tRef), getDoc(voteRef)]);
      if (!tSnap.exists()) throw new Error("Topik tidak ditemukan");
      if (pvSnap.exists()) throw new Error("Kamu sudah memberikan suara pada poling ini.");
      const poll = normalizePoll(tSnap.data().poll);
      if (!poll) throw new Error("Poling tidak ditemukan");
      if (poll.closesAt && Date.now() > Date.parse(poll.closesAt)) {
        throw new Error("Waktu poling sudah berakhir.");
      }
      if (!Number.isInteger(optionIdx) || optionIdx < 0 || optionIdx >= poll.options.length) {
        throw new Error("Pilihan poling tidak valid.");
      }
      const nextCounts = [...poll.counts];
      nextCounts[optionIdx] = (nextCounts[optionIdx] || 0) + 1;
      const nextPoll = {
        ...poll,
        counts: nextCounts,
        totalVotes: poll.totalVotes + 1,
      };
      const batch = writeBatch(db);
      batch.set(voteRef, {
        topicId,
        uid: currentSession.uid,
        username: currentSession.username,
        optionIdx,
        createdAt: serverTimestamp(),
      });
      batch.update(tRef, {
        poll: nextPoll,
        updatedAt: serverTimestamp(),
      });
      await batch.commit();
      return { poll: nextPoll, myVote: optionIdx };
    } catch (err) {
      if (err instanceof Error && (err.message.includes("sudah") || err.message.includes("berakhir") || err.message.includes("tidak"))) {
        throw err;
      }
      handleFirestoreError(err, OperationType.WRITE, `poll_votes/${topicId}`);
    }
  },

  async markBestAnswer(topicId: string, replyId: string): Promise<{ solutionReplyId: string; rewarded: number }> {
    if (!currentSession) throw new Error("Harus masuk dulu");
    const tRef = doc(db, "topics", topicId);
    try {
      const tSnap = await getDoc(tRef);
      if (!tSnap.exists()) throw new Error("Topik tidak ditemukan");
      const t = tSnap.data();
      if (!t.isQuestion) throw new Error("Topik ini tidak ditandai sebagai Pertanyaan (Q&A).");
      if (t.authorUid !== currentSession.uid && currentSession.role !== "admin") {
        throw new Error("Hanya pembuat topik yang bisa memilih Jawaban Terbaik.");
      }
      const prevSolutionId = String(t.solutionReplyId || "");
      if (!replyId) {
        await updateDoc(tRef, { solutionReplyId: "", updatedAt: serverTimestamp() });
        return { solutionReplyId: "", rewarded: 0 };
      }
      const rSnap = await getDoc(doc(db, "replies", replyId));
      if (!rSnap.exists() || String(rSnap.data().topicId || "") !== topicId) {
        throw new Error("Balasan tidak ditemukan pada topik ini.");
      }
      const rData = rSnap.data();
      const batch = writeBatch(db);
      batch.update(tRef, { solutionReplyId: replyId, updatedAt: serverTimestamp() });

      let rewarded = 0;
      const rAuthorLow = String(rData.author || "").toLowerCase();
      const rAuthorUid = String(rData.authorUid || "");
      if (!prevSolutionId && rAuthorUid && rAuthorUid !== currentSession.uid && rAuthorLow) {
        const rpRef = doc(db, "profiles", rAuthorLow);
        const rpSnap = await getDoc(rpRef);
        if (rpSnap.exists()) {
          const rpData = rpSnap.data();
          const nextCoins = Number(rpData.coins ?? 0) + 5;
          const nextBest = Number(rpData.bestAnswersCount ?? 0) + 1;
          rewarded = 5;
          batch.update(rpRef, {
            coins: nextCoins,
            bestAnswersCount: nextBest,
            updatedAt: serverTimestamp(),
          });
          batch.set(doc(db, "coin_tx", genId("tx")), {
            uid: rAuthorUid,
            fromUser: currentSession.username,
            fromUid: currentSession.uid,
            toUser: String(rData.author || rAuthorLow),
            toUid: rAuthorUid,
            amount: 5,
            type: "solution",
            note: `Jawaban Terbaik di "${String(t.title || "").slice(0, 60)}"`,
            createdAt: serverTimestamp(),
          });
          batch.set(doc(db, "notifs", genId("n")), {
            recipientUid: rAuthorUid,
            user: String(rData.author || rAuthorLow),
            fromUser: currentSession.username,
            kind: "best_answer",
            topicId,
            title: String(t.title || "").slice(0, 160),
            snippet: "Balasanmu ditandai sebagai Jawaban Terbaik (+5 POSK)!",
            read: false,
            createdAt: serverTimestamp(),
          });
        }
      }
      await batch.commit();
      return { solutionReplyId: replyId, rewarded };
    } catch (err) {
      if (err instanceof Error && (err.message.includes("Hanya") || err.message.includes("tidak"))) throw err;
      handleFirestoreError(err, OperationType.UPDATE, `topics/${topicId}`);
    }
  },

  async getCheckinStatus(): Promise<{
    claimedToday: boolean;
    streak: number;
    nextStreak: number;
    nextReward: number;
    lastCheckinDate: string;
  }> {
    if (!currentSession) {
      return { claimedToday: false, streak: 0, nextStreak: 1, nextReward: 2, lastCheckinDate: "" };
    }
    const today = todayDateKey();
    const yesterday = yesterdayDateKey();
    const streak = Number(currentSession.checkinStreak ?? 0);
    const last = String(currentSession.lastCheckinDate || "");
    const claimedToday = last === today;
    const nextStreak = claimedToday ? streak : last === yesterday ? streak + 1 : 1;
    const nextReward = computeCheckinReward(nextStreak);
    return {
      claimedToday,
      streak: claimedToday || last === yesterday ? streak : 0,
      nextStreak,
      nextReward,
      lastCheckinDate: last,
    };
  },

  async dailyCheckin(): Promise<{ streak: number; reward: number; balance: number }> {
    if (!currentSession) throw new Error("Masuk dulu untuk absen harian.");
    const today = todayDateKey();
    const yesterday = yesterdayDateKey();
    const cId = `${currentSession.uid}__${today}`;
    const cRef = doc(db, "checkins", cId);
    const pRef = doc(db, "profiles", currentSession.usernameLower);

    try {
      const [cSnap, pSnap] = await Promise.all([getDoc(cRef), getDoc(pRef)]);
      if (cSnap.exists() || (pSnap.exists() && String(pSnap.data().lastCheckinDate || "") === today)) {
        throw new Error("Kamu sudah absen hari ini. Kembali lagi besok ya!");
      }
      const pData = pSnap.exists() ? pSnap.data() : {};
      const curCoins = Number(pData.coins ?? currentSession.coins);
      const prevStreak = Number(pData.checkinStreak ?? currentSession.checkinStreak ?? 0);
      const lastDate = String(pData.lastCheckinDate || currentSession.lastCheckinDate || "");
      const nextStreak = lastDate === yesterday ? prevStreak + 1 : 1;
      const reward = computeCheckinReward(nextStreak);
      const nextCoins = curCoins + reward;

      const batch = writeBatch(db);
      batch.set(cRef, {
        uid: currentSession.uid,
        username: currentSession.username,
        dateKey: today,
        streak: nextStreak,
        reward,
        createdAt: serverTimestamp(),
      });
      batch.update(pRef, {
        coins: nextCoins,
        checkinStreak: nextStreak,
        lastCheckinDate: today,
        updatedAt: serverTimestamp(),
      });
      batch.set(doc(db, "coin_tx", genId("tx")), {
        uid: currentSession.uid,
        fromUser: "",
        fromUid: "",
        toUser: currentSession.username,
        toUid: currentSession.uid,
        amount: reward,
        type: "checkin",
        note: `Check-in harian (hari ke-${nextStreak})`,
        createdAt: serverTimestamp(),
      });
      await batch.commit();

      currentSession.coins = nextCoins;
      currentSession.checkinStreak = nextStreak;
      currentSession.lastCheckinDate = today;
      notifyAuthChange();
      return { streak: nextStreak, reward, balance: nextCoins };
    } catch (err) {
      if (err instanceof Error && err.message.includes("sudah absen")) throw err;
      handleFirestoreError(err, OperationType.WRITE, `checkins/${cId}`);
    }
  },

  subscribeDmThreads(
    cb: (threads: Array<Record<string, unknown>>) => void
  ): Unsubscribe {
    if (!currentSession) {
      cb([]);
      return () => {};
    }
    const myUid = currentSession.uid;
    const qThreads = query(
      collection(db, "dm_threads"),
      where("participantUids", "array-contains", myUid)
    );
    return onSnapshot(
      qThreads,
      (snap) => {
        const list = snap.docs
          .map((d) => {
            const x = d.data();
            const uids = Array.isArray(x.participantUids) ? x.participantUids.map(String) : [];
            const otherUid = uids.find((u) => u !== myUid) || myUid;
            const pMap = (x.participants && typeof x.participants === "object" ? x.participants : {}) as Record<string, Record<string, unknown>>;
            const otherMeta = pMap[otherUid] || {};
            const unreadMap = (x.unreadByUid && typeof x.unreadByUid === "object" ? x.unreadByUid : {}) as Record<string, unknown>;
            return {
              id: d.id,
              participantUids: uids,
              otherUid,
              otherUsername: String(otherMeta.username || "warga"),
              otherDisplayName: String(otherMeta.displayName || ""),
              otherAvatar: String(otherMeta.avatar || "kucing"),
              lastMessage: String(x.lastMessage || ""),
              lastSenderUid: String(x.lastSenderUid || ""),
              unread: Number(unreadMap[myUid] ?? 0),
              updated: toIso(x.updatedAt || x.createdAt),
            };
          })
          .sort((a, b) => String(b.updated).localeCompare(String(a.updated)));
        cb(list);
      },
      (err) => {
        handleFirestoreError(err, OperationType.LIST, "dm_threads");
      }
    );
  },

  subscribeDmMessages(
    threadId: string,
    cb: (messages: Array<Record<string, unknown>>) => void
  ): Unsubscribe {
    if (!currentSession || !threadId) {
      cb([]);
      return () => {};
    }
    const qMsgs = query(
      collection(db, "dm_threads", threadId, "messages"),
      where("participantUids", "array-contains", currentSession.uid)
    );
    return onSnapshot(
      qMsgs,
      (snap) => {
        const list = snap.docs
          .map((d) => {
            const m = d.data();
            return {
              id: d.id,
              threadId: String(m.threadId || threadId),
              senderUid: String(m.senderUid || ""),
              senderUsername: String(m.senderUsername || ""),
              text: String(m.text || ""),
              created: toIso(m.createdAt),
            };
          })
          .sort((a, b) => String(a.created).localeCompare(String(b.created)));
        cb(list);
      },
      (err) => {
        handleFirestoreError(err, OperationType.LIST, `dm_threads/${threadId}/messages`);
      }
    );
  },

  async openOrGetDmThread(targetUsername: string): Promise<{
    id: string;
    otherUid: string;
    otherUsername: string;
    otherDisplayName: string;
    otherAvatar: string;
  }> {
    if (!currentSession) throw new Error("Masuk dulu untuk mengirim pesan.");
    const low = targetUsername.trim().toLowerCase();
    if (!low) throw new Error("Username tujuan tidak valid.");
    if (low === currentSession.usernameLower) throw new Error("Tidak bisa mengirim DM ke diri sendiri.");
    try {
      const pSnap = await getDoc(doc(db, "profiles", low));
      if (!pSnap.exists()) {
        throw new Error("Akun tujuan tidak ditemukan atau merupakan akun demo awal.");
      }
      const tp = pSnap.data();
      const targetUid = String(tp.uid || "");
      if (!targetUid || targetUid === currentSession.uid) throw new Error("Akun tujuan tidak valid.");
      const [myBlk, theirBlk] = await Promise.all([
        getDoc(doc(db, "user_blocks", `${currentSession.uid}__${targetUid}`)),
        getDoc(doc(db, "user_blocks", `${targetUid}__${currentSession.uid}`)),
      ]);
      if (myBlk.exists() && myBlk.data().mode === "block") {
        throw new Error(`Kamu sedang memblokir @${String(tp.username || targetUsername)}. Buka blokir dulu di Pengaturan.`);
      }
      if (theirBlk.exists() && theirBlk.data().mode === "block") {
        throw new Error(`@${String(tp.username || targetUsername)} tidak menerima pesan darimu.`);
      }
      const tid = dmThreadIdFor(currentSession.uid, targetUid);
      const tRef = doc(db, "dm_threads", tid);
      const tSnap = await getDoc(tRef);
      const participants = {
        [currentSession.uid]: {
          username: currentSession.username,
          displayName: currentSession.displayName || "",
          avatar: currentSession.avatar || "kucing",
        },
        [targetUid]: {
          username: String(tp.username || targetUsername),
          displayName: String(tp.displayName || ""),
          avatar: effectiveAvatar(tp) || "kucing",
        },
      };
      if (!tSnap.exists()) {
        await setDoc(tRef, {
          id: tid,
          participantUids: [currentSession.uid, targetUid].sort(),
          participants,
          lastMessage: "",
          lastSenderUid: "",
          unreadByUid: { [currentSession.uid]: 0, [targetUid]: 0 },
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
      return {
        id: tid,
        otherUid: targetUid,
        otherUsername: String(tp.username || targetUsername),
        otherDisplayName: String(tp.displayName || ""),
        otherAvatar: effectiveAvatar(tp) || "kucing",
      };
    } catch (err) {
      if (err instanceof Error && (err.message.includes("blokir") || err.message.includes("ditemukan") || err.message.includes("menerima") || err.message.includes("sendiri") || err.message.includes("valid"))) {
        throw err;
      }
      handleFirestoreError(err, OperationType.WRITE, `dm_threads/${low}`);
    }
  },

  async sendDmMessage(threadId: string, textInput: string): Promise<void> {
    if (!currentSession) throw new Error("Harus masuk dulu");
    const session = currentSession;
    const text = String(textInput || "").trim().slice(0, 2000);
    if (!text) throw new Error("Pesan tidak boleh kosong.");
    const tRef = doc(db, "dm_threads", threadId);
    try {
      const tSnap = await getDoc(tRef);
      if (!tSnap.exists()) throw new Error("Percakapan tidak ditemukan.");
      const td = tSnap.data();
      const uids = Array.isArray(td.participantUids) ? td.participantUids.map(String) : [];
      if (!uids.includes(session.uid)) throw new Error("Bukan peserta percakapan.");
      const otherUid = uids.find((u) => u !== session.uid) || "";
      if (otherUid) {
        const [myBlk, theirBlk] = await Promise.all([
          getDoc(doc(db, "user_blocks", `${session.uid}__${otherUid}`)),
          getDoc(doc(db, "user_blocks", `${otherUid}__${session.uid}`)),
        ]);
        if (myBlk.exists() && myBlk.data().mode === "block") {
          throw new Error("Buka blokir warga ini dulu sebelum mengirim pesan.");
        }
        if (theirBlk.exists() && theirBlk.data().mode === "block") {
          throw new Error("Pengguna ini memblokir pesan darimu.");
        }
      }
      const prevUnread = (td.unreadByUid && typeof td.unreadByUid === "object" ? td.unreadByUid : {}) as Record<string, unknown>;
      const nextUnread: Record<string, number> = {
        [session.uid]: 0,
        ...(otherUid ? { [otherUid]: Number(prevUnread[otherUid] ?? 0) + 1 } : {}),
      };
      const prevParticipants = (td.participants && typeof td.participants === "object" ? td.participants : {}) as Record<string, Record<string, unknown>>;
      const nextParticipants = {
        ...prevParticipants,
        [session.uid]: {
          username: session.username,
          displayName: session.displayName || "",
          avatar: session.avatar || "kucing",
        },
      };
      const msgId = genId("dm");
      const batch = writeBatch(db);
      batch.set(doc(db, "dm_threads", threadId, "messages", msgId), {
        id: msgId,
        threadId,
        participantUids: uids,
        senderUid: currentSession.uid,
        senderUsername: currentSession.username,
        text,
        createdAt: serverTimestamp(),
      });
      batch.update(tRef, {
        participants: nextParticipants,
        lastMessage: text.slice(0, 300),
        lastSenderUid: currentSession.uid,
        unreadByUid: nextUnread,
        updatedAt: serverTimestamp(),
      });
      await batch.commit();
    } catch (err) {
      if (err instanceof Error && (err.message.includes("blokir") || err.message.includes("kosong") || err.message.includes("ditemukan"))) {
        throw err;
      }
      handleFirestoreError(err, OperationType.WRITE, `dm_threads/${threadId}/messages`);
    }
  },

  async markDmThreadRead(threadId: string): Promise<void> {
    if (!currentSession || !threadId) return;
    try {
      const tRef = doc(db, "dm_threads", threadId);
      const tSnap = await getDoc(tRef);
      if (!tSnap.exists()) return;
      const td = tSnap.data();
      const prevUnread = (td.unreadByUid && typeof td.unreadByUid === "object" ? td.unreadByUid : {}) as Record<string, unknown>;
      if (Number(prevUnread[currentSession.uid] ?? 0) === 0) return;
      await updateDoc(tRef, {
        unreadByUid: { ...prevUnread, [currentSession.uid]: 0 },
        updatedAt: serverTimestamp(),
      });
    } catch {
      // non-fatal read receipt
    }
  },

  async getUnreadDmCount(): Promise<number> {
    if (!currentSession) return 0;
    try {
      const snap = await getDocs(
        query(collection(db, "dm_threads"), where("participantUids", "array-contains", currentSession.uid))
      );
      let total = 0;
      for (const d of snap.docs) {
        const u = d.data().unreadByUid as Record<string, unknown> | undefined;
        total += Number(u?.[currentSession.uid] ?? 0);
      }
      return total;
    } catch {
      return 0;
    }
  },

  async createReport(opts: {
    targetKind: "topic" | "reply";
    targetId: string;
    reason: "spam" | "abuse" | "scam" | "offtopic" | "other";
    note?: string;
  }): Promise<{ id: string }> {
    if (!currentSession) throw new Error("Masuk dulu untuk melaporkan konten.");
    const note = String(opts.note || "").trim().slice(0, 400);
    const validReasons = ["spam", "abuse", "scam", "offtopic", "other"];
    const reason = validReasons.includes(opts.reason) ? opts.reason : "other";
    try {
      let topicId = opts.targetId;
      let nodeId = "umum";
      let targetAuthor = "";
      let targetSnippet = "";
      if (opts.targetKind === "topic") {
        const ts = await getDoc(doc(db, "topics", opts.targetId));
        if (!ts.exists()) throw new Error("Topik tidak ditemukan.");
        const td = ts.data();
        topicId = ts.id;
        nodeId = String(td.node || "umum");
        targetAuthor = String(td.author || "warga");
        targetSnippet = String(td.title || "").slice(0, 240);
      } else {
        const rs = await getDoc(doc(db, "replies", opts.targetId));
        if (!rs.exists()) throw new Error("Balasan tidak ditemukan.");
        const rd = rs.data();
        topicId = String(rd.topicId || "");
        targetAuthor = String(rd.author || "warga");
        targetSnippet = stripJualForList(String(rd.content || "")).slice(0, 240);
        const ts = topicId ? await getDoc(doc(db, "topics", topicId)) : null;
        if (ts && ts.exists()) nodeId = String(ts.data().node || "umum");
      }
      let nodeOwnerUid = "";
      try {
        const ns = await getDoc(doc(db, "nodes", nodeId));
        if (ns.exists()) nodeOwnerUid = String(ns.data().ownerUid || "");
      } catch {
        // default node might not be materialized
      }
      const repId = genId("rep");
      await setDoc(doc(db, "reports", repId), {
        id: repId,
        targetKind: opts.targetKind,
        targetId: opts.targetId,
        topicId,
        nodeId,
        nodeOwnerUid,
        targetAuthor,
        targetSnippet,
        reporterUid: currentSession.uid,
        reporterUsername: currentSession.username,
        reason,
        note,
        status: "open",
        handledBy: "",
        resolutionNote: "",
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      return { id: repId };
    } catch (err) {
      if (err instanceof Error && err.message.includes("tidak ditemukan")) throw err;
      handleFirestoreError(err, OperationType.CREATE, "reports");
    }
  },

  async getReports(): Promise<{
    isModerator: boolean;
    reports: Array<Record<string, unknown>>;
  }> {
    if (!currentSession) throw new Error("Harus masuk dulu");
    const isAdmin = currentSession.role === "admin";
    try {
      let isNodeOwnerAny = false;
      if (!isAdmin) {
        const myNodesSnap = await getDocs(
          query(collection(db, "nodes"), where("ownerUid", "==", currentSession.uid))
        );
        isNodeOwnerAny = !myNodesSnap.empty;
      }
      if (!isAdmin && !isNodeOwnerAny) {
        return { isModerator: false, reports: [] };
      }
      const qRep = isAdmin
        ? collection(db, "reports")
        : query(collection(db, "reports"), where("nodeOwnerUid", "==", currentSession.uid));
      const snap = await getDocs(qRep);
      const reports = snap.docs
        .map((d) => {
          const x = d.data();
          return {
            id: d.id,
            targetKind: String(x.targetKind || "topic"),
            targetId: String(x.targetId || ""),
            topicId: String(x.topicId || ""),
            nodeId: String(x.nodeId || ""),
            targetAuthor: String(x.targetAuthor || ""),
            targetSnippet: String(x.targetSnippet || ""),
            reporterUsername: String(x.reporterUsername || ""),
            reason: String(x.reason || "other"),
            note: String(x.note || ""),
            status: String(x.status || "open"),
            handledBy: String(x.handledBy || ""),
            resolutionNote: String(x.resolutionNote || ""),
            created: toIso(x.createdAt),
            updated: toIso(x.updatedAt || x.createdAt),
          };
        })
        .sort((a, b) => {
          if (a.status === "open" && b.status !== "open") return -1;
          if (a.status !== "open" && b.status === "open") return 1;
          return String(b.created).localeCompare(String(a.created));
        });
      return { isModerator: true, reports };
    } catch (err) {
      handleFirestoreError(err, OperationType.LIST, "reports");
    }
  },

  async resolveReport(opts: {
    reportId: string;
    status: "resolved" | "dismissed";
    resolutionNote?: string;
    contentAction?: "none" | "hide" | "lock" | "delete";
  }): Promise<void> {
    if (!currentSession) throw new Error("Harus masuk dulu");
    const rRef = doc(db, "reports", opts.reportId);
    try {
      const rSnap = await getDoc(rRef);
      if (!rSnap.exists()) throw new Error("Laporan tidak ditemukan");
      const rep = rSnap.data();
      const targetKind = String(rep.targetKind || "topic") as "topic" | "reply";
      const targetId = String(rep.targetId || "");
      const topicId = String(rep.topicId || "");

      if (opts.contentAction === "hide" && targetId) {
        const coll = targetKind === "topic" ? "topics" : "replies";
        const tSnap = await getDoc(doc(db, coll, targetId));
        if (tSnap.exists()) {
          await updateDoc(doc(db, coll, targetId), { hidden: true, updatedAt: serverTimestamp() });
        }
      } else if (opts.contentAction === "lock" && topicId) {
        const tSnap = await getDoc(doc(db, "topics", topicId));
        if (tSnap.exists()) {
          await updateDoc(doc(db, "topics", topicId), { locked: true, updatedAt: serverTimestamp() });
        }
      } else if (opts.contentAction === "delete" && targetId) {
        await this.removeItem(targetKind, targetId).catch(() => {});
      }

      await updateDoc(rRef, {
        status: opts.status,
        handledBy: currentSession.username,
        resolutionNote: String(opts.resolutionNote || "").trim().slice(0, 240),
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      if (err instanceof Error && err.message.includes("tidak ditemukan")) throw err;
      handleFirestoreError(err, OperationType.UPDATE, `reports/${opts.reportId}`);
    }
  },

  async toggleHideItem(kind: "topic" | "reply", id: string, hide: boolean): Promise<void> {
    if (!currentSession) throw new Error("Harus masuk dulu");
    const coll = kind === "topic" ? "topics" : "replies";
    try {
      await updateDoc(doc(db, coll, id), {
        hidden: hide,
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `${coll}/${id}`);
    }
  },

  async setUserBlock(
    targetUsername: string,
    mode: "mute" | "block" | "none"
  ): Promise<{ mode: "mute" | "block" | "none" }> {
    if (!currentSession) throw new Error("Harus masuk dulu");
    const low = targetUsername.trim().toLowerCase();
    if (!low) throw new Error("Username tidak valid");
    if (low === currentSession.usernameLower) throw new Error("Tidak bisa memblokir diri sendiri.");
    try {
      const pSnap = await getDoc(doc(db, "profiles", low));
      if (!pSnap.exists()) {
        throw new Error("Hanya akun warga terdaftar yang dapat dibisukan atau diblokir.");
      }
      const tp = pSnap.data();
      const targetUid = String(tp.uid || "");
      if (!targetUid || targetUid === currentSession.uid) throw new Error("Target tidak valid.");
      const blkId = `${currentSession.uid}__${targetUid}`;
      const blkRef = doc(db, "user_blocks", blkId);
      if (mode === "none") {
        await deleteDoc(blkRef);
        return { mode: "none" };
      }
      const existing = await getDoc(blkRef);
      if (existing.exists()) {
        await updateDoc(blkRef, { mode, updatedAt: serverTimestamp() });
      } else {
        await setDoc(blkRef, {
          uid: currentSession.uid,
          targetUid,
          targetUsername: String(tp.username || targetUsername),
          targetUsernameLower: low,
          mode,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
      return { mode };
    } catch (err) {
      if (err instanceof Error && (err.message.includes("sendiri") || err.message.includes("terdaftar") || err.message.includes("valid"))) {
        throw err;
      }
      handleFirestoreError(err, OperationType.WRITE, `user_blocks/${low}`);
    }
  },

  async getMyBlocks(): Promise<Array<Record<string, unknown>>> {
    if (!currentSession) return [];
    try {
      const snap = await getDocs(
        query(collection(db, "user_blocks"), where("uid", "==", currentSession.uid))
      );
      return snap.docs
        .map((d) => {
          const x = d.data();
          return {
            id: d.id,
            targetUid: String(x.targetUid || ""),
            targetUsername: String(x.targetUsername || ""),
            mode: String(x.mode || "mute"),
            created: toIso(x.createdAt),
          };
        })
        .sort((a, b) => String(b.created).localeCompare(String(a.created)));
    } catch (err) {
      handleFirestoreError(err, OperationType.LIST, "user_blocks");
    }
  },

  async getLeaderboardAndStats(): Promise<{
    stats: {
      membersCount: number;
      topicsCount: number;
      repliesCount: number;
      nodesCount: number;
      solvedQuestionsCount: number;
      activePollsCount: number;
    };
    topCoins: Array<Record<string, unknown>>;
    topContributors: Array<Record<string, unknown>>;
    topStreaks: Array<Record<string, unknown>>;
  }> {
    try {
      const [pSnap, tSnap, nSnap] = await Promise.all([
        getDocs(collection(db, "profiles")),
        getDocs(collection(db, "topics")),
        getDocs(collection(db, "nodes")),
      ]);
      const members = pSnap.docs.map((d) => {
        const p = d.data();
        const topicsCount = Number(p.topicsCount ?? 0);
        const repliesCount = Number(p.repliesCount ?? 0);
        const bestAnswersCount = Number(p.bestAnswersCount ?? 0);
        return {
          username: String(p.username || d.id),
          displayName: String(p.displayName || ""),
          avatar: effectiveAvatar(p),
          role: String(p.role || "member"),
          coins: Number(p.coins ?? 0),
          topicsCount,
          repliesCount,
          bestAnswersCount,
          checkinStreak: Number(p.checkinStreak ?? 0),
          score: topicsCount * 3 + repliesCount + bestAnswersCount * 5,
        };
      });

      const liveTopics = tSnap.docs.filter((d) => !d.data().hidden);
      const totalReplies = liveTopics.reduce((sum, d) => sum + Number(d.data().replyCount ?? 0), 0);
      const solvedQuestionsCount = liveTopics.filter((d) => Boolean(d.data().isQuestion) && Boolean(d.data().solutionReplyId)).length;
      const activePollsCount = liveTopics.filter((d) => {
        const poll = normalizePoll(d.data().poll);
        return poll && (!poll.closesAt || Date.now() <= Date.parse(poll.closesAt));
      }).length;

      return {
        stats: {
          membersCount: Math.max(members.length, 3),
          topicsCount: liveTopics.length || STARTER_SHOWCASE_TOPICS.length,
          repliesCount: totalReplies || 5,
          nodesCount: Math.max(nSnap.size, DEFAULT_NODES.length),
          solvedQuestionsCount,
          activePollsCount,
        },
        topCoins: [...members].sort((a, b) => b.coins - a.coins).slice(0, 12),
        topContributors: [...members].sort((a, b) => b.score - a.score || b.coins - a.coins).slice(0, 12),
        topStreaks: [...members].filter((m) => m.checkinStreak > 0).sort((a, b) => b.checkinStreak - a.checkinStreak).slice(0, 12),
      };
    } catch (err) {
      handleFirestoreError(err, OperationType.LIST, "profiles");
    }
  },

  getDriveStatus(): { connected: boolean; expiresAt: number } {
    const token = getValidDriveToken(currentSession?.uid || currentFbUser?.uid);
    return {
      connected: Boolean(token),
      expiresAt: token ? cachedDriveTokenExpiresAt : 0,
    };
  },

  async connectGoogleDrive(): Promise<{ connected: boolean }> {
    const user = auth.currentUser || currentFbUser;
    if (!user) throw new Error("Silakan masuk dengan Google terlebih dahulu.");
    if (user.email) {
      driveProvider.setCustomParameters({
        login_hint: user.email,
        prompt: "consent",
      });
    } else {
      driveProvider.setCustomParameters({ prompt: "consent" });
    }
    const cred = await reauthenticateWithPopup(user, driveProvider);
    const oauthCred = GoogleAuthProvider.credentialFromResult(cred);
    const token = oauthCred?.accessToken || "";
    if (!token) {
      throw new Error("Izin akses Google Drive tidak diperoleh. Silakan coba lagi.");
    }
    cachedDriveAccessToken = token;
    cachedDriveTokenUid = cred.user.uid;
    cachedDriveTokenExpiresAt = Date.now() + 50 * 60 * 1000;
    return { connected: true };
  },

  async uploadFileToDrive(
    file: File,
    visibility: "public" | "private" = "public"
  ): Promise<Record<string, unknown>> {
    if (!currentSession) throw new Error("Harus masuk dulu.");
    const vis: "public" | "private" = visibility === "private" ? "private" : "public";
    const meta = validateDriveUploadFile(file);

    const accessToken = getValidDriveToken(currentSession.uid);
    if (!accessToken) {
      throw new Error("DRIVE_AUTH_REQUIRED");
    }

    const folderId = await ensurePoskoDriveFolder(accessToken);
    const driveMeta: Record<string, unknown> = {
      name: meta.name,
      mimeType: meta.mimeType,
      ...(folderId ? { parents: [folderId] } : {}),
      appProperties: {
        source: "posko-forum",
        uid: currentSession.uid,
      },
    };

    const boundary = `posko_drive_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
    const metadataPart =
      `--${boundary}\r\n` +
      `Content-Type: application/json; charset=UTF-8\r\n\r\n` +
      `${JSON.stringify(driveMeta)}\r\n` +
      `--${boundary}\r\n` +
      `Content-Type: ${meta.mimeType}\r\n\r\n`;
    const closingPart = `\r\n--${boundary}--`;
    const bodyBlob = new Blob([metadataPart, file, closingPart]);

    const uploadRes = await fetch(
      "https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,mimeType,size,webViewLink,webContentLink",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": `multipart/related; boundary=${boundary}`,
        },
        body: bodyBlob,
      }
    );

    if (uploadRes.status === 401 || uploadRes.status === 403) {
      clearDriveTokenCache();
      throw new Error("DRIVE_AUTH_REQUIRED");
    }
    if (!uploadRes.ok) {
      const errTxt = await uploadRes.text().catch(() => "");
      throw new Error(`Gagal mengunggah file ke Google Drive (${uploadRes.status}). ${errTxt.slice(0, 140)}`);
    }

    const driveFile = (await uploadRes.json()) as {
      id?: string;
      name?: string;
      mimeType?: string;
      size?: string | number;
      webViewLink?: string;
      webContentLink?: string;
    };
    const driveFileId = String(driveFile.id || "").trim();
    if (!/^[a-zA-Z0-9_-]{4,128}$/.test(driveFileId)) {
      throw new Error("Respon ID file Google Drive tidak valid.");
    }

    await setDriveFileVisibility(accessToken, driveFileId, vis);

    const safeViewLink =
      driveFile.webViewLink && /^https:\/\/(drive|docs)\.google\.com\//.test(driveFile.webViewLink)
        ? driveFile.webViewLink.slice(0, 320)
        : `https://drive.google.com/file/d/${driveFileId}/view`;
    const safeDownloadLink =
      vis === "public"
        ? `https://drive.google.com/uc?export=download&id=${driveFileId}`
        : "";
    const fileDocId = genId("drv");

    try {
      await setDoc(doc(db, "user_files", fileDocId), {
        id: fileDocId,
        uid: currentSession.uid,
        username: currentSession.username,
        driveFileId,
        name: meta.name,
        mimeType: meta.mimeType,
        size: meta.size,
        visibility: vis,
        webViewLink: safeViewLink,
        downloadLink: safeDownloadLink,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, `user_files/${fileDocId}`);
    }

    return {
      id: fileDocId,
      uid: currentSession.uid,
      username: currentSession.username,
      driveFileId,
      name: meta.name,
      mimeType: meta.mimeType,
      size: meta.size,
      visibility: vis,
      webViewLink: safeViewLink,
      downloadLink: safeDownloadLink,
      created: new Date().toISOString(),
      updated: new Date().toISOString(),
    };
  },

  async listMyFiles(): Promise<Array<Record<string, unknown>>> {
    if (!currentSession) return [];
    try {
      const snap = await getDocs(
        query(collection(db, "user_files"), where("uid", "==", currentSession.uid))
      );
      return snap.docs
        .map((d) => {
          const x = d.data();
          return {
            id: String(x.id || d.id),
            uid: String(x.uid || ""),
            username: String(x.username || ""),
            driveFileId: String(x.driveFileId || ""),
            name: String(x.name || "Lampiran"),
            mimeType: String(x.mimeType || "application/octet-stream"),
            size: Number(x.size ?? 0),
            visibility: x.visibility === "private" ? "private" : "public",
            webViewLink: String(x.webViewLink || ""),
            downloadLink: String(x.downloadLink || ""),
            created: toIso(x.createdAt),
            updated: toIso(x.updatedAt),
          };
        })
        .sort((a, b) => String(b.created).localeCompare(String(a.created)));
    } catch (err) {
      handleFirestoreError(err, OperationType.LIST, "user_files");
    }
  },

  async updateUserFileVisibility(
    fileDocId: string,
    visibility: "public" | "private"
  ): Promise<{ visibility: "public" | "private" }> {
    if (!currentSession) throw new Error("Harus masuk dulu.");
    const accessToken = getValidDriveToken(currentSession.uid);
    if (!accessToken) throw new Error("DRIVE_AUTH_REQUIRED");

    const ref = doc(db, "user_files", fileDocId);
    const snap = await getDoc(ref);
    if (!snap.exists()) throw new Error("File tidak ditemukan.");
    const data = snap.data();
    if (data.uid !== currentSession.uid && currentSession.role !== "admin") {
      throw new Error("Ini bukan file milikmu.");
    }
    const driveFileId = String(data.driveFileId || "");
    await setDriveFileVisibility(accessToken, driveFileId, visibility);
    const downloadLink =
      visibility === "public"
        ? `https://drive.google.com/uc?export=download&id=${driveFileId}`
        : "";
    try {
      await updateDoc(ref, {
        visibility,
        downloadLink,
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `user_files/${fileDocId}`);
    }
    return { visibility };
  },

  async deleteUserFile(fileDocId: string): Promise<void> {
    if (!currentSession) throw new Error("Harus masuk dulu.");
    const accessToken = getValidDriveToken(currentSession.uid);
    if (!accessToken) throw new Error("DRIVE_AUTH_REQUIRED");

    const ref = doc(db, "user_files", fileDocId);
    const snap = await getDoc(ref);
    if (!snap.exists()) throw new Error("File tidak ditemukan.");
    const data = snap.data();
    if (data.uid !== currentSession.uid && currentSession.role !== "admin") {
      throw new Error("Ini bukan file milikmu.");
    }
    const driveFileId = String(data.driveFileId || "");
    if (driveFileId) {
      const delRes = await fetch(
        `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(driveFileId)}`,
        {
          method: "DELETE",
          headers: { Authorization: `Bearer ${accessToken}` },
        }
      );
      if (delRes.status === 401 || delRes.status === 403) {
        clearDriveTokenCache();
        throw new Error("DRIVE_AUTH_REQUIRED");
      }
      if (!delRes.ok && delRes.status !== 404) {
        throw new Error(`Gagal menghapus file dari Google Drive (${delRes.status}).`);
      }
    }
    try {
      await deleteDoc(ref);
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, `user_files/${fileDocId}`);
    }
  },
};

declare global {
  interface Window {
    PoskoAPI: typeof PoskoAPI;
  }
}

window.PoskoAPI = PoskoAPI;
window.dispatchEvent(new CustomEvent("posko-api-ready"));
