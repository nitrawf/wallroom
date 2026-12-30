import type { MediaProfile } from "@/lib/types";

export const MAX_IMAGE_BYTES = 40 * 1024 * 1024; // 40 MiB
export const MIN_IMAGE_BYTES = 20_000;

export const AI_TAG_PATTERNS =
  /((?<![a-z])ai[\s_-]*art|(?<![a-z])ai[\s_-]*generated|(?<![a-z])ai[\s_-]*image|(?<![a-z])ai[\s_-]*illustration|artificial[\s_-]*intelligence|generative[\s_-]*ai(?![a-z])|midjourney|stable[\s_-]*diffusion|(?<![a-z])sdxl(?![a-z])|(?<![a-z])dall-?e(?![a-z])|(?<![a-z])flux[\s._-]*(?:1|2|dev(?![a-z])|schnell(?![a-z])|pro(?![a-z])|kontext(?![a-z])|ultra(?![a-z])|ai(?![a-z]))|openai[\s_-]*sora|(?<![a-z])sora[\s_-]*ai(?![a-z])|adobe[\s_-]*firefly|(?<![a-z])firefly[\s_-]*ai(?![a-z])|(?<![a-z])ideogram[\s._-]*(?:ai(?![a-z])|1|2|3|v\d)|(?<![a-z])recraft[\s._-]*(?:ai(?![a-z])|v\d)|(?<![a-z])krea[\s_-]*ai(?![a-z])|novelai|(?<![a-z])nai[\s_-]*diffusion|comfyui|automatic1111|(?<![a-z0-9])a1111(?![a-z0-9])|invokeai|nijijourney|(?<![a-z])bing[\s_-]*image|leonardo[\s_-]*ai(?![a-z])|dreamshaper|artbreeder|civitai|seaart|nightcafe|playground[\s_-]*ai(?![a-z])|pony[\s_-]*diffusion|illustrious[\s_-]*xl|noobai|animagine|(?<![a-z])gpt[\s_-]*image|(?<![a-z])imagen[\s._-]*[234]|txt2img|img2img|(?<![a-z])ai[\s_-]*upscal|topaz[\s_-]*gigapixel|gigapixel[\s_-]*ai(?![a-z])|waifu2x|realesrgan|real-esrgan|(?<![a-z])esrgan|upscayl|magnific[\s_-]*ai(?![a-z])|(?<![a-z])supir(?![a-z])|4x-ultrasharp)/i;

export const AI_SOURCE_HOST_PATTERNS =
  /\b(?:midjourney\.com|civitai\.com|lexica\.art|prompthero\.com|leonardo\.ai|playground\.com|nightcafe\.studio|seaart\.ai|tensor\.art|openart\.ai|ideogram\.ai|krea\.ai|artbreeder\.com|prompthunt\.com|pixai\.art|yodayo\.com|moescape\.ai|shakker\.ai|liblib\.art|tusiart\.com|mage\.space|sora\.com|recraft\.ai|firefly\.adobe\.com|blackforestlabs\.ai)\b/i;

export const ALWAYS_BANNED_PATTERNS =
  /((?<![a-z])nsfw(?![a-z])|(?<![a-z])nudes?(?![a-z])|nudity|porn(?:ography)?|hentai|obscenity|medical|surgery|surgical|autopsy|(?<![a-z])gore(?![a-z])|corpse|shutterstock|getty(?:images)?|istock(?:photo)?|dreamstime|alamy|123rf|depositphotos|watermark|(?<![a-z])memes?(?![a-z])|(?<![a-z])pepe(?![a-z]))/i;

export const SKETCHY_BANNED_PATTERNS =
  /(bikini|swimsuit|lingerie|underwear|panties|cleavage|(?<![a-z])boobs?(?![a-z])|(?<![a-z])breasts?(?![a-z])|(?<![a-z])ass(?![a-z])|erotic|ecchi|lewd)/i;

