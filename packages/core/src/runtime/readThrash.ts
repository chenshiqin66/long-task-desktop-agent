export const READ_THRASH_WARN_AT = 3;
export const READ_THRASH_STOP_AT = 5;

export interface ThrashStop {
  code: "read_thrash";
  note: string;
  path: string;
  reads: number;
  firstReadStep: number | null;
}

export interface ThrashDecision {
  warn?: string;
  warnReads?: number;
  warnFirstReadStep?: number | null;
  stop?: ThrashStop;
}

export interface ReadThrashDetector {
  /** Every attempt counts, including guard refusals and repeatedRead suppression. */
  beforeRead(input: { key: string; path: string; step: number }): ThrashDecision;
  /** A key clears that path; no key clears every path (a subagent is a strategy switch). */
  onProgress(key?: string): void;
  resetTurn(): void;
}

export function createReadThrashDetector(): ReadThrashDetector {
  const counts = new Map<string, number>();
  const firstSteps = new Map<string, number>();
  const warned = new Set<string>();

  return {
    beforeRead(input) {
      const reads = (counts.get(input.key) ?? 0) + 1;
      counts.set(input.key, reads);
      if (!firstSteps.has(input.key)) firstSteps.set(input.key, input.step);
      const firstReadStep = firstSteps.get(input.key) ?? null;
      if (reads >= READ_THRASH_STOP_AT) {
        return {
          stop: {
            code: "read_thrash",
            note: `同一路径已读 ${reads} 次且没有进展。已停止本轮。\n请改用 explore/worker、脚本，或把结论写入文件后继续。`,
            path: input.path,
            reads,
            firstReadStep,
          },
        };
      }
      if (reads >= READ_THRASH_WARN_AT && !warned.has(input.key)) {
        warned.add(input.key);
        return {
          warn: `你在重复读同一路径（${input.path}，第 ${reads} 次）。\n请派 explore、跑脚本，或把结论写进笔记；重复读取不会让内容留在上下文里。`,
          warnReads: reads,
          warnFirstReadStep: firstReadStep,
        };
      }
      return {};
    },
    onProgress(key) {
      if (key) {
        counts.delete(key);
        firstSteps.delete(key);
        warned.delete(key);
        return;
      }
      counts.clear();
      firstSteps.clear();
      warned.clear();
    },
    resetTurn() {
      counts.clear();
      firstSteps.clear();
      warned.clear();
    },
  };
}
