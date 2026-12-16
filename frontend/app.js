import "./style.css";
import { api, downloadResult, getApiToken, getClientId, previewResult, setApiToken } from "./modules/api.js";

const app = document.querySelector("#app");
const clientId = getClientId();
let currentTask = null;
let glossaryDraft = [];
let glossaryDraftVersion = "";
let pollTimer = null;
let polling = false;
let lastRecoveryKey = "";
let recentTasks = [];
let activeView = "translate";

const escapeHtml = (value) => String(value ?? "").replace(/[&<>"']/g, (char) => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
}[char]));

const ICON_PATHS = {
  translate: '<path d="m5 8 6 6m-7 0 6-6 2-3M2 5h12M9 2h.01M13 18l4-9 4 9m-6-3h4"/>',
  pdf: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6M8 13h2a1.5 1.5 0 0 1 0 3H8v-3Zm0 0v5m6-5v5m0-5h2m-2 2.5h1.5"/>',
  upload: '<path d="M12 16V4m-5 5 5-5 5 5M4 18v2h16v-2"/>',
  download: '<path d="M12 3v12m-5-5 5 5 5-5M4 19v2h16v-2"/>',
  eye: '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/>',
  retry: '<path d="M20 7v5h-5M4 17v-5h5"/><path d="M5.6 9a7 7 0 0 1 11.6-2L20 12M4 12l2.8 5a7 7 0 0 0 11.6-2"/>',
  arrow: '<path d="M5 12h14m-6-6 6 6-6 6"/>',
  close: '<path d="m18 6-12 12M6 6l12 12"/>',
  fileText: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6M8 13h8m-8 4h8"/>',
  check: '<path d="m5 12 4 4L19 6"/>',
  clock: '<circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/>',
  lock: '<rect x="4" y="10" width="16" height="11" rx="2"/><path d="M8 10V7a4 4 0 1 1 8 0v3"/>',
};

function icon(name, size = 18) {
  return `<svg class="ui-icon" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICON_PATHS[name] || ICON_PATHS.fileText}</svg>`;
}


function statusLabel(task) {
  if (!task) return "未开始";
  if (task.status === "queued") return task.taskType === "pdf2md" ? "等待转换" : "等待 Runner";
  if (task.status === "running" && task.taskType === "pdf2md") return "PDF 转换中";
  if (task.status === "running" && task.phase === "glossary") return "提取术语中";
  if (task.status === "running" && task.phase === "translation") return "翻译中";
  if (task.status === "awaiting_confirmation") return "等待确认术语";
  if (task.status === "completed") return "已完成";
  if (task.status === "failed") return "执行失败";
  return task.status;
}

function isBusy(task) {
  return !!task && ["queued", "running", "awaiting_confirmation"].includes(task.status);
}

function timeText(value) {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : date.toLocaleString();
}

function renderLogin() {
  app.innerHTML = `
    <div class="login-wrap">
      <div class="login-card">
        <div class="brand-mark">OT</div>
        <p class="eyebrow">OFFLOAD TRANSLATE</p>
        <h1>连接翻译工作台</h1>
        <p class="muted">输入部署时设置的 APP_API_TOKEN。令牌仅保存在当前浏览器会话中，不会写入任务文件。</p>
        <form id="login-form" class="stack">
          <label class="field-label" for="api-token">访问令牌</label>
          <input id="api-token" type="password" autocomplete="current-password" required placeholder="APP_API_TOKEN" />
          <button class="button primary" type="submit">${icon("arrow")} 进入</button>
          <p id="login-error" class="error-text" aria-live="polite"></p>
        </form>
      </div>
    </div>`;
  document.querySelector("#login-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const input = document.querySelector("#api-token");
    const error = document.querySelector("#login-error");
    setApiToken(input.value);
    try {
      await api("/api/tasks?clientId=" + encodeURIComponent(clientId));
      await initializeWorkspace();
    } catch (err) {
      error.textContent = err.message;
      sessionStorage.removeItem("offloadTranslate.apiToken");
    }
  });
}