export const NON_WALLPAPER_CATEGORY_PATTERNS =
  /(AI-generated|Midjourney|Stable\s+Diffusion|Maps\s+of|Diagrams|Charts|Graphs|Screenshots|Book\s+pages|Manuscripts|Documents|Coats\s+of\s+arms|Flags\s+of|Logos|Postage\s+stamps|Coins|Banknotes|Signatures|Medical|Anatomy|Surgery|Nudity|Child\s+Protection|Obscenity|Erotic|Pornography|\b(?:microscopic|cross[- ]sections?|histology|models?\s+of|cement\s+mixers?|construction\s+sites?|wikiforhumanrights|wikimania|edit-a-thons?|conferences?|press\s+conferences?|workshops?|meetings?|ceremonies|awards?|portraits?\s+of|politicians?|people\s+of|product\s+photography|yatai|street\s+food|restaurants?|plaques?|gravestones?|blueprints?|floor\s+plans?|display\s+cases?)\b)/i;

const SOFT_SPAM_SOURCE =
  "formula|rosberg|hamilton|(?<![a-z])cars?(?![a-z])|porsche|ferrari|lambo|(?<![a-z])bmw(?![a-z])|mercedes|lancia|neko|waifu|miku|hatsune|vocaloid|vtuber|brand-logo|(?<![a-z])logo(?![a-z])|cachy|archlinux|arch_linux|ubuntu|fedora|gentoo|nixos|debian|evangelion|shinji|asuka|goku|dragonball|naruto|luffy|onepiece|genshin|valorant|(?<![a-z])dota(?![a-z])|minecraft|fortnite|pokemon|pikachu|zelda|witcher|spiderman|batman|joker|starwars|(?<![a-z])elden(?![a-z])|berserk|chainsaw|makima|gojo|sukuna|catto|anime|manga|chibi|catgirl|furry|morty|simpson|southpark";

const PORTRAIT_TERMS_SOURCE =
  "(?<![a-z])portrait(?![a-z])|(?<![a-z])phone(?![a-z])|(?<![a-z])mobile(?![a-z])|(?<![a-z])vertical(?![a-z])|1080x1920|1440x2560|1440x3200";

const SOFT_SPAM_RE = new RegExp(`(${SOFT_SPAM_SOURCE})`, "i");
const SOFT_SPAM_GLOBAL_RE = new RegExp(`(${SOFT_SPAM_SOURCE})`, "gi");
const PORTRAIT_TERMS_RE = new RegExp(`(${PORTRAIT_TERMS_SOURCE})`, "i");

export const BANNED_NAME_PATTERNS = new RegExp(
  `(${ALWAYS_BANNED_PATTERNS.source}|${SKETCHY_BANNED_PATTERNS.source}|${AI_TAG_PATTERNS.source}|${SOFT_SPAM_SOURCE}|${PORTRAIT_TERMS_SOURCE})`,
  "i",
);

/** Same core junk filter as BANNED_NAME_PATTERNS, minus portrait/mobile terms for 9:19.5 mobile lookups. */
export const BANNED_NAME_PATTERNS_ALLOW_PORTRAIT = new RegExp(
  `(${ALWAYS_BANNED_PATTERNS.source}|${SKETCHY_BANNED_PATTERNS.source}|${AI_TAG_PATTERNS.source}|${SOFT_SPAM_SOURCE})`,
  "i",
);

export const PORTRAIT_TITLE_RE = /\b(\d{3,4})\s*[xX×]\s*(\d{3,4})\b/;

const SPACE_QUERY_RE =
  /\b(?:space|nebula|nebulae|galaxy|galaxies|starfield|milky\s+way|deep\s+space|jwst|webb|hubble|esa|eso|paranal|astronomy|astrophotography|cosmos|cosmic|aurora|eclipse|supernova|black\s+hole|planets?|saturn|jupiter|mars|lunar|orbit(?:al)?|astronauts?|rockets?|telescope|constellations?|apollo|iss|earth\s+from\s+space|night\s+sky)\b/i;

export function isSpaceQuery(query: string): boolean {
  const trimmed = (query ?? "").trim();
  if (!trimmed) return false;
  return SPACE_QUERY_RE.test(trimmed);
}

