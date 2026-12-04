const TOKEN_KEY = "offloadTranslate.apiToken";
const CLIENT_KEY = "offloadTranslate.clientId";

export function getApiToken() {
  return sessionStorage.getItem(TOKEN_KEY) || "";
}

export function setApiToken(value) {
  sessionStorage.setItem(TOKEN_KEY, value.trim());
}

export function getClientId() {
  let value = localStorage.getItem(CLIENT_KEY);
  if (!value) {
    value = crypto.randomUUID().replaceAll("-", "");
    localStorage.setItem(CLIENT_KEY, value);
  }
  return value;
}

export async function api(path, options = {}) {
  const headers = new Headers(options.headers || {});
  const token = getApiToken();
  if (token) headers.set("Authorization", `Bearer ${token}`);
  if (options.body && !(options.body instanceof FormData) && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  const endpoint = path.startsWith("/") ? path.slice(1) : path;
  const response = await fetch(new URL(endpoint, document.baseURI), { ...options, headers, cache: "no-store" });
  const contentType = response.headers.get("content-type") || "";
  let payload;
  if (contentType.includes("application/json")) payload = await response.json();
  else payload = await response.text();
  if (!response.ok) {
    const message = payload && typeof payload === "object" ? payload.error : payload;
    const error = new Error(message || `HTTP ${response.status}`);
    error.status = response.status;
    throw error;
  }
  return payload;
}

export async function downloadResult(taskId) {
  const response = await fetch(new URL(`api/tasks/${encodeURIComponent(taskId)}/result`, document.baseURI), {
    headers: { Authorization: `Bearer ${getApiToken()}` },
    cache: "no-store",
  });
  if (!response.ok) {
    let message = `下载失败：HTTP ${response.status}`;
    try { message = (await response.json()).error || message; } catch { /* ignore */ }
    throw new Error(message);
  }
  const blob = await response.blob();
  const disposition = response.headers.get("content-disposition") || "";
  const encoded = disposition.match(/filename\*=UTF-8''([^;]+)/i)?.[1];
  const plain = disposition.match(/filename="([^"]+)"/i)?.[1];
  const filename = encoded ? decodeURIComponent(encoded) : (plain || "translated-document");
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

export async function previewResult(taskId) {
  const response = await fetch(new URL(`api/tasks/${encodeURIComponent(taskId)}/preview`, document.baseURI), {
    headers: { Authorization: `Bearer ${getApiToken()}` },
    cache: "no-store",
  });
  if (!response.ok) {
    let message = `预览失败：HTTP ${response.status}`;
    try { message = (await response.json()).error || message; } catch { /* ignore */ }
    throw new Error(message);
  }
  return await response.text();
}
