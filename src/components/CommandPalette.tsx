import { useEffect, useMemo, useRef, useState } from "react";
import {
  BookOpen,
  FolderGit2,
  FolderInput,
  FolderKanban,
  Palette,
  Plug,
  Search,
  Sparkles,
  Terminal,
  User,
} from "lucide-react";
import type { I18nDict } from "../i18n";
import { DEVELOPER_THEMES } from "../themes";
import type { CopilotAccountsState, LibrarySnapshot } from "../types";
import { accountRefKey, formatAccountHostBadge } from "./CopilotAccountSwitcher";

export interface CommandPaletteItem {
  id: string;
  group: string;
  title: string;
  subtitle?: string;
  badge?: string;
  icon: typeof Search;
  swatches?: [string, string, string, string];
  onSelect: () => void;
}

interface Props {
  open: boolean;
  onClose: () => void;
  snapshot: LibrarySnapshot;
  currentThemeId: string;
  t: I18nDict;
  onOpenWorkspace: (projectId: string) => void;
  onOpenProject: (projectId: string) => void;
  onOpenSkill: (skillId: string) => void;
  onOpenMcp: (mcpId: string) => void;
  onOpenInstruction: (layer: "global" | "repo", id: string) => void;
  onOpenRepos: () => void;
  onOpenAdoptWorkspace: () => void;
  onOpenImportSkills: () => void;
  onOpenImportMcps: () => void;
  onOpenImportInstructions: () => void;
  onSelectTheme: (themeId: string) => void;
  copilotAccounts?: CopilotAccountsState | null;
  onSwitchCopilotAccount?: (login: string, host: string) => void;
}

