export class PersonalStore {
  readonly baseUrl: string;
  readonly token: string;

  constructor(baseUrl: string, token: string) {
    this.baseUrl = baseUrl.replace(/\/+$/, "");
    this.token = token;
    if (!this.token) throw new Error("PERSONALSTORE_TOKEN is required");
  }

  private url(filename: string): string {
    if (!filename || filename.includes("/") || filename.includes("\\")) {
      throw new Error("Invalid PersonalStorage filename");
    }
    const query = new URLSearchParams({ token: this.token });
    return `${this.baseUrl}/store/${encodeURIComponent(filename)}?${query}`;
  }

  async getText(filename: string, missingOk = false): Promise<string | null> {
    let lastError: unknown;
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        const response = await fetch(this.url(filename), {
          method: "GET",
          headers: { "User-Agent": "OffloadTranslate-Server/1.0" },
          signal: AbortSignal.timeout(300_000),
        });
        if (response.status === 404 && missingOk) return null;
        if (!response.ok) {
          const detail = await response.text().catch(() => "");
          if (response.status >= 400 && response.status < 500 && response.status !== 429) {
            throw new Error(`PersonalStorage GET ${filename}: HTTP ${response.status} ${detail}`);
          }
          throw new Error(`PersonalStorage GET ${filename}: HTTP ${response.status} ${detail}`);
        }
        return await response.text();
      } catch (error) {
        lastError = error;
        if (attempt < 4) await new Promise((resolve) => setTimeout(resolve, Math.min(1000 * 2 ** attempt, 12_000)));
      }
    }
    throw new Error(`PersonalStorage GET ${filename} failed: ${String(lastError)}`);
  }

  async putText(filename: string, content: string): Promise<void> {
    let lastError: unknown;
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        const response = await fetch(this.url(filename), {
          method: "POST",
          headers: { "Content-Type": "application/json", "User-Agent": "OffloadTranslate-Server/1.0" },
          body: JSON.stringify({ content }),
          signal: AbortSignal.timeout(300_000),
        });
        if (!response.ok) {
          const detail = await response.text().catch(() => "");
          throw new Error(`PersonalStorage POST ${filename}: HTTP ${response.status} ${detail}`);
        }
        return;
      } catch (error) {
        lastError = error;
        if (attempt < 4) await new Promise((resolve) => setTimeout(resolve, Math.min(1000 * 2 ** attempt, 12_000)));
      }
    }
    throw new Error(`PersonalStorage POST ${filename} failed: ${String(lastError)}`);
  }

  async deleteFile(filename: string): Promise<void> {
    let lastError: unknown;
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        const response = await fetch(this.url(filename), {
          method: "DELETE",
          headers: { "User-Agent": "OffloadTranslate-Server/1.0" },
          signal: AbortSignal.timeout(300_000),
        });
        if (response.status === 404) return;
        if (!response.ok) {
          const detail = await response.text().catch(() => "");
          throw new Error(`PersonalStorage DELETE ${filename}: HTTP ${response.status} ${detail}`);
        }
        return;
      } catch (error) {
        lastError = error;
        if (attempt < 4) await new Promise((resolve) => setTimeout(resolve, Math.min(1000 * 2 ** attempt, 12_000)));
      }
    }
    throw new Error(`PersonalStorage DELETE ${filename} failed: ${String(lastError)}`);
  }

  async getJSON<T>(filename: string, missingOk = false): Promise<T | null> {
    const raw = await this.getText(filename, missingOk);
    if (raw === null) return null;
    try {
      return JSON.parse(raw) as T;
    } catch (error) {
      throw new Error(`Invalid JSON in PersonalStorage file ${filename}: ${String(error)}`);
    }
  }

  async getJSONWithETag<T>(
    filename: string,
    missingOk = false,
  ): Promise<{ value: T | null; etag: string | null }> {
    let lastError: unknown;
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        const response = await fetch(this.url(filename), {
          method: "GET",
          headers: { "User-Agent": "OffloadTranslate-Server/1.0" },
          signal: AbortSignal.timeout(300_000),
        });
        if (response.status === 404 && missingOk) return { value: null, etag: null };
        if (!response.ok) {
          const detail = await response.text().catch(() => "");
          throw new Error(`PersonalStorage GET ${filename}: HTTP ${response.status} ${detail}`);
        }
        const etag = response.headers.get("ETag");
        if (!etag) throw new Error(`PersonalStorage GET ${filename}: missing ETag`);
        try {
          return { value: JSON.parse(await response.text()) as T, etag };
        } catch (error) {
          throw new Error(`Invalid JSON in PersonalStorage file ${filename}: ${String(error)}`);
        }
      } catch (error) {
        lastError = error;
        if (
          error instanceof Error &&
          /HTTP 4\d\d/.test(error.message) &&
          !/HTTP 429/.test(error.message)
        ) throw error;
        if (attempt < 4) {
          await new Promise((resolve) => setTimeout(resolve, Math.min(1000 * 2 ** attempt, 12_000)));
        }
      }
    }
    throw new Error(`PersonalStorage GET ${filename} failed: ${String(lastError)}`);
  }

  async putJSONIfMatch(filename: string, value: unknown, etag: string): Promise<boolean> {
    let lastError: unknown;
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        const response = await fetch(this.url(filename), {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "If-Match": etag,
            "User-Agent": "OffloadTranslate-Server/1.0",
          },
          body: JSON.stringify({ content: JSON.stringify(value) }),
          signal: AbortSignal.timeout(300_000),
        });
        if (response.status === 412) return false;
        if (!response.ok) {
          const detail = await response.text().catch(() => "");
          throw new Error(`PersonalStorage conditional POST ${filename}: HTTP ${response.status} ${detail}`);
        }
        return true;
      } catch (error) {
        lastError = error;
        if (
          error instanceof Error &&
          /HTTP 4\d\d/.test(error.message) &&
          !/HTTP 429/.test(error.message)
        ) throw error;
        if (attempt < 4) {
          await new Promise((resolve) => setTimeout(resolve, Math.min(1000 * 2 ** attempt, 12_000)));
        }
      }
    }
    throw new Error(`PersonalStorage conditional POST ${filename} failed: ${String(lastError)}`);
  }


  async putJSON(filename: string, value: unknown): Promise<void> {
    await this.putText(filename, JSON.stringify(value));
  }
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  }
  return btoa(binary);
}

export function base64ToBytes(encoded: string): Uint8Array {
  const binary = atob(encoded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}
