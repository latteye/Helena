import type {
  DiffFileEntry,
  DiffFileStatus,
  DiffHunk,
  DiffLine,
  DiffMode,
} from "../../types";
import { escapeHtml, highlightLines } from "../../lib/syntax";

export type CommentSide = "new" | "old" | "full";

export interface ReviewComment {
  id: string;
  repoName: string;
  repoPath: string;
  filePath: string;
  side: CommentSide;
  lineNumber: number;
  endLine?: number;
  lineContent: string;
  body: string;
  createdAt: number;
}

export interface DraftAnchor {
  side: CommentSide;
  lineNumber: number;
  endLine?: number;
  lineContent: string;
  editingId?: string;
}

export interface ExpandedContextLine {
  oldLine: number | null;
  newLine: number;
  text: string;
  html: string;
}

export interface FileTreeDirNode {
  kind: "dir";
  name: string;
  fullPath: string;
  fileCount: number;
  children: FileTreeNode[];
}

export interface FileTreeFileNode {
  kind: "file";
  name: string;
  file: DiffFileEntry;
}

export type FileTreeNode = FileTreeDirNode | FileTreeFileNode;

export function formatLineRange(start: number, end?: number): string {
  return end && end > start ? `L${start}-L${end}` : `L${start}`;
}

export function buildFileTree(files: DiffFileEntry[]): FileTreeNode[] {
  interface MutableDir {
    name: string;
    fullPath: string;
    dirs: Map<string, MutableDir>;
    files: DiffFileEntry[];
  }
  const root: MutableDir = {
    name: "",
    fullPath: "",
    dirs: new Map(),
    files: [],
  };
  for (const f of files) {
    const parts = f.path.split("/").filter(Boolean);
    let cur = root;
    for (let i = 0; i < parts.length - 1; i++) {
      const seg = parts[i];
      const nextPath = cur.fullPath ? `${cur.fullPath}/${seg}` : seg;
      let child = cur.dirs.get(seg);
      if (!child) {
        child = { name: seg, fullPath: nextPath, dirs: new Map(), files: [] };
        cur.dirs.set(seg, child);
      }
      cur = child;
    }
    cur.files.push(f);
  }

  const finalize = (dir: MutableDir): FileTreeNode[] => {
    const out: FileTreeNode[] = [];
    const sortedDirs = Array.from(dir.dirs.values()).sort((a, b) =>
      a.name.localeCompare(b.name),
    );
    for (const d of sortedDirs) {
      // Collapse single-child folder chains (e.g., src/components/ui)
      let compactName = d.name;
      let cur = d;
      while (cur.files.length === 0 && cur.dirs.size === 1) {
        const only = Array.from(cur.dirs.values())[0];
        compactName = `${compactName}/${only.name}`;
        cur = only;
      }
      const children = finalize(cur);
      const fileCount = children.reduce(
        (acc, n) => acc + (n.kind === "file" ? 1 : n.fileCount),
        0,
      );
      out.push({
        kind: "dir",
        name: compactName,
        fullPath: cur.fullPath,
        fileCount,
        children,
      });
    }
    const sortedFiles = [...dir.files].sort((a, b) =>
      a.path.localeCompare(b.path),
    );
    for (const f of sortedFiles) {
      const { file } = splitDirAndFile(f.path);
      out.push({ kind: "file", name: file, file: f });
    }
    return out;
  };

  return finalize(root);
}

export interface SplitRow {
  left: DiffLine | null;
  leftHtml: string;
  right: DiffLine | null;
  rightHtml: string;
}

export function highlightHunkLines(
  hunk: DiffHunk,
  lang: string | null,
): string[] {
  if (!lang) {
    return hunk.lines.map((l) => escapeHtml(l.content));
  }
  const oldIndices: number[] = [];
  const oldTexts: string[] = [];
  const newIndices: number[] = [];
  const newTexts: string[] = [];
  hunk.lines.forEach((l, idx) => {
    if (l.kind === "del" || l.kind === "context") {
      oldIndices.push(idx);
      oldTexts.push(l.content);
    }
    if (l.kind === "add" || l.kind === "context") {
      newIndices.push(idx);
      newTexts.push(l.content);
    }
  });
  const oldHighlighted = highlightLines(oldTexts, lang);
  const newHighlighted = highlightLines(newTexts, lang);
  const out = new Array<string>(hunk.lines.length);
  oldIndices.forEach((lineIdx, k) => {
    out[lineIdx] =
      oldHighlighted[k] ?? escapeHtml(hunk.lines[lineIdx].content);
  });
  newIndices.forEach((lineIdx, k) => {
    // Prefer new-side highlight for context & add lines
    out[lineIdx] =
      newHighlighted[k] ?? escapeHtml(hunk.lines[lineIdx].content);
  });
  return out;
}

export function buildSplitRows(
  lines: DiffLine[],
  htmlLines: string[],
): SplitRow[] {
  const rows: SplitRow[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (line.kind === "context") {
      const html = htmlLines[i] ?? escapeHtml(line.content);
      rows.push({ left: line, leftHtml: html, right: line, rightHtml: html });
      i += 1;
      continue;
    }
    const dels: Array<{ line: DiffLine; html: string }> = [];
    const adds: Array<{ line: DiffLine; html: string }> = [];
    while (i < lines.length && lines[i].kind === "del") {
      dels.push({
        line: lines[i],
        html: htmlLines[i] ?? escapeHtml(lines[i].content),
      });
      i += 1;
    }
    while (i < lines.length && lines[i].kind === "add") {
      adds.push({
        line: lines[i],
        html: htmlLines[i] ?? escapeHtml(lines[i].content),
      });
      i += 1;
    }
    const len = Math.max(dels.length, adds.length);
    for (let k = 0; k < len; k += 1) {
      rows.push({
        left: dels[k]?.line ?? null,
        leftHtml: dels[k]?.html ?? "",
        right: adds[k]?.line ?? null,
        rightHtml: adds[k]?.html ?? "",
      });
    }
  }
  return rows;
}

export function commentsStorageKey(projectId: string) {
  return `helena.reviewComments.v1:${projectId}`;
}

export function loadStoredComments(projectId: string): ReviewComment[] {
  try {
    const raw = localStorage.getItem(commentsStorageKey(projectId));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function statusBadgeMeta(status: DiffFileStatus): {
  label: string;
  cls: string;
} {
  switch (status) {
    case "added":
      return {
        label: "A",
        cls: "border-emerald-500/40 bg-emerald-950/60 text-emerald-300",
      };
    case "modified":
      return {
        label: "M",
        cls: "border-amber-500/40 bg-amber-950/60 text-amber-300",
      };
    case "deleted":
      return {
        label: "D",
        cls: "border-rose-500/40 bg-rose-950/60 text-rose-300",
      };
    case "renamed":
      return {
        label: "R",
        cls: "border-indigo-500/40 bg-indigo-950/70 text-indigo-300",
      };
    case "untracked":
      return {
        label: "?",
        cls: "border-sky-500/40 bg-sky-950/60 text-sky-300",
      };
  }
}

export function splitDirAndFile(path: string): { dir: string; file: string } {
  const idx = path.lastIndexOf("/");
  if (idx === -1) return { dir: "", file: path };
  return { dir: path.slice(0, idx), file: path.slice(idx + 1) };
}

export function reviewedStorageKey(
  repoPath: string,
  mode: DiffMode,
  baseRef: string,
) {
  return `helena.reviewed:${repoPath}:${mode}:${baseRef}`;
}