const ANIME_PROFILE_QUERY_RE =
  /\b(?:anime|manga|studio[\s-]+ghibli|ghibli|shinkai|kyoani|frieren|evangelion|naruto|one[\s-]?piece|demon[\s-]+slayer|kimetsu|jujutsu|cowboy[\s-]+bebop|akira|genshin|honkai|vocaloid|miku|berserk|chainsaw|violet[\s-]+evergarden|spirited[\s-]+away|your[\s-]+name|suzume|cyberpunk[\s-]+edgerunners|cel[\s-]+shaded|vtuber|waifu|mecha|samurai[\s-]+champloo|mononoke|totoro|nier|jrpg|lofi[\s-]+anime|re[\s:_-]*zero|attack[\s-]+on[\s-]+titan|shingeki|bleach|dragon[\s-]?ball|solo[\s-]+leveling|death[\s-]+note|hunter[\s-]+x[\s-]+hunter|vinland[\s-]+saga|steins[\s;:-]*gate|code[\s-]+geass|fullmetal|spy[\s-]+x[\s-]+family|dandadan|one[\s-]+punch|mob[\s-]+psycho|tokyo[\s-]+ghoul|overlord|mushoku|monogatari|fate[\s/-]*(?:stay|zero|grand)|jojo|gintama|haikyuu|bocchi|oshi[\s-]+no[\s-]+ko|kaguya|arknights|blue[\s-]+archive|wuthering[\s-]+waves|zenless|persona[\s-]*[345]|goku|luffy|zoro|gojo|sukuna|makima|emilia|asuka|zero[\s-]+two|sailor[\s-]+moon|inuyasha|vagabond|made[\s-]+in[\s-]+abyss|konosuba|touhou|clannad|horimiya)\b/i;

const ART_PROFILE_QUERY_RE =
  /\b(?:oil[\s-]+paintings?|watercolor|gouache|ukiyo[\s-]?e|woodblock|impressionism|impressionist|baroque|renaissance|fine[\s-]+art|museum|paintings?|monet|hokusai|hiroshige|van[\s-]+gogh|vermeer|rembrandt|turner|friedrich|sumi[\s-]?e|ink[\s-]+wash|fresco|canvas[\s-]+art|concept[\s-]+art)\b/i;

const DIGITAL_PROFILE_QUERY_RE =
  /\b(?:3d[\s-]+render(?:s|ing)?|blender|octane|cinema[\s-]*4d|c4d|houdini|bauhaus|geometric|minimalist[\s-]+abstract|oled|amoled|pure[\s-]+black|abstract[\s-]+3d|vector|synthwave|vaporwave|isometric|low[\s-]+poly|fractal|shader|gradient[\s-]+minimal(?:ist)?|glass[\s-]+ribbon)\b/i;

export function detectMediaProfileFromQuery(query: string): MediaProfile {
  const trimmed = (query ?? "").trim();
  if (!trimmed) return "photo";
  if (ANIME_PROFILE_QUERY_RE.test(trimmed)) return "anime";
  if (ART_PROFILE_QUERY_RE.test(trimmed)) return "art";
  if (DIGITAL_PROFILE_QUERY_RE.test(trimmed)) return "digital";
  return "photo";
}

/** Matches queries that explicitly ask for digital/fantasy/concept/3D/cyberpunk artwork. */
export const ART_DIGITAL_FANTASY_QUERY_RE =
  /\b(?:digital[\s_-]*art|fantasy(?:[\s_-]*art)?|concept[\s_-]*art|3d|cyberpunk|sci[\s_-]*fi|vector(?:[\s_-]*art)?|cgi|render(?:ing|s)?|blender|synthwave|vaporwave|pixel[\s_-]*art)\b/i;

