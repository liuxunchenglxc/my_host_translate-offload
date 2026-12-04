export interface WorkflowDispatch {
  workflow: "glossary.yml" | "translate.yml" | "pdf2md.yml";
  storageKey: string;
  attempt: number;
}

export class GitHubActions {
  constructor(
    private readonly owner: string,
    private readonly repo: string,
    private readonly ref: string,
    private readonly token: string,
  ) {
    if (!owner || !repo || !token) {
      throw new Error("GITHUB_OWNER, GITHUB_REPO and GITHUB_PAT are required");
    }
  }

  async dispatch(input: WorkflowDispatch): Promise<void> {
    const url = `https://api.github.com/repos/${encodeURIComponent(this.owner)}/${encodeURIComponent(this.repo)}/actions/workflows/${input.workflow}/dispatches`;
    const response = await fetch(url, {
      method: "POST",
      headers: {
        "Accept": "application/vnd.github+json",
        "Authorization": `Bearer ${this.token}`,
        "X-GitHub-Api-Version": "2022-11-28",
        "Content-Type": "application/json",
        "User-Agent": "OffloadTranslate-Server/1.0",
      },
      body: JSON.stringify({
        ref: this.ref,
        inputs: {
          storage_key: input.storageKey,
          attempt: String(input.attempt),
        },
      }),
      signal: AbortSignal.timeout(30_000),
    });
    if (response.status !== 204) {
      const detail = await response.text().catch(() => "");
      throw new Error(`GitHub workflow dispatch failed (${response.status}): ${detail}`);
    }
  }
}
