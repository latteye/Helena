import type {
  AvailableCommand,
  SessionConfigOption,
  SkillSummary,
} from "../types";

export interface ParsedMcpServer {
  name: string;
  status: "connected" | "disabled" | "pending" | "error" | "unknown";
  scope: string;
  rawLine: string;
}

export type SlashImmediateAction =
  | { type: "set_config"; configId: string; value: string; displayLabel: string }
  | { type: "send_prompt"; text: string };

export interface SlashSuggestion {
  id: string;
  section: "builtin" | "skill" | "arg";
  label: string;
  description: string;
  hint?: string;
  isActive?: boolean;
  /** Text inserted into composer when Tab-completing or clicking a prefix command. */
  applyText: string;
  /** If set, clicking or pressing Enter on this item executes immediately. */
  immediateAction?: SlashImmediateAction;
}

const PRIORITY_BUILTINS = [
  "model",
  "effort",
  "usage",
  "context",
  "mcp",
  "skills",
  "compact",
  "mode",
  "permissions",
  "agent",
  "plan",
  "review",
  "security-review",
  "rubber-duck",
  "research",
  "session",
  "env",
  "fleet",
  "autopilot",
];

const FALLBACK_BUILTINS: AvailableCommand[] = [
  { name: "model", description: "Switch the active AI model", hint: "<model>" },
  { name: "effort", description: "Set thinking / reasoning effort level", hint: "<level>" },
  { name: "usage", description: "Show session usage, AI credits, and code changes" },
  { name: "context", description: "Show context window token breakdown" },
  { name: "compact", description: "Summarize conversation history to reduce context usage" },
  { name: "mcp", description: "Manage MCP servers (list, show, enable, disable, reload)", hint: "<subcommand>" },
  { name: "skills", description: "Manage skills (list, info, reload, add, remove)", hint: "<subcommand>" },
  { name: "mode", description: "Switch agent interaction mode (Agent / Plan / Autopilot)", hint: "<mode>" },
  { name: "permissions", description: "Configure tool approval permissions", hint: "<level>" },
  { name: "agent", description: "Switch active custom agent", hint: "<agent>" },
  { name: "plan", description: "Create an implementation plan before coding", hint: "<task>" },
  { name: "review", description: "Run code review agent on changes", hint: "<instructions>" },
  { name: "security-review", description: "Scan changes for security vulnerabilities" },
  { name: "rubber-duck", description: "Review plans or code with rubber-duck agent" },
  { name: "research", description: "Deep research across codebase and documentation", hint: "<topic>" },
  { name: "session", description: "Inspect session info, checkpoints, and modified files", hint: "<subcommand>" },
  { name: "env", description: "Show loaded environment, tools, skills, and MCP servers" },
];

const MCP_SUBCOMMANDS = [
  { name: "list", description: "List all configured MCP servers and live connection status", immediate: true },
  { name: "show", description: "Inspect details for a specific MCP server", hint: "<server>", immediate: false },
  { name: "enable", description: "Enable a disabled MCP server", hint: "<server>", immediate: false },
  { name: "disable", description: "Disable an active MCP server", hint: "<server>", immediate: false },
  { name: "reload", description: "Reload all MCP server connections", immediate: true },
];

const SKILLS_SUBCOMMANDS = [
  { name: "list", description: "List all available skills in this session", immediate: true },
  { name: "info", description: "Show full details for a specific skill", hint: "<skill>", immediate: false },
  { name: "reload", description: "Reload skills from disk", immediate: true },
  { name: "add", description: "Add a skill path", hint: "<path>", immediate: false },
  { name: "remove", description: "Remove a skill", hint: "<skill>", immediate: false },
];

const SESSION_SUBCOMMANDS = [
  { name: "info", description: "Show current session metadata", immediate: true },
  { name: "checkpoints", description: "List session checkpoints", immediate: true },
  { name: "files", description: "List files touched in this session", immediate: true },
  { name: "plan", description: "Show current session plan", immediate: true },
  { name: "rename", description: "Rename this session", hint: "<title>", immediate: false },
];

/**
 * Parse Copilot CLI's `/mcp list` (or `/mcp show`) bullet output into structured server entries.
 * Handles formats such as:
 *   - my-server (connected, user)
 *   - other-server (disabled, project)
 *   - third-server (pending)
 */
