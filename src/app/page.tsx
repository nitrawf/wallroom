import type { Metadata } from "next";
import { WallroomClientApp } from "@/components/WallroomClientApp";
import { decodeSharedBoardParam } from "@/lib/boards";
import { getCollectionById } from "@/lib/discovery/collections";
import { resolveWallpaperByUid } from "@/lib/discovery/resolveWallpaper";
import {
  sanitizeSharedBoardToken,
  sanitizeWallpaperUid,
  sanitizeWikimediaFilename,
} from "@/lib/navigationHistory";
import { classifyResolutionTier } from "@/lib/resolution";
import type { DiscoveryCandidate, ProviderId } from "@/lib/types";

const DEFAULT_TITLE = "Wallroom — Curated 4K Wallpapers";
const DEFAULT_DESCRIPTION =
  "A quiet gallery of curated 4K photography, anime, fine art, and minimal wallpapers verified at native resolution.";
const DEFAULT_OG_IMAGE_URL = "/api/og";
const METADATA_RESOLVE_TIMEOUT_MS = 4_500;

const PROVIDER_DISPLAY_NAMES: Record<ProviderId, string> = {
  wallhaven: "Wallhaven",
  wikimedia: "Wikimedia Commons",
  nasa: "NASA",
  esa: "ESA / ESO",
  blenderartists: "Blender Artists",
  pexels: "Pexels",
  unsplash: "Unsplash",
  pixabay: "Pixabay",
  flickr: "Flickr",
  cleveland: "Cleveland Museum of Art",
  konachan: "Konachan",
};

const TAB_TITLES: Record<string, { title: string; description: string }> = {
  photo: {
    title: "Photography Wallpapers — Wallroom",
    description:
      "Curated 4K photography wallpapers verified at native resolution on Wallroom.",
  },
  anime: {
    title: "Anime Wallpapers — Wallroom",
    description:
      "Curated 4K anime scenery and illustration wallpapers verified at native resolution on Wallroom.",
  },
  art: {
    title: "Fine Art Wallpapers — Wallroom",
    description:
      "Curated 4K museum paintings, ukiyo-e woodblocks, and fine art wallpapers on Wallroom.",
  },
  digital: {
    title: "Digital & 3D Wallpapers — Wallroom",
    description:
      "Curated 4K 3D renders, architectural graphics, and minimal digital wallpapers on Wallroom.",
  },
  oled: {
    title: "OLED Black Wallpapers — Wallroom",
    description:
      "Curated true-black 4K OLED wallpapers verified for clean dark gradients on Wallroom.",
  },
};

const RAW_FALLBACK_TITLE_RE =
  /^(?:(?:Wallhaven|Konachan|Pixabay|Flickr|Pexels|Unsplash|CMA Artwork|Blender Render)\s*)?#[a-z0-9._-]+$/i;

