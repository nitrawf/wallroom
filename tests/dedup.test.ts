import { describe, expect, it } from "vitest";
import sharp from "sharp";
import type { DiscoveryCandidate } from "@/lib/types";
import {
  arePerceptualHashesDuplicate,
  deduplicateCandidatesPerceptually,
  isInformativeDhash,
} from "@/lib/discovery/dedup";
import { computeDualDhashFromBuffer } from "@/lib/discovery/dedupServer";

async function makeSyntheticSceneBuffer(
  width: number,
  height: number,
  seed: number,
): Promise<Buffer> {
  const rgba = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const nx = x / width;
      const ny = y / height;
      const ridge = 0.52 + 0.16 * Math.sin(nx * 6.5 + seed) + 0.08 * Math.cos(nx * 14 - seed * 0.7);
      const sunDist = Math.hypot(nx - (0.3 + (seed % 3) * 0.2), ny - 0.28);
      let r: number;
      let g: number;
      let b: number;
      if (ny < ridge) {
        // Sky gradient + bright off-center sun/moon
        const glow = Math.max(0, 1 - sunDist * 3.8);
        r = Math.min(255, Math.round(28 + ny * 90 + glow * 210));
        g = Math.min(255, Math.round(45 + ny * 70 + glow * 175));
        b = Math.min(255, Math.round(95 + (1 - ny) * 110 + glow * 80));
      } else {
        // Mountain silhouette with subtle slope shading
        const shade = Math.sin((nx * 12 + ny * 9 + seed) * 1.4) * 28;
        r = Math.max(0, Math.min(255, Math.round(35 + shade + (ny - ridge) * 120)));
        g = Math.max(0, Math.min(255, Math.round(42 + shade + (ny - ridge) * 80)));
        b = Math.max(0, Math.min(255, Math.round(52 + shade + (ny - ridge) * 60)));
      }
      const off = (y * width + x) * 4;
      rgba[off] = r;
      rgba[off + 1] = g;
      rgba[off + 2] = b;
      rgba[off + 3] = 255;
    }
  }
  return await sharp(rgba, { raw: { width, height, channels: 4 } })
    .jpeg({ quality: 92 })
    .toBuffer();
}

function makeCand(uid: string, fullDhash?: string, centerDhash?: string): DiscoveryCandidate {
  return {
    uid,
    title: uid,
    filename: `${uid}.jpg`,
    url: `https://w.wallhaven.cc/full/ab/${uid}.jpg`,
    thumbUrl: `https://th.wallhaven.cc/lg/ab/${uid}.jpg`,
    provider: "wallhaven",
    resolutionHint: "3840x2160",
    preScore: 85,
    thumbDhash: fullDhash,
    thumbCenterDhash: centerDhash,
  };
}

describe("discovery/dedup — crop-invariant perceptual deduplication", () => {
  it("detects exact re-uploads, JPEG recompression, AND slightly cropped/zoomed variants while keeping genuinely distinct scenes", async () => {
    const baseJpg = await makeSyntheticSceneBuffer(320, 180, 1.0);
    // 1. Recompressed / resized re-upload
    const recompressed = await sharp(baseJpg).resize(280, 158).jpeg({ quality: 65 }).toBuffer();
    // 2. Slightly tightened crop (~15% cropped off edges, simulating an adjusted re-upload crop)
    const slightCrop = await sharp(baseJpg)
      .extract({ left: 26, top: 14, width: 268, height: 152 })
      .jpeg({ quality: 88 })
      .toBuffer();
    // 3. Tighter 72% center crop (matches centerDhash <-> fullDhash cross-scale!)
    const tightCrop = await sharp(baseJpg)
      .extract({ left: 45, top: 25, width: 230, height: 130 })
      .jpeg({ quality: 88 })
      .toBuffer();
    // 4. Completely different scene
    const differentScene = await makeSyntheticSceneBuffer(320, 180, 4.7);

    const hBase = await computeDualDhashFromBuffer(baseJpg);
    const hRecomp = await computeDualDhashFromBuffer(recompressed);
    const hSlight = await computeDualDhashFromBuffer(slightCrop);
    const hTight = await computeDualDhashFromBuffer(tightCrop);
    const hDiff = await computeDualDhashFromBuffer(differentScene);

    expect(hBase).not.toBeNull();
    expect(hRecomp).not.toBeNull();
    expect(hSlight).not.toBeNull();
    expect(hTight).not.toBeNull();
    expect(hDiff).not.toBeNull();

    expect(arePerceptualHashesDuplicate(hBase!, hRecomp!)).toBe(true);
    expect(arePerceptualHashesDuplicate(hBase!, hSlight!)).toBe(true);
    expect(arePerceptualHashesDuplicate(hBase!, hTight!)).toBe(true);
    expect(arePerceptualHashesDuplicate(hBase!, hDiff!)).toBe(false);

    const list = [
      makeCand("wh-orig", hBase!.fullDhash, hBase!.centerDhash),
      makeCand("wh-recomp", hRecomp!.fullDhash, hRecomp!.centerDhash),
      makeCand("wh-slight-crop", hSlight!.fullDhash, hSlight!.centerDhash),
      makeCand("kn-tight-crop", hTight!.fullDhash, hTight!.centerDhash),
      makeCand("wh-different", hDiff!.fullDhash, hDiff!.centerDhash),
    ];
    const deduped = deduplicateCandidatesPerceptually(list);
    expect(deduped.map((c) => c.uid)).toEqual(["wh-orig", "wh-different"]);
  });

  it("guards against low-entropy pure-black OLED wallpapers falsely colliding as duplicates", () => {
    expect(isInformativeDhash("0000000000000000")).toBe(false);
    expect(isInformativeDhash("0000000000000003")).toBe(false); // only 2 set bits
    expect(isInformativeDhash("ffffffffffffffff")).toBe(false);
    expect(isInformativeDhash("a5a55a5aa5a55a5a")).toBe(true);

    const oledA = makeCand("wh-oled-1", "0000000000000001", "0000000000000000");
    const oledB = makeCand("wh-oled-2", "0000000000000002", "0000000000000000");
    expect(deduplicateCandidatesPerceptually([oledA, oledB]).map((c) => c.uid)).toEqual([
      "wh-oled-1",
      "wh-oled-2",
    ]);
  });
});
