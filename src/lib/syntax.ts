import hljs from "highlight.js/lib/core";
import bash from "highlight.js/lib/languages/bash";
import c from "highlight.js/lib/languages/c";
import cpp from "highlight.js/lib/languages/cpp";
import csharp from "highlight.js/lib/languages/csharp";
import css from "highlight.js/lib/languages/css";
import dart from "highlight.js/lib/languages/dart";
import diff from "highlight.js/lib/languages/diff";
import dockerfile from "highlight.js/lib/languages/dockerfile";
import go from "highlight.js/lib/languages/go";
import graphql from "highlight.js/lib/languages/graphql";
import ini from "highlight.js/lib/languages/ini";
import java from "highlight.js/lib/languages/java";
import javascript from "highlight.js/lib/languages/javascript";
import json from "highlight.js/lib/languages/json";
import kotlin from "highlight.js/lib/languages/kotlin";
import lua from "highlight.js/lib/languages/lua";
import makefile from "highlight.js/lib/languages/makefile";
import markdown from "highlight.js/lib/languages/markdown";
import perl from "highlight.js/lib/languages/perl";
import php from "highlight.js/lib/languages/php";
import plaintext from "highlight.js/lib/languages/plaintext";
import powershell from "highlight.js/lib/languages/powershell";
import python from "highlight.js/lib/languages/python";
import r from "highlight.js/lib/languages/r";
import ruby from "highlight.js/lib/languages/ruby";
import rust from "highlight.js/lib/languages/rust";
import scala from "highlight.js/lib/languages/scala";
import scss from "highlight.js/lib/languages/scss";
import shell from "highlight.js/lib/languages/shell";
import sql from "highlight.js/lib/languages/sql";
import swift from "highlight.js/lib/languages/swift";
import typescript from "highlight.js/lib/languages/typescript";
import xml from "highlight.js/lib/languages/xml";
import yaml from "highlight.js/lib/languages/yaml";

hljs.registerLanguage("bash", bash);
hljs.registerLanguage("c", c);
hljs.registerLanguage("cpp", cpp);
hljs.registerLanguage("csharp", csharp);
hljs.registerLanguage("css", css);
hljs.registerLanguage("dart", dart);
hljs.registerLanguage("diff", diff);
hljs.registerLanguage("dockerfile", dockerfile);
hljs.registerLanguage("go", go);
hljs.registerLanguage("graphql", graphql);
hljs.registerLanguage("ini", ini);
hljs.registerLanguage("java", java);
hljs.registerLanguage("javascript", javascript);
hljs.registerLanguage("json", json);
hljs.registerLanguage("kotlin", kotlin);
hljs.registerLanguage("lua", lua);
hljs.registerLanguage("makefile", makefile);
hljs.registerLanguage("markdown", markdown);
hljs.registerLanguage("perl", perl);
hljs.registerLanguage("php", php);
hljs.registerLanguage("plaintext", plaintext);
hljs.registerLanguage("powershell", powershell);
hljs.registerLanguage("python", python);
hljs.registerLanguage("r", r);
hljs.registerLanguage("ruby", ruby);
hljs.registerLanguage("rust", rust);
hljs.registerLanguage("scala", scala);
hljs.registerLanguage("scss", scss);
hljs.registerLanguage("shell", shell);
hljs.registerLanguage("sql", sql);
hljs.registerLanguage("swift", swift);
hljs.registerLanguage("typescript", typescript);
hljs.registerLanguage("xml", xml);
hljs.registerLanguage("yaml", yaml);

const LANG_ALIASES: Record<string, string> = {
  sh: "bash",
  zsh: "bash",
  fish: "bash",
  shellsession: "shell",
  console: "shell",
  ps: "powershell",
  ps1: "powershell",
  pwsh: "powershell",
  rs: "rust",
  ts: "typescript",
  tsx: "typescript",
  mts: "typescript",
  cts: "typescript",
  js: "javascript",
  jsx: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  py: "python",
  py3: "python",
  python3: "python",
  rb: "ruby",
  cs: "csharp",
  "c#": "csharp",
  "c++": "cpp",
  cc: "cpp",
  cxx: "cpp",
  hpp: "cpp",
  hh: "cpp",
  h: "c",
  kt: "kotlin",
  kts: "kotlin",
  golang: "go",
  yml: "yaml",
  toml: "ini",
  conf: "ini",
  cfg: "ini",
  env: "ini",
  properties: "ini",
  html: "xml",
  htm: "xml",
  xhtml: "xml",
  svg: "xml",
  vue: "xml",
  svelte: "xml",
  plist: "xml",
  md: "markdown",
  mdx: "markdown",
  jsonc: "json",
  json5: "json",
  jsonl: "json",
  docker: "dockerfile",
  make: "makefile",
  mk: "makefile",
  patch: "diff",
  gql: "graphql",
  sass: "scss",
  less: "css",
  text: "plaintext",
  txt: "plaintext",
  plain: "plaintext",
  log: "plaintext",
  pl: "perl",
};

