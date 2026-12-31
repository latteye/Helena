import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Columns2, Eye, FileCode2, Save } from "lucide-react";
import type { I18nDict } from "../i18n";

export type MarkdownEditorMode = "edit" | "split" | "preview";

interface Props {
  value: string;
  onChange?: (next: string) => void;
  onSave?: () => unknown | Promise<unknown>;
  dirty?: boolean;
  readOnly?: boolean;
  defaultMode?: MarkdownEditorMode;
  placeholder?: string;
  t: I18nDict;
  minHeightClass?: string;
  headerLeft?: ReactNode;
  headerRight?: ReactNode;
}

interface ParsedFrontmatter {
  fields: Array<[string, string]>;
  body: string;
}

function splitFrontmatter(raw: string): ParsedFrontmatter {
  const normalized = raw.replace(/\r\n/g, "\n");
  if (!normalized.startsWith("---\n")) {
    return { fields: [], body: normalized };
  }
  const endIdx = normalized.indexOf("\n---", 4);
  if (endIdx === -1) {
    return { fields: [], body: normalized };
  }
  const fmBlock = normalized.slice(4, endIdx);
  const body = normalized.slice(endIdx + 4).replace(/^\n+/, "");
  const fields: Array<[string, string]> = [];
  for (const line of fmBlock.split("\n")) {
    const m = line.match(/^([A-Za-z0-9_-]+)\s*:\s*(.*)$/);
    if (m) {
      fields.push([m[1], m[2].replace(/^['"]|['"]$/g, "").trim()]);
    }
  }
  return { fields, body };
}

function renderInline(text: string): ReactNode[] {
  const tokens: ReactNode[] = [];
  const regex = /(`[^`]+`|\*\*[^*]+\*\*|\*[^*]+\*|\[([^\]]+)\]\((https?:\/\/[^)]+)\))/g;
  let last = 0;
  let match: RegExpExecArray | null;
  let key = 0;

  while ((match = regex.exec(text)) !== null) {
    if (match.index > last) {
      tokens.push(text.slice(last, match.index));
    }
    const token = match[0];
    if (token.startsWith("`")) {
      tokens.push(<code key={key++}>{token.slice(1, -1)}</code>);
    } else if (token.startsWith("**")) {
      tokens.push(
        <strong key={key++} className="font-semibold text-slate-100">
          {token.slice(2, -2)}
        </strong>,
      );
    } else if (token.startsWith("*")) {
      tokens.push(<em key={key++}>{token.slice(1, -1)}</em>);
    } else if (token.startsWith("[")) {
      tokens.push(
        <span
          key={key++}
          className="text-indigo-400 underline decoration-indigo-400/50"
          title={match[3]}
        >
          {match[2]}
        </span>,
      );
    }
    last = match.index + token.length;
  }
  if (last < text.length) {
    tokens.push(text.slice(last));
  }
  return tokens;
}

export function MarkdownPreview({ content }: { content: string }) {
  const { fields, body } = useMemo(() => splitFrontmatter(content), [content]);

  const blocks = useMemo(() => {
    const lines = body.split("\n");
    const elements: ReactNode[] = [];
    let i = 0;
    let key = 0;

    while (i < lines.length) {
      const line = lines[i];
      const trimmed = line.trim();

      if (!trimmed) {
        i++;
        continue;
      }

      // Fenced code block
      if (trimmed.startsWith("```")) {
        const lang = trimmed.slice(3).trim();
        const codeLines: string[] = [];
        i++;
        while (i < lines.length && !lines[i].trim().startsWith("```")) {
          codeLines.push(lines[i]);
          i++;
        }
        if (i < lines.length) i++;
        elements.push(
          <pre key={key++}>
            {lang && (
              <div className="text-[10px] uppercase tracking-wider text-slate-500 mb-1.5 select-none">
                {lang}
              </div>
            )}
            <code>{codeLines.join("\n")}</code>
          </pre>,
        );
        continue;
      }

      // Horizontal rule
      if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
        elements.push(<hr key={key++} />);
        i++;
        continue;
      }

      // Headings (H1-H6)
      const heading = trimmed.match(/^(#{1,6})\s+(.*)$/);
      if (heading) {
        const level = heading[1].length;
        const text = heading[2];
        if (level === 1) {
          elements.push(<h1 key={key++}>{renderInline(text)}</h1>);
        } else if (level === 2) {
          elements.push(<h2 key={key++}>{renderInline(text)}</h2>);
        } else if (level === 3) {
          elements.push(<h3 key={key++}>{renderInline(text)}</h3>);
        } else if (level === 4) {
          elements.push(<h4 key={key++}>{renderInline(text)}</h4>);
        } else if (level === 5) {
          elements.push(<h5 key={key++}>{renderInline(text)}</h5>);
        } else {
          elements.push(<h6 key={key++}>{renderInline(text)}</h6>);
        }
        i++;
        continue;
      }

      // Blockquote
      if (trimmed.startsWith(">")) {
        const quoteLines: string[] = [];
        while (i < lines.length && lines[i].trim().startsWith(">")) {
          quoteLines.push(lines[i].trim().replace(/^>\s?/, ""));
          i++;
        }
        elements.push(
          <blockquote key={key++}>
            {quoteLines.map((ql, idx) => (
              <p key={idx} className="mb-0.5 last:mb-0">
                {renderInline(ql)}
              </p>
            ))}
          </blockquote>,
        );
        continue;
      }

      // Table
      if (
        trimmed.includes("|") &&
        i + 1 < lines.length &&
        /^\s*\|?[\s:-]+\|[\s|:-]*$/.test(lines[i + 1])
      ) {
        const splitRow = (row: string) =>
          row
            .trim()
            .replace(/^\||\|$/g, "")
            .split("|")
            .map((c) => c.trim());
        const headers = splitRow(lines[i]);
        i += 2;
        const rows: string[][] = [];
        while (i < lines.length && lines[i].trim().includes("|")) {
          rows.push(splitRow(lines[i]));
          i++;
        }
        elements.push(
          <table key={key++}>
            <thead>
              <tr>
                {headers.map((h, idx) => (
                  <th key={idx}>{renderInline(h)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, rIdx) => (
                <tr key={rIdx}>
                  {row.map((cell, cIdx) => (
                    <td key={cIdx}>{renderInline(cell)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>,
        );
        continue;
      }

      // Unordered list
      if (/^[-*+]\s+/.test(trimmed)) {
        const items: string[] = [];
        while (i < lines.length && /^[-*+]\s+/.test(lines[i].trim())) {
          items.push(lines[i].trim().replace(/^[-*+]\s+/, ""));
          i++;
        }
        elements.push(
          <ul key={key++}>
            {items.map((item, idx) => (
              <li key={idx}>{renderInline(item)}</li>
            ))}
          </ul>,
        );
        continue;
      }

      // Ordered list
      if (/^\d+\.\s+/.test(trimmed)) {
        const items: string[] = [];
        while (i < lines.length && /^\d+\.\s+/.test(lines[i].trim())) {
          items.push(lines[i].trim().replace(/^\d+\.\s+/, ""));
          i++;
        }
        elements.push(
          <ol key={key++}>
            {items.map((item, idx) => (
              <li key={idx}>{renderInline(item)}</li>
            ))}
          </ol>,
        );
        continue;
      }

      // Paragraph
      const paraLines: string[] = [];
      while (
        i < lines.length &&
        lines[i].trim() !== "" &&
        !lines[i].trim().startsWith("```") &&
        !/^(#{1,6})\s+/.test(lines[i].trim()) &&
        !lines[i].trim().startsWith(">") &&
        !/^[-*+]\s+/.test(lines[i].trim()) &&
        !/^\d+\.\s+/.test(lines[i].trim())
      ) {
        paraLines.push(lines[i]);
        i++;
      }
      if (paraLines.length === 0 && i < lines.length) {
        paraLines.push(lines[i]);
        i++;
      }
      elements.push(<p key={key++}>{renderInline(paraLines.join(" "))}</p>);
    }

    return elements;
  }, [body]);

  return (
    <div className="helena-md text-xs select-text">
      {fields.length > 0 && (
        <div className="mb-3 rounded-lg border border-slate-800 bg-slate-900/70 px-3 py-2 flex flex-wrap gap-x-4 gap-y-1">
          {fields.map(([k, v]) => (
            <div key={k} className="text-[11px]">
              <span className="font-mono text-indigo-400">{k}:</span>{" "}
              <span className="text-slate-200">{v || "—"}</span>
            </div>
          ))}
        </div>
      )}
      {blocks.length > 0 ? (
        blocks
      ) : (
        <p className="text-slate-500 italic">—</p>
      )}
    </div>
  );
}

export function MarkdownEditor({
  value,
  onChange,
  onSave,
  dirty = false,
  readOnly = false,
  defaultMode = "edit",
  placeholder,
  t,
  minHeightClass = "min-h-0 flex-1",
  headerLeft,
  headerRight,
}: Props) {
  const [mode, setMode] = useState<MarkdownEditorMode>(
    readOnly ? "preview" : defaultMode,
  );

  useEffect(() => {
    if (readOnly) {
      setMode("preview");
    }
  }, [readOnly]);

  const lineCount = value ? value.split("\n").length : 0;
  const charCount = value.length;

  function handleKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
      e.preventDefault();
      if (onSave && !readOnly) {
        void onSave();
      }
    }
  }

  return (
    <div className={`flex flex-col ${minHeightClass}`}>
      {/* Editor Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 pb-2 mb-2 border-b border-slate-800">
        <div className="flex items-center gap-2 min-w-0">
          {headerLeft}
          {dirty && !readOnly && (
            <span className="inline-flex items-center gap-1 rounded-full bg-amber-950/70 border border-amber-500/40 px-2 py-0.5 text-[10px] font-medium text-amber-300">
              <span className="w-1.5 h-1.5 rounded-full bg-amber-400" />
              {t.mdUnsaved}
            </span>
          )}
        </div>

        <div className="flex items-center gap-2">
          <span className="text-[10px] font-mono text-slate-500">
            {lineCount} {t.mdLines} · {charCount} {t.mdChars}
          </span>

          {!readOnly && (
            <div className="inline-flex rounded-md border border-slate-700 bg-slate-900 p-0.5">
              {(
                [
                  { id: "edit", label: t.mdEdit, icon: FileCode2 },
                  { id: "split", label: t.mdSplit, icon: Columns2 },
                  { id: "preview", label: t.mdPreview, icon: Eye },
                ] as const
              ).map(({ id, label, icon: Icon }) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setMode(id)}
                  className={`inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] transition cursor-pointer ${
                    mode === id
                      ? "bg-indigo-600 text-white font-medium"
                      : "text-slate-400 hover:text-slate-200"
                  }`}
                >
                  <Icon className="w-3 h-3" />
                  {label}
                </button>
              ))}
            </div>
          )}

          {onSave && !readOnly && (
            <button
              type="button"
              onClick={() => void onSave()}
              className="inline-flex items-center gap-1.5 rounded-md bg-indigo-600 hover:bg-indigo-500 px-3 py-1 text-xs font-medium text-white cursor-pointer"
            >
              <Save className="w-3.5 h-3.5" />
              {t.mdSaveShortcut}
            </button>
          )}
          {headerRight}
        </div>
      </div>

      {/* Body */}
      <div
        className={`flex-1 min-h-0 grid gap-3 ${
          mode === "split" ? "grid-cols-2" : "grid-cols-1"
        }`}
      >
        {(mode === "edit" || mode === "split") && !readOnly && (
          <textarea
            value={value}
            onChange={(e) => onChange?.(e.target.value)}
            onKeyDown={handleKeyDown}
            spellCheck={false}
            placeholder={placeholder}
            className="w-full h-full min-h-[180px] rounded-lg bg-slate-900 border border-slate-800 focus:border-indigo-500 focus:outline-none p-3.5 font-mono text-xs text-slate-100 leading-relaxed resize-none select-text"
          />
        )}

        {(mode === "preview" || mode === "split" || readOnly) && (
          <div className="w-full h-full min-h-[180px] overflow-y-auto rounded-lg bg-slate-900/50 border border-slate-800 p-4">
            <MarkdownPreview content={value} />
          </div>
        )}
      </div>
    </div>
  );
}