function renderShell() {
  app.innerHTML = `
    <div class="app-shell">
      <header class="topbar">
        <a class="brand" href="./" aria-label="OffloadTranslate 首页">
          <span class="brand-mark small">OT</span>
          <span><strong>OffloadTranslate</strong><small>异步文档处理工作台</small></span>
        </a>
        <nav class="view-nav" aria-label="功能">
          <button class="view-tab" data-view-tab="translate" aria-label="文档翻译" title="文档翻译">${icon("translate")}<span>翻译</span></button>
          <button class="view-tab" data-view-tab="pdf2md" aria-label="PDF 转 Markdown" title="PDF 转 Markdown">${icon("pdf")}<span>PDF → MD</span></button>
        </nav>
        <div class="top-actions">
          <span class="system-indicator"><i></i> PersonalStorage</span>
          <button id="change-token" class="button ghost small-button">更换令牌</button>
        </div>
      </header>
      <main class="main-layout">
        <div id="translation-view" class="view-section">
        <section class="intro-row">
          <div>
            <p class="eyebrow">DOCUMENT TRANSLATION / COMPUTE OFFLOADING</p>
            <h1>让长文档翻译在云端完成</h1>
            <p class="intro-copy">文档与任务状态由 PersonalStorage 持久化；Hy-MT3 与 PDF2MD 在 GitHub Actions Runner 内执行。</p>
          </div>
          <div class="architecture-pill"><span>SERVER</span><b>→</b><span>ACTIONS</span><b>→</b><span>RESULT</span></div>
        </section>

        <section class="workspace-grid">
          <div class="left-column">
            <section class="panel upload-panel" id="upload-panel">
              <div class="panel-heading">
                <div><p class="eyebrow">01 / SOURCE</p><h2>提交文档</h2></div>
                <span class="step-number">01</span>
              </div>
              <form id="upload-form" class="stack">
                <label class="drop-zone" id="drop-zone" for="document-file">
                  <input id="document-file" type="file" accept=".txt,.md,.markdown,.docx,.pdf" required />
                  <span class="upload-icon">${icon("upload", 22)}</span>
                  <strong id="file-label">拖入文档，或点击选择</strong>
                  <small>TXT / Markdown / DOCX / PDF · PDF 直接翻译仅提取文本</small>
                </label>
                <div class="language-grid">
                  <label><span class="field-label">原文语言</span>
                    <select id="source-language">
                      <option value="自动检测">自动检测</option><option>英语</option><option>中文</option><option>日语</option><option>韩语</option><option>法语</option><option>德语</option><option>西班牙语</option><option>俄语</option>
                    </select>
                  </label>
                  <label><span class="field-label">目标语言</span>
                    <select id="target-language">
                      <option value="简体中文">简体中文</option><option>繁體中文</option><option>English</option><option>日本語</option><option>한국어</option><option>Français</option><option>Deutsch</option><option>Español</option><option>Русский</option>
                    </select>
                  </label>
                </div>
                <div class="upload-foot">
                  <span class="muted tiny">每个浏览器客户端同时运行一个任务</span>
                  <button id="submit-task" class="button primary" type="submit">${icon("arrow")} 提取术语</button>
                </div>
                <p id="upload-error" class="error-text" aria-live="polite"></p>
              </form>
              <div id="upload-lock" class="lock-note hidden"><span class="lock-icon">▣</span><span>当前任务尚未结束。提交区已锁定，完成或失败后自动释放。</span></div>
            </section>

            <section class="panel task-panel" id="task-panel">
              <div class="panel-heading">
                <div><p class="eyebrow">02 / WORKER</p><h2>任务状态</h2></div>
                <span id="status-badge" class="status-badge idle">空闲</span>
              </div>
              <div id="task-empty" class="empty-state"><div class="empty-symbol">⌁</div><strong>尚无活动任务</strong><span>提交文档后，这里会显示术语提取与翻译进度。</span></div>
              <div id="task-details" class="hidden">
                <div class="task-title-row"><div><strong id="task-filename">—</strong><small id="task-id">—</small></div><span id="phase-label" class="phase-label">—</span></div>
                <p id="task-message" class="task-message">—</p>
                <div class="progress-track"><div id="progress-bar" class="progress-bar"></div></div>
                <div class="progress-meta"><span id="progress-text">0%</span><span id="heartbeat-text">最近更新：—</span></div>
                <div class="task-meta-grid">
                  <div><span>创建时间</span><strong id="created-at">—</strong></div>
                  <div><span>最后心跳</span><strong id="updated-at">—</strong></div>
                </div>
                <div id="task-error" class="task-error hidden"></div>
                <div class="task-actions">
                  <a id="actions-run-link" class="text-link hidden" target="_blank" rel="noopener">GitHub Actions ↗</a>
                  <button id="retry-task" class="button secondary hidden">${icon("retry")} 重试</button>
                  <button id="download-result" class="button primary hidden">${icon("download")} 下载结果</button>
                </div>
                <p id="recovery-note" class="muted tiny"></p>
              </div>
            </section>
          </div>

          <div class="right-column">
            <section class="panel glossary-panel" id="glossary-panel">
              <div class="panel-heading">
                <div><p class="eyebrow">03 / HUMAN REVIEW</p><h2>术语表确认</h2></div>
                <span class="step-number">03</span>
              </div>
              <p class="panel-description">模型会先分析全文并生成候选术语。确认前可修改译法、补充说明或删除不需要的条目。</p>
              <div id="glossary-empty" class="empty-state compact"><div class="empty-symbol">Aa</div><strong>等待术语提取</strong><span>候选术语生成后将在此呈现。</span></div>
              <div id="glossary-editor" class="hidden">
                <div class="glossary-toolbar"><span id="glossary-count">0 个术语</span><button id="add-term" class="button ghost small-button">＋ 添加术语</button></div>
                <div class="glossary-head"><span>原文术语</span><span>目标译法</span><span>说明</span><span></span></div>
                <div id="glossary-rows" class="glossary-rows"></div>
                <div class="confirm-row"><span class="muted tiny">确认后开始全文分段翻译，术语表会固定用于本次任务。</span><button id="confirm-glossary" class="button primary">${icon("check")} 确认并翻译</button></div>
                <p id="glossary-error" class="error-text" aria-live="polite"></p>
              </div>
            </section>

            <section class="panel history-panel">
              <div class="panel-heading"><div><p class="eyebrow">RECENT</p><h2>最近任务</h2></div></div>
              <div id="history-list" class="history-list"><p class="muted tiny">暂无历史任务</p></div>
            </section>
          </div>
        </section>
        </div>

        <div id="pdf2md-view" class="view-section hidden">
          <section class="intro-row compact-intro">
            <div><p class="eyebrow">PDF / MARKDOWN</p><h1>PDF 转 Markdown</h1><p class="intro-copy">PyMuPDF4LLM · 自动 OCR · Markdown</p></div>
            <div class="architecture-pill"><span>PDF</span><b>→</b><span>OCR</span><b>→</b><span>MD</span></div>
          </section>
          <section class="pdf-workspace">
            <div class="left-column">
              <section class="panel pdf-upload-panel">
                <div class="panel-heading"><div><p class="eyebrow">01 / INPUT</p><h2>选择 PDF</h2></div>${icon("pdf", 22)}</div>
                <form id="pdf2md-form" class="stack">
                  <label class="drop-zone pdf-drop-zone" id="pdf-drop-zone" for="pdf-file">
                    <input id="pdf-file" type="file" accept=".pdf,application/pdf" required />
                    <span class="upload-icon">${icon("upload", 22)}</span>
                    <strong id="pdf-file-label">拖入 PDF，或点击选择</strong>
                    <small>自动识别数字文本与扫描页面</small>
                  </label>
                  <div class="pdf-engine-note"><span class="engine-dot"></span><span>PyMuPDF4LLM 自动 OCR</span></div>
                  <p id="pdf-upload-error" class="error-text" aria-live="polite"></p>
                  <div class="pdf-submit-row"><span class="muted tiny">单个任务 · 异步处理</span><button id="submit-pdf2md" class="button primary" type="submit">${icon("arrow")} 转换</button></div>
                </form>
                <div id="pdf-upload-lock" class="lock-note hidden">${icon("lock", 15)}<span>当前任务运行中</span></div>
              </section>
              <section class="panel pdf-task-panel">
                <div class="panel-heading"><div><p class="eyebrow">02 / WORKER</p><h2>转换状态</h2></div><span id="pdf-status-badge" class="status-badge idle">空闲</span></div>
                <div id="pdf-task-empty" class="empty-state compact"><div class="empty-symbol">${icon("pdf", 20)}</div><strong>等待 PDF</strong><span>转换结果会显示在这里</span></div>
                <div id="pdf-task-details" class="hidden">
                  <div class="task-title-row"><div><strong id="pdf-task-filename">—</strong><small id="pdf-task-id">—</small></div><span id="pdf-phase-label" class="phase-label">—</span></div>
                  <p id="pdf-task-message" class="task-message">—</p>
                  <div class="progress-track"><div id="pdf-progress-bar" class="progress-bar"></div></div>
                  <div class="progress-meta"><span id="pdf-progress-text">0%</span><span id="pdf-heartbeat-text">—</span></div>
                  <div id="pdf-task-error" class="task-error hidden"></div>
                  <div class="pdf-result-actions">
                    <button id="retry-pdf2md" class="button secondary hidden" type="button" title="重试">${icon("retry")} 重试</button>
                    <button id="preview-pdf2md" class="button secondary hidden" type="button">${icon("eye")} 预览</button>
                    <button id="download-pdf2md" class="button secondary hidden" type="button">${icon("download")} 下载 MD</button>
                    <a id="pdf-actions-link" class="icon-link hidden" target="_blank" rel="noopener" title="GitHub Actions">↗</a>
                  </div>
                  <div id="pdf-continue-panel" class="pdf-continue hidden">
                    <div class="continue-heading"><strong>${icon("translate", 17)} 继续翻译</strong><span>直接复用 Markdown</span></div>
                    <div class="language-grid">
                      <label><span class="field-label">原文</span><select id="pdf-source-language"><option value="自动检测">自动检测</option><option>英语</option><option>中文</option><option>日语</option><option>韩语</option><option>法语</option><option>德语</option></select></label>
                      <label><span class="field-label">目标</span><select id="pdf-target-language"><option value="简体中文">简体中文</option><option>繁體中文</option><option>English</option><option>日本語</option><option>한국어</option><option>Français</option><option>Deutsch</option></select></label>
                    </div>
                    <button id="continue-translation" class="button primary" type="button">${icon("arrow")} 创建翻译任务</button>
                  </div>
                </div>
              </section>
            </div>
            <div class="right-column">
              <section class="panel pdf-info-panel">
                <div class="panel-heading"><div><p class="eyebrow">PIPELINE</p><h2>处理流程</h2></div>${icon("fileText", 21)}</div>
                <div class="pipeline-list">
                  <div><span class="pipeline-icon">${icon("pdf", 17)}</span><span><strong>PDF</strong><small>原始文档</small></span></div>
                  <div><span class="pipeline-icon">${icon("eye", 17)}</span><span><strong>自动 OCR</strong><small>由 PyMuPDF4LLM 决定</small></span></div>
                  <div><span class="pipeline-icon">${icon("fileText", 17)}</span><span><strong>Markdown</strong><small>结构化文本输出</small></span></div>
                </div>
              </section>
              <section class="panel history-panel"><div class="panel-heading"><div><p class="eyebrow">RECENT</p><h2>最近任务</h2></div></div><div id="history-list-pdf" class="history-list"><p class="muted tiny">暂无历史任务</p></div></section>
            </div>
          </section>
        </div>
        <dialog id="markdown-dialog" class="markdown-dialog">
          <div class="markdown-dialog-head"><strong id="markdown-dialog-title">Markdown 预览</strong><button id="close-markdown" class="icon-button" type="button" aria-label="关闭">${icon("close")}</button></div>
          <pre id="markdown-preview-content" class="markdown-preview-content"></pre>
        </dialog>
        <footer class="footer"><span>OffloadTranslate · v1</span><span>Server-managed · GitHub Actions</span></footer>
      </main>
    </div>`;

  bindWorkspaceEvents();
}

