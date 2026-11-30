import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

export interface SummaryRecord {
  sessionId: string;
  text: string;
  sourceTurnIds: string[];
  tokens: number;
  model: string;
  promptVersion: string;
  createdAt: string;
}

export interface SummaryStore {
  loadLatest(sessionId: string): Promise<SummaryRecord | null>;
  save(record: SummaryRecord): Promise<void>;
}

export function createSummaryStore(workspacePath: string, sessionId?: string): SummaryStore {
  return {
    async loadLatest(id: string): Promise<SummaryRecord | null> {
      const dir = summariesDir(workspacePath, id);
      const index = await latestIndex(dir);
      if (index == null) return null;
      const raw = await readFile(join(dir, `${index}.json`), "utf8");
      return parseRecord(raw);
    },
    async save(record: SummaryRecord): Promise<void> {
      const id = record.sessionId || sessionId || "";
      const dir = summariesDir(workspacePath, id);
      await mkdir(dir, { recursive: true });
      const next = (await latestIndex(dir) ?? 0) + 1;
      const body: SummaryRecord = { ...record, sessionId: id };
      await writeFile(join(dir, `${next}.json`), JSON.stringify(body, null, 2), "utf8");
    },
  };
}

function summariesDir(workspacePath: string, sessionId: string): string {
  return join(workspacePath, ".agent", "sessions", sessionId, "summaries");
}

async function latestIndex(dir: string): Promise<number | null> {
  let names: string[];
  try {
    names = await readdir(dir);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
  let max = 0;
  let found = false;
  for (const name of names) {
    const match = /^(\d+)\.json$/.exec(name);
    if (!match) continue;
    found = true;
    max = Math.max(max, Number(match[1]));
  }
  return found ? max : null;
}

function parseRecord(raw: string): SummaryRecord {
  const value = JSON.parse(raw) as Partial<SummaryRecord>;
  return {
    sessionId: String(value.sessionId ?? ""),
    text: String(value.text ?? ""),
    sourceTurnIds: Array.isArray(value.sourceTurnIds) ? value.sourceTurnIds.map(String) : [],
    tokens: Number(value.tokens) || 0,
    model: String(value.model ?? ""),
    promptVersion: String(value.promptVersion ?? ""),
    createdAt: String(value.createdAt ?? ""),
  };
}
