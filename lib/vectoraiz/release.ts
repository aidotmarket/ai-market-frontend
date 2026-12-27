// Finds the current native Mac release of vectorAIz on GitHub.
// The repository also holds old v1.20 Docker releases, and GitHub's
// "latest" release can move. Only a published, non-prerelease native-v*
// release with its own Apple Silicon disk image is ever offered.

export const VECTORAIZ_REPO = 'aidotmarket/vectoraiz';
export const VECTORAIZ_RELEASES_API = `https://api.github.com/repos/${VECTORAIZ_REPO}/releases?per_page=50`;

// Known-good native release, used only when GitHub cannot be reached.
// It is a native-v* release page, never a v1.20 Docker release.
// Each native release has to change this tag to the new native-vX.Y.Z,
// or visitors who reach the fallback are sent to an old version.
export const FALLBACK_NATIVE_TAG = 'native-v0.0.33';
export const FALLBACK_NATIVE_VERSION = FALLBACK_NATIVE_TAG.slice('native-v'.length);
export const FALLBACK_RELEASE_URL = `https://github.com/${VECTORAIZ_REPO}/releases/tag/${FALLBACK_NATIVE_TAG}`;

const NATIVE_TAG = /^native-v(\d+)\.(\d+)\.(\d+)$/;
export const FIRST_APPLE_SIGNED_VERSION = '0.0.33';

export interface NativeRelease {
  version: string;
  tag: string;
  releaseUrl: string;
  dmgUrl: string;
  dmgBytes: number;
  publishedAt: string | null;
}

interface GitHubAsset { name?: unknown; size?: unknown; browser_download_url?: unknown }
interface GitHubRelease {
  tag_name?: unknown; draft?: unknown; prerelease?: unknown; html_url?: unknown;
  published_at?: unknown; assets?: unknown;
}

function versionParts(tag: string): [number, number, number] | null {
  const match = NATIVE_TAG.exec(tag);
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
}

function compareVersions(a: [number, number, number], b: [number, number, number]) {
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
}

export function isAppleSigned(version: string): boolean {
  const parts = versionParts(`native-v${version}`);
  const firstSigned = versionParts(`native-v${FIRST_APPLE_SIGNED_VERSION}`);
  return !!parts && !!firstSigned && compareVersions(parts, firstSigned) >= 0;
}

/** Pure selection over the GitHub releases list. Returns null when no release qualifies. */
export function selectNativeRelease(releases: unknown): NativeRelease | null {
  if (!Array.isArray(releases)) return null;
  let best: { parts: [number, number, number]; release: NativeRelease } | null = null;
  for (const entry of releases as GitHubRelease[]) {
    if (!entry || typeof entry !== 'object') continue;
    if (entry.draft !== false || entry.prerelease !== false) continue;
    if (typeof entry.tag_name !== 'string') continue;
    const parts = versionParts(entry.tag_name);
    if (!parts) continue;
    const tag = entry.tag_name;
    const version = tag.slice('native-v'.length);
    const releaseUrl = `https://github.com/${VECTORAIZ_REPO}/releases/tag/${tag}`;
    if (entry.html_url !== releaseUrl) continue;
    const dmgName = `vectorAIz_${version}_aarch64.dmg`;
    const assets = Array.isArray(entry.assets) ? (entry.assets as GitHubAsset[]) : [];
    const dmg = assets.find(asset => asset && asset.name === dmgName);
    const dmgUrl = `https://github.com/${VECTORAIZ_REPO}/releases/download/${tag}/${dmgName}`;
    if (!dmg || dmg.browser_download_url !== dmgUrl) continue;
    if (typeof dmg.size !== 'number' || !Number.isFinite(dmg.size) || dmg.size <= 0) continue;
    const release: NativeRelease = {
      version, tag, releaseUrl, dmgUrl, dmgBytes: dmg.size,
      publishedAt: typeof entry.published_at === 'string' ? entry.published_at : null,
    };
    if (!best || compareVersions(parts, best.parts) > 0) best = { parts, release };
  }
  return best?.release ?? null;
}

/** Fetches on the server, cached for 15 minutes. Never throws. */
export async function loadNativeRelease(): Promise<NativeRelease | null> {
  try {
    const response = await fetch(VECTORAIZ_RELEASES_API, {
      headers: { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' },
      next: { revalidate: 900 },
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) return null;
    return selectNativeRelease(await response.json());
  } catch {
    return null;
  }
}

export function formatDownloadSize(bytes: number) {
  return `${Math.round(bytes / 1_000_000)} MB`;
}
