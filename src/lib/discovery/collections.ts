import type {
  DiscoveryCandidate,
  MediaProfile,
  PinnedRecord,
  ProviderId,
  QualityReport,
  ToneFilter,
} from "../types";
import type { LearningSummary } from "../learning/engine";

// ---------------------------------------------------------------------------
// Top-Level Discovery Interest Tabs & Curated Collection Taxonomy
// ---------------------------------------------------------------------------

export type InterestTabId = "for-you" | "photo" | "anime" | "art" | "digital" | "oled";

export interface InterestTabMeta {
  id: InterestTabId;
  label: string;
  defaultProfile: MediaProfile;
  defaultTone?: ToneFilter;
}

export const INTEREST_TABS: readonly InterestTabMeta[] = [
  { id: "for-you", label: "For You", defaultProfile: "photo" },
  { id: "photo", label: "Photography", defaultProfile: "photo" },
  { id: "anime", label: "Anime", defaultProfile: "anime" },
  { id: "art", label: "Fine Art", defaultProfile: "art" },
  { id: "digital", label: "Digital & 3D", defaultProfile: "digital" },
  { id: "oled", label: "OLED Black", defaultProfile: "digital", defaultTone: "oled" },
] as const;

export interface CollectionRecipe {
  query: string;
  profile: MediaProfile;
  tone: ToneFilter;
  colorHex?: string;
  sources: ProviderId[];
}

export interface CuratedCollection {
  id: string;
  tab: InterestTabId;
  label: string;
  subtitle: string;
  isYourMix?: boolean;
  isCategoryAll?: boolean;
  recipe: CollectionRecipe;
}

export interface ForYouMixSlot {
  collection: CuratedCollection;
  page: number;
  weight: number;
  likeWallhavenId?: string;
}

export interface MoreLikeThisRecipe {
  query: string;
  profile: MediaProfile;
  tone: ToneFilter;
  colorHex?: string;
  sources: ProviderId[];
  likeWallhavenId?: string;
  intent: "curated";
  limit: number;
  label: string;
}

export interface CuratedColorSwatch {
  hex: string;
  label: string;
}

/** 8 calm archival color dots for Search Sheet & Filters popover. */
export const CURATED_COLOR_SWATCHES: readonly CuratedColorSwatch[] = [
  { hex: "#000000", label: "Pure Black" },
  { hex: "#424153", label: "Warm Slate" },
  { hex: "#0066cc", label: "Cobalt Blue" },
  { hex: "#66cccc", label: "Glacier Teal" },
  { hex: "#336600", label: "Cedar Pine" },
  { hex: "#996633", label: "Ochre Sand" },
  { hex: "#990000", label: "Vermilion" },
  { hex: "#663399", label: "Dusk Violet" },
] as const;

// ---------------------------------------------------------------------------
// Complete Provider-Verified Curated Mood Catalog (Unsplash Strictly Excluded)
// ---------------------------------------------------------------------------