export function parseMcpListOutput(raw: string): ParsedMcpServer[] {
  const results: ParsedMcpServer[] = [];
  const seen = new Set<string>();
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    const match = trimmed.match(/^[-*•]\s+([A-Za-z0-9._:@/-]+)\s*\(([^)]+)\)/);
    if (!match) continue;
    const name = match[1].trim();
    if (!name || seen.has(name)) continue;
    seen.add(name);
    const metaParts = match[2]
      .split(",")
      .map((p) => p.trim())
      .filter(Boolean);
    const rawStatus = (metaParts[0] || "").toLowerCase();
    let status: ParsedMcpServer["status"] = "unknown";
    if (rawStatus.includes("connect") || rawStatus === "running" || rawStatus === "ready" || rawStatus === "enabled") {
      status = "connected";
    } else if (rawStatus.includes("disabl") || rawStatus === "stopped" || rawStatus === "off") {
      status = "disabled";
    } else if (rawStatus.includes("pend") || rawStatus.includes("start") || rawStatus.includes("init") || rawStatus.includes("auth")) {
      status = "pending";
    } else if (rawStatus.includes("err") || rawStatus.includes("fail")) {
      status = "error";
    }
    const scope = metaParts.slice(1).join(", ") || "";
    results.push({ name, status, scope, rawLine: trimmed });
  }
  return results;
}

export function findConfigOption(
  configOptions: SessionConfigOption[],
  idOrCategory: "model" | "reasoning_effort" | "mode" | "allow_all" | "agent",
): SessionConfigOption | undefined {
  const byId = configOptions.find((o) => o.id === idOrCategory);
  if (byId) return byId;
  if (idOrCategory === "reasoning_effort") {
    return configOptions.find((o) => o.category === "thought_level");
  }
  if (idOrCategory === "allow_all") {
    return configOptions.find((o) => o.category === "permissions");
  }
  if (idOrCategory === "agent") {
    return configOptions.find((o) => o.category === "_agent");
  }
  return configOptions.find((o) => o.category === idOrCategory);
}

function matchConfigChoice(opt: SessionConfigOption, rawArg: string) {
  const q = rawArg.trim().toLowerCase();
  if (!q) return undefined;
  return (
    opt.options.find((c) => c.value.toLowerCase() === q) ||
    opt.options.find((c) => c.name.toLowerCase() === q) ||
    opt.options.find((c) => {
      const hashIdx = c.value.lastIndexOf("#");
      return hashIdx >= 0 && c.value.slice(hashIdx + 1).toLowerCase() === q;
    })
  );
}

/**
 * Intercepts direct config-option slash commands (e.g. `/model auto`, `/effort high`,
 * `/mode plan`, `/permissions auto`, `/agent default`) so submitting them applies
 * via ACP `session/set_config_option` instantly with 0 AI Credits.
 */
export function tryParseDirectConfigSlash(
  text: string,
  configOptions: SessionConfigOption[],
): { configId: string; value: string; displayLabel: string } | null {
  const trimmed = text.trim();
  if (!trimmed.startsWith("/")) return null;
  const sp = trimmed.indexOf(" ");
  if (sp < 0) return null;
  const cmd = trimmed.slice(1, sp).toLowerCase();
  const arg = trimmed.slice(sp + 1).trim();
  if (!arg) return null;

  let target: SessionConfigOption | undefined;
  if (cmd === "model") target = findConfigOption(configOptions, "model");
  else if (cmd === "effort" || cmd === "reasoning")
    target = findConfigOption(configOptions, "reasoning_effort");
  else if (cmd === "mode") target = findConfigOption(configOptions, "mode");
  else if (cmd === "permissions" || cmd === "allow-all")
    target = findConfigOption(configOptions, "allow_all");
  else if (cmd === "agent") target = findConfigOption(configOptions, "agent");

  if (!target) return null;
  const choice = matchConfigChoice(target, arg);
  if (!choice) return null;
  return {
    configId: target.id,
    value: choice.value,
    displayLabel: `${target.name}: ${choice.name}`,
  };
}

function isSkillCommand(
  cmd: AvailableCommand,
  knownSkillIds: Set<string>,
): boolean {
  if (cmd.hint && cmd.hint.toLowerCase().includes("skill")) {
    return true;
  }
  return knownSkillIds.has(cmd.name);
}

function rankCommand(name: string, description: string, q: string): number {
  const nl = name.toLowerCase();
  const dl = description.toLowerCase();
  if (!q) {
    const prio = PRIORITY_BUILTINS.indexOf(nl);
    return prio >= 0 ? prio : 1000;
  }
  if (nl === q) return 0;
  if (nl.startsWith(q)) return 10 + (PRIORITY_BUILTINS.includes(nl) ? 0 : 5);
  if (nl.includes(q)) return 30;
  if (dl.includes(q)) return 60;
  return 9999;
}

export interface BuildSlashSuggestionsInput {
  draft: string;
  availableCommands: AvailableCommand[];
  configOptions: SessionConfigOption[];
  projectSkillIds: string[];
  librarySkills: SkillSummary[];
  mcpServers: ParsedMcpServer[];
}