const EXT_TO_LANG: Record<string, string> = {
  rs: "rust",
  ts: "typescript",
  tsx: "typescript",
  mts: "typescript",
  cts: "typescript",
  js: "javascript",
  jsx: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  py: "python",
  pyi: "python",
  go: "go",
  java: "java",
  c: "c",
  h: "c",
  cc: "cpp",
  cpp: "cpp",
  cxx: "cpp",
  hpp: "cpp",
  hh: "cpp",
  cs: "csharp",
  rb: "ruby",
  php: "php",
  swift: "swift",
  kt: "kotlin",
  kts: "kotlin",
  sh: "bash",
  bash: "bash",
  zsh: "bash",
  ps1: "powershell",
  sql: "sql",
  json: "json",
  jsonc: "json",
  yaml: "yaml",
  yml: "yaml",
  toml: "ini",
  ini: "ini",
  cfg: "ini",
  conf: "ini",
  env: "ini",
  xml: "xml",
  html: "xml",
  htm: "xml",
  svg: "xml",
  vue: "xml",
  svelte: "xml",
  css: "css",
  scss: "scss",
  sass: "scss",
  less: "css",
  md: "markdown",
  mdx: "markdown",
  markdown: "markdown",
  dockerfile: "dockerfile",
  mk: "makefile",
  diff: "diff",
  patch: "diff",
  graphql: "graphql",
  gql: "graphql",
  lua: "lua",
  pl: "perl",
  pm: "perl",
  r: "r",
  scala: "scala",
  dart: "dart",
};

const MAX_HIGHLIGHT_CHARS = 220_000;

export function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function normalizeLanguage(lang?: string | null): string | null {
  if (!lang) return null;
  const cleaned = lang.trim().toLowerCase().split(/[\s,{]/)[0];
  if (!cleaned) return null;
  const mapped = LANG_ALIASES[cleaned] ?? cleaned;
  return hljs.getLanguage(mapped) ? mapped : null;
}

export function detectLanguageFromPath(filePath?: string | null): string | null {
  if (!filePath) return null;
  const base = filePath.split("/").pop()?.toLowerCase() ?? "";
  if (!base) return null;
  if (base === "dockerfile" || base.startsWith("dockerfile.")) return "dockerfile";
  if (base === "makefile" || base === "gnumakefile") return "makefile";
  if (base === "cargo.lock" || base === "cargo.toml" || base.endsWith(".toml")) return "ini";
  if (base.startsWith(".env")) return "ini";
  if (base.endsWith(".d.ts")) return "typescript";
  const dot = base.lastIndexOf(".");
  if (dot <= 0) return null;
  const ext = base.slice(dot + 1);
  return EXT_TO_LANG[ext] ?? null;
}

export function displayLanguageLabel(lang?: string | null, filePath?: string | null): string {
  const raw = lang?.trim();
  if (raw) return raw.toLowerCase();
  if (filePath) {
    const base = filePath.split("/").pop()?.toLowerCase() ?? "";
    if (base.endsWith(".toml")) return "toml";
    if (base.endsWith(".tsx")) return "tsx";
    if (base.endsWith(".jsx")) return "jsx";
    if (base.endsWith(".html") || base.endsWith(".htm")) return "html";
    if (base.endsWith(".svg")) return "svg";
    const detected = detectLanguageFromPath(filePath);
    if (detected) return detected;
  }
  return "text";
}

export function highlightCodeBlock(
  code: string,
  lang?: string | null,
): { html: string; language: string | null } {
  if (!code || code.length > MAX_HIGHLIGHT_CHARS) {
    return { html: escapeHtml(code), language: normalizeLanguage(lang) };
  }
  const normalized = normalizeLanguage(lang);
  try {
    if (normalized && normalized !== "plaintext") {
      const res = hljs.highlight(code, { language: normalized, ignoreIllegals: true });
      return { html: res.value, language: normalized };
    }
    if (!lang && code.length < 40_000) {
      const auto = hljs.highlightAuto(code);
      if (auto.relevance >= 5 && auto.language) {
        return { html: auto.value, language: auto.language };
      }
    }
  } catch {
    // Fall back to safe escaped text
  }
  return { html: escapeHtml(code), language: normalized };
}

/**
 * Splits highlight.js HTML across newline boundaries while cleanly closing and
 * reopening any spanning `<span class="...">` tags (such as multi-line comments
 * or template literals) so every line is valid self-contained HTML.
 */
function splitHighlightedHtmlByLine(html: string): string[] {
  const rawLines = html.split("\n");
  const openTagStack: string[] = [];
  const tagRe = /<(\/?)span([^>]*)>/g;

  return rawLines.map((line) => {
    const prefix = openTagStack.join("");
    let match: RegExpExecArray | null;
    tagRe.lastIndex = 0;
    while ((match = tagRe.exec(line)) !== null) {
      if (match[1] === "/") {
        openTagStack.pop();
      } else {
        openTagStack.push(`<span${match[2]}>`);
      }
    }
    const suffix = "</span>".repeat(openTagStack.length);
    return prefix + line + suffix;
  });
}

export function highlightLines(lines: string[], lang?: string | null): string[] {
  if (lines.length === 0) return [];
  const normalized = normalizeLanguage(lang);
  if (!normalized || normalized === "plaintext") {
    return lines.map(escapeHtml);
  }
  const joined = lines.join("\n");
  if (joined.length > MAX_HIGHLIGHT_CHARS) {
    return lines.map(escapeHtml);
  }
  try {
    const res = hljs.highlight(joined, { language: normalized, ignoreIllegals: true });
    const split = splitHighlightedHtmlByLine(res.value);
    if (split.length === lines.length) {
      return split;
    }
  } catch {
    // Fall back per-line below
  }
  return lines.map(escapeHtml);
}
