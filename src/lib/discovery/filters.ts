export const MAX_IMAGE_BYTES = 40 * 1024 * 1024; // 40 MiB
export const MIN_IMAGE_BYTES = 20_000;

export const BANNED_NAME_PATTERNS =
  /(formula|rosberg|hamilton|\bcar\b|cars|porsche|ferrari|lambo|bmw|mercedes|lancia|neko|lady|waifu|girl|woman|bikini|lingerie|nsfw|boob|ass|miku|hatsune|vocaloid|vtuber|brand-logo|\blogo\b|cachy|archlinux|arch_linux|ubuntu|fedora|gentoo|nixos|debian|evan|evangelion|shinji|asuka|rei|goku|dragonball|naruto|luffy|onepiece|bleach|genshin|valorant|league|dota|minecraft|fortnite|pokemon|pikachu|mario|zelda|witcher|spiderman|batman|joker|starwars|elden|berserk|chainsaw|makima|gojo|sukuna|catto|anime|manga|chibi|catgirl|furry|meme|pepe|rick|morty|simpson|southpark|ai[_-]?art|ai[_-]?generated|midjourney|stable[_-]?diffusion|dall-?e|novelai|comfyui|portrait|phone|mobile|vertical|1080x1920|1440x2560|1440x3200)/i;

/** Same core junk filter as BANNED_NAME_PATTERNS, minus portrait/mobile terms for 9:19.5 mobile lookups. */
export const BANNED_NAME_PATTERNS_ALLOW_PORTRAIT =
  /(formula|rosberg|hamilton|\bcar\b|cars|porsche|ferrari|lambo|bmw|mercedes|lancia|neko|lady|waifu|girl|woman|bikini|lingerie|nsfw|boob|ass|miku|hatsune|vocaloid|vtuber|brand-logo|\blogo\b|cachy|archlinux|arch_linux|ubuntu|fedora|gentoo|nixos|debian|evan|evangelion|shinji|asuka|rei|goku|dragonball|naruto|luffy|onepiece|bleach|genshin|valorant|league|dota|minecraft|fortnite|pokemon|pikachu|mario|zelda|witcher|spiderman|batman|joker|starwars|elden|berserk|chainsaw|makima|gojo|sukuna|catto|anime|manga|chibi|catgirl|furry|meme|pepe|rick|morty|simpson|southpark|ai[_-]?art|ai[_-]?generated|midjourney|stable[_-]?diffusion|dall-?e|novelai|comfyui)/i;

export const AI_TAG_PATTERNS =
  /(\bai\b|ai\s*art|ai\s*generated|artificial\s*intelligence|midjourney|stable\s*diffusion|dall-?e|flux|novelai|comfyui|nijijourney|bing\s*image|leonardo\s*ai|generative\s*ai)/i;

export const PORTRAIT_TITLE_RE = /\b(\d{3,4})\s*[xX×]\s*(\d{3,4})\b/;

export const ALLOWED_PROXY_HOSTS: ReadonlySet<string> = new Set([
  "w.wallhaven.cc",
  "th.wallhaven.cc",
  "upload.wikimedia.org",
  "images-assets.nasa.gov",
  "images.pexels.com",
  "images.unsplash.com",
  "raw.githubusercontent.com",
]);

const EXPLICIT_PORT_RE = /^https?:\/\/[^/?#]*:\d+(?:[/?#]|$)/i;
const IPV4_RE = /^\d{1,3}(?:\.\d{1,3}){3}$/;
const NUMERIC_HOST_RE = /^(?:0x[0-9a-f]+|\d+)$/i;

export function isBannedTitle(title: string, allowPortrait = false): boolean {
  if (!title) return false;
  if (allowPortrait) {
    return BANNED_NAME_PATTERNS_ALLOW_PORTRAIT.test(title);
  }
  if (BANNED_NAME_PATTERNS.test(title)) {
    return true;
  }
  const m = PORTRAIT_TITLE_RE.exec(title);
  if (m) {
    const w = Number.parseInt(m[1], 10);
    const h = Number.parseInt(m[2], 10);
    if (w > 0 && h > 0 && h > w) {
      return true;
    }
  }
  return false;
}

export function isValidImageMagic(head: Uint8Array): boolean {
  if (!head || head.length < 12) {
    return false;
  }
  // PNG: \x89PNG\r\n\x1a\n
  if (
    head[0] === 0x89 &&
    head[1] === 0x50 &&
    head[2] === 0x4e &&
    head[3] === 0x47 &&
    head[4] === 0x0d &&
    head[5] === 0x0a &&
    head[6] === 0x1a &&
    head[7] === 0x0a
  ) {
    return true;
  }
  // JPEG: \xff\xd8\xff
  if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) {
    return true;
  }
  // WebP: RIFF....WEBP
  if (
    head[0] === 0x52 &&
    head[1] === 0x49 &&
    head[2] === 0x46 &&
    head[3] === 0x46 &&
    head[8] === 0x57 &&
    head[9] === 0x45 &&
    head[10] === 0x42 &&
    head[11] === 0x50
  ) {
    return true;
  }
  return false;
}