export function CommandPalette({
  open,
  onClose,
  snapshot,
  currentThemeId,
  t,
  onOpenWorkspace,
  onOpenProject,
  onOpenSkill,
  onOpenMcp,
  onOpenInstruction,
  onOpenRepos,
  onOpenAdoptWorkspace,
  onOpenImportSkills,
  onOpenImportMcps,
  onOpenImportInstructions,
  onSelectTheme,
  copilotAccounts,
  onSwitchCopilotAccount,
}: Props) {
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (open) {
      setQuery("");
      setActiveIndex(0);
      setTimeout(() => inputRef.current?.focus(), 20);
    }
  }, [open]);

  const allItems = useMemo<CommandPaletteItem[]>(() => {
    const items: CommandPaletteItem[] = [
      {
        id: "action:adopt",
        group: t.cmdGroupActions,
        title: t.openExistingWorkspace,
        subtitle: t.adoptSubtitle,
        icon: FolderInput,
        onSelect: () => onOpenAdoptWorkspace(),
      },
      {
        id: "action:import-skills",
        group: t.cmdGroupActions,
        title: t.importSkillFolder,
        subtitle: t.skillImportSubtitle,
        icon: Sparkles,
        onSelect: () => onOpenImportSkills(),
      },
      {
        id: "action:import-mcps",
        group: t.cmdGroupActions,
        title: t.mcpImportBtn,
        subtitle: t.mcpImportSubtitle,
        icon: Plug,
        onSelect: () => onOpenImportMcps(),
      },
      {
        id: "action:import-instructions",
        group: t.cmdGroupActions,
        title: t.importInstructionsBtn,
        subtitle: t.instScanModeStowDesc,
        icon: BookOpen,
        onSelect: () => onOpenImportInstructions(),
      },
    ];

    for (const p of snapshot.projects) {
      items.push({
        id: `workspace:${p.id}`,
        group: t.cmdGroupWorkspace,
        title: `${t.openAgentWorkspace}: ${p.name || p.id}`,
        subtitle: p.workspace_path || p.description || p.id,
        badge: "ACP",
        icon: Terminal,
        onSelect: () => onOpenWorkspace(p.id),
      });
    }

    for (const p of snapshot.projects) {
      items.push({
        id: `project:${p.id}`,
        group: t.cmdGroupProjects,
        title: p.name || p.id,
        subtitle: p.workspace_path || p.description || p.id,
        badge: p.id,
        icon: FolderKanban,
        onSelect: () => onOpenProject(p.id),
      });
    }

    for (const s of snapshot.skills) {
      items.push({
        id: `skill:${s.id}`,
        group: t.cmdGroupSkills,
        title: s.id,
        subtitle: s.description || s.name,
        icon: Sparkles,
        onSelect: () => onOpenSkill(s.id),
      });
    }

    for (const m of snapshot.mcps ?? []) {
      items.push({
        id: `mcp:${m.id}`,
        group: t.cmdGroupMcps,
        title: m.id,
        subtitle: m.description || Object.keys(m.servers ?? {}).join(", "),
        badge: `${Object.keys(m.servers ?? {}).length}`,
        icon: Plug,
        onSelect: () => onOpenMcp(m.id),
      });
    }

    for (const g of snapshot.global_instructions) {
      items.push({
        id: `inst:global:${g.id}`,
        group: t.cmdGroupInstructions,
        title: g.id,
        subtitle: t.layerGlobalBadge,
        badge: "L1",
        icon: BookOpen,
        onSelect: () => onOpenInstruction("global", g.id),
      });
    }

    for (const r of snapshot.repo_instructions) {
      items.push({
        id: `inst:repo:${r.id}`,
        group: t.cmdGroupInstructions,
        title: r.id,
        subtitle: t.layerRepoBadge,
        badge: "L2",
        icon: BookOpen,
        onSelect: () => onOpenInstruction("repo", r.id),
      });
    }

    for (const repo of Object.values(snapshot.config.repos)) {
      items.push({
        id: `repo:${repo.id}`,
        group: t.cmdGroupRepos,
        title: repo.id,
        subtitle: repo.local_path,
        icon: FolderGit2,
        onSelect: () => onOpenRepos(),
      });
    }

    if (copilotAccounts && onSwitchCopilotAccount) {
      for (const acc of copilotAccounts.accounts) {
        const hostBadge = formatAccountHostBadge(acc.host);
        items.push({
          id: `copilot-account:${accountRefKey(acc)}`,
          group: t.cmdGroupCopilotAccounts,
          title: `@${acc.login}`,
          subtitle: hostBadge ?? "github.com",
          badge: acc.is_active ? t.copilotAccountActiveBadge : undefined,
          icon: User,
          onSelect: () => onSwitchCopilotAccount(acc.login, acc.host),
        });
      }
    }

    for (const theme of DEVELOPER_THEMES) {
      items.push({
        id: `theme:${theme.id}`,
        group: t.cmdGroupThemes,
        title: theme.name,
        subtitle: `${theme.family} · ${theme.base === "dark" ? t.themeFilterDark : t.themeFilterLight}`,
        badge: theme.id === currentThemeId ? t.themeActive : undefined,
        icon: Palette,
        swatches: theme.colors.swatches,
        onSelect: () => onSelectTheme(theme.id),
      });
    }

    return items;
  }, [
    snapshot,
    currentThemeId,
    copilotAccounts,
    t,
    onOpenWorkspace,
    onOpenProject,
    onOpenSkill,
    onOpenMcp,
    onOpenInstruction,
    onOpenRepos,
    onOpenAdoptWorkspace,
    onOpenImportSkills,
    onOpenImportMcps,
    onOpenImportInstructions,
    onSelectTheme,
    onSwitchCopilotAccount,
  ]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return allItems.slice(0, 30);
    return allItems.filter(
      (item) =>
        item.title.toLowerCase().includes(q) ||
        (item.subtitle && item.subtitle.toLowerCase().includes(q)) ||
        item.group.toLowerCase().includes(q) ||
        (item.badge && item.badge.toLowerCase().includes(q)),
    );
  }, [allItems, query]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  if (!open) return null;

  function handleKeyDown(e: React.KeyboardEvent) {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (e.key === "Escape") {
      e.preventDefault();
      onClose();
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      setActiveIndex((prev) => (filtered.length ? (prev + 1) % filtered.length : 0));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActiveIndex((prev) =>
        filtered.length ? (prev - 1 + filtered.length) % filtered.length : 0,
      );
    } else if (e.key === "Enter" && filtered[activeIndex]) {
      e.preventDefault();
      filtered[activeIndex].onSelect();
      onClose();
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center pt-[12vh] bg-black/55 backdrop-blur-[2px]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="w-full max-w-xl rounded-xl border border-slate-700 bg-slate-900 shadow-2xl overflow-hidden"
        onKeyDown={handleKeyDown}
      >
        <div className="flex items-center gap-2.5 px-4 py-3 border-b border-slate-800">
          <Search className="w-4 h-4 text-indigo-400 shrink-0" />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t.commandPalettePlaceholder}
            className="flex-1 bg-transparent text-sm text-slate-100 placeholder:text-slate-500 focus:outline-none select-text"
          />
          <kbd className="rounded border border-slate-700 bg-slate-950 px-1.5 py-0.5 text-[10px] font-mono text-slate-400">
            ESC
          </kbd>
        </div>

        <div className="max-h-[55vh] overflow-y-auto py-1.5">
          {filtered.length === 0 ? (
            <div className="px-4 py-8 text-center text-xs text-slate-500">
              {t.noMatches}
            </div>
          ) : (
            filtered.map((item, idx) => {
              const Icon = item.icon;
              const prevGroup = idx > 0 ? filtered[idx - 1].group : null;
              const showGroup = item.group !== prevGroup;
              const isActive = idx === activeIndex;
              return (
                <div key={item.id}>
                  {showGroup && (
                    <div className="px-4 pt-2 pb-1 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                      {item.group}
                    </div>
                  )}
                  <button
                    type="button"
                    onMouseEnter={() => setActiveIndex(idx)}
                    onClick={() => {
                      item.onSelect();
                      onClose();
                    }}
                    className={`w-full flex items-center justify-between gap-3 px-4 py-2 text-left transition cursor-pointer ${
                      isActive ? "bg-indigo-600/20 text-slate-50" : "text-slate-300 hover:bg-slate-800/60"
                    }`}
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <Icon
                        className={`w-4 h-4 shrink-0 ${
                          isActive ? "text-indigo-400" : "text-slate-500"
                        }`}
                      />
                      <div className="min-w-0">
                        <div className="text-xs font-medium truncate">
                          {item.title}
                        </div>
                        {item.subtitle && (
                          <div className="text-[11px] text-slate-400 truncate">
                            {item.subtitle}
                          </div>
                        )}
                      </div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      {item.swatches && (
                        <span className="flex items-center gap-1">
                          {item.swatches.map((hex, sIdx) => (
                            <span
                              key={sIdx}
                              className="w-2.5 h-2.5 rounded-full border border-black/20"
                              style={{ backgroundColor: hex }}
                            />
                          ))}
                        </span>
                      )}
                      {item.badge && (
                        <span className="rounded bg-slate-800 border border-slate-700 px-1.5 py-0.5 text-[10px] font-mono text-indigo-300">
                          {item.badge}
                        </span>
                      )}
                    </div>
                  </button>
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
