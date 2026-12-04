function env(name: string, fallback = ""): string {
  return Deno.env.get(name) ?? fallback;
}

function integerEnv(name: string, fallback: number): number {
  const value = Number.parseInt(env(name, String(fallback)), 10);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

export const config = {
  port: integerEnv("PORT", 8000),
  hostname: env("HOST", "0.0.0.0"),
  basePath: env("APP_BASE_PATH", "").replace(/\/$/, ""),
  appToken: env("APP_API_TOKEN"),
  maxUploadBytes: integerEnv("MAX_UPLOAD_BYTES", 20 * 1024 * 1024),
  storageUrl: env("PERSONALSTORE_URL", "https://hc.lxc.nya.je:24687/"),
  storageToken: env("PERSONALSTORE_TOKEN"),
  githubOwner: env("GITHUB_OWNER"),
  githubRepo: env("GITHUB_REPO"),
  githubRef: env("GITHUB_REF", "main"),
  githubPat: env("GITHUB_PAT"),
};

export function validateConfig(): void {
  const missing = [
    ["APP_API_TOKEN", config.appToken],
    ["PERSONALSTORE_TOKEN", config.storageToken],
    ["GITHUB_OWNER", config.githubOwner],
    ["GITHUB_REPO", config.githubRepo],
    ["GITHUB_PAT", config.githubPat],
  ].filter(([, value]) => !value).map(([name]) => name);
  if (missing.length) throw new Error(`Missing required environment variables: ${missing.join(", ")}`);
  if (config.appToken.length < 32) {
    throw new Error("APP_API_TOKEN must contain at least 32 characters; generate a random secret");
  }
}
