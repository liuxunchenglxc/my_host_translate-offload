import {
  base64ToBytes,
  bytesToBase64,
  PersonalStore,
} from "./storage.ts";
import { GitHubActions } from "./github.ts";

export type Phase = "glossary" | "translation" | "conversion" | "completed";
export type TaskStatus = "queued" | "running" | "awaiting_confirmation" | "completed" | "failed";

export interface TaskRecord {
  id: string;
  key: string;
  clientId: string;
  createdAt: string;
  originalName: string;
}

export interface Task {
  schemaVersion: number;
  stateMode?: "inline" | "legacy";
  taskType?: "translation" | "pdf2md";
  taskId: string;
  originalName: string;
  sourceLanguage: string;
  targetLanguage: string;
  phase: Phase;
  status: TaskStatus;
  attempt: number;
  progress: { completed: number; total: number; percent: number };
  message: string;
  error: string | null;
  createdAt: string;
  updatedAt: string;
  heartbeatAt: string;
  glossaryCount?: number;
  glossaryReadyAt?: string;
  completedAt?: string;
  resultFilename?: string;
  resultSize?: number;
  githubRunUrl?: string;
  [key: string]: unknown;
}

interface SourceMeta {
  filename: string;
  contentType: string;
  size: number;
  chunkCount: number;
  chunkSize: number;
}

const INDEX_FILE = "offload-translate-index-v1.json";
const RETRY_AFTER_MS = 6 * 60 * 60 * 1000;
const ACTIVE_STATUSES = new Set<TaskStatus>(["queued", "running"]);

function now(): string {
  return new Date().toISOString();
}