/** Wallhaven tags indicating non-traditional digital, fantasy, 3D, vector, or sci-fi artwork. */
export const WALLHAVEN_NON_TRADITIONAL_ART_TAG_RE =
  /\b(?:digital[\s_-]+art|digital[\s_-]+painting|fantasy[\s_-]+art|concept[\s_-]+art|vector[\s_-]+art|cyberpunk|sci[\s_-]*fi|science[\s_-]+fiction|3d(?:[\s_-]+abstract|[\s_-]+render|[\s_-]+art)?|render(?:ing|s)?|cgi|blender|cinema[\s_-]*4d|octane[\s_-]+render|synthwave|vaporwave|pixel[\s_-]+art)\b/i;

/** Wallhaven tags explicitly denoting traditional physical fine-art media or movements. */
export const WALLHAVEN_TRADITIONAL_FINE_ART_TAG_RE =
  /\b(?:oil[\s_-]+painting|watercolor|watercolour|gouache|impressionism|impressionist|ukiyo[\s_-]?e|woodblock(?:[\s_-]+print)?|renaissance|baroque|fine[\s_-]+art|classic(?:al)?[\s_-]+art|traditional[\s_-]+art|fresco|sumi[\s_-]?e|ink[\s_-]+wash)\b/i;

const WALLHAVEN_ANIME_PROFILE_TAG_RE =
  /\b(?:anime|manga|anime[\s_-]+girls?|anime[\s_-]+boys?|anime[\s_-]+landscape|anime[\s_-]+scenery|moescape|pixiv|studio[\s_-]+ghibli|ghibli|makoto[\s_-]+shinkai|shinkai|vocaloid|hatsune[\s_-]+miku|vtuber|chibi|cel[\s_-]*shaded|jrpg|visual[\s_-]+novel)\b/i;

const WALLHAVEN_ART_PROFILE_TAG_RE =
  /\b(?:oil[\s_-]+painting|watercolor|watercolour|gouache|impressionism|impressionist|ukiyo[\s_-]?e|woodblock(?:[\s_-]+print)?|renaissance|baroque|fine[\s_-]+art|classic(?:al)?[\s_-]+art|traditional[\s_-]+art|fresco|sumi[\s_-]?e|ink[\s_-]+wash|painting)\b/i;

const WALLHAVEN_DIGITAL_OVERRIDE_ART_TAG_RE =
  /\b(?:digital[\s_-]+art|digital[\s_-]+painting|vector(?:[\s_-]+art)?|3d(?:[\s_-]+abstract|[\s_-]+render|[\s_-]+art)?|render(?:ing|s)?|cgi|blender|cinema[\s_-]*4d|octane[\s_-]+render|cyberpunk|synthwave|vaporwave|sci[\s_-]*fi|pixel[\s_-]+art)\b/i;

const WALLHAVEN_DIGITAL_PROFILE_TAG_RE =
  /\b(?:digital[\s_-]+art|digital[\s_-]+painting|vector(?:[\s_-]+art)?|3d(?:[\s_-]+abstract|[\s_-]+render|[\s_-]+art)?|abstract|render(?:ing|s)?|cgi|blender|cinema[\s_-]*4d|octane[\s_-]+render|cyberpunk|synthwave|vaporwave|minimalism|gradient|geometric|illustration|fantasy[\s_-]+art|concept[\s_-]+art|artwork|sci[\s_-]*fi|pixel[\s_-]+art)\b/i;

const WALLHAVEN_PHOTO_PROFILE_TAG_RE =
  /\b(?:nikon|canon|sony|fujifilm|leica|photography|photographs?|dslr|nature[\s_-]+photography|landscape[\s_-]+photography|aerial[\s_-]+photography|street[\s_-]+photography|night[\s_-]+photography|macro[\s_-]+photography|wildlife[\s_-]+photography|long[\s_-]+exposure|film[\s_-]+photography)\b/i;

const WALLHAVEN_CAMERA_OR_COSPLAY_TAG_RE =
  /\b(?:nikon|canon|sony|fujifilm|leica|dslr|photography|photographs?|cosplay)\b/i;

/**
 * Deterministic media-profile classifier for Wallhaven candidates using verified API tags
 * and Wallhaven's top-level category.
 */