function firstParam(v: string | string[] | undefined): string | null {
  const raw = Array.isArray(v) ? v[0] : v;
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function truncateText(text: string, maxLen: number): string {
  if (text.length <= maxLen) return text;
  return `${text.slice(0, maxLen - 1).trimEnd()}…`;
}

function extractDimensions(candidate: DiscoveryCandidate): {
  width?: number;
  height?: number;
} {
  if (
    typeof candidate.width === "number" &&
    typeof candidate.height === "number" &&
    candidate.width > 0 &&
    candidate.height > 0
  ) {
    return { width: candidate.width, height: candidate.height };
  }
  const m = /(\d{3,5})\s*[xX×]\s*(\d{3,5})/.exec(candidate.resolutionHint ?? "");
  if (m) {
    const width = Number.parseInt(m[1], 10);
    const height = Number.parseInt(m[2], 10);
    if (width > 0 && height > 0) {
      return { width, height };
    }
  }
  return {};
}

function cleanEditorialTitle(
  candidate: DiscoveryCandidate,
  providerLabel: string,
): string {
  let title = (candidate.title ?? "")
    .replace(/[\x00-\x1f\x7f]/g, "")
    .replace(/\s*\(\d{3,5}\s*[xX×]\s*\d{3,5}\)\s*$/i, "")
    .replace(/^(?:Pexels|Unsplash)\s*:\s*/i, "")
    .replace(/\s+/g, " ")
    .trim();

  if (!title || RAW_FALLBACK_TITLE_RE.test(title)) {
    const fallbackTags = candidate.provenance?.tags
      ?.map((t) => t.trim())
      .filter((t) => t.length >= 2)
      .slice(0, 3);
    if (fallbackTags && fallbackTags.length > 0) {
      title = fallbackTags
        .map((t) =>
          t
            .split(/\s+/)
            .map((w) => (w ? w[0].toUpperCase() + w.slice(1) : ""))
            .join(" "),
        )
        .join(" · ");
    } else {
      title = `${providerLabel} Wallpaper`;
    }
  }

  return truncateText(title, 76);
}

function buildDefaultOgMetadata(
  title: string,
  description: string,
  alt = DEFAULT_TITLE,
): Metadata {
  return {
    title,
    description,
    openGraph: {
      title,
      description,
      type: "website",
      siteName: "Wallroom",
      images: [
        {
          url: DEFAULT_OG_IMAGE_URL,
          width: 1200,
          height: 630,
          alt,
        },
      ],
    },
    twitter: {
      card: "summary_large_image",
      title,
      description,
      images: [DEFAULT_OG_IMAGE_URL],
    },
  };
}

export async function generateMetadata({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<Metadata> {
  let params: Record<string, string | string[] | undefined> = {};
  try {
    params = (await searchParams) ?? {};
  } catch {
    return buildDefaultOgMetadata(DEFAULT_TITLE, DEFAULT_DESCRIPTION);
  }

  // Priority 1 — Shared Wallpaper (`?wp=<uid>[&wf=<filename>]`)
  const wp = sanitizeWallpaperUid(firstParam(params.wp));
  const wf = wp?.startsWith("wm-")
    ? sanitizeWikimediaFilename(firstParam(params.wf))
    : null;

  if (wp) {
    const controller = new AbortController();
    const timer = setTimeout(
      () => controller.abort(new Error("Metadata resolve timeout")),
      METADATA_RESOLVE_TIMEOUT_MS,
    );
    try {
      const candidate = await resolveWallpaperByUid(wp, {
        wf,
        signal: controller.signal,
      });

      if (candidate) {
        const providerLabel =
          PROVIDER_DISPLAY_NAMES[candidate.provider] ?? candidate.provider;
        const cleanTitle = cleanEditorialTitle(candidate, providerLabel);
        const { width, height } = extractDimensions(candidate);
        const resTier = classifyResolutionTier(width, height);

        const ogTitle = `${cleanTitle}${resTier ? ` · ${resTier}` : ""} — Wallroom`;

        const rawAttr = (candidate.attribution ?? "")
          .replace(/[\x00-\x1f\x7f]/g, "")
          .replace(/\s+/g, " ")
          .trim();
        const attribution =
          rawAttr && rawAttr.toLowerCase() !== providerLabel.toLowerCase()
            ? truncateText(rawAttr, 48)
            : null;

        const descParts: string[] = [];
        if (width && height) {
          descParts.push(`${width} × ${height}`);
        }
        descParts.push(providerLabel);
        if (attribution) {
          descParts.push(`by ${attribution}`);
        }
        descParts.push("Curated on Wallroom");
        const ogDescription = descParts.join(" · ");

        const ogImageUrl = `/api/og?wp=${encodeURIComponent(wp)}${
          wp.startsWith("wm-") && wf ? `&wf=${encodeURIComponent(wf)}` : ""
        }`;

        return {
          title: ogTitle,
          description: ogDescription,
          openGraph: {
            title: ogTitle,
            description: ogDescription,
            type: "website",
            siteName: "Wallroom",
            images: [
              {
                url: ogImageUrl,
                width: 1200,
                height: 630,
                alt: cleanTitle,
              },
            ],
          },
          twitter: {
            card: "summary_large_image",
            title: ogTitle,
            description: ogDescription,
            images: [ogImageUrl],
          },
        };
      }
    } catch {
      // Never crash page rendering if upstream metadata resolution fails
    } finally {
      clearTimeout(timer);
    }
  }

  // Priority 2 — Shared Collection Board (`?board=<token>`)
  const cleanBoardToken = sanitizeSharedBoardToken(firstParam(params.board));
  if (cleanBoardToken) {
    try {
      const decoded = decodeSharedBoardParam(cleanBoardToken);
      if (decoded && decoded.items.length > 0) {
        const count = decoded.items.length;
        const unit = count === 1 ? "wallpaper" : "wallpapers";
        const ogTitle = `${decoded.name} (${count} ${unit}) — Wallroom`;
        const ogDescription = `Explore this curated ${count}-wallpaper collection shared from Wallroom.`;
        const ogImageUrl = `/api/og?board=${encodeURIComponent(cleanBoardToken)}`;

        return {
          title: ogTitle,
          description: ogDescription,
          openGraph: {
            title: ogTitle,
            description: ogDescription,
            type: "website",
            siteName: "Wallroom",
            images: [
              {
                url: ogImageUrl,
                width: 1200,
                height: 630,
                alt: `${decoded.name} — Wallroom Collection`,
              },
            ],
          },
          twitter: {
            card: "summary_large_image",
            title: ogTitle,
            description: ogDescription,
            images: [ogImageUrl],
          },
        };
      }
    } catch {
      // Fall through cleanly on malformed board tokens
    }
  }

  // Priority 3 — Contextual View / Search / Mood / Tab or Homepage
  const view = firstParam(params.view)?.toLowerCase();
  if (view === "saved") {
    return buildDefaultOgMetadata(
      "Saved Collections — Wallroom",
      "Your pinned 4K wallpapers and curated collections on Wallroom.",
      "Saved Collections — Wallroom",
    );
  }
  if (view === "darkroom") {
    return buildDefaultOgMetadata(
      "OKLab Darkroom — Wallroom",
      "Color-grade and inspect native 4K wallpapers in Wallroom's WebGL2 OKLab Darkroom.",
      "OKLab Darkroom — Wallroom",
    );
  }

  const rawQuery = firstParam(params.q);
  if (rawQuery) {
    const cleanQuery = truncateText(
      rawQuery.replace(/[\x00-\x1f\x7f]/g, "").replace(/\s+/g, " ").trim(),
      60,
    );
    if (cleanQuery) {
      const title = `“${cleanQuery}” — Wallroom`;
      return buildDefaultOgMetadata(
        title,
        `Curated 4K wallpapers matching “${cleanQuery}”, verified at native resolution on Wallroom.`,
        title,
      );
    }
  }

  const moodId = firstParam(params.mood);
  if (moodId) {
    const collection = getCollectionById(moodId);
    if (collection && !collection.isYourMix) {
      const title = `${collection.label} Wallpapers — Wallroom`;
      return buildDefaultOgMetadata(
        title,
        `${collection.subtitle} — Curated 4K wallpapers on Wallroom.`,
        title,
      );
    }
  }

  const tabParam = (firstParam(params.tab) ?? firstParam(params.type))?.toLowerCase();
  if (tabParam && TAB_TITLES[tabParam]) {
    const meta = TAB_TITLES[tabParam];
    return buildDefaultOgMetadata(meta.title, meta.description, meta.title);
  }

  return buildDefaultOgMetadata(DEFAULT_TITLE, DEFAULT_DESCRIPTION);
}

export default function WallroomPage() {
  return <WallroomClientApp />;
}