export const CURATED_COLLECTIONS: readonly CuratedCollection[] = [
  // ---- 1. For You (Your Mix + 7 Cross-Media Flagships) ----
  {
    id: "for-you-mix",
    tab: "for-you",
    label: "Your Mix",
    subtitle: "Daily blend shaped locally by what you save",
    isYourMix: true,
    recipe: {
      query: "misty mountains",
      profile: "photo",
      tone: "dark",
      sources: ["wallhaven", "wikimedia", "pexels", "pixabay", "flickr"],
    },
  },
  {
    id: "for-you-quiet-fog",
    tab: "for-you",
    label: "Quiet Fog",
    subtitle: "Nordic mist, open sky for desktop icons",
    recipe: {
      query: "misty mountains",
      profile: "photo",
      tone: "dark",
      sources: ["wallhaven", "wikimedia", "pexels", "pixabay", "flickr"],
    },
  },
  {
    id: "for-you-after-rain",
    tab: "for-you",
    label: "After Rain",
    subtitle: "Wet reflections, quiet night streets",
    recipe: {
      query: "tokyo night rain",
      profile: "photo",
      tone: "dark",
      sources: ["wallhaven", "wikimedia", "pexels", "pixabay", "flickr"],
    },
  },
  {
    id: "for-you-twilight-skies",
    tab: "for-you",
    label: "Twilight Skies",
    subtitle: "Atmospheric anime clouds & starlight",
    recipe: {
      query: "anime night sky",
      profile: "anime",
      tone: "dark",
      sources: ["wallhaven", "konachan"],
    },
  },
  {
    id: "for-you-museum-quiet",
    tab: "for-you",
    label: "Museum Quiet",
    subtitle: "Soft plein-air brushwork, low icon clash",
    recipe: {
      query: "impressionist landscape",
      profile: "art",
      tone: "any",
      sources: ["cleveland", "wikimedia", "wallhaven"],
    },
  },
  {
    id: "for-you-obsidian-form",
    tab: "for-you",
    label: "Obsidian Form",
    subtitle: "Pure black OLED minimal geometry",
    recipe: {
      query: "minimalism dark",
      profile: "digital",
      tone: "oled",
      colorHex: "#000000",
      sources: ["wallhaven", "blenderartists", "pexels"],
    },
  },
  {
    id: "for-you-deep-cosmos",
    tab: "for-you",
    label: "Deep Cosmos",
    subtitle: "JWST, Hubble & ESO true-black space",
    recipe: {
      query: "webb nebula",
      profile: "photo",
      tone: "oled",
      colorHex: "#000000",
      sources: ["nasa", "esa", "wallhaven", "wikimedia"],
    },
  },
  {
    id: "for-you-warm-paper",
    tab: "for-you",
    label: "Warm Paper",
    subtitle: "Sunlit daylight architectural calm",
    recipe: {
      query: "modern architecture",
      profile: "photo",
      tone: "light",
      sources: ["wallhaven", "wikimedia", "pexels", "pixabay", "flickr"],
    },
  },

  // ---- 2. Photography (All + 8 Collections) ----
  {
    id: "photo-all",
    tab: "photo",
    label: "All",
    subtitle: "Broad selection across photography styles",
    isCategoryAll: true,
    recipe: {
      query: "",
      profile: "photo",
      tone: "any",
      sources: ["wallhaven", "wikimedia", "pexels", "pixabay", "flickr", "esa"],
    },
  },
  {
    id: "photo-nordic-mist",
    tab: "photo",
    label: "Nordic Mist",
    subtitle: "Icelandic basalt, foggy fjords, PNW peaks",
    recipe: {
      query: "misty mountains",
      profile: "photo",
      tone: "dark",
      sources: ["wallhaven", "wikimedia", "pexels", "pixabay", "flickr"],
    },
  },
  {
    id: "photo-brutalist-concrete",
    tab: "photo",
    label: "Brutalist Concrete",
    subtitle: "Monolithic geometry & architectural shadows",
    recipe: {
      query: "concrete architecture",
      profile: "photo",
      tone: "any",
      sources: ["wallhaven", "wikimedia", "pexels", "pixabay", "flickr"],
    },
  },
  {
    id: "photo-midnight-tokyo",
    tab: "photo",
    label: "Midnight Tokyo",
    subtitle: "Rain-slicked alleys & late-night street mood",
    recipe: {
      query: "tokyo night street",
      profile: "photo",
      tone: "dark",
      sources: ["wallhaven", "wikimedia", "pexels", "pixabay", "flickr"],
    },
  },
  {
    id: "photo-desert-sculptures",
    tab: "photo",
    label: "Desert Sculptures",
    subtitle: "Wind-carved Namib & Sahara dunes, warm space",
    recipe: {
      query: "desert dunes",
      profile: "photo",
      tone: "any",
      sources: ["wallhaven", "wikimedia", "pexels", "pixabay", "flickr"],
    },
  },
  {
    id: "photo-deep-forest",
    tab: "photo",
    label: "Deep Forest",
    subtitle: "Cedar fog & moody dark pine canopies",
    recipe: {
      query: "misty forest",
      profile: "photo",
      tone: "dark",
      sources: ["wallhaven", "wikimedia", "pexels", "pixabay", "flickr"],
    },
  },
  {
    id: "photo-aerial-ocean",
    tab: "photo",
    label: "Aerial Ocean",
    subtitle: "Top-down Atlantic swells & coastal textures",
    recipe: {
      query: "aerial ocean",
      profile: "photo",
      tone: "any",
      sources: ["wallhaven", "wikimedia", "pexels", "pixabay", "flickr"],
    },
  },
  {
    id: "photo-webb-cosmos",
    tab: "photo",
    label: "Webb & Cosmos",
    subtitle: "Authentic NASA, ESA Webb, Hubble & ESO deep space",
    recipe: {
      query: "webb nebula",
      profile: "photo",
      tone: "dark",
      sources: ["nasa", "esa", "wallhaven", "wikimedia"],
    },
  },
  {
    id: "photo-silver-monochrome",
    tab: "photo",
    label: "Silver Monochrome",
    subtitle: "Darkroom B&W landscape & shadow studies",
    recipe: {
      query: "monochrome landscape",
      profile: "photo",
      tone: "dark",
      colorHex: "#000000",
      sources: ["wallhaven", "wikimedia", "pexels", "pixabay", "flickr"],
    },
  },

  // ---- 3. Anime (All + 8 Collections) ----
  {
    id: "anime-all",
    tab: "anime",
    label: "All",
    subtitle: "Top anime across skies, nights & scenery",
    isCategoryAll: true,
    recipe: {
      query: "",
      profile: "anime",
      tone: "any",
      sources: ["wallhaven", "konachan"],
    },
  },
  {
    id: "anime-shinkai-skies",
    tab: "anime",
    label: "Shinkai Skies",
    subtitle: "Luminous towering clouds & horizons",
    recipe: {
      query: "anime clouds sky",
      profile: "anime",
      tone: "any",
      sources: ["wallhaven", "konachan"],
    },
  },
  {
    id: "anime-starlit-moescape",
    tab: "anime",
    label: "Starlit Moescape",
    subtitle: "Quiet silhouettes under starry night skies",
    recipe: {
      query: "anime night sky",
      profile: "anime",
      tone: "dark",
      sources: ["wallhaven", "konachan"],
    },
  },
  {
    id: "anime-rainy-windows",
    tab: "anime",
    label: "Rainy Windows",
    subtitle: "Quiet umbrellas, wet streets, lo-fi calm",
    recipe: {
      query: "anime rain",
      profile: "anime",
      tone: "dark",
      sources: ["wallhaven", "konachan"],
    },
  },
  {
    id: "anime-painted-countryside",
    tab: "anime",
    label: "Painted Countryside",
    subtitle: "Ghibli-inspired green hills & sunlit valleys",
    recipe: {
      query: "anime scenic landscape",
      profile: "anime",
      tone: "light",
      sources: ["wallhaven", "konachan"],
    },
  },
  {
    id: "anime-neo-tokyo-night",
    tab: "anime",
    label: "Neo-Tokyo Night",
    subtitle: "Glowing skylines & 90s cel cityscapes",
    recipe: {
      query: "anime night city",
      profile: "anime",
      tone: "dark",
      sources: ["wallhaven", "konachan"],
    },
  },
  {
    id: "anime-sakura-seasons",
    tab: "anime",
    label: "Sakura & Seasons",
    subtitle: "Drifting cherry blossoms & seasonal shrines",
    recipe: {
      query: "anime cherry blossoms",
      profile: "anime",
      tone: "any",
      sources: ["wallhaven", "konachan"],
    },
  },
  {
    id: "anime-golden-hour",
    tab: "anime",
    label: "Golden Hour",
    subtitle: "Amber sunsets, train tracks, wistful light",
    recipe: {
      query: "anime sunset",
      profile: "anime",
      tone: "any",
      sources: ["wallhaven", "konachan"],
    },
  },
  {
    id: "anime-quiet-winter",
    tab: "anime",
    label: "Quiet Winter",
    subtitle: "Crisp snowscapes & pale winter skies",
    recipe: {
      query: "anime snow",
      profile: "anime",
      tone: "any",
      sources: ["wallhaven", "konachan"],
    },
  },

  // ---- 4. Fine Art (All + 7 Collections) ----
  {
    id: "art-all",
    tab: "art",
    label: "All",
    subtitle: "Museum paintings & prints across eras",
    isCategoryAll: true,
    recipe: {
      query: "",
      profile: "art",
      tone: "any",
      sources: ["cleveland", "wikimedia", "wallhaven"],
    },
  },
  {
    id: "art-impressionist-light",
    tab: "art",
    label: "Impressionist Light",
    subtitle: "Monet gardens, dappled water & soft brushwork",
    recipe: {
      query: "impressionist landscape",
      profile: "art",
      tone: "any",
      sources: ["cleveland", "wikimedia", "wallhaven"],
    },
  },
  {
    id: "art-edo-woodblocks",
    tab: "art",
    label: "Edo Woodblocks",
    subtitle: "Hokusai, Hiroshige & Hasui Kawase prints",
    recipe: {
      query: "ukiyo-e woodblock",
      profile: "art",
      tone: "any",
      sources: ["cleveland", "wikimedia", "wallhaven"],
    },
  },
  {
    id: "art-stormy-seascapes",
    tab: "art",
    label: "Stormy Seascapes",
    subtitle: "Turner, Aivazovsky & maritime Romanticism",
    recipe: {
      query: "seascape",
      profile: "art",
      tone: "dark",
      sources: ["cleveland", "wikimedia", "wallhaven"],
    },
  },
  {
    id: "art-dutch-golden-skies",
    tab: "art",
    label: "Dutch Golden Skies",
    subtitle: "Ruisdael, Cuyp & brooding horizon clouds",
    recipe: {
      query: "dutch landscape",
      profile: "art",
      tone: "dark",
      sources: ["cleveland", "wikimedia", "wallhaven"],
    },
  },
  {
    id: "art-painted-nocturnes",
    tab: "art",
    label: "Painted Nocturnes",
    subtitle: "Moonlit harbors & twilight oils for dark screens",
    recipe: {
      query: "moonlight",
      profile: "art",
      tone: "dark",
      sources: ["cleveland", "wikimedia", "wallhaven"],
    },
  },
  {
    id: "art-ink-wash",
    tab: "art",
    label: "Ink & Wash",
    subtitle: "East Asian sumi-e & shan shui negative space",
    recipe: {
      query: "ink landscape",
      profile: "art",
      tone: "light",
      sources: ["cleveland", "wikimedia", "wallhaven"],
    },
  },
  {
    id: "art-watercolor-studies",
    tab: "art",
    label: "Watercolor Studies",
    subtitle: "Airy botanicals & luminous paper washes",
    recipe: {
      query: "watercolor landscape",
      profile: "art",
      tone: "light",
      sources: ["cleveland", "wikimedia", "wallhaven"],
    },
  },

  // ---- 5. Digital & 3D (All + 7 Collections) ----
  {
    id: "digital-all",
    tab: "digital",
    label: "All",
    subtitle: "Broad mix of 3D, geometric & minimal art",
    isCategoryAll: true,
    recipe: {
      query: "",
      profile: "digital",
      tone: "any",
      sources: ["wallhaven", "blenderartists", "pexels", "pixabay"],
    },
  },
  {
    id: "digital-sculpted-glass",
    tab: "digital",
    label: "Sculpted Glass",
    subtitle: "Matte obsidian folds & refractive 3D renders",
    recipe: {
      query: "3d abstract",
      profile: "digital",
      tone: "dark",
      sources: ["wallhaven", "blenderartists", "pexels", "pixabay"],
    },
  },
  {
    id: "digital-minimalist-horizons",
    tab: "digital",
    label: "Minimalist Horizons",
    subtitle: "Layered vector peaks & dusk palettes",
    recipe: {
      query: "minimalism landscape",
      profile: "digital",
      tone: "any",
      sources: ["wallhaven", "blenderartists", "pexels", "pixabay"],
    },
  },
  {
    id: "digital-scifi-megastructures",
    tab: "digital",
    label: "Sci-Fi Megastructures",
    subtitle: "Retrofuturism & brutalist monoliths",
    recipe: {
      query: "sci-fi architecture",
      profile: "digital",
      tone: "dark",
      sources: ["wallhaven", "blenderartists", "pexels", "pixabay"],
    },
  },
  {
    id: "digital-bauhaus-geometry",
    tab: "digital",
    label: "Bauhaus Geometry",
    subtitle: "Crisp Swiss & architectural forms",
    recipe: {
      query: "minimalism geometric",
      profile: "digital",
      tone: "any",
      sources: ["wallhaven", "blenderartists", "pexels", "pixabay"],
    },
  },
  {
    id: "digital-retro-synthwave",
    tab: "digital",
    label: "Retro Synthwave",
    subtitle: "Midnight violet & amber horizon grids",
    recipe: {
      query: "synthwave landscape",
      profile: "digital",
      tone: "dark",
      sources: ["wallhaven", "blenderartists", "pexels", "pixabay"],
    },
  },
  {
    id: "digital-painted-worlds",
    tab: "digital",
    label: "Painted Worlds",
    subtitle: "Atmospheric matte paintings & distant vistas",
    recipe: {
      query: "digital art landscape",
      profile: "digital",
      tone: "dark",
      sources: ["wallhaven", "blenderartists", "pexels", "pixabay"],
    },
  },
  {
    id: "digital-soft-gradients",
    tab: "digital",
    label: "Soft Gradients",
    subtitle: "Ultra-clean ambient fields for minimal desktops",
    recipe: {
      query: "minimalism gradient",
      profile: "digital",
      tone: "any",
      sources: ["wallhaven", "blenderartists", "pexels", "pixabay"],
    },
  },

  // ---- 6. OLED Black (All + 7 Collections — All Pure #000000) ----
  {
    id: "oled-all",
    tab: "oled",
    label: "All",
    subtitle: "True-black #000000 wallpapers across all styles",
    isCategoryAll: true,
    recipe: {
      query: "",
      profile: "digital",
      tone: "oled",
      colorHex: "#000000",
      sources: ["wallhaven", "blenderartists", "pexels", "esa"],
    },
  },
  {
    id: "oled-pure-minimal",
    tab: "oled",
    label: "Pure Minimal",
    subtitle: "True-black expanse with a single luminous arc",
    recipe: {
      query: "minimalism dark",
      profile: "digital",
      tone: "oled",
      colorHex: "#000000",
      sources: ["wallhaven", "blenderartists", "pexels"],
    },
  },
  {
    id: "oled-deep-space-void",
    tab: "oled",
    label: "Deep Space Void",
    subtitle: "Pitch-black JWST & ESO nebulae vanishing into bezels",
    recipe: {
      query: "deep space nebula",
      profile: "photo",
      tone: "oled",
      colorHex: "#000000",
      sources: ["nasa", "esa", "wallhaven"],
    },
  },
  {
    id: "oled-obsidian-3d",
    tab: "oled",
    label: "Obsidian 3D",
    subtitle: "Rim-lit carbon & dark glass surfaces",
    recipe: {
      query: "abstract dark",
      profile: "digital",
      tone: "oled",
      colorHex: "#000000",
      sources: ["wallhaven", "blenderartists", "pexels"],
    },
  },
  {
    id: "oled-noir-architecture",
    tab: "oled",
    label: "Noir Architecture",
    subtitle: "Stark concrete edges emerging from pure black",
    recipe: {
      query: "architecture dark",
      profile: "photo",
      tone: "oled",
      colorHex: "#000000",
      sources: ["wallhaven", "pexels", "wikimedia"],
    },
  },
  {
    id: "oled-anime-shadows",
    tab: "oled",
    label: "Anime Shadows",
    subtitle: "High-contrast dark anime silhouettes",
    recipe: {
      query: "anime dark",
      profile: "anime",
      tone: "oled",
      colorHex: "#000000",
      sources: ["wallhaven", "konachan"],
    },
  },
  {
    id: "oled-dark-botanicals",
    tab: "oled",
    label: "Dark Botanicals",
    subtitle: "Chiaroscuro wet ferns & leaves on pitch black",
    recipe: {
      query: "dark leaves",
      profile: "photo",
      tone: "oled",
      colorHex: "#000000",
      sources: ["wallhaven", "pexels", "wikimedia"],
    },
  },
  {
    id: "oled-night-peaks",
    tab: "oled",
    label: "Night Peaks",
    subtitle: "Silhouetted alpine ridges under black skies",
    recipe: {
      query: "night mountains",
      profile: "photo",
      tone: "oled",
      colorHex: "#000000",
      sources: ["wallhaven", "pexels", "wikimedia"],
    },
  },
] as const;

