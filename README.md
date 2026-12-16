# OffloadTranslate · Deno control plane

Standalone Deno control-plane application for document translation and PDF-to-Markdown conversion. It serves the browser UI, stores task/source metadata through PersonalStorage, dispatches GitHub Actions workflows, merges attempt-scoped worker state, and recovers stale jobs. Model inference and PDF conversion run in GitHub Actions, not in this server.

## Features

- Document translation: TXT, Markdown, DOCX and the existing text-extraction-only PDF path.
- PDF2MD: a separate workflow using the established `pymupdf4llm.to_markdown(path, footer=False, header=False, embed_images=False)` call. PyMuPDF4LLM retains its default automatic OCR behavior.
- PDF2MD Markdown preview and download.
- Continue translation directly from a completed PDF2MD result. The server reuses the Markdown bytes already in PersonalStorage; the browser does not download and re-upload the file.
- Shared recent-task list with complete task-data deletion, attempt fencing, six-hour stale-task recovery and 40 KiB Base64 storage chunks.
- Native Deno frontend bundle with `deno bundle --platform=browser --minify`. No Node/Vite build chain is used.

## Requirements

- Deno 2.9.8 (the supplied Dockerfile uses `denoland/deno:2.9.8`).
- A reachable PersonalStorage service implementing `GET/POST/DELETE /store/{filename}?token=...`. DELETE must remove the named object and return 404 when it does not exist.
- A GitHub fine-grained PAT with Actions read/write access to the worker repository.
- The worker repository must contain `pdf2md.yml` before the PDF2MD feature is used. Merge [PR #2](https://github.com/liuxunchenglxc/my_translate_offload/pull/2) or point `GITHUB_REF` at the branch containing that workflow.

## Configure

Copy `.env.example` to `.env` and set real credentials:

```sh
cp .env.example .env
```

Required variables:

| Variable | Purpose |
|---|---|
| `APP_API_TOKEN` | Browser login token; at least 32 characters |
| `PERSONALSTORE_URL` | PersonalStorage service URL |
| `PERSONALSTORE_TOKEN` | PersonalStorage API token |
| `GITHUB_OWNER` | Worker repository owner |
| `GITHUB_REPO` | Worker repository name |
| `GITHUB_REF` | Branch containing the workflows |
| `GITHUB_PAT` | PAT with Actions dispatch permissions |

Generate an application token with `openssl rand -hex 32`. Keep `.env` private. Do not commit or distribute it.

Optional variables: `HOST`, `PORT`, `APP_BASE_PATH`, and `MAX_UPLOAD_BYTES` (default 20 MiB).

## Run locally

```sh
deno task check
deno task start
```

`deno task start` runs the existing `build.ts` through Deno's native bundler with `--platform=browser --minify`, emits `public/app.bundle.js` and `public/app.bundle.css`, then starts the server with `.env`. The frontend imports its stylesheet directly; no separate bundler is introduced.

For a deployment without `.env` file loading, run `deno task build` and `deno task serve` after injecting the environment variables.

## Run in a container

```sh
docker build -t offload-translate-server .
docker run --rm -p 8000:8000 --env-file .env offload-translate-server
```

The Docker build runs the existing Deno build task. Runtime credentials are injected by Docker. Put the service behind HTTPS using Caddy or another reverse proxy. For a path prefix, set `APP_BASE_PATH` and preserve that prefix in the proxy.

## Task flow

### Translation

1. The browser uploads a document and the Deno server stores the source in 40 KiB Base64 chunks.
2. Deno writes the server-owned task record and dispatches `glossary.yml`.
3. The worker extracts a glossary; the user reviews and confirms it.
4. Deno increments `attempt` and dispatches `translate.yml`.
5. The worker stores translated segments and the final result in PersonalStorage.

### PDF2MD

1. The browser uploads a PDF using the dedicated PDF2MD view.
2. Deno stores the source using the same chunk format, creates a task with `taskType: pdf2md` and `phase: conversion`, and dispatches `pdf2md.yml`.
3. `worker/pdf2md_worker.py` invokes the original PyMuPDF4LLM conversion call without a custom OCR callback or OCR override.
4. The worker saves `<source-stem>.md` in the attempt-scoped result namespace.
5. The user can preview or download the Markdown, or continue to translation.

When continuing to translation, Deno reads the completed Markdown result directly from PersonalStorage and submits those bytes as a normal `.md` translation task. The original PDF translation path in `worker/document.py` is unchanged.

## Storage and fencing

Deno owns `<key>.task.json`. A worker writes `<key>.attempt.<n>.state.json`; the API merges only the sidecar for the current attempt. This avoids relying on a non-atomic GET/POST pair for attempt fencing. Source/result data is stored in 40 KiB Base64 chunks to keep individual PersonalStorage JSON requests small. The same storage and fencing conventions apply to PDF2MD and translation tasks.

The server-side watchdog runs every five minutes and re-dispatches active tasks after six hours without a heartbeat. Old workers exit when their attempt no longer matches the server-owned task record.

Task history entries can be deleted individually. Deletion removes the task index entry, task record, attempt sidecars, source chunks, glossary, and result chunks from PersonalStorage. Running tasks cannot be deleted; finish or fail the task first. The browser confirms the destructive action before requesting deletion.

## Notes

- A browser client may have one active task at a time, regardless of task type.
- Direct PDF translation remains the existing PyPDF text-extraction path. Use PDF2MD for the PyMuPDF4LLM automatic OCR and Markdown conversion pipeline.
- `public/app.bundle.js` and `public/app.bundle.css` are generated files and are intentionally excluded from source control. Build them with `deno task build`.
