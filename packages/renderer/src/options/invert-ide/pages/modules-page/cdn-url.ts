export interface CdnUrlInfo {
  host?: string;
  /** Library name, when the URL follows a known CDN's layout. */
  name?: string;
  version?: string;
}

const PATHS = [
  // cdnjs: /ajax/libs/<name>/<version>/<file>
  /^\/ajax\/libs\/(?<name>[^/]+)\/(?<version>[^/]+)\//,
  // jsDelivr and unpkg: /npm/<package>@<version>/<file>, /<package>@<version>
  /^\/(?:npm\/)?(?<name>(?:@[^/@]+\/)?[^/@]+)@(?<version>[^/]+)/,
];

function decodeVersion(version: string): string {
  try {
    return decodeURIComponent(version);
  } catch {
    return version;
  }
}

export function parseCdnUrl(value: string): CdnUrlInfo {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return {};
  }
  for (const pattern of PATHS) {
    const match = pattern.exec(url.pathname);
    if (match?.groups) {
      return {
        host: url.host,
        name: match.groups.name,
        version: decodeVersion(match.groups.version),
      };
    }
  }
  return { host: url.host };
}
