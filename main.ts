import { config, validateConfig } from "./config.ts";
import { GitHubActions } from "./github.ts";
import { PersonalStore } from "./storage.ts";
import { TaskManager } from "./tasks.ts";

validateConfig();

const store = new PersonalStore(config.storageUrl, config.storageToken);
const actions = new GitHubActions(config.githubOwner, config.githubRepo, config.githubRef, config.githubPat);
const tasks = new TaskManager(store, actions, config.maxUploadBytes);
await tasks.initialize();

const publicDir = new URL("./public/", import.meta.url);
const rawIndexHtml = await Deno.readTextFile(new URL("index.html", publicDir));
const baseHref = config.basePath ? `${config.basePath}/` : "/";
const indexHtml = rawIndexHtml.replace('<base href="/">', `<base href="${baseHref}">`);
const jsBundle = await Deno.readFile(new URL("app.bundle.js", publicDir));
const cssBundle = await Deno.readFile(new URL("app.bundle.css", publicDir));

function json(data: unknown, status = 200, extraHeaders: HeadersInit = {}): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...extraHeaders,
    },
  });
}

function errorResponse(error: unknown): Response {
  const message = error instanceof Error ? error.message : String(error);
  const status = error instanceof Deno.errors.NotFound ? 404
    : /请选择|不能为空|支持的格式|PDF 转 Markdown|PDF2MD 只接受|未知任务类型|格式不正确|clientId 无效|超过大小限制|最多 200 项/.test(message) ? 400
    : /无权/.test(message) ? 403
    : /尚未|不需要|超过 6 小时|当前任务|当前浏览器|正在接收|只有已完成|任务正在执行/.test(message) ? 409
    : 500;
  console.error(error);
  return json({ error: message }, status);
}

function authorized(request: Request): boolean {
  const header = request.headers.get("Authorization") ?? "";
  return header === `Bearer ${config.appToken}`;
}

function commonHeaders(): HeadersInit {
  return {
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "same-origin",
    "Cross-Origin-Resource-Policy": "same-origin",
  };
}

async function handleApi(request: Request, url: URL): Promise<Response> {
  if (url.pathname === "/api/health" && request.method === "GET") {
    return json({ ok: true, service: "offload-translate", version: 1 });
  }
  if (!authorized(request)) return json({ error: "Unauthorized" }, 401);

  if (url.pathname === "/api/tasks" && request.method === "POST") {
    const form = await request.formData();
    const file = form.get("file");
    if (!(file instanceof File)) throw new Error("请求中缺少 file 文档");
    const task = await tasks.createTask(file, form);
    return json(task, 202);
  }

  if (url.pathname === "/api/tasks" && request.method === "GET") {
    const clientId = url.searchParams.get("clientId") ?? "";
    if (!/^[a-zA-Z0-9_-]{12,80}$/.test(clientId)) throw new Error("clientId 无效");
    const activeOnly = url.searchParams.get("active") === "1";
    return json({ tasks: await tasks.listTasks(clientId, activeOnly) });
  }

  const match = url.pathname.match(/^\/api\/tasks\/([0-9a-f-]{36})(?:\/(confirm|retry|recover|result|preview|translate))?$/i);
  if (!match) return json({ error: "Not found" }, 404);
  const taskId = match[1];
  const action = match[2] ?? "status";

  if (!match[2] && request.method === "DELETE") {
    const clientId = url.searchParams.get("clientId") ?? "";
    await tasks.deleteTask(taskId, clientId);
    return json({ ok: true, taskId });
  }
  if (action === "status" && request.method === "GET") {
    return json(await tasks.getTask(taskId));
  }
  if (action === "confirm" && request.method === "POST") {
    const body = await request.json();
    return json(await tasks.confirmGlossary(taskId, body.glossary));
  }
  if (action === "retry" && request.method === "POST") {
    return json(await tasks.retryTask(taskId, true), 202);
  }
  if (action === "recover" && request.method === "POST") {
    return json(await tasks.retryTask(taskId, false), 202);
  }
  if (action === "translate" && request.method === "POST") {
    const body = await request.json();
    return json(await tasks.continueTranslation(taskId, body), 202);
  }
  if (action === "preview" && request.method === "GET") {
    const result = await tasks.getResult(taskId);
    return new Response(new TextDecoder().decode(result.bytes), {
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": "no-store",
        ...commonHeaders(),
      },
    });
  }
  if (action === "result" && request.method === "GET") {
    const result = await tasks.getResult(taskId);
    const safeAscii = result.filename.replace(/[^a-zA-Z0-9._-]/g, "_");
    const resultBody = new ArrayBuffer(result.bytes.byteLength);
    new Uint8Array(resultBody).set(result.bytes);
    return new Response(resultBody, {
      headers: {
        "Content-Type": result.mime,
        "Content-Length": String(result.bytes.length),
        "Content-Disposition": `attachment; filename="${safeAscii}"; filename*=UTF-8''${encodeURIComponent(result.filename)}`,
        "Cache-Control": "no-store",
        ...commonHeaders(),
      },
    });
  }
  return json({ error: "Method not allowed" }, 405);
}