export function inferWallhavenProfileFromTags(
  tags: string[],
  category: string | undefined,
  fallback: MediaProfile,
): MediaProfile {
  const cat = (category ?? "").trim().toLowerCase();
  const cleanTags = (tags ?? []).map((t) => String(t ?? "").trim()).filter(Boolean);

  if (cat === "anime") {
    // Check real camera / photography / cosplay tags BEFORE trusting Wallhaven's Anime category
    // so DSLR photos or cosplay misfiled under Anime never pass as illustrated anime.
    if (cleanTags.some((t) => WALLHAVEN_CAMERA_OR_COSPLAY_TAG_RE.test(t))) {
      return "photo";
    }
    return "anime";
  }

  if (cleanTags.length === 0) {
    return fallback;
  }

  if (cleanTags.some((t) => WALLHAVEN_ANIME_PROFILE_TAG_RE.test(t))) {
    return "anime";
  }

  const hasDigitalArtOverride = cleanTags.some((t) =>
    WALLHAVEN_DIGITAL_OVERRIDE_ART_TAG_RE.test(t),
  );
  if (
    cleanTags.some((t) => WALLHAVEN_ART_PROFILE_TAG_RE.test(t)) &&
    !hasDigitalArtOverride
  ) {
    return "art";
  }

  const hasPhotoTag = cleanTags.some((t) => WALLHAVEN_PHOTO_PROFILE_TAG_RE.test(t));
  if (
    cleanTags.some((t) => WALLHAVEN_DIGITAL_PROFILE_TAG_RE.test(t)) &&
    !hasPhotoTag
  ) {
    return "digital";
  }

  if (hasPhotoTag) {
    return "photo";
  }

  return fallback;
}

/** Detects TV/anime/video-game screenshot and screencap tags (frequently 720p/1080p upscales). */
export const SCREENSHOT_TAG_PATTERNS =
  /\b(?:anime[\s_-]+screenshot|anime[\s_-]+screencap|tv[\s_-]+screenshot|video[\s_-]+game[\s_-]+screenshot|screenshots?|screencaps?)\b/i;

export function hasScreenshotTag(tags: string[]): boolean {
  return (tags ?? []).some((t) => SCREENSHOT_TAG_PATTERNS.test(String(t ?? "")));
}

/** Detects un-curated raw camera filename dump tokens (e.g. R16 05490, IMG_4821, DSC01234, P1040291). */
export const RAW_CAMERA_DUMP_TITLE_RE =
  /(?:^|[\s_\-(])(?:(?:IMG|DSC[NF]?|CIMG|SAM|PXL|MVIMG|DCIM)[\s_-]*\d{3,}|P1[0-9]\d{4,}|P10[\s_-]+\d{2,}|[A-Z]\d{2}[\s_-]+\d{4,}|(?:19|20)\d{6}[\s_-]\d{6})(?:$|[\s_\-).])/i;

export const ALLOWED_PROXY_HOSTS: ReadonlySet<string> = new Set([
  "w.wallhaven.cc",
  "th.wallhaven.cc",
  "upload.wikimedia.org",
  "images-assets.nasa.gov",
  "images.pexels.com",
  "images.unsplash.com",
  "openaccess-cdn.clevelandart.org",
  "konachan.net",
  "konachan.com",
  "cdn.esawebb.org",
  "cdn.esahubble.org",
  "cdn.eso.org",
  "blenderartists.org",
  "cdn.pixabay.com",
  "pixabay.com",
  "live.staticflickr.com",
]);