export function detectImageMimeFromMagic(head: Uint8Array): string | null {
  if (!isValidImageMagic(head)) return null;
  if (head[0] === 0x89 && head[1] === 0x50) return "image/png";
  if (head[0] === 0xff && head[1] === 0xd8) return "image/jpeg";
  if (head[0] === 0x52 && head[1] === 0x49) return "image/webp";
  return null;
}

export function isAllowedImageContentType(ct: string | null): boolean {
  const normalized = (ct ?? "").split(";", 1)[0].trim().toLowerCase();
  if (!normalized) {
    return true;
  }
  if (normalized.includes("svg")) {
    return false;
  }
  return (
    normalized.startsWith("image/") ||
    normalized === "application/octet-stream" ||
    normalized === "binary/octet-stream"
  );
}

function isDisallowedHostShape(hostname: string): string | null {
  const h = hostname.toLowerCase();
  if (
    h === "localhost" ||
    h.endsWith(".localhost") ||
    h.endsWith(".local") ||
    h.endsWith(".internal")
  ) {
    return "Localhost and internal hostnames are not allowed";
  }
  if (h.startsWith("[") || h.includes(":") || IPV4_RE.test(h) || NUMERIC_HOST_RE.test(h)) {
    return "Direct IP addresses are not allowed";
  }
  return null;
}

export function isAllowedProxyUrl(rawUrl: string): {
  ok: boolean;
  url?: URL;
  reason?: string;
} {
  if (typeof rawUrl !== "string") {
    return { ok: false, reason: "URL must be a string" };
  }
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 2048) {
    return { ok: false, reason: "URL is empty or exceeds maximum length" };
  }
  if (/[\x00-\x1f\x7f]/.test(trimmed)) {
    return { ok: false, reason: "URL contains control characters" };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, reason: "Invalid URL" };
  }

  if (parsed.protocol !== "https:") {
    return { ok: false, reason: "Only HTTPS URLs are allowed" };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, reason: "Credentials in URL are not allowed" };
  }
  if (parsed.port !== "" || EXPLICIT_PORT_RE.test(trimmed)) {
    return { ok: false, reason: "Explicit ports are not allowed" };
  }

  const host = parsed.hostname.toLowerCase();
  const shapeErr = isDisallowedHostShape(host);
  if (shapeErr) {
    return { ok: false, reason: shapeErr };
  }

  if (!ALLOWED_PROXY_HOSTS.has(host)) {
    return { ok: false, reason: `Host '${host}' is not on the wallpaper CDN allowlist` };
  }

  return { ok: true, url: parsed };
}

export function isAllowedUnsplashTrackUrl(rawUrl: string): {
  ok: boolean;
  url?: URL;
  reason?: string;
} {
  if (typeof rawUrl !== "string") {
    return { ok: false, reason: "Track URL must be a string" };
  }
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 1024 || /[\x00-\x1f\x7f]/.test(trimmed)) {
    return { ok: false, reason: "Invalid track URL" };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, reason: "Invalid track URL" };
  }
  if (parsed.protocol !== "https:") {
    return { ok: false, reason: "Only HTTPS track URLs are allowed" };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, reason: "Credentials in track URL are not allowed" };
  }
  if (parsed.port !== "" || EXPLICIT_PORT_RE.test(trimmed)) {
    return { ok: false, reason: "Explicit ports are not allowed" };
  }
  if (parsed.hostname.toLowerCase() !== "api.unsplash.com") {
    return { ok: false, reason: "Track URL host must be api.unsplash.com" };
  }
  return { ok: true, url: parsed };
}

const NAMED_HTML_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  copy: "©",
  reg: "®",
  mdash: "—",
  ndash: "–",
  hellip: "…",
  rsquo: "’",
  lsquo: "‘",
  rdquo: "”",
  ldquo: "“",
};

function decodeHtmlEntities(input: string): string {
  return input.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, body: string) => {
    const lower = body.toLowerCase();
    if (lower.startsWith("#x")) {
      const cp = Number.parseInt(lower.slice(2), 16);
      if (Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff) {
        try {
          return String.fromCodePoint(cp);
        } catch {
          return match;
        }
      }
      return match;
    }
    if (lower.startsWith("#")) {
      const cp = Number.parseInt(lower.slice(1), 10);
      if (Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff) {
        try {
          return String.fromCodePoint(cp);
        } catch {
          return match;
        }
      }
      return match;
    }
    return NAMED_HTML_ENTITIES[lower] ?? match;
  });
}

export function stripHtml(raw: string): string {
  if (!raw) return "";
  const withoutTags = String(raw).replace(/<[^>]+>/g, " ");
  return decodeHtmlEntities(withoutTags).replace(/\s+/g, " ").trim();
}