function bindWorkspaceEvents() {
  document.querySelectorAll("[data-view-tab]").forEach((button) => {
    button.addEventListener("click", () => switchView(button.dataset.viewTab));
  });
  document.querySelector("#change-token").addEventListener("click", () => {
    sessionStorage.removeItem("offloadTranslate.apiToken");
    stopPolling();
    renderLogin();
  });

  const fileInput = document.querySelector("#document-file");
  fileInput.addEventListener("change", updateFileLabel);
  const dropZone = document.querySelector("#drop-zone");
  for (const type of ["dragenter", "dragover"]) {
    dropZone.addEventListener(type, (event) => {
      event.preventDefault();
      dropZone.classList.add("dragging");
    });
  }
  for (const type of ["dragleave", "drop"]) {
    dropZone.addEventListener(type, (event) => {
      event.preventDefault();
      dropZone.classList.remove("dragging");
    });
  }
  dropZone.addEventListener("drop", (event) => {
    const file = event.dataTransfer?.files?.[0];
    if (!file) return;
    const transfer = new DataTransfer();
    transfer.items.add(file);
    fileInput.files = transfer.files;
    updateFileLabel();
  });

  document.querySelector("#upload-form").addEventListener("submit", submitDocument);
  const pdfFileInput = document.querySelector("#pdf-file");
  pdfFileInput.addEventListener("change", updatePdfFileLabel);
  const pdfDropZone = document.querySelector("#pdf-drop-zone");
  for (const type of ["dragenter", "dragover"]) {
    pdfDropZone.addEventListener(type, (event) => {
      event.preventDefault();
      pdfDropZone.classList.add("dragging");
    });
  }
  for (const type of ["dragleave", "drop"]) {
    pdfDropZone.addEventListener(type, (event) => {
      event.preventDefault();
      pdfDropZone.classList.remove("dragging");
    });
  }
  pdfDropZone.addEventListener("drop", (event) => {
    const file = event.dataTransfer?.files?.[0];
    if (!file || !file.name.toLowerCase().endsWith(".pdf")) return;
    const transfer = new DataTransfer();
    transfer.items.add(file);
    pdfFileInput.files = transfer.files;
    updatePdfFileLabel();
  });
  document.querySelector("#pdf2md-form").addEventListener("submit", submitPdf2Md);
  document.querySelector("#retry-pdf2md").addEventListener("click", () => retryTask("#retry-pdf2md"));
  document.querySelector("#download-pdf2md").addEventListener("click", async () => {
    try { await downloadResult(currentTask.taskId); } catch (error) { alert(error.message); }
  });
  document.querySelector("#preview-pdf2md").addEventListener("click", openMarkdownPreview);
  document.querySelector("#close-markdown").addEventListener("click", () => document.querySelector("#markdown-dialog").close());
  document.querySelector("#continue-translation").addEventListener("click", continueAsTranslation);
  document.querySelector("#add-term").addEventListener("click", () => {
    glossaryDraft.push({ source: "", target: "", note: "" });
    renderGlossary();
  });
  document.querySelector("#confirm-glossary").addEventListener("click", confirmGlossary);
  document.querySelector("#retry-task").addEventListener("click", retryTask);
  document.querySelector("#download-result").addEventListener("click", async () => {
    try { await downloadResult(currentTask.taskId); }
    catch (error) { alert(error.message); }
  });
}

