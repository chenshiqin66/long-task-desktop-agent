import { lstat, realpath } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, normalize, relative, resolve, sep } from "node:path";
import { isPathInside } from "./pathSandbox.js";

export type RootKind = "workspace" | "additional";

export interface PathRoot {
  path: string;
  kind: RootKind;
  read: true;
  write: boolean;
}

export interface ResolvedPath {
  abs: string;
  real: string;
  root: PathRoot;
  displayPath: string;
}

export interface PathPolicy {
  roots: readonly PathRoot[];
  resolveExisting(input: string, opts?: { forWrite?: boolean }): Promise<ResolvedPath | { error: string }>;
  resolveWritable(input: string): Promise<ResolvedPath | { error: string }>;
}

function toDisplayPath(rootPath: string, real: string): string {
  const rel = relative(rootPath, real);
  if (rel === "") return ".";
  return rel.split(sep).join("/");
}

function isError(value: ResolvedPath | { error: string }): value is { error: string } {
  return "error" in value;
}

async function resolveAgainstRoot(
  root: PathRoot,
  input: string,
  opts: { forWrite: boolean },
): Promise<ResolvedPath | { error: string }> {
  let realRoot: string;
  try {
    realRoot = await realpath(root.path);
  } catch {
    return { error: `Path is outside the allowed root: ${input}` };
  }

  const candidate = isAbsolute(input) ? resolve(input) : resolve(realRoot, normalize(input));
  const matched: PathRoot = { ...root, path: realRoot };

  if (opts.forWrite) {
    let exists = false;
    let isLink = false;
    try {
      const st = await lstat(candidate);
      exists = true;
      isLink = st.isSymbolicLink();
    } catch {
      exists = false;
    }
    if (isLink) {
      return { error: "Refusing to write a symlink target" };
    }

    let real: string;
    if (exists) {
      try {
        real = await realpath(candidate);
      } catch {
        return { error: `Path is outside the allowed root: ${input}` };
      }
    } else {
      const parent = dirname(candidate);
      let realParent: string;
      try {
        realParent = await realpath(parent);
      } catch {
        return { error: `Path is outside the allowed root: ${input}` };
      }
      if (!isPathInside(realRoot, realParent)) {
        return { error: `Path is outside the allowed root: ${input}` };
      }
      real = join(realParent, basename(candidate));
    }

    if (!isPathInside(realRoot, real)) {
      return { error: `Path is outside the allowed root: ${input}` };
    }
    return { abs: candidate, real, root: matched, displayPath: toDisplayPath(realRoot, real) };
  }

  let real: string;
  try {
    real = await realpath(candidate);
  } catch {
    return { error: `Path is outside the allowed root: ${input}` };
  }
  if (!isPathInside(realRoot, real)) {
    return { error: `Path is outside the allowed root: ${input}` };
  }
  return { abs: candidate, real, root: matched, displayPath: toDisplayPath(realRoot, real) };
}

export async function resolveWithinRoot(
  root: string,
  input: string,
  opts: { forWrite: boolean },
): Promise<ResolvedPath | { error: string }> {
  const synthetic: PathRoot = { path: resolve(root), kind: "workspace", read: true, write: true };
  return resolveAgainstRoot(synthetic, input, opts);
}

export function createPathPolicy(opts: {
  workspacePath: string;
  additionalRoots?: readonly { path: string; write?: boolean }[];
}): PathPolicy {
  const roots: PathRoot[] = [
    { path: resolve(opts.workspacePath), kind: "workspace", read: true, write: true },
    ...(opts.additionalRoots ?? []).map((item) => ({
      path: resolve(item.path),
      kind: "additional" as const,
      read: true as const,
      write: Boolean(item.write),
    })),
  ];

  async function resolveFromRoots(
    input: string,
    resolveOpts: { forWrite: boolean },
  ): Promise<ResolvedPath | { error: string }> {
    let fallback: { error: string } | null = null;
    for (const root of roots) {
      const result = await resolveAgainstRoot(root, input, resolveOpts);
      if (isError(result)) {
        fallback ??= result;
        continue;
      }
      if (resolveOpts.forWrite && !root.write) {
        return { error: "Path is read-only" };
      }
      return result;
    }
    return fallback ?? { error: `Path is outside the allowed root: ${input}` };
  }

  return {
    roots,
    resolveExisting(input, resolveOpts) {
      return resolveFromRoots(input, { forWrite: resolveOpts?.forWrite ?? false });
    },
    resolveWritable(input) {
      return resolveFromRoots(input, { forWrite: true });
    },
  };
}