export function buildSlashSuggestions({
  draft,
  availableCommands,
  configOptions,
  projectSkillIds,
  librarySkills,
  mcpServers,
}: BuildSlashSuggestionsInput): SlashSuggestion[] {
  if (!draft.startsWith("/") || draft.includes("\n")) {
    return [];
  }

  const libraryMap = new Map(librarySkills.map((s) => [s.id, s]));
  const knownSkillIds = new Set<string>([
    ...projectSkillIds,
    ...librarySkills.map((s) => s.id),
  ]);

  const firstSpace = draft.indexOf(" ");

  // ── Stage 2: Argument / Subcommand completion (`/<cmd> <arg...>`) ──
  if (firstSpace > 0) {
    const cmd = draft.slice(1, firstSpace).toLowerCase();
    const rest = draft.slice(firstSpace + 1);
    const argLower = rest.trim().toLowerCase();

    // Direct ACP config option completions
    const configKeyMap: Record<
      string,
      "model" | "reasoning_effort" | "mode" | "allow_all" | "agent"
    > = {
      model: "model",
      effort: "reasoning_effort",
      reasoning: "reasoning_effort",
      mode: "mode",
      permissions: "allow_all",
      "allow-all": "allow_all",
      agent: "agent",
    };

    const configKey = configKeyMap[cmd];
    if (configKey) {
      const opt = findConfigOption(configOptions, configKey);
      if (!opt) return [];
      return opt.options
        .filter(
          (c) =>
            !argLower ||
            c.name.toLowerCase().includes(argLower) ||
            c.value.toLowerCase().includes(argLower) ||
            c.description.toLowerCase().includes(argLower),
        )
        .slice(0, 30)
        .map((c) => ({
          id: `arg:${opt.id}:${c.value}`,
          section: "arg" as const,
          label: c.name,
          description: c.description || c.value,
          isActive: c.value === opt.current_value,
          applyText: `/${cmd} ${c.value}`,
          immediateAction: {
            type: "set_config" as const,
            configId: opt.id,
            value: c.value,
            displayLabel: `${opt.name}: ${c.name}`,
          },
        }));
    }

    // `/mcp <subcommand> [server]`
    if (cmd === "mcp") {
      const parts = rest.split(/\s+/);
      const sub = (parts[0] || "").toLowerCase();
      const hasSecondPart = rest.includes(" ");
      if (!hasSecondPart) {
        return MCP_SUBCOMMANDS.filter(
          (s) =>
            !sub ||
            s.name.includes(sub) ||
            s.description.toLowerCase().includes(sub),
        ).map((s) => ({
          id: `mcp-sub:${s.name}`,
          section: "arg" as const,
          label: `/mcp ${s.name}`,
          description: s.description,
          hint: s.hint,
          applyText: s.immediate ? `/mcp ${s.name}` : `/mcp ${s.name} `,
          immediateAction: s.immediate
            ? { type: "send_prompt" as const, text: `/mcp ${s.name}` }
            : undefined,
        }));
      }
      if (sub === "show" || sub === "enable" || sub === "disable") {
        const srvQ = parts.slice(1).join(" ").trim().toLowerCase();
        return mcpServers
          .filter((srv) => !srvQ || srv.name.toLowerCase().includes(srvQ))
          .slice(0, 25)
          .map((srv) => ({
            id: `mcp-srv:${sub}:${srv.name}`,
            section: "arg" as const,
            label: srv.name,
            description: `${srv.status}${srv.scope ? ` · ${srv.scope}` : ""}`,
            applyText: `/mcp ${sub} ${srv.name}`,
            immediateAction: {
              type: "send_prompt" as const,
              text: `/mcp ${sub} ${srv.name}`,
            },
          }));
      }
      return [];
    }

    // `/skills <subcommand> [skill]`
    if (cmd === "skills") {
      const parts = rest.split(/\s+/);
      const sub = (parts[0] || "").toLowerCase();
      const hasSecondPart = rest.includes(" ");
      if (!hasSecondPart) {
        return SKILLS_SUBCOMMANDS.filter(
          (s) =>
            !sub ||
            s.name.includes(sub) ||
            s.description.toLowerCase().includes(sub),
        ).map((s) => ({
          id: `skills-sub:${s.name}`,
          section: "arg" as const,
          label: `/skills ${s.name}`,
          description: s.description,
          hint: s.hint,
          applyText: s.immediate ? `/skills ${s.name}` : `/skills ${s.name} `,
          immediateAction: s.immediate
            ? { type: "send_prompt" as const, text: `/skills ${s.name}` }
            : undefined,
        }));
      }
      if (sub === "info" || sub === "remove") {
        const sq = parts.slice(1).join(" ").trim().toLowerCase();
        const allSkillNames = new Set<string>(projectSkillIds);
        for (const c of availableCommands) {
          if (isSkillCommand(c, knownSkillIds)) allSkillNames.add(c.name);
        }
        return Array.from(allSkillNames)
          .sort()
          .filter((name) => !sq || name.toLowerCase().includes(sq))
          .slice(0, 25)
          .map((name) => ({
            id: `skills-item:${sub}:${name}`,
            section: "arg" as const,
            label: name,
            description: libraryMap.get(name)?.description || "",
            applyText: `/skills ${sub} ${name}`,
            immediateAction: {
              type: "send_prompt" as const,
              text: `/skills ${sub} ${name}`,
            },
          }));
      }
      return [];
    }

    // `/session <subcommand>`
    if (cmd === "session") {
      if (rest.includes(" ")) return [];
      return SESSION_SUBCOMMANDS.filter(
        (s) =>
          !argLower ||
          s.name.includes(argLower) ||
          s.description.toLowerCase().includes(argLower),
      ).map((s) => ({
        id: `session-sub:${s.name}`,
        section: "arg" as const,
        label: `/session ${s.name}`,
        description: s.description,
        hint: s.hint,
        applyText: s.immediate ? `/session ${s.name}` : `/session ${s.name} `,
        immediateAction: s.immediate
          ? { type: "send_prompt" as const, text: `/session ${s.name}` }
          : undefined,
      }));
    }

    return [];
  }

  // ── Stage 1: Command & Skill completion (`/<query>`) ──
  const q = draft.slice(1).toLowerCase();

  // Merge live ACP commands (if running) or cold-start fallback + project skills
  const merged = new Map<string, AvailableCommand>();
  const sourceCommands =
    availableCommands.length > 0 ? availableCommands : FALLBACK_BUILTINS;
  for (const c of sourceCommands) {
    merged.set(c.name, c);
  }

  // Always expose Helena-native `/effort` if reasoning_effort option exists (or in cold-start)
  const effortOpt = findConfigOption(configOptions, "reasoning_effort");
  if ((effortOpt || availableCommands.length === 0) && !merged.has("effort")) {
    merged.set("effort", {
      name: "effort",
      description: effortOpt
        ? `Set thinking effort (current: ${
            effortOpt.options.find((o) => o.value === effortOpt.current_value)
              ?.name || effortOpt.current_value
          })`
        : "Set thinking / reasoning effort level",
      hint: "<level>",
    });
  }

  // Ensure `/mode` is exposed when mode config option exists
  const modeOpt = findConfigOption(configOptions, "mode");
  if (modeOpt && !merged.has("mode")) {
    merged.set("mode", {
      name: "mode",
      description: `Switch mode (current: ${
        modeOpt.options.find((o) => o.value === modeOpt.current_value)?.name ||
        modeOpt.current_value
      })`,
      hint: "<mode>",
    });
  }

  // Ensure project skills appear even before the ACP session is started
  if (availableCommands.length === 0) {
    for (const sid of projectSkillIds) {
      if (!merged.has(sid)) {
        const info = libraryMap.get(sid);
        merged.set(sid, {
          name: sid,
          description: info?.description || `Run project skill ${sid}`,
          hint: "instructions for the skill",
        });
      }
    }
  }

  const instantZeroArgBuiltins = new Set([
    "usage",
    "context",
    "compact",
    "env",
    "list-dirs",
    "clear",
    "version",
  ]);

  const builtins: Array<{ score: number; item: SlashSuggestion }> = [];
  const skills: Array<{ score: number; item: SlashSuggestion }> = [];

  for (const cmd of merged.values()) {
    const score = rankCommand(cmd.name, cmd.description, q);
    if (score >= 9999) continue;
    const isSkill = isSkillCommand(cmd, knownSkillIds);
    const isInstant = !isSkill && instantZeroArgBuiltins.has(cmd.name);
    const item: SlashSuggestion = {
      id: `${isSkill ? "skill" : "builtin"}:${cmd.name}`,
      section: isSkill ? "skill" : "builtin",
      label: `/${cmd.name}`,
      description: cmd.description,
      hint: cmd.hint ?? undefined,
      applyText: `/${cmd.name} `,
      immediateAction: isInstant
        ? { type: "send_prompt", text: `/${cmd.name}` }
        : undefined,
    };
    if (isSkill) {
      skills.push({ score, item });
    } else {
      builtins.push({ score, item });
    }
  }

  builtins.sort(
    (a, b) => a.score - b.score || a.item.label.localeCompare(b.item.label),
  );
  skills.sort(
    (a, b) => a.score - b.score || a.item.label.localeCompare(b.item.label),
  );

  // Keep popup snappy while showing rich results across both groups
  const maxBuiltins = q ? 20 : 18;
  const maxSkills = q ? 20 : 20;
  return [
    ...builtins.slice(0, maxBuiltins).map((x) => x.item),
    ...skills.slice(0, maxSkills).map((x) => x.item),
  ];
}