const EXPLICIT_PORT_RE = /^https?:\/\/[^/?#]*:\d+(?:[/?#]|$)/i;
const IPV4_RE = /^\d{1,3}(?:\.\d{1,3}){3}$/;
const NUMERIC_HOST_RE = /^(?:0x[0-9a-f]+|\d+)$/i;
const UNSPLASH_DOWNLOAD_TRACK_PATH_RE = /^\/photos\/[A-Za-z0-9_-]{1,128}\/download$/;

function isLocalHostname(hostname: string): boolean {
  const h = hostname.toLowerCase();
  return h === "localhost" || h === "127.0.0.1" || h === "[::1]" || h === "::1";
}

export function validateSameOriginHeader(
  rawHeader: string,
  requestHost: string,
): { ok: true; origin: string } | { ok: false } {
  const trimmed = rawHeader.trim();
  if (!trimmed || trimmed.toLowerCase() === "null") {
    return { ok: false };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { ok: false };
  }
  if (
    parsed.host.toLowerCase() === requestHost.toLowerCase() ||
    isLocalHostname(parsed.hostname)
  ) {
    return { ok: true, origin: parsed.origin };
  }
  return { ok: false };
}

function extractQueryWords(text: string): Set<string> {
  const matches = text.toLowerCase().match(/[a-z0-9]{2,}/g);
  return new Set(matches ?? []);
}

export function isBannedTitle(
  title: string,
  allowPortrait = false,
  userQuery = "",
  opts?: { mediaProfile?: MediaProfile; allowSketchy?: boolean; strictAi?: boolean },
): boolean {
  if (!title) return false;

  if (ALWAYS_BANNED_PATTERNS.test(title)) {
    return true;
  }

  if (!opts?.allowSketchy && SKETCHY_BANNED_PATTERNS.test(title)) {
    return true;
  }

  if (opts?.strictAi !== false && AI_TAG_PATTERNS.test(title)) {
    return true;
  }

  if (!allowPortrait) {
    if (PORTRAIT_TERMS_RE.test(title)) {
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
  }

  if (opts?.mediaProfile === "anime" || opts?.mediaProfile === "art") {
    return false;
  }

  const trimmedQuery = (userQuery ?? "").trim();
  if (!trimmedQuery) {
    return SOFT_SPAM_RE.test(title);
  }

  const matchedTokens = title.match(SOFT_SPAM_GLOBAL_RE);
  if (!matchedTokens || matchedTokens.length === 0) {
    return false;
  }

  const queryWords = extractQueryWords(trimmedQuery);
  const titleWords = extractQueryWords(title);
  const queryCompact = trimmedQuery.toLowerCase().replace(/[^a-z0-9]/g, "");

  let sharesWord = false;
  for (const w of queryWords) {
    if (titleWords.has(w)) {
      sharesWord = true;
      break;
    }
  }

  if (SOFT_SPAM_RE.test(trimmedQuery) || SOFT_SPAM_RE.test(queryCompact)) {
    if (sharesWord) {
      return false;
    }
    const allCovered = matchedTokens.every((tok) => {
      const clean = tok.toLowerCase().replace(/[^a-z0-9]/g, "");
      return clean.length >= 2 && queryCompact.includes(clean);
    });
    if (allCovered) {
      return false;
    }
  }

  const allTokensRequested = matchedTokens.every((tok) => {
    const clean = tok.toLowerCase().replace(/[^a-z0-9]/g, "");
    if (!clean) return false;
    if (queryWords.has(clean) || queryCompact.includes(clean)) return true;
    if (clean.endsWith("s") && queryWords.has(clean.slice(0, -1))) return true;
    if (queryWords.has(`${clean}s`)) return true;
    return false;
  });

  return !allTokensRequested;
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
  if (!UNSPLASH_DOWNLOAD_TRACK_PATH_RE.test(parsed.pathname)) {
    return {
      ok: false,
      reason: "Track URL path must match /photos/<id>/download",
    };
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

export function normalizeTypography(s: string): string {
  if (!s) return "";
  return String(s)
    .replace(/[\u2018\u2019\u201B\u02BC]/g, "'")
    .replace(/[\u201C\u201D]/g, '"');
}

export function stripHtml(raw: string): string {
  if (!raw) return "";
  const strippedRaw = String(raw).replace(/<[^>]+>/g, " ");
  const decoded = decodeHtmlEntities(strippedRaw);
  return decoded.replace(/<\/?[a-zA-Z!?][^>]*>/g, " ").replace(/\s+/g, " ").trim();
}