const TAB_BY_ID = new Map<InterestTabId, InterestTabMeta>(
  INTEREST_TABS.map((t) => [t.id, t]),
);

const COLLECTIONS_BY_ID = new Map<string, CuratedCollection>(
  CURATED_COLLECTIONS.map((c) => [c.id, c]),
);

const COLLECTIONS_BY_TAB = new Map<InterestTabId, CuratedCollection[]>();
for (const tab of INTEREST_TABS) {
  COLLECTIONS_BY_TAB.set(
    tab.id,
    CURATED_COLLECTIONS.filter((c) => c.tab === tab.id),
  );
}

/** 6 quick mood jumps for the TopBar Search Sheet. */
export const QUICK_MOOD_IDS: readonly string[] = [
  "photo-nordic-mist",
  "for-you-after-rain",
  "anime-shinkai-skies",
  "art-edo-woodblocks",
  "digital-sculpted-glass",
  "oled-deep-space-void",
] as const;

export function getInterestTabLabel(tab: InterestTabId): string {
  return TAB_BY_ID.get(tab)?.label ?? "Explore";
}

export function getCollectionsForTab(tab: InterestTabId): CuratedCollection[] {
  return [...(COLLECTIONS_BY_TAB.get(tab) ?? [])];
}

export function getCollectionById(id: string): CuratedCollection | undefined {
  return COLLECTIONS_BY_ID.get(id) ?? COLLECTIONS_BY_ID.get(`for-you-${id}`);
}