function randomKey(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function safeFilename(input: string): string {
  const normalized = input.replace(/[\\/\0-\x1f\x7f]/g, "_").trim();
  return normalized.slice(0, 160) || "document.txt";
}

function validateGlossary(value: unknown): Array<{ source: string; target: string; note: string }> {
  if (!Array.isArray(value) || value.length > 200) {
    throw new Error("术语表必须是最多 200 项的数组");
  }
  return value.map((item, index) => {
    if (!item || typeof item !== "object") throw new Error(`第 ${index + 1} 项术语格式不正确`);
    const source = String((item as Record<string, unknown>).source ?? "").trim();
    const target = String((item as Record<string, unknown>).target ?? "").trim();
    const note = String((item as Record<string, unknown>).note ?? "").trim();
    if (!source || !target) throw new Error(`第 ${index + 1} 项术语的原文和译文不能为空`);
    if (source.length > 120 || target.length > 160 || note.length > 500) {
      throw new Error(`第 ${index + 1} 项术语过长`);
    }
    return { source, target, note };
  });
}

class AsyncMutex {
  private tail: Promise<void> = Promise.resolve();
  async run<T>(fn: () => Promise<T>): Promise<T> {
    let release!: () => void;
    const next = new Promise<void>((resolve) => (release = resolve));
    const previous = this.tail;
    this.tail = previous.then(() => next);
    await previous;
    try {
      return await fn();
    } finally {
      release();
    }
  }
}

export class TaskManager {
  private readonly mutex = new AsyncMutex();
  private readonly creatingClients = new Set<string>();
  private records: TaskRecord[] = [];
  private initialized = false;

  constructor(
    private readonly store: PersonalStore,
    private readonly actions: GitHubActions,
    private readonly maxUploadBytes: number,
  ) {}

  async initialize(): Promise<void> {
    const previous = await this.store.getJSON<TaskRecord[]>(INDEX_FILE, true);
    if (previous === null) {
      this.records = [];
      await this.store.putJSON(INDEX_FILE, this.records);
    } else if (Array.isArray(previous)) {
      this.records = previous;
    } else {
      throw new Error(`Invalid PersonalStorage task index ${INDEX_FILE}: expected a JSON array`);
    }
    this.initialized = true;
    await this.monitorStaleTasks();
  }

  private assertInitialized() {
    if (!this.initialized) throw new Error("Task manager has not been initialized");
  }

  private taskFilename(key: string): string {
    return `${key}.task.json`;
  }

  private attemptStateFilename(key: string, attempt: number): string {
    return `${key}.attempt.${attempt}.state.json`;
  }

  /**
   * Read the shared task record. Legacy tasks may still have attempt-scoped
   * worker sidecars; new tasks keep all status fields inline.
   */
  private async readCurrentTask(key: string, missingOk = false): Promise<Task | null> {
    const base = await this.store.getJSON<Task>(this.taskFilename(key), missingOk);
    if (!base) return null;
    if (base.stateMode === "inline") return base;

    // Backward compatibility for tasks written before state was inlined.
    const state = await this.store.getJSON<Partial<Task> & { attempt?: number }>(
      this.attemptStateFilename(key, base.attempt),
      true,
    );
    if (!state || state.attempt !== base.attempt) return base;
    return { ...base, ...state, stateMode: "legacy" };
  }

  private async updateTask(key: string, update: (current: Task) => Task): Promise<Task> {
    const filename = this.taskFilename(key);
    for (let attempt = 0; attempt < 10; attempt++) {
      const snapshot = await this.store.getJSONWithETag<Task>(filename);
      if (!snapshot.value || !snapshot.etag) {
        throw new Deno.errors.NotFound("Task JSON does not exist");
      }

      let current = snapshot.value;
      if (current.stateMode !== "inline") {
        const legacyState = await this.store.getJSON<Partial<Task> & { attempt?: number }>(
          this.attemptStateFilename(key, current.attempt),
          true,
        );
        if (legacyState && legacyState.attempt === current.attempt) {
          current = { ...current, ...legacyState, stateMode: "legacy" };
        }
      }

      const next = update(current);
      next.stateMode = "inline";
      next.updatedAt = now();
      if (await this.store.putJSONIfMatch(filename, next, snapshot.etag)) return next;
    }
    throw new Error("任务状态频繁变化，无法完成条件更新，请重试");
  }

  private async locate(id: string): Promise<TaskRecord> {
    this.assertInitialized();
    const record = this.records.find((item) => item.id === id);
    if (!record) throw new Deno.errors.NotFound("Task does not exist");
    return record;
  }

  async getTask(id: string, includeGlossary = true): Promise<Record<string, unknown>> {
    const record = await this.locate(id);
    const task = await this.readCurrentTask(record.key);
    if (!task) throw new Deno.errors.NotFound("Task JSON does not exist");
    const result: Record<string, unknown> = { ...task, hasResult: task.status === "completed" };
    if (includeGlossary && task.taskType !== "pdf2md" && (task.status === "awaiting_confirmation" || task.phase === "translation" || task.phase === "completed")) {
      const glossaryKey = task.status === "awaiting_confirmation" && typeof task.glossaryStorageKey === "string"
        ? task.glossaryStorageKey
        : `${record.key}.glossary.json`;
      result.glossary = await this.store.getJSON(glossaryKey, true) ?? [];
    }
    return result;
  }

  async listTasks(clientId: string, activeOnly = false): Promise<Record<string, unknown>[]> {
    const matching = this.records.filter((item) => item.clientId === clientId).slice(-30).reverse();
    const output: Record<string, unknown>[] = [];
    for (const record of matching) {
      try {
        const task = await this.readCurrentTask(record.key, true);
        if (!task) continue;
        if (activeOnly && !ACTIVE_STATUSES.has(task.status) && task.status !== "awaiting_confirmation") continue;
        output.push({ ...task, hasResult: task.status === "completed" });
      } catch (error) {
        console.warn(`Unable to read task ${record.id}:`, error);
      }
    }
    return output;
  }

  async createTask(file: File, form: FormData): Promise<Task> {
    this.assertInitialized();
    if (!file || file.size === 0) throw new Error("请选择非空文档");
    if (file.size > this.maxUploadBytes) {
      throw new Error(`文档超过大小限制（${Math.floor(this.maxUploadBytes / 1024 / 1024)} MB）`);
    }
    const clientId = String(form.get("clientId") ?? "").trim();
    if (!/^[a-zA-Z0-9_-]{12,80}$/.test(clientId)) throw new Error("clientId 无效");
    if (this.creatingClients.has(clientId)) throw new Error("正在接收当前浏览器提交的文档，请勿重复提交");
    this.creatingClients.add(clientId);
    try {
      const existing = await this.listTasks(clientId, true);
      if (existing.length) throw new Error("当前浏览器已有未完成任务，请先完成或等待现有任务结束");
    } catch (error) {
      this.creatingClients.delete(clientId);
      throw error;
    }

    try {
      const originalName = safeFilename(file.name);
      const extension = originalName.toLowerCase().split(".").pop() ?? "";
      const taskType = String(form.get("taskType") ?? "translation");
      if (taskType !== "translation" && taskType !== "pdf2md") {
        throw new Error("未知任务类型");
      }
      if (taskType === "pdf2md" && extension !== "pdf") {
        throw new Error("PDF 转 Markdown 仅接受 PDF 文件");
      }
      if (taskType === "translation" && !["txt", "md", "markdown", "docx", "pdf"].includes(extension)) {
        throw new Error("支持的格式：TXT、Markdown、DOCX、PDF");
      }
      const targetLanguage = String(form.get("targetLanguage") ?? "简体中文").trim().slice(0, 80);
      const sourceLanguage = String(form.get("sourceLanguage") ?? "自动检测").trim().slice(0, 80);
      if (!targetLanguage) throw new Error("目标语言不能为空");

      const id = crypto.randomUUID();
      const key = randomKey();
      const createdAt = now();
      const task: Task = {
        schemaVersion: 2,
        stateMode: "inline",
        taskType: taskType as "translation" | "pdf2md",
        taskId: id,
        originalName,
        sourceLanguage,
        targetLanguage,
        phase: taskType === "pdf2md" ? "conversion" : "glossary",
        status: "queued",
        attempt: 1,
        progress: { completed: 0, total: 0, percent: 0 },
        message: taskType === "pdf2md" ? "PDF 已接收，正在提交转换任务" : "文档已接收，正在提交术语提取任务",
        error: null,
        createdAt,
        updatedAt: createdAt,
        heartbeatAt: createdAt,
      };

      const bytes = new Uint8Array(await file.arrayBuffer());
      await this.store.putJSON(`${key}.source.json`, {
        filename: originalName,
        contentType: file.type || "application/octet-stream",
        size: bytes.length,
        data: bytesToBase64(bytes),
      });
      await this.store.putJSON(this.taskFilename(key), task);

      await this.mutex.run(async () => {
        this.records.push({ id, key, clientId, createdAt, originalName });
        if (this.records.length > 2000) this.records = this.records.slice(-2000);
        await this.store.putJSON(INDEX_FILE, this.records);
      });

      try {
        await this.actions.dispatch({
          workflow: taskType === "pdf2md" ? "pdf2md.yml" : "glossary.yml",
          storageKey: key,
          attempt: task.attempt,
        });
      } catch (error) {
        const detail = `GitHub Actions 触发失败：${String(error)}`.slice(0, 3000);
        await this.updateTask(key, (current) => ({
          ...current,
          status: "failed",
          error: detail,
          message: "任务已保存，但无法触发 GitHub Actions",
        }));
        throw new Error(detail);
      }
      return task;
    } finally {
      this.creatingClients.delete(clientId);
    }
  }

  async confirmGlossary(id: string, value: unknown): Promise<Record<string, unknown>> {
    const record = await this.locate(id);
    return await this.mutex.run(async () => {
      const task = await this.readCurrentTask(record.key);
      if (!task) throw new Deno.errors.NotFound("Task not found");
      if (task.status !== "awaiting_confirmation" || task.phase !== "glossary") {
        throw new Error("当前任务尚未进入术语确认阶段");
      }
      const glossary = validateGlossary(value);
      await this.store.putJSON(`${record.key}.glossary.json`, glossary);
      const expectedAttempt = task.attempt;
      const updated = await this.updateTask(record.key, (current) => {
        if (
          current.attempt === expectedAttempt + 1 &&
          current.phase === "translation" &&
          current.glossaryStorageKey === `${record.key}.glossary.json`
        ) {
          // The previous conditional POST may have succeeded even if its
          // response was lost. Reuse the committed transition and dispatch it.
          return current;
        }
        if (
          current.attempt !== expectedAttempt ||
          current.status !== "awaiting_confirmation" ||
          current.phase !== "glossary"
        ) {
          throw new Error("任务状态已变化，请刷新后重新确认术语");
        }
        return {
          ...current,
          glossaryStorageKey: `${record.key}.glossary.json`,
          phase: "translation",
          status: "queued",
          attempt: current.attempt + 1,
          progress: { completed: 0, total: 0, percent: 0 },
          error: null,
          message: "术语表已确认，正在提交翻译任务",
          heartbeatAt: now(),
        };
      });
      try {
        await this.actions.dispatch({
          workflow: "translate.yml",
          storageKey: record.key,
          attempt: updated.attempt,
        });
      } catch (error) {
        const detail = `GitHub Actions 触发失败：${String(error)}`.slice(0, 3000);
        await this.updateTask(record.key, (current) => {
          if (current.attempt !== updated.attempt) return current;
          return {
            ...current,
            status: "failed",
            error: detail,
            message: "术语表已保存，但无法触发翻译工作流",
          };
        });
        throw new Error(detail);
      }
      return { ...updated };
    });
  }

  async retryTask(id: string, force = false): Promise<Record<string, unknown>> {
    const record = await this.locate(id);
    return await this.mutex.run(async () => {
      const task = await this.readCurrentTask(record.key);
      if (!task) throw new Deno.errors.NotFound("Task not found");
      const expectedAttempt = task.attempt;
      const updated = await this.updateTask(record.key, (current) => {
        if (
          current.attempt === expectedAttempt + 1 &&
          current.phase === task.phase &&
          (current.status === "queued" || current.status === "running")
        ) {
          // A conditional POST may have committed before its response was lost.
          return current;
        }
        if (current.attempt !== expectedAttempt) {
          throw new Error("任务已经被另一次恢复操作更新，请刷新状态");
        }
        if (
          current.status === "completed" ||
          current.status === "awaiting_confirmation" ||
          current.phase === "completed"
        ) {
          throw new Error("当前任务不需要重新运行");
        }
        if (current.status !== "failed" && !force) {
          const heartbeat = Date.parse(current.heartbeatAt || current.updatedAt);
          if (!Number.isFinite(heartbeat) || Date.now() - heartbeat < RETRY_AFTER_MS) {
            throw new Error("任务尚未超过 6 小时无进展阈值");
          }
        }
        return {
          ...current,
          attempt: current.attempt + 1,
          status: "queued",
          error: null,
          message: "正在重新提交任务；旧 Worker 将因 attempt 版本不匹配而自动退出",
          heartbeatAt: now(),
        };
      });
      const workflow = updated.taskType === "pdf2md" || updated.phase === "conversion"
        ? "pdf2md.yml"
        : updated.phase === "glossary" ? "glossary.yml" : "translate.yml";
      try {
        await this.actions.dispatch({
          workflow,
          storageKey: record.key,
          attempt: updated.attempt,
        });
      } catch (error) {
        const detail = `GitHub Actions 重新触发失败：${String(error)}`.slice(0, 3000);
        await this.updateTask(record.key, (current) => {
          if (current.attempt !== updated.attempt) return current;
          return {
            ...current,
            status: "failed",
            error: detail,
            message: "重新触发失败，请检查 GitHub PAT 和工作流权限",
          };
        });
        throw new Error(detail);
      }
      return { ...updated };
    });
  }

  async continueTranslation(id: string, form: Record<string, unknown>): Promise<Task> {
    const record = await this.locate(id);
    const clientId = String(form.clientId ?? "").trim();
    if (!clientId || clientId !== record.clientId) {
      throw new Error("当前浏览器无权继续此任务");
    }
    const sourceTask = await this.readCurrentTask(record.key);
    if (!sourceTask || sourceTask.taskType !== "pdf2md" || sourceTask.status !== "completed") {
      throw new Error("只有已完成的 PDF2MD 任务可以继续翻译");
    }

    const result = await this.getResult(id);
    if (!result.filename.toLowerCase().endsWith(".md")) {
      throw new Error("PDF2MD 结果不是 Markdown 文件");
    }
    const buffer = result.bytes.slice().buffer as ArrayBuffer;
    const file = new File([buffer], result.filename, { type: result.mime });
    const upload = new FormData();
    upload.set("file", file);
    upload.set("clientId", clientId);
    upload.set("taskType", "translation");
    upload.set("sourceLanguage", String(form.sourceLanguage ?? "自动检测"));
    upload.set("targetLanguage", String(form.targetLanguage ?? "简体中文"));
    return await this.createTask(file, upload);
  }

  async deleteTask(id: string, clientId: string): Promise<void> {
    this.assertInitialized();
    if (!/^[a-zA-Z0-9_-]{12,80}$/.test(clientId)) throw new Error("clientId 无效");

    await this.mutex.run(async () => {
      const record = this.records.find((item) => item.id === id);
      if (!record) throw new Deno.errors.NotFound("Task does not exist");
      if (record.clientId !== clientId) throw new Error("当前浏览器无权删除此任务");

      const task = await this.readCurrentTask(record.key, true);
      if (task && ACTIVE_STATUSES.has(task.status)) {
        throw new Error("任务正在执行，暂不能删除");
      }

      // Collect all object names first. If metadata cannot be read, keep the
      // index entry so the operation can be retried without losing references.
      const filenames = new Set<string>([
        this.taskFilename(record.key),
        `${record.key}.source.json`,
        `${record.key}.source.meta.json`,
        `${record.key}.glossary.json`,
        `${record.key}.progress.json`,
      ]);

      const sourceMeta = await this.store.getJSON<SourceMeta>(`${record.key}.source.meta.json`, true);
      if (sourceMeta && Number.isInteger(sourceMeta.chunkCount) && sourceMeta.chunkCount >= 0 && sourceMeta.chunkCount <= 100_000) {
        for (let index = 0; index < sourceMeta.chunkCount; index++) {
          filenames.add(`${record.key}.source.${index.toString().padStart(6, "0")}.b64`);
        }
      }
      const legacyProgress = await this.store.getJSON<{ completed?: number[] }>(
        `${record.key}.progress.json`,
        true,
      );
      for (const index of legacyProgress?.completed ?? []) {
        if (Number.isInteger(index) && index >= 0 && index < 100_000) {
          filenames.add(`${record.key}.segment.${index.toString().padStart(6, "0")}.txt`);
        }
      }

      if (task) {
        const attempts = Number.isInteger(task.attempt) ? Math.max(1, Math.min(task.attempt, 1000)) : 1;
        for (let attempt = 1; attempt <= attempts; attempt++) {
          filenames.add(this.attemptStateFilename(record.key, attempt));
          filenames.add(`${record.key}.glossary.${attempt}.json`);
          filenames.add(`${record.key}.translation.${attempt}.json`);
          filenames.add(`${record.key}.result.${attempt}.json`);
        }

        if (typeof task.glossaryStorageKey === "string") filenames.add(task.glossaryStorageKey);

        const resultKeys = new Set<string>([`${record.key}.result`]);
        for (let attempt = 1; attempt <= attempts; attempt++) {
          resultKeys.add(`${record.key}.result.${attempt}`);
        }
        if (typeof task.resultStorageKey === "string" &&
            task.resultStorageKey.startsWith(`${record.key}.result.`)) {
          resultKeys.add(task.resultStorageKey);
        }
        for (const resultKey of resultKeys) {
          const metaFilename = `${resultKey}.meta.json`;
          filenames.add(metaFilename);
          const resultMeta = await this.store.getJSON<{ chunkCount: number }>(metaFilename, true);
          if (resultMeta && Number.isInteger(resultMeta.chunkCount) && resultMeta.chunkCount >= 0 && resultMeta.chunkCount <= 100_000) {
            for (let index = 0; index < resultMeta.chunkCount; index++) {
              filenames.add(`${resultKey}.${index.toString().padStart(6, "0")}.b64`);
            }
          }
        }
      }

      for (const filename of filenames) await this.store.deleteFile(filename);

      const remainingRecords = this.records.filter((item) => item.id !== id);
      await this.store.putJSON(INDEX_FILE, remainingRecords);
      this.records = remainingRecords;
    });
  }

  async getResult(id: string): Promise<{ bytes: Uint8Array; filename: string; mime: string }> {
    const record = await this.locate(id);
    const task = await this.readCurrentTask(record.key);
    if (!task || task.status !== "completed") throw new Error("任务结果尚未生成");

    const storedKey = typeof task.resultStorageKey === "string" &&
        task.resultStorageKey.startsWith(`${record.key}.result.`)
      ? task.resultStorageKey
      : "";
    if (storedKey.endsWith(".json")) {
      const stored = await this.store.getJSON<{
        filename: string;
        mime: string;
        size: number;
        data: string;
      }>(storedKey, true);
      if (!stored) throw new Error("结果文件不存在");
      const bytes = base64ToBytes(stored.data);
      if (bytes.length !== stored.size) {
        throw new Error(`结果大小校验失败：${bytes.length} != ${stored.size}`);
      }
      return { bytes, filename: stored.filename, mime: stored.mime };
    }

    // Legacy result reader for existing chunked tasks.
    const resultKey = storedKey || `${record.key}.result`;
    const meta = await this.store.getJSON<{
      filename: string;
      mime: string;
      size: number;
      chunkCount: number;
    }>(`${resultKey}.meta.json`);
    if (!meta) throw new Error("结果文件元数据不存在");
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (let index = 0; index < meta.chunkCount; index++) {
      const encoded = await this.store.getText(`${resultKey}.${index.toString().padStart(6, "0")}.b64`);
      if (encoded === null) throw new Error(`结果文件分块 ${index} 不存在`);
      const bytes = base64ToBytes(encoded);
      chunks.push(bytes);
      total += bytes.length;
    }
    if (total !== meta.size) throw new Error(`结果大小校验失败：${total} != ${meta.size}`);
    const output = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      output.set(chunk, offset);
      offset += chunk.length;
    }
    return { bytes: output, filename: meta.filename, mime: meta.mime };
  }

  async monitorStaleTasks(): Promise<void> {
    if (!this.initialized) return;
    const candidates = this.records.slice(-200);
    for (const record of candidates) {
      try {
        const task = await this.readCurrentTask(record.key, true);
        if (!task || !ACTIVE_STATUSES.has(task.status)) continue;
        const heartbeat = Date.parse(task.heartbeatAt || task.updatedAt);
        if (Number.isFinite(heartbeat) && Date.now() - heartbeat >= RETRY_AFTER_MS) {
          console.warn(`Task ${record.id} is stale; dispatching a fenced retry`);
          await this.retryTask(record.id, false);
        }
      } catch (error) {
        console.warn(`Stale-task monitor skipped ${record.id}:`, error);
      }
    }
  }
}