function applyView() {
  document.querySelector("#translation-view")?.classList.toggle("hidden", activeView !== "translate");
  document.querySelector("#pdf2md-view")?.classList.toggle("hidden", activeView !== "pdf2md");
  document.querySelectorAll("[data-view-tab]").forEach((button) => {
    button.classList.toggle("active", button.dataset.viewTab === activeView);
    button.setAttribute("aria-current", button.dataset.viewTab === activeView ? "page" : "false");
  });
}

function switchView(view) {
  if (view !== "translate" && view !== "pdf2md") return;
  activeView = view;
  applyView();
}

function updatePdfFileLabel() {
  const file = document.querySelector("#pdf-file").files?.[0];
  document.querySelector("#pdf-file-label").textContent = file ? `${file.name} · ${formatBytes(file.size)}` : "拖入 PDF，或点击选择";
}

async function submitPdf2Md(event) {
  event.preventDefault();
  const error = document.querySelector("#pdf-upload-error");
  error.textContent = "";
  const file = document.querySelector("#pdf-file").files?.[0];
  if (!file) { error.textContent = "请选择 PDF。"; return; }
  if (!file.name.toLowerCase().endsWith(".pdf")) { error.textContent = "仅支持 PDF 文件。"; return; }
  if (isBusy(currentTask)) { error.textContent = "当前任务尚未结束。"; return; }

  const button = document.querySelector("#submit-pdf2md");
  button.disabled = true;
  button.innerHTML = `${icon("clock")} 上传中`;
  try {
    const form = new FormData();
    form.set("file", file);
    form.set("clientId", clientId);
    form.set("taskType", "pdf2md");
    currentTask = await api("/api/tasks", { method: "POST", body: form });
    activeView = "pdf2md";
    glossaryDraft = [];
    glossaryDraftVersion = "";
    localStorage.setItem("offloadTranslate.lastTaskId", currentTask.taskId);
    await refreshTask();
    startPolling();
  } catch (err) {
    error.textContent = err.message;
  } finally {
    button.disabled = isBusy(currentTask);
    button.innerHTML = `${icon("arrow")} 转换`;
    updateLockState();
    applyView();
  }
}

