import React, { useEffect, useId, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Check,
  Code2,
  Columns2,
  Copy,
  Download,
  Eye,
  GitFork,
  Maximize2,
  RefreshCw,
  Sparkles,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { displayLanguageLabel, highlightCodeBlock } from "../lib/syntax";
import { copyTextToClipboard } from "../utils/clipboard";

type BlockNode =
  | { type: "heading"; level: number; text: string }
  | { type: "paragraph"; text: string }
  | {
      type: "code";
      lang: string;
      code: string;
      unclosed: boolean;
      renderAsHtml: boolean;
      renderAsMermaid: boolean;
    }
  | {
      type: "list";
      ordered: boolean;
      items: Array<{ text: string; checked?: boolean }>;
    }
  | {
      type: "table";
      headers: string[];
      alignments: Array<"left" | "center" | "right">;
      rows: string[][];
    }
  | { type: "blockquote"; lines: string[] }
  | { type: "hr" };

const HTML_LANGS = new Set(["html", "htm", "svg", "html-preview", "xhtml"]);
const MERMAID_LANGS = new Set(["mermaid", "mmd"]);

function isHtmlLang(lang: string): boolean {
  return HTML_LANGS.has(lang.trim().toLowerCase());
}

function isMermaidLang(lang: string): boolean {
  return MERMAID_LANGS.has(lang.trim().toLowerCase());
}

function splitTableRow(line: string): string[] {
  let trimmed = line.trim();
  if (trimmed.startsWith("|")) trimmed = trimmed.slice(1);
  if (trimmed.endsWith("|")) trimmed = trimmed.slice(0, -1);
  const cells: string[] = [];
  let current = "";
  let escaped = false;
  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed[i];
    if (escaped) {
      current += ch;
      escaped = false;
      continue;
    }
    if (ch === "\\") {
      escaped = true;
      continue;
    }
    if (ch === "|") {
      cells.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }
  cells.push(current.trim());
  return cells;
}

function parseTableDivider(
  line: string,
): Array<"left" | "center" | "right"> | null {
  if (!line.includes("|") && !line.includes("-")) return null;
  const cells = splitTableRow(line);
  if (cells.length === 0) return null;
  const aligns: Array<"left" | "center" | "right"> = [];
  for (const cell of cells) {
    if (!/^:?-{2,}:?$/.test(cell)) return null;
    if (cell.startsWith(":") && cell.endsWith(":")) aligns.push("center");
    else if (cell.endsWith(":")) aligns.push("right");
    else aligns.push("left");
  }
  return aligns;
}

function parseMarkdownBlocks(raw: string): BlockNode[] {
  const normalized = raw.replace(/\r\n/g, "\n");
  const lines = normalized.split("\n");
  const blocks: BlockNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (trimmed === "") {
      i += 1;
      continue;
    }

    // 1. Fenced code block (``` or ~~~), including unclosed streaming fences.
    // Per CommonMark, backtick fence info strings cannot contain backticks
    // (which avoids mistaking inline ```code``` on a single line for an unclosed fence).
    const fenceMatch = line.match(/^\s*(`{3,}|~{3,})([^\n]*)$/);
    const isValidFence =
      fenceMatch !== null &&
      !(fenceMatch[1][0] === "`" && fenceMatch[2].includes("`"));
    if (isValidFence && fenceMatch) {
      const fence = fenceMatch[1];
      const fenceChar = fence[0];
      const fenceLen = fence.length;
      const lang = (fenceMatch[2].trim().split(/\s+/)[0] || "").trim();
      const codeLines: string[] = [];
      let unclosed = true;
      i += 1;
      while (i < lines.length) {
        const closeRe = new RegExp(`^\\s*${fenceChar}{${fenceLen},}\\s*$`);
        if (closeRe.test(lines[i])) {
          unclosed = false;
          i += 1;
          break;
        }
        codeLines.push(lines[i]);
        i += 1;
      }
      blocks.push({
        type: "code",
        lang,
        code: codeLines.join("\n"),
        unclosed,
        renderAsHtml: isHtmlLang(lang),
        renderAsMermaid: isMermaidLang(lang),
      });
      continue;
    }

    // 2. Standalone raw HTML / SVG document block in stream (without backticks).
    if (
      /^<!DOCTYPE\s+html\b[^>]*>\s*$/i.test(trimmed) ||
      /^<html(?:\s[^>]*)?>\s*$/i.test(trimmed) ||
      (/^<html(?:\s[^>]*)?>/i.test(trimmed) && /<\/html>/i.test(trimmed))
    ) {
      const htmlLines: string[] = [line];
      let unclosed = !/<\/html>/i.test(line);
      i += 1;
      while (unclosed && i < lines.length) {
        htmlLines.push(lines[i]);
        if (/<\/html>/i.test(lines[i])) {
          unclosed = false;
        }
        i += 1;
      }
      blocks.push({
        type: "code",
        lang: "html",
        code: htmlLines.join("\n"),
        unclosed,
        renderAsHtml: true,
        renderAsMermaid: false,
      });
      continue;
    }

    if (
      /^<svg(?:\s[^>]*)?>\s*$/i.test(trimmed) ||
      (/^<svg(?:\s[^>]*)?>/i.test(trimmed) && /<\/svg>/i.test(trimmed))
    ) {
      const svgLines: string[] = [line];
      let unclosed = !/<\/svg>/i.test(line);
      i += 1;
      while (unclosed && i < lines.length) {
        svgLines.push(lines[i]);
        if (/<\/svg>/i.test(lines[i])) {
          unclosed = false;
        }
        i += 1;
      }
      blocks.push({
        type: "code",
        lang: "svg",
        code: svgLines.join("\n"),
        unclosed,
        renderAsHtml: true,
        renderAsMermaid: false,
      });
      continue;
    }

    // 3. Horizontal rule
    if (/^([-*_])\1{2,}\s*$/.test(trimmed)) {
      blocks.push({ type: "hr" });
      i += 1;
      continue;
    }

    // 4. ATX Headings
    const headingMatch = line.match(/^\s*(#{1,6})\s+(.+?)\s*#*$/);
    if (headingMatch) {
      blocks.push({
        type: "heading",
        level: headingMatch[1].length,
        text: headingMatch[2],
      });
      i += 1;
      continue;
    }

    // 5. GFM Table
    if (
      line.includes("|") &&
      i + 1 < lines.length &&
      parseTableDivider(lines[i + 1]) !== null
    ) {
      const headers = splitTableRow(line);
      const alignments = parseTableDivider(lines[i + 1]) ?? [];
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i].trim() !== "" && lines[i].includes("|")) {
        rows.push(splitTableRow(lines[i]));
        i += 1;
      }
      blocks.push({ type: "table", headers, alignments, rows });
      continue;
    }

    // 6. Blockquote
    if (/^\s*>/.test(line)) {
      const quoteLines: string[] = [];
      while (i < lines.length && /^\s*>/.test(lines[i])) {
        quoteLines.push(lines[i].replace(/^\s*>\s?/, ""));
        i += 1;
      }
      blocks.push({ type: "blockquote", lines: quoteLines });
      continue;
    }

    // 7. Unordered / Task List
    if (/^\s*[-*+]\s+/.test(line)) {
      const items: Array<{ text: string; checked?: boolean }> = [];
      while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
        const body = lines[i].replace(/^\s*[-*+]\s+/, "");
        const taskMatch = body.match(/^\[( |x|X)\]\s+(.*)$/);
        if (taskMatch) {
          items.push({
            checked: taskMatch[1].toLowerCase() === "x",
            text: taskMatch[2],
          });
        } else {
          items.push({ text: body });
        }
        i += 1;
      }
      blocks.push({ type: "list", ordered: false, items });
      continue;
    }

    // 8. Ordered List
    if (/^\s*\d+\.\s+/.test(line)) {
      const items: Array<{ text: string }> = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        items.push({ text: lines[i].replace(/^\s*\d+\.\s+/, "") });
        i += 1;
      }
      blocks.push({ type: "list", ordered: true, items });
      continue;
    }

    // 9. Paragraph
    const paraLines: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() !== "" &&
      !/^\s*(`{3,}|~{3,})/.test(lines[i]) &&
      !/^\s*(#{1,6})\s+/.test(lines[i]) &&
      !/^\s*>/.test(lines[i]) &&
      !/^\s*[-*+]\s+/.test(lines[i]) &&
      !/^\s*\d+\.\s+/.test(lines[i]) &&
      !/^([-*_])\1{2,}\s*$/.test(lines[i].trim()) &&
      !/^<!DOCTYPE\s+html/i.test(lines[i].trim()) &&
      !/^<html[\s>]/i.test(lines[i].trim()) &&
      !/^<svg[\s>]/i.test(lines[i].trim())
    ) {
      if (
        lines[i].includes("|") &&
        i + 1 < lines.length &&
        parseTableDivider(lines[i + 1]) !== null
      ) {
        break;
      }
      paraLines.push(lines[i]);
      i += 1;
    }
    if (paraLines.length > 0) {
      blocks.push({ type: "paragraph", text: paraLines.join("\n") });
    } else {
      blocks.push({ type: "paragraph", text: line });
      i += 1;
    }
  }

  return blocks;
}

function renderInline(text: string): React.ReactNode[] {
  const nodes: React.ReactNode[] = [];
  // Match inline code, markdown link, bold, strikethrough, italic, or bare URL.
  const tokenRe =
    /(`[^`\n]+`)|(\[([^\]\n]+)\]\((https?:\/\/[^\s)]+|mailto:[^\s)]+)\))|(\*\*([^*\n]+)\*\*)|(~~([^~\n]+)~~)|(\*([^*\n]+)\*)|(https?:\/\/[^\s<>()]+)/g;

  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let key = 0;

  while ((match = tokenRe.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(text.slice(lastIndex, match.index));
    }

    if (match[1]) {
      nodes.push(
        <code
          key={key++}
          className="rounded border border-slate-700/80 bg-slate-800/90 px-1.5 py-0.5 font-mono text-[0.84em] text-indigo-300"
        >
          {match[1].slice(1, -1)}
        </code>,
      );
    } else if (match[2]) {
      nodes.push(
        <a
          key={key++}
          href={match[4]}
          target="_blank"
          rel="noreferrer noopener"
          className="text-indigo-400 underline decoration-indigo-500/50 underline-offset-2 hover:text-indigo-300"
        >
          {match[3]}
        </a>,
      );
    } else if (match[5]) {
      nodes.push(
        <strong key={key++} className="font-semibold text-slate-100">
          {renderInline(match[6])}
        </strong>,
      );
    } else if (match[7]) {
      nodes.push(
        <del key={key++} className="text-slate-400 line-through">
          {renderInline(match[8])}
        </del>,
      );
    } else if (match[9]) {
      nodes.push(
        <em key={key++} className="italic text-slate-200">
          {renderInline(match[10])}
        </em>,
      );
    } else if (match[11]) {
      nodes.push(
        <a
          key={key++}
          href={match[11]}
          target="_blank"
          rel="noreferrer noopener"
          className="text-indigo-400 underline decoration-indigo-500/50 underline-offset-2 hover:text-indigo-300 break-all"
        >
          {match[11]}
        </a>,
      );
    }

    lastIndex = tokenRe.lastIndex;
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }
  return nodes;
}

function readActiveThemeTokens() {
  if (typeof document === "undefined") {
    return {
      themeId: "helena-dark",
      base: "dark",
      canvas: "#0b0d12",
      sidebar: "#12151e",
      surface: "#1c2130",
      border: "#2a3145",
      text: "#f1f4fb",
      muted: "#9aa5c4",
      accent: "#525be8",
      accentFg: "#ffffff",
    };
  }
  const root = document.documentElement;
  const cs = getComputedStyle(root);
  const pick = (v: string, fallback: string) => cs.getPropertyValue(v).trim() || fallback;
  return {
    themeId: root.dataset.theme || "helena-dark",
    base: root.dataset.themeBase || "dark",
    canvas: pick("--helena-canvas", "#0b0d12"),
    sidebar: pick("--helena-sidebar", "#12151e"),
    surface: pick("--helena-surface", "#1c2130"),
    border: pick("--helena-border", "#2a3145"),
    text: pick("--helena-text", "#f1f4fb"),
    muted: pick("--helena-text-muted", "#9aa5c4"),
    accent: pick("--helena-accent", "#525be8"),
    accentFg: pick("--helena-accent-fg", "#ffffff"),
  };
}

function buildSandboxedSrcDoc(
  rawHtml: string,
  lang: string,
  nonce: string,
  tokens: ReturnType<typeof readActiveThemeTokens>,
): string {
  const baseStyle = `<style data-helena-base>
:root {
  color-scheme: ${tokens.base};
  --helena-canvas: ${tokens.canvas};
  --helena-sidebar: ${tokens.sidebar};
  --helena-surface: ${tokens.surface};
  --helena-border: ${tokens.border};
  --helena-text: ${tokens.text};
  --helena-text-muted: ${tokens.muted};
  --helena-accent: ${tokens.accent};
  --helena-accent-fg: ${tokens.accentFg};
}
* { box-sizing: border-box; }
html, body {
  margin: 0;
  padding: 0;
  background: ${tokens.sidebar};
  color: ${tokens.text};
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Inter, Roboto, sans-serif;
  font-size: 13.5px;
  line-height: 1.55;
}
body { padding: 14px 16px; }
a { color: ${tokens.accent}; }
table { border-collapse: collapse; width: 100%; }
th, td { border: 1px solid ${tokens.border}; padding: 6px 10px; text-align: left; }
th { background: ${tokens.surface}; }
svg { max-width: 100%; height: auto; }
</style>`;

  const resizeScript = `<script>
(function() {
  var nonce = ${JSON.stringify(nonce)};
  function postHeight() {
    var h = Math.max(
      document.documentElement ? document.documentElement.scrollHeight : 0,
      document.body ? document.body.scrollHeight : 0
    );
    window.parent.postMessage({ type: "helena-html-height", nonce: nonce, height: h }, "*");
  }
  window.addEventListener("load", postHeight);
  if (typeof ResizeObserver !== "undefined" && document.body) {
    new ResizeObserver(postHeight).observe(document.body);
  }
  setTimeout(postHeight, 40);
  setTimeout(postHeight, 220);
})();
</script>`;

  const sandboxCsp = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:;" />`;
  const headInject = `${sandboxCsp}${baseStyle}`;

  const trimmed = rawHtml.trim();
  if (lang.toLowerCase() === "svg" && !/<html(?:\s[^>]*)?>/i.test(trimmed)) {
    return `<!DOCTYPE html><html><head><meta charset="utf-8" />${headInject}</head><body style="display:flex;align-items:center;justify-content:center;">${trimmed}${resizeScript}</body></html>`;
  }

  if (/<html(?:\s[^>]*)?>/i.test(trimmed) || /^<!DOCTYPE\s+html/i.test(trimmed)) {
    let doc = trimmed;
    if (/<head(?:\s[^>]*)?>/i.test(doc)) {
      doc = doc.replace(/<head(\s[^>]*)?>/i, `<head$1>${headInject}`);
    } else if (/<html(?:\s[^>]*)?>/i.test(doc)) {
      doc = doc.replace(/<html(\s[^>]*)?>/i, `<html$1><head>${headInject}</head>`);
    } else {
      doc = `${headInject}${doc}`;
    }
    const bodyCloseMatches = Array.from(doc.matchAll(/<\/body\s*>/gi));
    const lastBodyClose = bodyCloseMatches[bodyCloseMatches.length - 1];
    if (lastBodyClose && typeof lastBodyClose.index === "number") {
      doc =
        doc.slice(0, lastBodyClose.index) +
        resizeScript +
        doc.slice(lastBodyClose.index);
    } else {
      doc = `${doc}${resizeScript}`;
    }
    return doc;
  }

  return `<!DOCTYPE html><html><head><meta charset="utf-8" />${headInject}</head><body>${trimmed}${resizeScript}</body></html>`;
}

function HtmlPreviewCard({
  code,
  lang,
  unclosed,
  themeEpoch,
}: {
  code: string;
  lang: string;
  unclosed: boolean;
  themeEpoch: number;
}) {
  const reactId = useId();
  const nonce = useMemo(
    () => `helena-${reactId.replace(/[^a-zA-Z0-9]/g, "")}`,
    [reactId],
  );
  const [viewMode, setViewMode] = useState<"preview" | "split" | "source">(
    unclosed ? "source" : "preview",
  );
  const [height, setHeight] = useState<number>(220);
  const [copied, setCopied] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [refreshTick, setRefreshTick] = useState(0);
  const wasUnclosedRef = useRef(unclosed);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);

  // Close fullscreen modal cleanly with Escape.
  useEffect(() => {
    if (!fullscreen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setFullscreen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [fullscreen]);

  const highlightedSource = useMemo(
    () => highlightCodeBlock(code, lang.toLowerCase() === "svg" ? "xml" : "html").html,
    [code, lang],
  );

  // When a streaming HTML block finishes closing, automatically flip to live preview!
  useEffect(() => {
    if (wasUnclosedRef.current && !unclosed) {
      setViewMode("preview");
    }
    wasUnclosedRef.current = unclosed;
  }, [unclosed]);

  useEffect(() => {
    const handler = (event: MessageEvent) => {
      if (
        !iframeRef.current?.contentWindow ||
        event.source !== iframeRef.current.contentWindow
      ) {
        return;
      }
      const data = event.data;
      if (
        data &&
        typeof data === "object" &&
        data.type === "helena-html-height" &&
        data.nonce === nonce &&
        typeof data.height === "number" &&
        Number.isFinite(data.height)
      ) {
        const clamped = Math.max(120, Math.min(640, Math.ceil(data.height) + 8));
        setHeight(clamped);
      }
    };
    window.addEventListener("message", handler);
    return () => window.removeEventListener("message", handler);
  }, [nonce]);

  const srcDoc = useMemo(() => {
    void themeEpoch;
    void refreshTick;
    return buildSandboxedSrcDoc(code, lang, nonce, readActiveThemeTokens());
  }, [code, lang, nonce, themeEpoch, refreshTick]);

  const handleCopy = () => {
    void copyTextToClipboard(code).then((ok) => {
      if (!ok) return;
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    });
  };

  const handleDownload = () => {
    const ext = lang.toLowerCase() === "svg" ? "svg" : "html";
    const blob = new Blob([code], {
      type: ext === "svg" ? "image/svg+xml" : "text/html;charset=utf-8",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `helena-preview.${ext}`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <>
      <div className="my-2.5 overflow-hidden rounded-xl border border-slate-700 bg-slate-900 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 bg-slate-950/70 px-3 py-1.5">
          <div className="flex items-center gap-2">
            <span className="inline-flex items-center gap-1 rounded-md border border-indigo-500/35 bg-indigo-950/70 px-2 py-0.5 text-[11px] font-medium text-indigo-300">
              <Sparkles className="h-3 w-3" />
              {lang.toUpperCase() || "HTML"}
            </span>
            {unclosed && (
              <span className="inline-flex items-center gap-1.5 text-[11px] text-amber-300">
                <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-amber-400" />
                Streaming...
              </span>
            )}
          </div>
          <div className="flex items-center gap-1">
            <div className="flex rounded-md border border-slate-700 bg-slate-900 p-0.5">
              <button
                type="button"
                onClick={() => setViewMode("preview")}
                className={`inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] font-medium transition ${
                  viewMode === "preview"
                    ? "bg-indigo-600 text-white"
                    : "text-slate-300 hover:text-slate-100"
                }`}
              >
                <Eye className="h-3 w-3" />
                Preview
              </button>
              <button
                type="button"
                onClick={() => setViewMode("split")}
                className={`inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] font-medium transition ${
                  viewMode === "split"
                    ? "bg-indigo-600 text-white"
                    : "text-slate-300 hover:text-slate-100"
                }`}
              >
                <Columns2 className="h-3 w-3" />
                Split
              </button>
              <button
                type="button"
                onClick={() => setViewMode("source")}
                className={`inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] font-medium transition ${
                  viewMode === "source"
                    ? "bg-indigo-600 text-white"
                    : "text-slate-300 hover:text-slate-100"
                }`}
              >
                <Code2 className="h-3 w-3" />
                Source
              </button>
            </div>
            {(viewMode === "preview" || viewMode === "split") && (
              <button
                type="button"
                onClick={() => setRefreshTick((t) => t + 1)}
                title="Reload preview"
                className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
              >
                <RefreshCw className="h-3.5 w-3.5" />
              </button>
            )}
            <button
              type="button"
              onClick={handleCopy}
              title="Copy HTML"
              className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
            >
              {copied ? (
                <Check className="h-3.5 w-3.5 text-emerald-400" />
              ) : (
                <Copy className="h-3.5 w-3.5" />
              )}
            </button>
            <button
              type="button"
              onClick={handleDownload}
              title="Download HTML"
              className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
            >
              <Download className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setFullscreen(true)}
              title="Expand fullscreen"
              className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
            >
              <Maximize2 className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        {viewMode === "preview" ? (
          <iframe
            ref={iframeRef}
            key={`${nonce}-${refreshTick}-${themeEpoch}`}
            title={`Sandboxed ${lang} preview`}
            sandbox="allow-scripts"
            srcDoc={srcDoc}
            style={{ height: `${height}px` }}
            className="block w-full border-0 bg-slate-900 transition-[height] duration-150"
          />
        ) : viewMode === "split" ? (
          <div className="grid grid-cols-1 divide-y divide-slate-800 md:grid-cols-2 md:divide-x md:divide-y-0">
            <pre className="max-h-[420px] overflow-auto bg-slate-950 p-3 font-mono text-xs leading-relaxed text-slate-200">
              <code dangerouslySetInnerHTML={{ __html: highlightedSource }} />
            </pre>
            <iframe
              ref={iframeRef}
              key={`${nonce}-split-${refreshTick}-${themeEpoch}`}
              title={`Sandboxed ${lang} split preview`}
              sandbox="allow-scripts"
              srcDoc={srcDoc}
              style={{ height: `${Math.max(height, 260)}px` }}
              className="block w-full border-0 bg-slate-900 transition-[height] duration-150"
            />
          </div>
        ) : (
          <pre className="max-h-96 overflow-auto bg-slate-950 p-3 font-mono text-xs leading-relaxed text-slate-200">
            <code dangerouslySetInnerHTML={{ __html: highlightedSource }} />
          </pre>
        )}
      </div>

      {fullscreen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-6 backdrop-blur-xs"
          onClick={() => setFullscreen(false)}
        >
          <div
            className="flex h-[86vh] w-[90vw] max-w-6xl flex-col overflow-hidden rounded-2xl border border-slate-700 bg-slate-900 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-slate-800 bg-slate-950 px-4 py-2.5">
              <div className="flex items-center gap-2 text-xs font-semibold text-slate-100">
                <Sparkles className="h-4 w-4 text-indigo-400" />
                Sandboxed {lang.toUpperCase()} Preview
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={handleDownload}
                  className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-800 px-2.5 py-1 text-xs text-slate-200 hover:bg-slate-700"
                >
                  <Download className="h-3.5 w-3.5" />
                  Download
                </button>
                <button
                  type="button"
                  onClick={() => setFullscreen(false)}
                  className="rounded-md p-1.5 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>
            <iframe
              title="Fullscreen sandboxed HTML preview"
              sandbox="allow-scripts"
              srcDoc={srcDoc}
              className="h-full w-full flex-1 border-0 bg-slate-900"
            />
          </div>
        </div>
      )}
    </>
  );
}

// Serialized Mermaid render queue so concurrent diagrams never race on theme config.
let mermaidRenderQueue: Promise<void> = Promise.resolve();
let mermaidRenderCounter = 0;

function enqueueMermaidRender(
  code: string,
  tokens: ReturnType<typeof readActiveThemeTokens>,
): Promise<string> {
  const run = async (): Promise<string> => {
    const mod = await import("mermaid");
    const mermaid = mod.default;
    const isDark = tokens.base !== "light";
    mermaid.initialize({
      startOnLoad: false,
      securityLevel: "strict",
      theme: "base",
      fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Inter, sans-serif',
      themeVariables: {
        darkMode: isDark,
        background: tokens.sidebar,
        mainBkg: tokens.surface,
        primaryColor: tokens.surface,
        primaryTextColor: tokens.text,
        primaryBorderColor: tokens.accent,
        secondaryColor: tokens.sidebar,
        secondaryTextColor: tokens.text,
        secondaryBorderColor: tokens.border,
        tertiaryColor: tokens.canvas,
        tertiaryTextColor: tokens.text,
        tertiaryBorderColor: tokens.border,
        lineColor: tokens.muted,
        textColor: tokens.text,
        nodeBorder: tokens.accent,
        clusterBkg: tokens.canvas,
        clusterBorder: tokens.border,
        edgeLabelBackground: tokens.sidebar,
        actorBkg: tokens.surface,
        actorBorder: tokens.accent,
        actorTextColor: tokens.text,
        signalColor: tokens.text,
        signalTextColor: tokens.text,
        labelBoxBkgColor: tokens.surface,
        labelBoxBorderColor: tokens.border,
        labelTextColor: tokens.text,
        noteBkgColor: tokens.surface,
        noteBorderColor: tokens.accent,
        noteTextColor: tokens.text,
      },
    });
    mermaidRenderCounter += 1;
    const id = `helena-mmd-${mermaidRenderCounter}`;
    const { svg } = await mermaid.render(id, code.trim());
    return svg;
  };

  const resultPromise = mermaidRenderQueue.then(run, run);
  mermaidRenderQueue = resultPromise.then(
    () => undefined,
    () => undefined,
  );
  return resultPromise;
}

function MermaidPreviewCard({
  code,
  unclosed,
  themeEpoch,
}: {
  code: string;
  unclosed: boolean;
  themeEpoch: number;
}) {
  const [viewMode, setViewMode] = useState<"preview" | "source">(
    unclosed ? "source" : "preview",
  );
  const [svg, setSvg] = useState<string | null>(null);
  const [renderError, setRenderError] = useState<string | null>(null);
  const [rendering, setRendering] = useState(false);
  const [zoom, setZoom] = useState(100);
  const [copied, setCopied] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const wasUnclosedRef = useRef(unclosed);

  useEffect(() => {
    if (wasUnclosedRef.current && !unclosed) {
      setViewMode("preview");
    }
    wasUnclosedRef.current = unclosed;
  }, [unclosed]);

  useEffect(() => {
    if (!fullscreen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setFullscreen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [fullscreen]);

  useEffect(() => {
    if (unclosed) return;
    if (!code.trim()) {
      setSvg(null);
      setRenderError("Empty Mermaid diagram");
      setRendering(false);
      return;
    }
    let cancelled = false;
    setRendering(true);
    setRenderError(null);
    const tokens = readActiveThemeTokens();
    enqueueMermaidRender(code, tokens)
      .then((renderedSvg) => {
        if (!cancelled) {
          setSvg(renderedSvg);
          setRenderError(null);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setSvg(null);
          setRenderError(
            err instanceof Error ? err.message : String(err ?? "Mermaid syntax error"),
          );
        }
      })
      .finally(() => {
        if (!cancelled) setRendering(false);
      });
    return () => {
      cancelled = true;
    };
  }, [code, unclosed, themeEpoch]);

  const highlightedSource = useMemo(
    () => highlightCodeBlock(code, "plaintext").html,
    [code],
  );

  const handleCopy = () => {
    void copyTextToClipboard(code).then((ok) => {
      if (!ok) return;
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    });
  };

  const handleDownloadSvg = () => {
    if (!svg) return;
    const blob = new Blob([svg], { type: "image/svg+xml;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "helena-diagram.svg";
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <>
      <div className="my-2.5 overflow-hidden rounded-xl border border-slate-700 bg-slate-900 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 bg-slate-950/70 px-3 py-1.5">
          <div className="flex items-center gap-2">
            <span className="inline-flex items-center gap-1 rounded-md border border-indigo-500/35 bg-indigo-950/70 px-2 py-0.5 text-[11px] font-medium text-indigo-300">
              <GitFork className="h-3 w-3" />
              MERMAID
            </span>
            {unclosed && (
              <span className="inline-flex items-center gap-1.5 text-[11px] text-amber-300">
                <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-amber-400" />
                Streaming...
              </span>
            )}
            {rendering && !unclosed && (
              <span className="text-[11px] text-slate-400">Rendering...</span>
            )}
          </div>
          <div className="flex items-center gap-1">
            <div className="flex rounded-md border border-slate-700 bg-slate-900 p-0.5">
              <button
                type="button"
                onClick={() => setViewMode("preview")}
                className={`inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] font-medium transition ${
                  viewMode === "preview"
                    ? "bg-indigo-600 text-white"
                    : "text-slate-300 hover:text-slate-100"
                }`}
              >
                <Eye className="h-3 w-3" />
                Diagram
              </button>
              <button
                type="button"
                onClick={() => setViewMode("source")}
                className={`inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] font-medium transition ${
                  viewMode === "source"
                    ? "bg-indigo-600 text-white"
                    : "text-slate-300 hover:text-slate-100"
                }`}
              >
                <Code2 className="h-3 w-3" />
                Source
              </button>
            </div>
            {viewMode === "preview" && svg && (
              <div className="flex items-center gap-0.5 rounded-md border border-slate-700 bg-slate-900 px-1 py-0.5 text-[11px] text-slate-300">
                <button
                  type="button"
                  onClick={() => setZoom((z) => Math.max(50, z - 15))}
                  title="Zoom out"
                  className="rounded p-0.5 hover:bg-slate-800 hover:text-slate-100"
                >
                  <ZoomOut className="h-3 w-3" />
                </button>
                <button
                  type="button"
                  onClick={() => setZoom(100)}
                  title="Reset zoom"
                  className="px-1 font-mono text-[10px] hover:text-slate-100"
                >
                  {zoom}%
                </button>
                <button
                  type="button"
                  onClick={() => setZoom((z) => Math.min(220, z + 15))}
                  title="Zoom in"
                  className="rounded p-0.5 hover:bg-slate-800 hover:text-slate-100"
                >
                  <ZoomIn className="h-3 w-3" />
                </button>
              </div>
            )}
            <button
              type="button"
              onClick={handleCopy}
              title="Copy Mermaid source"
              className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
            >
              {copied ? (
                <Check className="h-3.5 w-3.5 text-emerald-400" />
              ) : (
                <Copy className="h-3.5 w-3.5" />
              )}
            </button>
            {svg && (
              <>
                <button
                  type="button"
                  onClick={handleDownloadSvg}
                  title="Export SVG"
                  className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
                >
                  <Download className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => setFullscreen(true)}
                  title="Expand fullscreen"
                  className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
                >
                  <Maximize2 className="h-3.5 w-3.5" />
                </button>
              </>
            )}
          </div>
        </div>

        {viewMode === "preview" && !unclosed ? (
          renderError ? (
            <div className="bg-slate-950">
              <div className="flex items-start gap-2 border-b border-amber-500/30 bg-amber-950/40 px-3 py-2 text-[11px] text-amber-300">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span className="break-all">Mermaid render fallback: {renderError}</span>
              </div>
              <pre className="max-h-96 overflow-auto p-3 font-mono text-xs leading-relaxed text-slate-200">
                <code dangerouslySetInnerHTML={{ __html: highlightedSource }} />
              </pre>
            </div>
          ) : svg ? (
            <div className="max-h-[480px] overflow-auto bg-slate-900 p-4">
              {fullscreen ? (
                <div className="p-6 text-center text-xs text-slate-400">
                  Viewing diagram in fullscreen...
                </div>
              ) : (
                <div
                  style={{
                    transform: `scale(${zoom / 100})`,
                    transformOrigin: "top center",
                  }}
                  className="flex justify-center transition-transform duration-150 [&_svg]:max-w-full [&_svg]:h-auto"
                  dangerouslySetInnerHTML={{ __html: svg }}
                />
              )}
            </div>
          ) : (
            <div className="p-6 text-center text-xs text-slate-400">
              Rendering diagram...
            </div>
          )
        ) : (
          <pre className="max-h-96 overflow-auto bg-slate-950 p-3 font-mono text-xs leading-relaxed text-slate-200">
            <code dangerouslySetInnerHTML={{ __html: highlightedSource }} />
          </pre>
        )}
      </div>

      {fullscreen && svg && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-6 backdrop-blur-xs"
          onClick={() => setFullscreen(false)}
        >
          <div
            className="flex h-[88vh] w-[92vw] max-w-6xl flex-col overflow-hidden rounded-2xl border border-slate-700 bg-slate-900 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-slate-800 bg-slate-950 px-4 py-2.5">
              <div className="flex items-center gap-2 text-xs font-semibold text-slate-100">
                <GitFork className="h-4 w-4 text-indigo-400" />
                Mermaid Diagram
              </div>
              <div className="flex items-center gap-2">
                <div className="flex items-center gap-0.5 rounded-md border border-slate-700 bg-slate-900 px-1.5 py-0.5 text-xs text-slate-200">
                  <button
                    type="button"
                    onClick={() => setZoom((z) => Math.max(40, z - 20))}
                    className="rounded p-1 hover:bg-slate-800"
                  >
                    <ZoomOut className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setZoom(100)}
                    className="px-1.5 font-mono text-[11px]"
                  >
                    {zoom}%
                  </button>
                  <button
                    type="button"
                    onClick={() => setZoom((z) => Math.min(260, z + 20))}
                    className="rounded p-1 hover:bg-slate-800"
                  >
                    <ZoomIn className="h-3.5 w-3.5" />
                  </button>
                </div>
                <button
                  type="button"
                  onClick={handleDownloadSvg}
                  className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-800 px-2.5 py-1 text-xs text-slate-200 hover:bg-slate-700"
                >
                  <Download className="h-3.5 w-3.5" />
                  SVG
                </button>
                <button
                  type="button"
                  onClick={() => setFullscreen(false)}
                  className="rounded-md p-1.5 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>
            <div className="flex-1 overflow-auto bg-slate-900 p-6">
              <div
                style={{
                  transform: `scale(${zoom / 100})`,
                  transformOrigin: "top center",
                }}
                className="flex min-h-full items-start justify-center [&_svg]:max-w-none"
                dangerouslySetInnerHTML={{ __html: svg }}
              />
            </div>
          </div>
        </div>
      )}
    </>
  );
}

function CodeFenceCard({
  code,
  lang,
  unclosed,
}: {
  code: string;
  lang: string;
  unclosed: boolean;
}) {
  const [copied, setCopied] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);

  useEffect(() => {
    if (!fullscreen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setFullscreen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [fullscreen]);

  const highlighted = useMemo(() => highlightCodeBlock(code, lang), [code, lang]);
  const lineCount = useMemo(() => (code ? code.split("\n").length : 0), [code]);
  const label = displayLanguageLabel(lang || highlighted.language);

  const handleCopy = () => {
    void copyTextToClipboard(code).then((ok) => {
      if (!ok) return;
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    });
  };

  return (
    <>
      <div className="my-2.5 overflow-hidden rounded-xl border border-slate-800 bg-slate-950">
        <div className="flex items-center justify-between border-b border-slate-800/80 bg-slate-900/70 px-3 py-1">
          <div className="flex items-center gap-2">
            <span className="font-mono text-[11px] font-medium text-slate-400">
              {label}
            </span>
            {lineCount > 1 && (
              <span className="text-[10px] text-slate-500">{lineCount} lines</span>
            )}
            {unclosed && (
              <span className="inline-flex items-center gap-1 text-[10px] text-amber-300">
                <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-amber-400" />
                streaming
              </span>
            )}
          </div>
          <div className="flex items-center gap-1">
            {lineCount >= 18 && (
              <button
                type="button"
                onClick={() => setFullscreen(true)}
                title="Expand fullscreen"
                className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-slate-400 hover:bg-slate-800 hover:text-slate-100"
              >
                <Maximize2 className="h-3 w-3" />
              </button>
            )}
            <button
              type="button"
              onClick={handleCopy}
              className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-slate-400 hover:bg-slate-800 hover:text-slate-100"
            >
              {copied ? (
                <>
                  <Check className="h-3 w-3 text-emerald-400" />
                  Copied
                </>
              ) : (
                <>
                  <Copy className="h-3 w-3" />
                  Copy
                </>
              )}
            </button>
          </div>
        </div>
        <pre className="max-h-[420px] overflow-auto p-3 font-mono text-xs leading-relaxed text-slate-200">
          <code dangerouslySetInnerHTML={{ __html: highlighted.html }} />
        </pre>
      </div>

      {fullscreen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-6 backdrop-blur-xs"
          onClick={() => setFullscreen(false)}
        >
          <div
            className="flex h-[86vh] w-[90vw] max-w-6xl flex-col overflow-hidden rounded-2xl border border-slate-700 bg-slate-950 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-slate-800 bg-slate-900 px-4 py-2.5">
              <div className="flex items-center gap-2 font-mono text-xs font-semibold text-slate-100">
                <Code2 className="h-4 w-4 text-indigo-400" />
                {label} · {lineCount} lines
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={handleCopy}
                  className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-800 px-2.5 py-1 text-xs text-slate-200 hover:bg-slate-700"
                >
                  {copied ? (
                    <Check className="h-3.5 w-3.5 text-emerald-400" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" />
                  )}
                  {copied ? "Copied" : "Copy"}
                </button>
                <button
                  type="button"
                  onClick={() => setFullscreen(false)}
                  className="rounded-md p-1.5 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>
            <pre className="flex-1 overflow-auto p-4 font-mono text-xs leading-relaxed text-slate-200">
              <code dangerouslySetInnerHTML={{ __html: highlighted.html }} />
            </pre>
          </div>
        </div>
      )}
    </>
  );
}

export const RichMessageContent: React.FC<{
  content: string;
  streaming?: boolean;
}> = React.memo(({ content, streaming }) => {
  const [themeEpoch, setThemeEpoch] = useState(0);

  // React cleanly when the user switches Helena's theme while HTML cards are mounted.
  useEffect(() => {
    const observer = new MutationObserver(() => {
      setThemeEpoch((e) => e + 1);
    });
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme", "data-theme-base"],
    });
    return () => observer.disconnect();
  }, []);

  const blocks = useMemo(() => parseMarkdownBlocks(content), [content]);

  return (
    <div className="space-y-2 text-[13.5px] leading-relaxed text-slate-200 break-words">
      {blocks.map((block, idx) => {
        switch (block.type) {
          case "heading": {
            const cls =
              block.level === 1
                ? "mt-3 text-base font-bold text-slate-100 border-b border-slate-800 pb-1"
                : block.level === 2
                  ? "mt-3 text-[15px] font-semibold text-slate-100"
                  : "mt-2 text-sm font-semibold text-slate-100";
            return (
              <div key={idx} className={cls}>
                {renderInline(block.text)}
              </div>
            );
          }
          case "paragraph":
            return (
              <p key={idx} className="whitespace-pre-wrap text-slate-200">
                {renderInline(block.text)}
              </p>
            );
          case "hr":
            return <hr key={idx} className="my-3 border-slate-800" />;
          case "blockquote":
            return (
              <blockquote
                key={idx}
                className="border-l-2 border-indigo-500/60 bg-slate-900/60 py-1.5 pl-3 pr-2 text-slate-300 rounded-r-md"
              >
                {block.lines.map((l, li) => (
                  <p key={li} className="whitespace-pre-wrap">
                    {renderInline(l)}
                  </p>
                ))}
              </blockquote>
            );
          case "list":
            if (block.ordered) {
              return (
                <ol
                  key={idx}
                  className="list-decimal space-y-1 pl-5 text-slate-200"
                >
                  {block.items.map((item, ii) => (
                    <li key={ii}>{renderInline(item.text)}</li>
                  ))}
                </ol>
              );
            }
            return (
              <ul
                key={idx}
                className="space-y-1 pl-4 text-slate-200 list-disc"
              >
                {block.items.map((item, ii) =>
                  item.checked !== undefined ? (
                    <li key={ii} className="list-none -ml-4 flex items-start gap-2">
                      <span
                        className={`mt-1 inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded border text-[10px] ${
                          item.checked
                            ? "border-emerald-500 bg-emerald-600 text-white"
                            : "border-slate-600 bg-slate-900"
                        }`}
                      >
                        {item.checked ? "✓" : ""}
                      </span>
                      <span>{renderInline(item.text)}</span>
                    </li>
                  ) : (
                    <li key={ii}>{renderInline(item.text)}</li>
                  ),
                )}
              </ul>
            );
          case "table":
            return (
              <div
                key={idx}
                className="my-2 overflow-x-auto rounded-lg border border-slate-800"
              >
                <table className="w-full border-collapse text-xs">
                  <thead>
                    <tr className="bg-slate-900 text-slate-200">
                      {block.headers.map((h, hi) => (
                        <th
                          key={hi}
                          style={{
                            textAlign: block.alignments[hi] ?? "left",
                          }}
                          className="border-b border-slate-800 px-3 py-2 font-semibold"
                        >
                          {renderInline(h)}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {block.rows.map((row, ri) => (
                      <tr
                        key={ri}
                        className="border-b border-slate-800/60 last:border-b-0 odd:bg-slate-950/30"
                      >
                        {block.headers.map((_, ci) => (
                          <td
                            key={ci}
                            style={{
                              textAlign: block.alignments[ci] ?? "left",
                            }}
                            className="px-3 py-1.5 text-slate-300"
                          >
                            {renderInline(row[ci] ?? "")}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );
          case "code":
            if (block.renderAsMermaid) {
              return (
                <MermaidPreviewCard
                  key={idx}
                  code={block.code}
                  unclosed={block.unclosed}
                  themeEpoch={themeEpoch}
                />
              );
            }
            if (block.renderAsHtml) {
              return (
                <HtmlPreviewCard
                  key={idx}
                  code={block.code}
                  lang={block.lang}
                  unclosed={block.unclosed}
                  themeEpoch={themeEpoch}
                />
              );
            }
            return (
              <CodeFenceCard
                key={idx}
                code={block.code}
                lang={block.lang}
                unclosed={block.unclosed}
              />
            );
          default:
            return null;
        }
      })}
      {streaming && (
        <span className="inline-block h-3.5 w-1.5 animate-pulse rounded-xs bg-indigo-400 align-middle" />
      )}
    </div>
  );
});