export async function handleRequest(request: Request): Promise<Response> {
  const url = new URL(request.url);
  try {
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: { "Allow": "GET,POST,DELETE,OPTIONS" } });
    }
    const requestPath = config.basePath
      ? (url.pathname === config.basePath ? "/" : url.pathname.startsWith(`${config.basePath}/`) ? url.pathname.slice(config.basePath.length) : "")
      : url.pathname;
    if (!requestPath) return new Response("Not found", { status: 404 });
    if (requestPath.startsWith("/api/")) {
      const apiUrl = new URL(url);
      apiUrl.pathname = requestPath;
      const response = await handleApi(request, apiUrl);
      for (const [name, value] of Object.entries(commonHeaders())) response.headers.set(name, value);
      return response;
    }
    if (request.method !== "GET" && request.method !== "HEAD") {
      return new Response("Method not allowed", { status: 405 });
    }
    if (requestPath === "/" || requestPath === "/index.html") {
      return new Response(indexHtml, {
        headers: {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "no-store",
          ...commonHeaders(),
          "Content-Security-Policy": "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'self'; frame-ancestors 'none'",
        },
      });
    }
    if (requestPath === "/assets/app.bundle.js") {
      return new Response(request.method === "HEAD" ? null : jsBundle, {
        headers: {
          "Content-Type": "text/javascript; charset=utf-8",
          "Cache-Control": "public, max-age=3600",
          ...commonHeaders(),
        },
      });
    }
    if (requestPath === "/assets/app.bundle.css") {
      return new Response(request.method === "HEAD" ? null : cssBundle, {
        headers: {
          "Content-Type": "text/css; charset=utf-8",
          "Cache-Control": "public, max-age=3600",
          ...commonHeaders(),
        },
      });
    }
    return new Response("Not found", { status: 404 });
  } catch (error) {
    return errorResponse(error);
  }
}

// Server-side watchdog: recovery does not depend on a browser tab remaining open.
let monitorTask: Promise<void> | null = null;
const monitor = setInterval(() => {
  if (monitorTask) return;
  monitorTask = tasks.monitorStaleTasks()
    .catch((error) => console.error("Task watchdog failed:", error))
    .finally(() => { monitorTask = null; });
}, 5 * 60 * 1000);

export async function dispose(): Promise<void> {
  clearInterval(monitor);
  await monitorTask;
}

if (import.meta.main) {
  const server = Deno.serve({
    hostname: config.hostname,
    port: config.port,
    onListen({ hostname, port }) {
      console.log(`OffloadTranslate listening on http://${hostname}:${port}`);
      console.log(`GitHub repository: ${config.githubOwner}/${config.githubRepo}@${config.githubRef}`);
    },
  }, handleRequest);
  server.finished.then(() => clearInterval(monitor));
}