function renderPdf2MdTask() {
  const empty = document.querySelector("#pdf-task-empty");
  const details = document.querySelector("#pdf-task-details");
  const badge = document.querySelector("#pdf-status-badge");
  if (!currentTask || currentTask.taskType !== "pdf2md") {
    empty.classList.remove("hidden");
    details.classList.add("hidden");
    badge.textContent = "空闲";
    badge.className = "status-badge idle";
    return;
  }

  empty.classList.add("hidden");
  details.classList.remove("hidden");
  badge.textContent = statusLabel(currentTask);
  badge.className = `status-badge ${currentTask.status}`;
  document.querySelector("#pdf-task-filename").textContent = currentTask.originalName || "—";
  document.querySelector("#pdf-task-id").textContent = `任务 ID · ${currentTask.taskId}`;
  document.querySelector("#pdf-phase-label").textContent = currentTask.status === "completed" ? "已完成" : currentTask.status === "failed" ? "失败" : "自动 OCR";
  document.querySelector("#pdf-task-message").textContent = currentTask.message || "—";
  const percent = Math.max(0, Math.min(100, Number(currentTask.progress?.percent || 0)));
  document.querySelector("#pdf-progress-bar").style.width = `${percent}%`;
  document.querySelector("#pdf-progress-text").textContent = currentTask.status === "completed" ? "完成" : `${percent}%`;
  document.querySelector("#pdf-heartbeat-text").textContent = timeText(currentTask.heartbeatAt || currentTask.updatedAt);

  const error = document.querySelector("#pdf-task-error");
  error.textContent = currentTask.error || "";
  error.classList.toggle("hidden", !currentTask.error);
  document.querySelector("#retry-pdf2md").classList.toggle("hidden", currentTask.status !== "failed");
  document.querySelector("#preview-pdf2md").classList.toggle("hidden", currentTask.status !== "completed");
  document.querySelector("#download-pdf2md").classList.toggle("hidden", currentTask.status !== "completed");
  document.querySelector("#pdf-continue-panel").classList.toggle("hidden", currentTask.status !== "completed");
  const runLink = document.querySelector("#pdf-actions-link");
  if (currentTask.githubRunUrl) {
    runLink.href = currentTask.githubRunUrl;
    runLink.classList.remove("hidden");
  } else runLink.classList.add("hidden");
}

async function openMarkdownPreview() {
  if (!currentTask?.taskId) return;
  const button = document.querySelector("#preview-pdf2md");
  button.disabled = true;
  try {
    const content = await previewResult(currentTask.taskId);
    document.querySelector("#markdown-dialog-title").textContent = currentTask.resultFilename || "Markdown 预览";
    document.querySelector("#markdown-preview-content").textContent = content;
    document.querySelector("#markdown-dialog").showModal();
  } catch (error) {
    alert(error.message);
  } finally {
    button.disabled = false;
  }
}

async function continueAsTranslation() {
  if (!currentTask?.taskId || currentTask.taskType !== "pdf2md") return;
  const button = document.querySelector("#continue-translation");
  button.disabled = true;
  button.innerHTML = `${icon("clock")} 正在创建`;
  try {
    currentTask = await api(`/api/tasks/${encodeURIComponent(currentTask.taskId)}/translate`, {
      method: "POST",
      body: JSON.stringify({
        clientId,
        sourceLanguage: document.querySelector("#pdf-source-language").value,
        targetLanguage: document.querySelector("#pdf-target-language").value,
      }),
    });
    activeView = "translate";
    glossaryDraft = [];
    glossaryDraftVersion = "";
    localStorage.setItem("offloadTranslate.lastTaskId", currentTask.taskId);
    await refreshTask();
    startPolling();
  } catch (error) {
    document.querySelector("#pdf-task-error").textContent = error.message;
    document.querySelector("#pdf-task-error").classList.remove("hidden");
  } finally {
    button.disabled = false;
    button.innerHTML = `${icon("arrow")} 创建翻译任务`;
    applyView();
  }
}

