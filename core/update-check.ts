// Finds the newest published desktop release and this machine's installer in it.
const repo = "ZedekiahS/ai-work-monitor-personal";
export const latestReleaseUrl = `https://api.github.com/repos/${repo}/releases/latest`;
const releasesPage = `https://github.com/${repo}/releases/`;

export type Release = {
  version: string;
  /** Release page with the notes and every installer. */
  pageUrl: string;
  /** Installer for this machine, or the release page when there is none. */
  downloadUrl: string;
};
export type UpdateStatus = {
  /** False when run from source: there is no installed copy to replace. */
  supported: boolean;
  enabled: boolean;
  current: string;
  latest: Release | null;
  available: boolean;
  /** The user asked not to be told about this version again. */
  skipped: boolean;
  checkedAt: string | null;
  error: string | null;
};

function parts(version: string) {
  const match = /^v?(\d+)\.(\d+)\.(\d+)(-.+)?$/.exec(version);
  // A prerelease such as 0.3.0-candidate.1 comes before 0.3.0.
  return match && [Number(match[1]), Number(match[2]), Number(match[3]), match[4] ? 0 : 1];
}
export function isNewer(candidate: string, current: string) {
  const a = parts(candidate), b = parts(current);
  if (!a || !b) return false;
  const at = a.findIndex((n, i) => n !== b[i]);
  return at >= 0 && a[at] > b[at];
}
function installerFor(platform: string, arch: string) {
  if (platform === "win32") return /^AI\.Work\.Monitor\.Setup\..+\.exe$/;
  if (platform === "darwin") return arch === "arm64" ? /^AI\.Work\.Monitor-.+-mac-arm64\.dmg$/ : /^AI\.Work\.Monitor-.+-mac-x64\.dmg$/;
  return null;
}
export function parseRelease(value: any, platform: string, arch: string): Release {
  const tag = value?.tag_name, pageUrl = value?.html_url;
  if (typeof tag !== "string" || !/^v\d+\.\d+\.\d+$/.test(tag)) throw Error("GitHub 返回的版本号无法识别");
  // These links are shown as buttons, so accept only this product's releases.
  if (typeof pageUrl !== "string" || !pageUrl.startsWith(releasesPage)) throw Error("GitHub 返回的发布页地址无法识别");
  const name = installerFor(platform, arch);
  const asset = name && Array.isArray(value.assets)
    ? value.assets.find((a: any) => typeof a?.name === "string" && name.test(a.name) &&
        typeof a.browser_download_url === "string" && a.browser_download_url.startsWith(releasesPage))
    : undefined;
  return { version: tag.slice(1), pageUrl, downloadUrl: asset?.browser_download_url ?? pageUrl };
}
async function latestMetadata(fetcher: typeof fetch, signal?: AbortSignal) {
  let res: Response;
  try {
    res = await fetcher(latestReleaseUrl, {
      signal: AbortSignal.any([AbortSignal.timeout(15_000), ...(signal ? [signal] : [])]),
      headers: { accept: "application/vnd.github+json", "user-agent": "ai-work-monitor" },
    });
  } catch {
    throw Error("无法连接 GitHub，请检查网络后重试");
  }
  if (!res.ok) throw Error(res.status === 403 || res.status === 429
    ? "GitHub 暂时限制了查询次数，请稍后再试"
    : `GitHub 返回 HTTP ${res.status}`);
  return await res.json();
}
export async function fetchLatestRelease(
  fetcher: typeof fetch = fetch,
  platform: string = process.platform,
  arch: string = process.arch,
): Promise<Release> {
  return parseRelease(await latestMetadata(fetcher), platform, arch);
}

// Re-read the official release in the desktop main process. The renderer can
// name a version, but never supplies a download URL, executable or digest.
export async function installerAsset(
  current: string, version: string, platform: string, arch: string, signal: AbortSignal, fetcher = fetch,
) {
  if (!/^\d+\.\d+\.\d+$/.test(version) || !isNewer(version, current))
    throw Error("只能安装比当前版本更新的正式版。");
  const name = platform === "win32" && arch === "x64" ? `AI.Work.Monitor.Setup.${version}.exe`
    : platform === "darwin" && (arch === "arm64" || arch === "x64") ? `AI.Work.Monitor-${version}-mac-${arch}.dmg`
    : null;
  if (!name) throw Error("当前平台不支持应用内更新。");
  const release = await latestMetadata(fetcher, signal);
  if (release?.tag_name !== "v" + version || release.draft !== false || release.prerelease !== false)
    throw Error("最新正式版已变化，请重新检查。");
  const url = releasesPage + "download/v" + version + "/" + name;
  const matches = Array.isArray(release.assets) ? release.assets.filter((a: any) => a?.name === name) : [];
  const asset = matches[0];
  if (matches.length !== 1 || asset.state !== "uploaded" || asset.browser_download_url !== url ||
      !Number.isSafeInteger(asset.size) || asset.size <= 0 || asset.size > 1024 ** 3 ||
      typeof asset.digest !== "string" || !/^sha256:[a-f0-9]{64}$/.test(asset.digest))
    throw Error("未找到可校验的本机安装包，请前往发布页核对。");
  return { url, size: asset.size as number, sha256: asset.digest.slice(7) as string };
}