export function getDefaultCollectionForTab(tab: InterestTabId): CuratedCollection {
  const list = COLLECTIONS_BY_TAB.get(tab);
  return (list && list[0]) || CURATED_COLLECTIONS[0];
}

export function getQuickMoodCollections(): CuratedCollection[] {
  const out: CuratedCollection[] = [];
  for (const id of QUICK_MOOD_IDS) {
    const c = COLLECTIONS_BY_ID.get(id);
    if (c) out.push(c);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Deterministic Daily Seeding & Seeded Fisher-Yates Shuffle
// ---------------------------------------------------------------------------

function fnv1a32(input: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/**
 * Deterministic positive 32-bit seed derived from UTC YYYY-MM-DD so mid-day
 * reloads stay warm against L1/L2 caches while tomorrow rotates cleanly.
 */
export function getDailySeed(date: Date = new Date()): number {
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  const day = String(date.getUTCDate()).padStart(2, "0");
  return fnv1a32(`${year}-${month}-${day}`);
}

/**
 * Mulberry32 deterministic PRNG returning values in [0, 1).
 */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Pure deterministic Fisher-Yates shuffle (never mutates input array).
 */
export function seededShuffle<T>(items: readonly T[], seed: number): T[] {
  const out = [...items];
  const rand = mulberry32(seed);
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    const tmp = out[i];
    out[i] = out[j];
    out[j] = tmp;
  }
  return out;
}

// ---------------------------------------------------------------------------
// "For You" 3-Stage Local Mix Planner (Zero User Data in CDN URLs)
// ---------------------------------------------------------------------------

const ALL_PROFILES: readonly MediaProfile[] = ["photo", "anime", "art", "digital"] as const;

const COLD_START_GROUP_A_IDS: readonly string[] = [
  "for-you-quiet-fog",
  "for-you-after-rain",
  "for-you-museum-quiet",
  "for-you-warm-paper",
] as const;

const COLD_START_GROUP_B_IDS: readonly string[] = [
  "for-you-twilight-skies",
  "for-you-obsidian-form",
  "for-you-deep-cosmos",
] as const;

const MINIMAL_COLLECTION_RE =
  /\b(?:minimal|gradient|fog|mist|ink|quiet|horizon|pure|monochrome|dunes|void|obsidian|negative|bauhaus|geometric|soft)\b/i;
const VIVID_COLLECTION_RE =
  /\b(?:shinkai|sakura|golden|sunset|synthwave|impressionist|watercolor|nebula|cosmos|clouds|blossoms|twilight)\b/i;
const WARM_COLLECTION_RE =
  /\b(?:golden|sunset|desert|dunes|warm|paper|sakura|dutch|amber|autumn|sunlit)\b/i;
const COOL_COLLECTION_RE =
  /\b(?:fog|mist|rain|night|winter|snow|ocean|cosmos|nebula|void|starlit|midnight|moonlight|nordic|stormy)\b/i;

function recipeFingerprint(r: CollectionRecipe): string {
  const sortedSources = [...r.sources].sort().join(",");
  return `${r.profile}|${r.tone}|${r.query.trim().toLowerCase()}|${(r.colorHex ?? "").toLowerCase()}|${sortedSources}`;
}

function recipeQueryKey(r: CollectionRecipe): string {
  return `${r.profile}|${r.tone}|${r.query.trim().toLowerCase()}|${(r.colorHex ?? "").toLowerCase()}`;
}

function inferPinProfile(pin: PinnedRecord): MediaProfile {
  if (pin.mediaProfile) return pin.mediaProfile;
  const prov = (pin.provider ?? "").toLowerCase();
  if (prov === "konachan") return "anime";
  if (prov === "cleveland") return "art";
  if (prov === "blenderartists") return "digital";
  const probe = `${pin.name ?? ""} ${pin.themeId ?? ""}`.toLowerCase();
  if (/\b(?:anime|shinkai|ghibli|moescape|manga)\b/.test(probe)) return "anime";
  if (/\b(?:painting|ukiyo|woodblock|impressionist|watercolor|museum|monet|hokusai)\b/.test(probe)) {
    return "art";
  }
  if (/\b(?:3d|minimal|abstract|bauhaus|synthwave|gradient|obsidian|geometric)\b/.test(probe)) {
    return "digital";
  }
  return "photo";
}

function extractValidWallhavenId(rawUid: string): string | undefined {
  if (!rawUid) return undefined;
  const trimmed = rawUid.trim();
  if (!trimmed.startsWith("wh-")) return undefined;
  const wid = trimmed.slice(3).trim();
  return /^[a-z0-9]{4,16}$/i.test(wid) ? wid : undefined;
}

function getTasteFeatureWeight(summary: LearningSummary | null, featureKey: string): number {
  if (!summary) return 0;
  for (const item of summary.topTasteLikes ?? []) {
    if (item.key === featureKey) return Math.abs(item.weight);
  }
  for (const item of summary.topTasteDislikes ?? []) {
    if (item.key === featureKey) return -Math.abs(item.weight);
  }
  // Fallback to per-profile tendencies if not in global top-4 slices
  let accum = 0;
  let count = 0;
  for (const p of ALL_PROFILES) {
    const prof = summary.profiles?.[p];
    if (!prof) continue;
    for (const t of prof.topTasteTendencies ?? []) {
      if (t.featureKey === featureKey) {
        accum += t.delta / 3.0;
        count++;
      }
    }
  }
  return count > 0 ? accum / count : 0;
}

function scoreCollectionForUser(
  col: CuratedCollection,
  opts: {
    profileNorm: Record<MediaProfile, number>;
    pureBlackW: number;
    darkRatioW: number;
    meanLumaW: number;
    minimalW: number;
    chromaW: number;
    warmCoolW: number;
    positiveTags: Array<{ token: string; boost: number }>;
    mutedTags: string[];
    pinTitleTokens: Set<string>;
    daySeed: number;
    shuffleOffset: number;
  },
): number {
  const { recipe } = col;
  const text = `${col.label} ${col.subtitle} ${recipe.query}`.toLowerCase();

  // 1. Per-profile affinity (0..4.5)
  let score = (opts.profileNorm[recipe.profile] ?? 0) * 4.5;

  // Prefer tab-native collections slightly over duplicate For You wrappers when tied
  if (col.tab !== "for-you") {
    score += 0.08;
  }

  // 2. Learned global taste weights
  if (opts.pureBlackW !== 0) {
    if (recipe.tone === "oled" || recipe.colorHex === "#000000") {
      score += opts.pureBlackW * 2.8;
    } else if (recipe.tone === "light") {
      score -= opts.pureBlackW * 1.1;
    }
  }

  if (opts.darkRatioW !== 0) {
    if (recipe.tone === "dark" || recipe.tone === "oled") {
      score += opts.darkRatioW * 1.8;
    } else if (recipe.tone === "light") {
      score -= opts.darkRatioW * 1.8;
    }
  }

  if (opts.meanLumaW !== 0) {
    if (recipe.tone === "light") {
      score += opts.meanLumaW * 2.2;
    } else if (recipe.tone === "oled" || recipe.tone === "dark") {
      score -= opts.meanLumaW * 1.4;
    }
  }

  if (opts.minimalW !== 0) {
    const isMinimal = MINIMAL_COLLECTION_RE.test(text);
    score += isMinimal ? opts.minimalW * 1.6 : -opts.minimalW * 0.4;
  }

  if (opts.chromaW !== 0) {
    const isVivid = VIVID_COLLECTION_RE.test(text);
    const isMuted = /\b(?:monochrome|concrete|fog|mist|ink|noir|obsidian)\b/i.test(text);
    if (isVivid) score += opts.chromaW * 1.3;
    if (isMuted) score -= opts.chromaW * 1.0;
  }

  if (opts.warmCoolW !== 0) {
    if (WARM_COLLECTION_RE.test(text)) score += opts.warmCoolW * 1.2;
    if (COOL_COLLECTION_RE.test(text)) score -= opts.warmCoolW * 1.0;
  }

  // 3. Learned tag entity reputation (positive boost & muted penalty)
  for (const pt of opts.positiveTags) {
    if (text.includes(pt.token)) {
      score += pt.boost;
    }
  }
  for (const mt of opts.mutedTags) {
    if (text.includes(mt)) {
      score -= 3.0;
    }
  }

  // 4. Pin topic overlap (light signal when user pinned matching themes)
  let pinOverlap = 0;
  const words = recipe.query.toLowerCase().split(/\s+/);
  for (const w of words) {
    if (w.length >= 4 && opts.pinTitleTokens.has(w)) {
      pinOverlap += 0.65;
    }
  }
  score += Math.min(1.8, pinOverlap);

  // 5. Small deterministic daily/shuffle jitter for graceful rotation
  const jitter = (fnv1a32(`${col.id}:${opts.daySeed}:${opts.shuffleOffset}`) % 1000) / 3000;
  score += jitter;

  return score;
}

/**
 * 3-stage local "For You" mix planner:
 * - Cold start (`totalFeedback < 3` and `pins.length < 2`): picks 2 complementary
 *   flagship recipes (1 Photography/Fine Art + 1 OLED/Digital/Anime), rotating daily.
 * - Warm state (`totalFeedback >= 3` or `pins.length >= 2`): scores all curated
 *   recipes locally against learning summary + pins and returns a 3-slot 70/30
 *   Exploit/Explore plan (weights 0.45 / 0.35 / 0.20, optional 1-in-3 Wallhaven
 *   `likeWallhavenId` pivot on Slot 2, and under-explored profile serendipity on Slot 3).
 */
export function buildForYouMixPlan(opts: {
  summary: LearningSummary | null;
  pins: PinnedRecord[];
  daySeed?: number;
  shuffleOffset?: number;
}): ForYouMixSlot[] {
  const daySeed = opts.daySeed ?? getDailySeed();
  const shuffleOffset = Math.max(0, Math.floor(opts.shuffleOffset ?? 0));
  const summary = opts.summary ?? null;
  const pins = Array.isArray(opts.pins) ? opts.pins : [];

  const totalFeedback = summary?.totalFeedback ?? 0;
  const isWarm = totalFeedback >= 3 || pins.length >= 2;

  // ---- Cold Start: 2 Complementary Flagships Rotating Daily ----
  if (!isWarm) {
    const groupA = COLD_START_GROUP_A_IDS.map((id) => COLLECTIONS_BY_ID.get(id)!).filter(Boolean);
    const groupB = COLD_START_GROUP_B_IDS.map((id) => COLLECTIONS_BY_ID.get(id)!).filter(Boolean);

    const idxA = ((daySeed % groupA.length) + shuffleOffset) % groupA.length;
    const secondaryMix = (Math.imul(daySeed, 2654435761) >>> 16) + daySeed;
    const idxB = ((secondaryMix % groupB.length) + shuffleOffset * 2) % groupB.length;

    const page = 1 + (Math.floor(shuffleOffset / groupA.length) % 2);
    return [
      { collection: groupA[idxA], page, weight: 0.55 },
      { collection: groupB[idxB], page, weight: 0.45 },
    ];
  }

  // ---- Warm State: Score All Non-Mix Curated Collections Locally ----
  const profileRaw: Record<MediaProfile, number> = {
    photo: 0,
    anime: 0,
    art: 0,
    digital: 0,
  };

  for (const p of ALL_PROFILES) {
    const ps = summary?.profiles?.[p];
    if (ps) {
      profileRaw[p] += (ps.eventCount ?? 0) * 0.65 + (ps.tasteEffectiveN ?? 0) * 1.25;
    }
  }

  const pinTitleTokens = new Set<string>();
  const wallhavenPins: PinnedRecord[] = [];
  for (const pin of pins) {
    const p = inferPinProfile(pin);
    profileRaw[p] += 2.0;
    if (extractValidWallhavenId(pin.uid)) {
      wallhavenPins.push(pin);
    }
    const tokens = `${pin.name ?? ""} ${pin.themeId ?? ""}`.toLowerCase().match(/[a-z]{4,}/g) ?? [];
    for (const tok of tokens) {
      pinTitleTokens.add(tok);
    }
  }

  const maxProfileRaw = Math.max(0.001, ...Object.values(profileRaw));
  const profileNorm: Record<MediaProfile, number> = {
    photo: profileRaw.photo / maxProfileRaw,
    anime: profileRaw.anime / maxProfileRaw,
    art: profileRaw.art / maxProfileRaw,
    digital: profileRaw.digital / maxProfileRaw,
  };

  const pureBlackW = getTasteFeatureWeight(summary, "pureBlackPct");
  const darkRatioW = getTasteFeatureWeight(summary, "darkRatio");
  const meanLumaW = getTasteFeatureWeight(summary, "meanLuma");
  const minimalW =
    getTasteFeatureWeight(summary, "isMinimalist") +
    getTasteFeatureWeight(summary, "negativeSpaceScore") * 0.5;
  const chromaW = getTasteFeatureWeight(summary, "meanChroma");
  const warmCoolW = getTasteFeatureWeight(summary, "warmCoolBias");

  const positiveTags: Array<{ token: string; boost: number }> = [];
  const mutedTags: string[] = [];
  const entities = summary?.allEntities ?? summary?.entities ?? [];
  for (const ent of entities) {
    if (ent.kind !== "tag") continue;
    const token = ent.displayName.trim().toLowerCase().replace(/_/g, " ");
    if (token.length < 3) continue;
    if (ent.shouldAutoFilter || ent.userPinnedTrust === "muted") {
      mutedTags.push(token);
    } else if (ent.userPinnedTrust === "trusted" || ent.cleanWeight > ent.aiSlopWeight + 0.5) {
      const boost = Math.min(2.4, 0.5 + (ent.cleanWeight - ent.aiSlopWeight) * 0.35);
      positiveTags.push({ token, boost });
    }
  }

  const concreteCollections = CURATED_COLLECTIONS.filter(
    (c) => !c.isYourMix && !c.isCategoryAll,
  );
  const scored = concreteCollections
    .map((collection) => ({
      collection,
      score: scoreCollectionForUser(collection, {
        profileNorm,
        pureBlackW,
        darkRatioW,
        meanLumaW,
        minimalW,
        chromaW,
        warmCoolW,
        positiveTags,
        mutedTags,
        pinTitleTokens,
        daySeed,
        shuffleOffset,
      }),
    }))
    .sort((a, b) => b.score - a.score || a.collection.id.localeCompare(b.collection.id));

  // Deduplicate identical recipes while keeping highest-ranked collection
  const uniqueRanked: Array<{ collection: CuratedCollection; score: number }> = [];
  const seenRecipeKeys = new Set<string>();
  for (const entry of scored) {
    const key = recipeQueryKey(entry.collection.recipe);
    if (seenRecipeKeys.has(key)) continue;
    seenRecipeKeys.add(key);
    uniqueRanked.push(entry);
  }

  // Slot 1 (45%): Top affinity collection (daily-rotated page in {1, 2})
  const slot1Idx = shuffleOffset % Math.min(3, uniqueRanked.length);
  const slot1Col = uniqueRanked[slot1Idx].collection;
  const slot1Page = 1 + ((daySeed + shuffleOffset) % 2);
  const usedFingerprints = new Set<string>([
    recipeFingerprint(slot1Col.recipe),
    recipeQueryKey(slot1Col.recipe),
  ]);

  // Slot 2 (35%): Secondary affinity collection — OR 1-in-3 days pivot to saved Wallhaven pin
  let slot2: ForYouMixSlot | null = null;
  const shouldUseWallhavenLike =
    wallhavenPins.length > 0 && ((daySeed + shuffleOffset) % 3 === 0);

  if (shouldUseWallhavenLike) {
    const sortedWhPins = [...wallhavenPins].sort((a, b) => (b.savedAt ?? 0) - (a.savedAt ?? 0));
    const chosenPin = sortedWhPins[(daySeed + shuffleOffset) % sortedWhPins.length];
    const wid = extractValidWallhavenId(chosenPin.uid);
    if (wid) {
      const pinProfile = inferPinProfile(chosenPin);
      const matchingCol =
        uniqueRanked.find(
          (e) =>
            e.collection.recipe.profile === pinProfile &&
            e.collection.recipe.sources.includes("wallhaven") &&
            !usedFingerprints.has(recipeQueryKey(e.collection.recipe)),
        )?.collection ??
        uniqueRanked.find((e) => !usedFingerprints.has(recipeQueryKey(e.collection.recipe)))
          ?.collection ??
        slot1Col;

      usedFingerprints.add(recipeFingerprint(matchingCol.recipe));
      usedFingerprints.add(recipeQueryKey(matchingCol.recipe));
      slot2 = {
        collection: matchingCol,
        page: 1,
        weight: 0.35,
        likeWallhavenId: wid,
      };
    }
  }

  if (!slot2) {
    const slot2Candidate =
      uniqueRanked.find((e) => !usedFingerprints.has(recipeQueryKey(e.collection.recipe)))
        ?.collection ?? uniqueRanked[1].collection;
    usedFingerprints.add(recipeFingerprint(slot2Candidate.recipe));
    usedFingerprints.add(recipeQueryKey(slot2Candidate.recipe));
    slot2 = {
      collection: slot2Candidate,
      page: 1,
      weight: 0.35,
    };
  }

  // Slot 3 (20%): Daily serendipity Explore pick from an under-explored profile
  const profilesByActivityAsc = [...ALL_PROFILES].sort((a, b) => {
    const diff = profileRaw[a] - profileRaw[b];
    if (Math.abs(diff) > 1e-6) return diff;
    return fnv1a32(`${a}:${daySeed}`) - fnv1a32(`${b}:${daySeed}`);
  });

  const underExploredProfiles = profilesByActivityAsc.filter(
    (p) => p !== slot1Col.recipe.profile,
  );
  const exploreProfile =
    underExploredProfiles[(daySeed + shuffleOffset) % Math.min(2, underExploredProfiles.length)] ??
    profilesByActivityAsc[0];

  const explorePool = uniqueRanked.filter(
    (e) =>
      e.collection.recipe.profile === exploreProfile &&
      !usedFingerprints.has(recipeQueryKey(e.collection.recipe)),
  );

  const slot3Col =
    explorePool.length > 0
      ? explorePool[(daySeed + shuffleOffset) % explorePool.length].collection
      : uniqueRanked.find((e) => !usedFingerprints.has(recipeQueryKey(e.collection.recipe)))
          ?.collection ?? uniqueRanked[2].collection;

  return [
    { collection: slot1Col, page: slot1Page, weight: 0.45 },
    slot2,
    { collection: slot3Col, page: 1, weight: 0.2 },
  ];
}

// ---------------------------------------------------------------------------
// Browser-Safe OKLab Wallhaven Color Swatch Snapper (No Server Imports)
// ---------------------------------------------------------------------------

const WALLHAVEN_COLOR_SWATCHES = [
  "660000",
  "990000",
  "cc0000",
  "cc3333",
  "ea4c88",
  "993399",
  "663399",
  "333399",
  "0066cc",
  "0099cc",
  "66cccc",
  "77cc33",
  "669900",
  "336600",
  "666600",
  "999900",
  "cccc33",
  "ffff00",
  "ffcc33",
  "ff9900",
  "ff6600",
  "cc6633",
  "996633",
  "663300",
  "000000",
  "999999",
  "cccccc",
  "ffffff",
  "424153",
] as const;

function srgbToLinear(c: number): number {
  return c <= 0.04045 ? c / 12.92 : Math.pow(Math.max(0, (c + 0.055) / 1.055), 2.4);
}

function hexToOklab(hex: string): [number, number, number] | null {
  if (typeof hex !== "string") return null;
  let s = hex.trim().replace(/^#/, "");
  if (s.length === 3) {
    s = s[0] + s[0] + s[1] + s[1] + s[2] + s[2];
  }
  if (!/^[0-9a-f]{6}$/i.test(s)) return null;

  const r = srgbToLinear(Number.parseInt(s.slice(0, 2), 16) / 255);
  const g = srgbToLinear(Number.parseInt(s.slice(2, 4), 16) / 255);
  const b = srgbToLinear(Number.parseInt(s.slice(4, 6), 16) / 255);

  const l = 0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b;
  const m = 0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b;
  const sC = 0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b;

  const l_ = Math.cbrt(Math.max(0, l));
  const m_ = Math.cbrt(Math.max(0, m));
  const s_ = Math.cbrt(Math.max(0, sC));

  return [
    0.2104542553 * l_ + 0.793617785 * m_ - 0.0040720468 * s_,
    1.9779984951 * l_ - 2.428592205 * m_ + 0.4505937099 * s_,
    0.0259040371 * l_ + 0.7827717662 * m_ - 0.808675766 * s_,
  ];
}

const WALLHAVEN_SWATCH_LAB: ReadonlyArray<{ hex: string; lab: [number, number, number] }> =
  WALLHAVEN_COLOR_SWATCHES.map((hex) => ({
    hex,
    lab: hexToOklab(hex)!,
  }));

function snapHexToWallhavenSwatch(hex: string): string | undefined {
  const target = hexToOklab(hex);
  if (!target) return undefined;
  let bestHex = WALLHAVEN_SWATCH_LAB[0].hex;
  let bestDistSq = Number.POSITIVE_INFINITY;
  for (const swatch of WALLHAVEN_SWATCH_LAB) {
    const dL = target[0] - swatch.lab[0];
    const da = target[1] - swatch.lab[1];
    const db = target[2] - swatch.lab[2];
    const distSq = dL * dL + da * da + db * db;
    if (distSq < bestDistSq) {
      bestDistSq = distSq;
      bestHex = swatch.hex;
    }
  }
  return `#${bestHex}`;
}

// ---------------------------------------------------------------------------
// Multi-Provider "More Like This" Recipe Builder (All 7 Providers)
// ---------------------------------------------------------------------------

const GENERIC_BOORU_TAGS = new Set<string>([
  "highres",
  "absurdres",
  "incredibly_absurdres",
  "wallpaper",
  "widescreen",
  "4k",
  "uhd",
  "hd",
  "16:9",
  "tagme",
  "scan",
  "official_art",
  "original",
  "anonymous",
  "text",
  "watermark",
  "signature",
  "cropped",
  "copyright",
  "nobody",
  "no_humans",
  "1girl",
  "1boy",
  "solo",
  "multiple_girls",
  "long_hair",
  "short_hair",
  "looking_at_viewer",
  "smile",
  "blush",
  "dress",
  "skirt",
  "school_uniform",
  "anime",
]);

const GENERIC_STOP_WORDS = new Set<string>([
  "the",
  "and",
  "for",
  "with",
  "from",
  "into",
  "over",
  "under",
  "near",
  "this",
  "that",
  "view",
  "photo",
  "photograph",
  "photography",
  "image",
  "picture",
  "wallpaper",
  "background",
  "desktop",
  "screen",
  "free",
  "stock",
  "high",
  "resolution",
  "ultra",
  "wide",
  "widescreen",
  "landscape",
  "portrait",
  "sony",
  "nikon",
  "canon",
  "fuji",
  "fujifilm",
  "leica",
  "olympus",
  "panasonic",
  "hasselblad",
  "jpg",
  "jpeg",
  "png",
  "webp",
  "img",
  "dsc",
  "file",
  "untitled",
  "artwork",
  "by",
  "of",
  "in",
  "on",
  "at",
  "to",
  "a",
  "an",
]);

const CANONICAL_ART_TERMS: ReadonlyArray<[RegExp, string]> = [
  [/ukiyo[- ]?e|woodblock|hiroshige|hokusai|hasui/i, "ukiyo-e woodblock"],
  [/impressionis(?:t|m)|monet|renoir|pissarro|sisley/i, "impressionist landscape"],
  [/watercolor|watercolour|gouache/i, "watercolor landscape"],
  [/sumi[- ]?e|shan\s+shui|ink\s+(?:and\s+)?wash|\bink\b/i, "ink landscape"],
  [/seascape|maritime|ocean|harbor|harbour|waves|storm/i, "seascape"],
  [/nocturne|moonlight|moonlit|twilight|night/i, "moonlight"],
  [/dutch|ruisdael|cuyp|vermeer|rembrandt/i, "dutch landscape"],
  [/botanical|floral|flower|still\s+life|garden/i, "botanical painting"],
  [/mountain|alpine|valley|cliff|fjord/i, "mountain landscape"],
  [/forest|woodland|trees|river|lake|autumn/i, "landscape painting"],
];

const CANONICAL_SPACE_TERMS: ReadonlyArray<[RegExp, string]> = [
  [/nebula|carina|orion|pillars|crab|eagle|helix|tarantula/i, "nebula"],
  [/galaxy|galaxies|andromeda|whirlpool|sombrero|spiral|milky\s+way/i, "galaxy"],
  [/aurora|borealis|australis/i, "aurora"],
  [/saturn|jupiter|mars|planet|eclipse|lunar|moon/i, "planet"],
  [/webb|jwst/i, "webb"],
  [/hubble/i, "hubble"],
  [/\beso\b|paranal|atacama|\bvlt\b/i, "eso"],
  [/supernova|pulsar|quasar|black\s+hole/i, "supernova"],
  [/starfield|stars|constellation|cluster/i, "starfield"],
  [/earth|orbital|iss|horizon/i, "earth from space"],
];

function inferToneFromReport(report?: QualityReport): ToneFilter {
  if (!report) return "any";
  if (report.pureBlackPct >= 14 && report.meanLuma <= 0.22) {
    return "oled";
  }
  if (report.darkRatio >= 0.55 || report.meanLuma <= 0.36) {
    return "dark";
  }
  if (report.meanLuma >= 0.62 && report.darkRatio <= 0.25) {
    return "light";
  }
  return "any";
}

function resolveCandidateProfile(
  candidate: DiscoveryCandidate,
  report?: QualityReport,
): MediaProfile {
  if (report?.mediaProfile) return report.mediaProfile;
  if (candidate.provenance?.detectedProfile) return candidate.provenance.detectedProfile;
  const cat = candidate.provenance?.providerCategory;
  if (cat === "anime") return "anime";
  if (cat === "fine-art") return "art";
  if (candidate.provider === "konachan") return "anime";
  if (candidate.provider === "cleveland") return "art";
  if (candidate.provider === "blenderartists") return "digital";
  return "photo";
}

function extractCleanNouns(candidate: DiscoveryCandidate, maxTerms = 2): string[] {
  const out: string[] = [];
  const seen = new Set<string>();

  const consider = (raw: string) => {
    const tokens = raw
      .toLowerCase()
      .replace(/[_/\\|,.;:()[\]{}]+/g, " ")
      .replace(/\b\d{3,4}x\d{3,4}\b/g, " ")
      .replace(/\b(?:4k|8k|2k|uhd|hd)\b/g, " ")
      .split(/\s+/);

    for (const tok of tokens) {
      const clean = tok.replace(/[^a-z-]/g, "");
      if (clean.length < 3) continue;
      if (GENERIC_STOP_WORDS.has(clean)) continue;
      if (seen.has(clean)) continue;
      seen.add(clean);
      out.push(clean);
      if (out.length >= maxTerms) return;
    }
  };

  for (const tag of candidate.provenance?.tags ?? []) {
    consider(tag);
    if (out.length >= maxTerms) return out;
  }
  consider(candidate.title ?? "");
  return out;
}

/**
 * Builds a clean, Edge-cacheable, zero-key "More Like This" discovery recipe
 * tailored to each of Wallroom's 7 upstream providers.
 */
export function buildMoreLikeThisRecipe(item: {
  candidate: DiscoveryCandidate;
  report?: QualityReport;
}): MoreLikeThisRecipe {
  const { candidate, report } = item;
  const profile = resolveCandidateProfile(candidate, report);
  const rawTone = inferToneFromReport(report);
  const shortTitle = (candidate.title || "this wallpaper").trim().slice(0, 48);
  const label = `Similar to "${shortTitle}"`;

  // 1. Wallhaven -> native like:<wid> similarity endpoint (Edge-cached, Wallhaven-only)
  if (candidate.provider === "wallhaven" || candidate.uid.startsWith("wh-")) {
    const wid = extractValidWallhavenId(candidate.uid);
    if (wid) {
      return {
        query: "",
        profile,
        tone: "any",
        sources: ["wallhaven"],
        likeWallhavenId: wid,
        intent: "curated",
        limit: 36,
        label,
      };
    }
  }

  // 2. Konachan -> top 2 non-generic Moebooru tags
  if (candidate.provider === "konachan" || candidate.uid.startsWith("kn-")) {
    const tags: string[] = [];
    for (const rawTag of candidate.provenance?.tags ?? []) {
      const norm = rawTag.trim().toLowerCase();
      if (!norm || GENERIC_BOORU_TAGS.has(norm)) continue;
      if (/^\d+$/.test(norm) || norm.length < 3) continue;
      const readable = norm.replace(/_/g, " ");
      if (!tags.includes(readable)) {
        tags.push(readable);
        if (tags.length >= 2) break;
      }
    }
    const query = tags.length > 0 ? `anime ${tags.join(" ")}` : "anime scenic landscape";
    const tone: ToneFilter = rawTone === "oled" ? "dark" : rawTone;
    return {
      query,
      profile: "anime",
      tone,
      sources: ["konachan", "wallhaven"],
      intent: "curated",
      limit: 36,
      label,
    };
  }

  // 3. Cleveland Museum / Wikimedia Fine Art -> canonical art movement / subject terms
  const isFineArt =
    candidate.provider === "cleveland" ||
    (candidate.provider === "wikimedia" &&
      (profile === "art" || candidate.provenance?.providerCategory === "fine-art"));

  if (isFineArt) {
    const probe = [
      candidate.title ?? "",
      ...(candidate.provenance?.tags ?? []),
      ...(candidate.provenance?.wikimediaCategories ?? []),
    ].join(" ");

    let query = "";
    for (const [re, term] of CANONICAL_ART_TERMS) {
      if (re.test(probe)) {
        query = term;
        break;
      }
    }
    if (!query) {
      const nouns = extractCleanNouns(candidate, 2);
      query = nouns.length > 0 ? nouns.join(" ") : "impressionist landscape";
    }
    const tone: ToneFilter = rawTone === "oled" ? "dark" : rawTone;
    return {
      query,
      profile: "art",
      tone,
      sources: ["cleveland", "wikimedia", "wallhaven"],
      intent: "curated",
      limit: 36,
      label,
    };
  }

  // 4. NASA & ESA/ESO -> celestial terms + oled/dark tone
  if (
    candidate.provider === "nasa" ||
    candidate.uid.startsWith("nasa-") ||
    candidate.provider === "esa" ||
    candidate.uid.startsWith("esa-")
  ) {
    const probe = [candidate.title ?? "", ...(candidate.provenance?.tags ?? [])].join(" ");
    const terms: string[] = [];
    for (const [re, term] of CANONICAL_SPACE_TERMS) {
      if (re.test(probe) && !terms.includes(term)) {
        terms.push(term);
        if (terms.length >= 2) break;
      }
    }
    const query = terms.length > 0 ? terms.join(" ") : "deep space nebula";
    const isOledSpace =
      rawTone === "oled" ||
      Boolean(report && (report.pureBlackPct >= 12 || report.darkRatio >= 0.65));
    return {
      query,
      profile: "photo",
      tone: isOledSpace ? "oled" : "dark",
      ...(isOledSpace ? { colorHex: "#000000" } : {}),
      sources: ["nasa", "esa", "wallhaven", "wikimedia"],
      intent: "curated",
      limit: 36,
      label,
    };
  }

  // 4b. Blender Artists -> 3D / digital renders via Blender Artists + Wallhaven
  if (candidate.provider === "blenderartists" || candidate.uid.startsWith("ba-")) {
    const nouns = extractCleanNouns(candidate, 2);
    const query = nouns.length > 0 ? nouns.join(" ") : "3d abstract";
    let colorHex: string | undefined;
    if (rawTone === "oled") {
      colorHex = "#000000";
    } else if (report && report.meanChroma > 0.08) {
      const seedHex = report.dominantHex?.[0] ?? candidate.colors?.[0];
      if (seedHex) {
        colorHex = snapHexToWallhavenSwatch(seedHex);
      }
    }
    return {
      query,
      profile: "digital",
      tone: rawTone,
      ...(colorHex ? { colorHex } : {}),
      sources: ["blenderartists", "wallhaven"],
      intent: "curated",
      limit: 36,
      label,
    };
  }

  // 5. Photo / Wikimedia DSLR / Unsplash / Pexels / Pixabay / Flickr / Digital fallback
  const nouns = extractCleanNouns(candidate, 2);
  const fallbackQuery =
    profile === "digital" ? "minimalism abstract" : "misty mountains";
  const query = nouns.length > 0 ? nouns.join(" ") : fallbackQuery;

  let colorHex: string | undefined;
  if (rawTone === "oled") {
    colorHex = "#000000";
  } else if (report && report.meanChroma > 0.08) {
    const seedHex = report.dominantHex?.[0] ?? candidate.colors?.[0];
    if (seedHex) {
      colorHex = snapHexToWallhavenSwatch(seedHex);
    }
  }

  const sources: ProviderId[] =
    rawTone === "oled"
      ? ["wallhaven"]
      : profile === "digital"
        ? ["wallhaven", "blenderartists"]
        : ["wallhaven", "wikimedia"];

  return {
    query,
    profile,
    tone: rawTone,
    ...(colorHex ? { colorHex } : {}),
    sources,
    intent: "curated",
    limit: 36,
    label,
  };
}