function updateFileLabel() {
  const file = document.querySelector("#document-file").files?.[0];
  document.querySelector("#file-label").textContent = file ? `${file.name} · ${formatBytes(file.size)}` : "拖入文档，或点击选择";
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

async function submitDocument(event) {
  event.preventDefault();
  const error = document.querySelector("#upload-error");
  error.textContent = "";
  const file = document.querySelector("#document-file").files?.[0];
  if (!file) { error.textContent = "请先选择文档。"; return; }
  if (isBusy(currentTask)) { error.textContent = "当前任务尚未结束。"; return; }
  const button = document.querySelector("#submit-task");
  button.disabled = true;
  button.textContent = "正在保存文档并触发任务…";
  try {
    const form = new FormData();
    form.set("file", file);
    form.set("clientId", clientId);
    form.set("taskType", "translation");
    form.set("sourceLanguage", document.querySelector("#source-language").value);
    form.set("targetLanguage", document.querySelector("#target-language").value);
    currentTask = await api("/api/tasks", { method: "POST", body: form });
    activeView = "translate";
    glossaryDraft = [];
    glossaryDraftVersion = "";
    localStorage.setItem("offloadTranslate.lastTaskId", currentTask.taskId);
    await refreshTask();
    startPolling();
  } catch (err) {
    error.textContent = err.message;
  } finally {
    button.disabled = isBusy(currentTask);
    button.innerHTML = `${icon("arrow")} 提取术语`;
    updateLockState();
  }
}

async function confirmGlossary() {
  const error = document.querySelector("#glossary-error");
  error.textContent = "";
  const cleaned = glossaryDraft.map((item) => ({
    source: item.source.trim(), target: item.target.trim(), note: item.note.trim(),
  }));
  if (cleaned.some((item) => !item.source || !item.target)) {
    error.textContent = "请填写每一项术语的原文和目标译法，或删除空白行。";
    return;
  }
  const button = document.querySelector("#confirm-glossary");
  button.disabled = true;
  button.textContent = "正在保存术语表…";
  try {
    currentTask = await api(`/api/tasks/${encodeURIComponent(currentTask.taskId)}/confirm`, {
      method: "POST", body: JSON.stringify({ glossary: cleaned }),
    });
    await refreshTask();
    startPolling();
  } catch (err) {
    error.textContent = err.message;
  } finally {
    button.disabled = false;
    button.innerHTML = "确认术语并翻译 <span>→</span>";
  }
}

async function retryTask(buttonSelector = "#retry-task") {
  if (!currentTask) return;
  const button = document.querySelector(buttonSelector);
  button.disabled = true;
  button.textContent = "正在重新提交…";
  try {
    currentTask = await api(`/api/tasks/${encodeURIComponent(currentTask.taskId)}/retry`, { method: "POST" });
    await refreshTask();
    startPolling();
  } catch (err) {
    const target = document.querySelector(buttonSelector === "#retry-pdf2md" ? "#pdf-task-error" : "#task-error");
    target.textContent = err.message;
    target.classList.remove("hidden");
  } finally {
    button.disabled = false;
    button.innerHTML = `${icon("retry")} 重试`;
  }
}

function renderGlossary() {
  const empty = document.querySelector("#glossary-empty");
  const editor = document.querySelector("#glossary-editor");
  if (!currentTask || !Array.isArray(currentTask.glossary) && currentTask.status !== "awaiting_confirmation") {
    empty.classList.remove("hidden");
    editor.classList.add("hidden");
    const glossaryFailed = currentTask?.status === "failed" && currentTask?.phase === "glossary";
    empty.querySelector("strong").textContent = currentTask?.status === "running"
      ? "正在提取术语"
      : glossaryFailed ? "术语提取失败" : "等待术语提取";
    empty.querySelector("span").textContent = currentTask?.status === "running"
      ? "模型正在分析文档中的领域术语。"
      : glossaryFailed ? (currentTask.error || "请在任务状态区域查看失败原因。") : "候选术语生成后将在此呈现。";
    return;
  }
  if (currentTask.status !== "awaiting_confirmation" && !glossaryDraft.length) {
    empty.classList.remove("hidden");
    editor.classList.add("hidden");
    empty.querySelector("strong").textContent = currentTask.status === "completed" ? "术语表已确认" : "术语表已提交";
    empty.querySelector("span").textContent = "本任务使用确认后的术语表完成翻译。";
    return;
  }
  empty.classList.add("hidden");
  editor.classList.remove("hidden");
  document.querySelector("#glossary-count").textContent = `${glossaryDraft.length} 个术语`;
  const rows = document.querySelector("#glossary-rows");
  rows.replaceChildren();
  glossaryDraft.forEach((term, index) => {
    const row = document.createElement("div");
    row.className = "glossary-row";
    row.innerHTML = `
      <input class="term-source" aria-label="原文术语" maxlength="120" value="${escapeHtml(term.source)}" placeholder="原文术语">
      <input class="term-target" aria-label="目标译法" maxlength="160" value="${escapeHtml(term.target)}" placeholder="目标译法">
      <input class="term-note" aria-label="术语说明" maxlength="500" value="${escapeHtml(term.note)}" placeholder="可选说明">
      <button class="remove-term" type="button" aria-label="删除术语">×</button>`;
    row.querySelector(".term-source").addEventListener("input", (event) => glossaryDraft[index].source = event.target.value);
    row.querySelector(".term-target").addEventListener("input", (event) => glossaryDraft[index].target = event.target.value);
    row.querySelector(".term-note").addEventListener("input", (event) => glossaryDraft[index].note = event.target.value);
    row.querySelector(".remove-term").addEventListener("click", () => {
      glossaryDraft.splice(index, 1);
      renderGlossary();
    });
    rows.append(row);
  });
  const canConfirm = currentTask.status === "awaiting_confirmation";
  document.querySelector("#confirm-glossary").classList.toggle("hidden", !canConfirm);
  document.querySelector("#add-term").classList.toggle("hidden", !canConfirm);
  for (const input of rows.querySelectorAll("input,button")) input.disabled = !canConfirm;
}

function updateLockState() {
  const locked = isBusy(currentTask);
  document.querySelector("#upload-form")?.classList.toggle("dimmed", locked);
  document.querySelector("#upload-lock")?.classList.toggle("hidden", !locked);
  const submit = document.querySelector("#submit-task");
  const pdfSubmit = document.querySelector("#submit-pdf2md");
  document.querySelector("#pdf2md-form")?.classList.toggle("dimmed", locked);
  document.querySelector("#pdf-upload-lock")?.classList.toggle("hidden", !locked);
  if (submit) submit.disabled = locked;
  if (pdfSubmit) pdfSubmit.disabled = locked;
  if (currentTask?.status !== "awaiting_confirmation") {
    const rows = document.querySelectorAll("#glossary-rows input, #glossary-rows button");
    rows.forEach((element) => element.disabled = true);
  }
}

function renderTask() {
  const empty = document.querySelector("#task-empty");
  const details = document.querySelector("#task-details");
  const badge = document.querySelector("#status-badge");
  if (!currentTask || currentTask.taskType === "pdf2md") {
    empty.classList.remove("hidden");
    details.classList.add("hidden");
    empty.querySelector("strong").textContent = currentTask?.taskType === "pdf2md" ? "PDF 任务已移至 PDF → MD" : "尚无活动任务";
    empty.querySelector("span").textContent = currentTask?.taskType === "pdf2md" ? "在 PDF → MD 页面查看转换进度和结果。" : "提交文档后显示术语与翻译进度。";
    badge.textContent = currentTask?.taskType === "pdf2md" ? statusLabel(currentTask) : "空闲";
    badge.className = "status-badge idle";
    renderGlossary();
    updateLockState();
    return;
  }
  empty.classList.add("hidden");
  details.classList.remove("hidden");
  const status = statusLabel(currentTask);
  badge.textContent = status;
  badge.className = `status-badge ${currentTask.status}`;
  document.querySelector("#task-filename").textContent = currentTask.originalName || "—";
  document.querySelector("#task-id").textContent = `任务 ID · ${currentTask.taskId}`;
  document.querySelector("#phase-label").textContent = currentTask.phase === "glossary" ? "术语提取" : currentTask.phase === "translation" ? "全文翻译" : "完成";
  document.querySelector("#task-message").textContent = currentTask.message || "—";
  const percent = Math.max(0, Math.min(100, Number(currentTask.progress?.percent || 0)));
  document.querySelector("#progress-bar").style.width = `${percent}%`;
  document.querySelector("#progress-text").textContent = `${percent}% · ${currentTask.progress?.completed || 0}/${currentTask.progress?.total || 0}`;
  document.querySelector("#heartbeat-text").textContent = `最近更新：${timeText(currentTask.heartbeatAt || currentTask.updatedAt)}`;
  document.querySelector("#created-at").textContent = timeText(currentTask.createdAt);
  document.querySelector("#updated-at").textContent = timeText(currentTask.updatedAt);

  const error = document.querySelector("#task-error");
  error.textContent = currentTask.error || "";
  error.classList.toggle("hidden", !currentTask.error);
  const retry = document.querySelector("#retry-task");
  retry.classList.toggle("hidden", currentTask.status !== "failed");
  document.querySelector("#download-result").classList.toggle("hidden", currentTask.status !== "completed");
  const runLink = document.querySelector("#actions-run-link");
  if (currentTask.githubRunUrl) {
    runLink.href = currentTask.githubRunUrl;
    runLink.classList.remove("hidden");
  } else runLink.classList.add("hidden");
  renderGlossary();
  updateLockState();
}

async function deleteHistoryTask(task, button) {
  if (!confirm(`确定删除任务“${task.originalName}”及其全部源文件、术语表和结果数据吗？此操作不可撤销。`)) return;
  button.disabled = true;
  try {
    await api(`/api/tasks/${encodeURIComponent(task.taskId)}?clientId=${encodeURIComponent(clientId)}`, { method: "DELETE" });
    const wasCurrent = currentTask?.taskId === task.taskId;
    if (wasCurrent) {
      stopPolling();
      currentTask = null;
      glossaryDraft = [];
      glossaryDraftVersion = "";
      if (localStorage.getItem("offloadTranslate.lastTaskId") === task.taskId) {
        localStorage.removeItem("offloadTranslate.lastTaskId");
      }
    }
    recentTasks = await api(`/api/tasks?clientId=${encodeURIComponent(clientId)}`).then((result) => result.tasks || []);
    if (wasCurrent) {
      const next = recentTasks.find((item) => isBusy(item)) || recentTasks[0];
      if (next) {
        currentTask = await api(`/api/tasks/${encodeURIComponent(next.taskId)}`);
        activeView = currentTask.taskType === "pdf2md" ? "pdf2md" : "translate";
        glossaryDraft = Array.isArray(currentTask.glossary) ? currentTask.glossary.map((item) => ({ ...item })) : [];
        glossaryDraftVersion = `${currentTask.taskId}:${currentTask.attempt}:${currentTask.glossaryStorageKey || currentTask.status}`;
        localStorage.setItem("offloadTranslate.lastTaskId", currentTask.taskId);
      } else {
        activeView = "translate";
      }
    }
    renderAll();
    if (isBusy(currentTask)) startPolling();
  } catch (error) {
    alert(`删除任务失败：${error.message}`);
    button.disabled = false;
  }
}

function renderHistory() {
  const containers = [document.querySelector("#history-list"), document.querySelector("#history-list-pdf")].filter(Boolean);
  for (const container of containers) {
    if (!recentTasks.length) {
      container.innerHTML = '<p class="muted tiny">暂无历史任务</p>';
      continue;
    }
    container.replaceChildren();
    recentTasks.slice(0, 8).forEach((task) => {
      const row = document.createElement("div");
      row.className = "history-row";
      const button = document.createElement("button");
      const isPdf = task.taskType === "pdf2md";
      button.className = `history-item ${currentTask?.taskId === task.taskId ? "selected" : ""}`;
      button.innerHTML = `<span class="history-file">${icon(isPdf ? "pdf" : "fileText", 17)}<span><strong>${escapeHtml(task.originalName)}</strong><small>${isPdf ? "PDF2MD" : "翻译"} · ${escapeHtml(timeText(task.createdAt))}</small></span></span><em>${escapeHtml(statusLabel(task))}</em>`;
      button.addEventListener("click", async () => {
        const activeTask = recentTasks.find((item) => isBusy(item));
        const selectedTask = activeTask || task;
        currentTask = await api(`/api/tasks/${encodeURIComponent(selectedTask.taskId)}`);
        activeView = currentTask.taskType === "pdf2md" ? "pdf2md" : "translate";
        glossaryDraft = Array.isArray(currentTask.glossary) ? currentTask.glossary.map((item) => ({ ...item })) : [];
        glossaryDraftVersion = `${currentTask.taskId}:${currentTask.attempt}:${currentTask.glossaryStorageKey || currentTask.status}`;
        localStorage.setItem("offloadTranslate.lastTaskId", currentTask.taskId);
        renderAll();
        if (isBusy(currentTask)) startPolling(); else stopPolling();
      });
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "history-delete";
      remove.textContent = "×";
      const taskRunning = ["queued", "running"].includes(task.status);
      remove.title = taskRunning ? "运行中的任务不可删除" : "删除任务及其全部数据";
      remove.setAttribute("aria-label", `删除任务：${task.originalName}`);
      remove.disabled = taskRunning;
      remove.addEventListener("click", () => deleteHistoryTask(task, remove));
      row.append(button, remove);
      container.append(row);
    });
  }
}

function renderAll() {
  renderTask();
  renderPdf2MdTask();
  renderHistory();
  applyView();
}

async function refreshTask() {
  if (!currentTask?.taskId) return;
  const updated = await api(`/api/tasks/${encodeURIComponent(currentTask.taskId)}`);
  currentTask = updated;
  if (Array.isArray(updated.glossary)) {
    const version = `${updated.taskId}:${updated.attempt}:${updated.glossaryStorageKey || updated.status}`;
    if (version !== glossaryDraftVersion) {
      glossaryDraft = updated.glossary.map((item) => ({ source: item.source || "", target: item.target || "", note: item.note || "" }));
      glossaryDraftVersion = version;
    }
  }
  recentTasks = await api(`/api/tasks?clientId=${encodeURIComponent(clientId)}`).then((result) => result.tasks || []);
  renderAll();
}

async function pollOnce() {
  if (polling || !currentTask?.taskId) return;
  polling = true;
  try {
    await refreshTask();
    const running = currentTask && ["queued", "running"].includes(currentTask.status);
    if (running) {
      const heartbeat = Date.parse(currentTask.heartbeatAt || currentTask.updatedAt || currentTask.createdAt);
      const stale = Number.isFinite(heartbeat) && Date.now() - heartbeat >= 6 * 60 * 60 * 1000;
      const recoveryKey = `${currentTask.taskId}:${currentTask.attempt}`;
      if (stale && lastRecoveryKey !== recoveryKey) {
        lastRecoveryKey = recoveryKey;
        document.querySelector("#recovery-note").textContent = "任务超过 6 小时没有心跳，正在请求后端重新触发 Actions…";
        try {
          currentTask = await api(`/api/tasks/${encodeURIComponent(currentTask.taskId)}/recover`, { method: "POST" });
          await refreshTask();
        } catch (error) {
          document.querySelector("#recovery-note").textContent = error.message;
        }
      }
    } else {
      stopPolling();
      document.querySelector("#recovery-note").textContent = "";
    }
  } catch (error) {
    if (error.status === 401) {
      sessionStorage.removeItem("offloadTranslate.apiToken");
      stopPolling();
      renderLogin();
    } else console.warn("Task polling failed:", error);
  } finally {
    polling = false;
  }
}

function startPolling() {
  stopPolling();
  pollTimer = setInterval(pollOnce, 4000);
}

function stopPolling() {
  if (pollTimer) clearInterval(pollTimer);
  pollTimer = null;
}

window.addEventListener("storage", async (event) => {
  if (event.key !== "offloadTranslate.lastTaskId" || !event.newValue) return;
  try {
    const task = await api(`/api/tasks/${encodeURIComponent(event.newValue)}`);
    if (!isBusy(task) || currentTask?.taskId === task.taskId) return;
    currentTask = task;
    activeView = task.taskType === "pdf2md" ? "pdf2md" : "translate";
    glossaryDraft = Array.isArray(task.glossary) ? task.glossary.map((item) => ({ ...item })) : [];
    glossaryDraftVersion = Array.isArray(task.glossary)
      ? `${task.taskId}:${task.attempt}:${task.glossaryStorageKey || task.status}`
      : "";
    renderAll();
    startPolling();
  } catch (error) {
    console.warn("Unable to synchronize task state from another tab:", error);
  }
});

async function initializeWorkspace() {
  renderShell();
  try {
    recentTasks = await api(`/api/tasks?clientId=${encodeURIComponent(clientId)}`).then((result) => result.tasks || []);
    const lastId = localStorage.getItem("offloadTranslate.lastTaskId");
    const active = recentTasks.find((task) => ["queued", "running", "awaiting_confirmation"].includes(task.status));
    const selected = active || recentTasks.find((task) => task.taskId === lastId) || recentTasks[0];
    if (selected) {
      currentTask = await api(`/api/tasks/${encodeURIComponent(selected.taskId)}`);
      activeView = currentTask.taskType === "pdf2md" ? "pdf2md" : "translate";
      glossaryDraft = Array.isArray(currentTask.glossary) ? currentTask.glossary.map((item) => ({ ...item })) : [];
      glossaryDraftVersion = Array.isArray(currentTask.glossary)
        ? `${currentTask.taskId}:${currentTask.attempt}:${currentTask.glossaryStorageKey || currentTask.status}`
        : "";
    } else {
      currentTask = null;
      activeView = "translate";
      glossaryDraft = [];
      glossaryDraftVersion = "";
    }
    renderAll();
    if (isBusy(currentTask)) startPolling();
  } catch (error) {
    if (error.status === 401) {
      sessionStorage.removeItem("offloadTranslate.apiToken");
      renderLogin();
    } else document.querySelector("#upload-error").textContent = error.message;
  }
}

if (!getApiToken()) renderLogin();
else await initializeWorkspace();
