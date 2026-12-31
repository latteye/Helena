import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Bot,
  Brain,
  Calendar,
  Check,
  ChevronDown,
  Cpu,
  Eye,
  Gauge,
  Loader2,
  Plug,
  Power,
  RefreshCw,
  Search,
  Send,
  Shield,
  Slash,
  SlidersHorizontal,
  Sparkles,
  User,
  Wrench,
  X,
} from "lucide-react";
import type { I18nStrings } from "../i18n";
import type {
  AgentSessionSnapshot,
  CopilotAccountRef,
  CopilotAccountUsage,
  CopilotAccountsState,
  SessionConfigOption,
} from "../types";
import {
  accountRefKey,
  formatAccountHostBadge,
} from "./CopilotAccountSwitcher";
import {
  findConfigOption,
  type ParsedMcpServer,
} from "../utils/slashCommands";

type MenuTab = "config" | "usage" | "mcp";

interface Props {
  session: AgentSessionSnapshot | null | undefined;
  configOptions: SessionConfigOption[];
  configLoading?: boolean;
  isLive: boolean;
  isBusyTurn: boolean;
  usagePct: number | null;
  formatTokens: (n: number) => string;
  accountUsage: CopilotAccountUsage | null;
  accountUsageLoading: boolean;
  accountUsageError: string | null;
  onRefreshAccountUsage: () => Promise<void> | void;
  copilotAccounts?: CopilotAccountsState | null;
  projectAccount?: CopilotAccountRef | null;
  copilotAccountSwitching?: boolean;
  onSwitchGlobalAccount?: (login: string, host: string) => Promise<void>;
  onSetProjectAccount?: (account: CopilotAccountRef | null) => Promise<void>;
  onRefreshCopilotAccounts?: () => Promise<void>;
  onOpenCopilotLogin?: () => Promise<void>;
  onConfigChange: (configId: string, value: string) => Promise<void> | void;
  onRunSilentCommand: (command: string) => Promise<string>;
  onSendPrompt: (text: string) => void;
  onInsertPrompt: (text: string) => void;
  onOpenSlashMenu: () => void;
  mcpServers: ParsedMcpServer[];
  mcpRawOutput: string;
  mcpLoading: boolean;
  onRefreshMcp: () => Promise<void>;
  t: I18nStrings;
}

function formatNumber(n: number): string {
  return Math.round(n).toLocaleString();
}

function formatPercent(pct: number): string {
  if (!Number.isFinite(pct)) return "0%";
  const rounded = Math.round(pct * 10) / 10;
  return Number.isInteger(rounded) ? `${rounded}%` : `${rounded.toFixed(1)}%`;
}

function quotaBarColor(pctUsed: number): string {
  if (pctUsed >= 75) return "bg-rose-500";
  if (pctUsed >= 50) return "bg-amber-500";
  return "bg-emerald-500";
}

function contextBarColor(pct: number): string {
  if (pct >= 88) return "bg-rose-500";
  if (pct >= 70) return "bg-amber-500";
  return "bg-emerald-500";
}

function formatPlanLabel(plan: string): string {
  if (!plan) return "Copilot";
  return plan
    .split(/[_\s-]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

function mcpDotClass(status: ParsedMcpServer["status"]): string {
  switch (status) {
    case "connected":
      return "bg-emerald-400";
    case "pending":
      return "bg-amber-400 animate-pulse";
    case "error":
      return "bg-rose-400";
    default:
      return "bg-slate-500";
  }
}

export const ComposerControlBar: React.FC<Props> = ({
  session,
  configOptions,
  configLoading = false,
  isLive,
  isBusyTurn,
  usagePct,
  formatTokens,
  accountUsage,
  accountUsageLoading,
  accountUsageError,
  onRefreshAccountUsage,
  copilotAccounts = null,
  projectAccount = null,
  copilotAccountSwitching = false,
  onSwitchGlobalAccount,
  onSetProjectAccount,
  onRefreshCopilotAccounts,
  onOpenCopilotLogin,
  onConfigChange,
  onRunSilentCommand,
  onSendPrompt,
  onInsertPrompt,
  onOpenSlashMenu,
  mcpServers,
  mcpRawOutput,
  mcpLoading,
  onRefreshMcp,
  t,
}) => {
  const [menuOpen, setMenuOpen] = useState(false);
  const [activeTab, setActiveTab] = useState<MenuTab>("config");
  const [modelPickerOpen, setModelPickerOpen] = useState(false);
  const [modelSearch, setModelSearch] = useState("");
  const [usageOutput, setUsageOutput] = useState<string>("");
  const [contextOutput, setContextOutput] = useState<string>("");
  const [usageLoading, setUsageLoading] = useState(false);
  const [usageError, setUsageError] = useState<string | null>(null);
  const [mcpDetailName, setMcpDetailName] = useState<string | null>(null);
  const [mcpDetailOutput, setMcpDetailOutput] = useState<string>("");
  const [mcpActionBusy, setMcpActionBusy] = useState<string | null>(null);
  const [mcpError, setMcpError] = useState<string | null>(null);

  const rootRef = useRef<HTMLDivElement>(null);
  const modelSearchRef = useRef<HTMLInputElement>(null);

  // Close popover on click outside or Escape
  useEffect(() => {
    if (!menuOpen) return;
    const onMouseDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", onMouseDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onMouseDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [menuOpen]);

  useEffect(() => {
    if (menuOpen && activeTab === "config" && modelPickerOpen) {
      setModelSearch("");
      window.setTimeout(() => modelSearchRef.current?.focus(), 20);
    }
  }, [menuOpen, activeTab, modelPickerOpen]);

  const modelOpt = findConfigOption(configOptions, "model");
  const effortOpt = findConfigOption(configOptions, "reasoning_effort");
  const modeOpt = findConfigOption(configOptions, "mode");
  const permOpt = findConfigOption(configOptions, "allow_all");
  const agentOpt = findConfigOption(configOptions, "agent");

  const primaryAccountQuota =
    accountUsage?.premium ?? accountUsage?.chat ?? null;
  const accountPctUsed =
    primaryAccountQuota && !primaryAccountQuota.unlimited
      ? Math.max(0, Math.min(100, primaryAccountQuota.percent_used))
      : null;

  const currentChoiceName = (opt?: SessionConfigOption) => {
    if (!opt) return "";
    return (
      opt.options.find((c) => c.value === opt.current_value)?.name ||
      opt.current_value ||
      opt.name
    );
  };

  const filteredModels = useMemo(() => {
    if (!modelOpt) return [];
    const q = modelSearch.trim().toLowerCase();
    if (!q) return modelOpt.options;
    return modelOpt.options.filter(
      (c) =>
        c.name.toLowerCase().includes(q) ||
        c.value.toLowerCase().includes(q) ||
        c.description.toLowerCase().includes(q),
    );
  }, [modelOpt, modelSearch]);

  const connectedMcpCount = useMemo(
    () => mcpServers.filter((s) => s.status === "connected").length,
    [mcpServers],
  );

  const loadSessionContextInfo = async () => {
    if (!isLive) {
      setUsageError(t.ctrlStartSessionFirst);
      return;
    }
    if (isBusyTurn) {
      setUsageError(t.ctrlBusyHint);
      return;
    }
    setUsageLoading(true);
    setUsageError(null);
    try {
      const u = await onRunSilentCommand("/usage");
      setUsageOutput(u);
      try {
        const c = await onRunSilentCommand("/context");
        setContextOutput(c);
      } catch {
        // /context may be unavailable before first turn; ignore cleanly
      }
    } catch (err) {
      setUsageError(String(err));
    } finally {
      setUsageLoading(false);
    }
  };

  const handleSelectTab = (tab: MenuTab) => {
    setActiveTab(tab);
    if (tab === "usage") {
      void onRefreshAccountUsage();
      if (isLive && !isBusyTurn) {
        void loadSessionContextInfo();
      } else {
        setUsageError(null);
      }
    }
    if (tab === "mcp" && isLive && !isBusyTurn) {
      setMcpError(null);
      void onRefreshMcp().catch((err) => setMcpError(String(err)));
    }
  };

  const toggleMenu = () => {
    const next = !menuOpen;
    setMenuOpen(next);
    if (next) {
      if (activeTab === "usage") {
        void onRefreshAccountUsage();
        if (isLive && !isBusyTurn) {
          void loadSessionContextInfo();
        }
      } else if (activeTab === "mcp" && isLive && !isBusyTurn) {
        setMcpError(null);
        void onRefreshMcp().catch((err) => setMcpError(String(err)));
      }
    }
  };

  const handleMcpAction = async (
    key: string,
    cmd: string,
    showAsDetailFor?: string,
  ) => {
    if (!isLive) {
      setMcpError(t.ctrlStartSessionFirst);
      return;
    }
    if (isBusyTurn) {
      setMcpError(t.ctrlBusyHint);
      return;
    }
    setMcpActionBusy(key);
    setMcpError(null);
    try {
      const out = await onRunSilentCommand(cmd);
      if (showAsDetailFor) {
        setMcpDetailName(showAsDetailFor);
        setMcpDetailOutput(out);
      } else {
        await onRefreshMcp();
      }
    } catch (err) {
      setMcpError(String(err));
    } finally {
      setMcpActionBusy(null);
    }
  };

  const tooltipSummary = useMemo(() => {
    const parts: string[] = [t.ctrlMenuButtonTitle];
    if (modelOpt) parts.push(`${t.ctrlModel}: ${currentChoiceName(modelOpt)}`);
    if (effortOpt)
      parts.push(`${t.ctrlEffort}: ${currentChoiceName(effortOpt)}`);
    if (usagePct !== null) parts.push(`${t.ctrlContext}: ${usagePct}%`);
    if (accountPctUsed !== null)
      parts.push(`${t.ctrlAccountQuota}: ${formatPercent(accountPctUsed)}`);
    return parts.join(" · ");
  }, [
    t,
    modelOpt,
    effortOpt,
    usagePct,
    accountPctUsed,
  ]);

  const renderPillRow = (
    opt: SessionConfigOption,
    label: string,
    icon: React.ReactNode,
    activeClass: string,
  ) => (
    <div>
      <div className="mb-1 flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
        {icon}
        <span>{label}</span>
      </div>
      <div className="flex flex-wrap gap-1">
        {opt.options.map((choice) => {
          const active = choice.value === opt.current_value;
          return (
            <button
              key={choice.value}
              type="button"
              onClick={() => void onConfigChange(opt.id, choice.value)}
              title={choice.description || choice.name}
              className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] transition cursor-pointer ${
                active
                  ? activeClass
                  : "border-slate-800 bg-slate-950 text-slate-300 hover:border-slate-700 hover:text-slate-100"
              }`}
            >
              <span>{choice.name}</span>
              {active && <Check className="h-3 w-3 shrink-0" />}
            </button>
          );
        })}
      </div>
    </div>
  );

  return (
    <div ref={rootRef} className="relative shrink-0">
      <button
        type="button"
        onClick={toggleMenu}
        title={tooltipSummary}
        aria-label={t.ctrlMenuButtonTitle}
        aria-expanded={menuOpen}
        className={`inline-flex h-7 w-7 items-center justify-center rounded-lg border transition cursor-pointer ${
          menuOpen
            ? "border-indigo-500/70 bg-indigo-950/60 text-indigo-200"
            : "border-slate-800 bg-slate-900/90 text-slate-400 hover:border-slate-700 hover:text-slate-200"
        }`}
      >
        <SlidersHorizontal className="h-3.5 w-3.5" />
      </button>

      {menuOpen && (
        <div className="absolute bottom-full left-0 z-40 mb-2 w-[380px] max-w-[calc(100vw-2rem)] rounded-xl border border-slate-700 bg-slate-900 p-2.5 shadow-2xl">
          {/* Header tabs + quick slash button + close */}
          <div className="flex items-center justify-between gap-2 border-b border-slate-800 pb-2">
            <div className="flex items-center gap-1 rounded-lg bg-slate-950 p-0.5">
              <button
                type="button"
                onClick={() => handleSelectTab("config")}
                className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium transition cursor-pointer ${
                  activeTab === "config"
                    ? "bg-indigo-600/25 text-indigo-200"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                <Sparkles className="h-3 w-3" />
                <span>{t.ctrlTabConfig}</span>
              </button>
              <button
                type="button"
                onClick={() => handleSelectTab("usage")}
                className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium transition cursor-pointer ${
                  activeTab === "usage"
                    ? "bg-emerald-600/20 text-emerald-200"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                <Gauge className="h-3 w-3" />
                <span>{t.ctrlTabUsage}</span>
                {accountPctUsed !== null && (
                  <span className="font-mono text-[10px] opacity-80">
                    {formatPercent(accountPctUsed)}
                  </span>
                )}
              </button>
              <button
                type="button"
                onClick={() => handleSelectTab("mcp")}
                className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium transition cursor-pointer ${
                  activeTab === "mcp"
                    ? "bg-sky-600/20 text-sky-200"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                <Plug className="h-3 w-3" />
                <span>{t.ctrlMcp}</span>
                {mcpServers.length > 0 && (
                  <span className="font-mono text-[10px] opacity-80">
                    {connectedMcpCount}/{mcpServers.length}
                  </span>
                )}
              </button>
            </div>

            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => {
                  setMenuOpen(false);
                  onOpenSlashMenu();
                }}
                title={t.ctrlSlashButtonTitle}
                className="inline-flex h-6 w-6 items-center justify-center rounded-md border border-slate-800 bg-slate-950 text-slate-400 hover:border-indigo-500/50 hover:text-indigo-300 cursor-pointer"
              >
                <Slash className="h-3 w-3" />
              </button>
              <button
                type="button"
                onClick={() => setMenuOpen(false)}
                className="inline-flex h-6 w-6 items-center justify-center rounded-md text-slate-400 hover:bg-slate-800 hover:text-slate-200 cursor-pointer"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          {/* TAB 1: CONFIG (Model, Thinking Effort, Mode, Permissions, Agent) */}
          {activeTab === "config" && (
            <div className="mt-2.5 max-h-[60vh] space-y-3 overflow-y-auto pr-0.5">
              {!modelOpt && configLoading && (
                <div className="flex items-center justify-center gap-2 py-4 text-xs text-slate-400">
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-indigo-400" />
                  <span>{t.ctrlLoadingOptions}</span>
                </div>
              )}

              {/* Model selector */}
              {modelOpt && (
                <div>
                  <div className="mb-1 flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                    <Sparkles className="h-3 w-3 text-indigo-400" />
                    <span>{t.ctrlModel}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setModelPickerOpen((v) => !v)}
                    className="flex w-full items-center justify-between gap-2 rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-left text-xs text-slate-100 hover:border-indigo-500/60 cursor-pointer"
                  >
                    <span className="truncate font-medium">
                      {currentChoiceName(modelOpt)}
                    </span>
                    <ChevronDown
                      className={`h-3.5 w-3.5 shrink-0 text-slate-400 transition-transform ${
                        modelPickerOpen ? "rotate-180" : ""
                      }`}
                    />
                  </button>

                  {modelPickerOpen && (
                    <div className="mt-1.5 rounded-lg border border-slate-800 bg-slate-950 p-1.5">
                      <div className="flex items-center gap-1.5 rounded-md border border-slate-800 bg-slate-900 px-2 py-1">
                        <Search className="h-3 w-3 shrink-0 text-slate-400" />
                        <input
                          ref={modelSearchRef}
                          type="text"
                          value={modelSearch}
                          onChange={(e) => setModelSearch(e.target.value)}
                          placeholder={t.ctrlSearchModels}
                          className="w-full bg-transparent text-xs text-slate-100 placeholder-slate-500 focus:outline-none"
                        />
                        {modelSearch && (
                          <button
                            type="button"
                            onClick={() => setModelSearch("")}
                            className="text-slate-400 hover:text-slate-200 cursor-pointer"
                          >
                            <X className="h-3 w-3" />
                          </button>
                        )}
                      </div>
                      <div className="mt-1 max-h-48 space-y-0.5 overflow-y-auto">
                        {filteredModels.map((choice) => {
                          const active =
                            choice.value === modelOpt.current_value;
                          return (
                            <button
                              key={choice.value}
                              type="button"
                              onClick={() => {
                                setModelPickerOpen(false);
                                void onConfigChange(modelOpt.id, choice.value);
                              }}
                              className={`flex w-full items-start justify-between gap-2 rounded-md px-2 py-1.5 text-left text-xs transition cursor-pointer ${
                                active
                                  ? "bg-indigo-600/20 text-indigo-200"
                                  : "text-slate-200 hover:bg-slate-800"
                              }`}
                            >
                              <div className="min-w-0 flex-1">
                                <div className="truncate font-medium">
                                  {choice.name}
                                </div>
                                {choice.description && (
                                  <div className="truncate text-[10px] text-slate-400">
                                    {choice.description}
                                  </div>
                                )}
                              </div>
                              {active && (
                                <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-indigo-400" />
                              )}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* Thinking Effort */}
              {effortOpt &&
                effortOpt.options.length > 0 &&
                renderPillRow(
                  effortOpt,
                  t.ctrlEffort,
                  <Brain className="h-3 w-3 text-violet-400" />,
                  "border-violet-500/60 bg-violet-950/50 text-violet-200 font-medium",
                )}

              {/* Mode */}
              {modeOpt &&
                modeOpt.options.length > 0 &&
                renderPillRow(
                  modeOpt,
                  t.ctrlMode,
                  <Wrench className="h-3 w-3 text-sky-400" />,
                  "border-sky-500/60 bg-sky-950/50 text-sky-200 font-medium",
                )}

              {/* Permissions */}
              {permOpt &&
                permOpt.options.length > 0 &&
                renderPillRow(
                  permOpt,
                  t.ctrlPermissions,
                  <Shield className="h-3 w-3 text-amber-400" />,
                  "border-amber-500/60 bg-amber-950/50 text-amber-200 font-medium",
                )}

              {/* Agent */}
              {agentOpt &&
                agentOpt.options.length > 1 &&
                renderPillRow(
                  agentOpt,
                  t.ctrlAgent,
                  <Bot className="h-3 w-3 text-cyan-400" />,
                  "border-cyan-500/60 bg-cyan-950/50 text-cyan-200 font-medium",
                )}

              {!isLive && modelOpt && (
                <div className="border-t border-slate-800 pt-2 text-[10px] text-slate-400">
                  {t.ctrlPreSessionPendingHint}
                </div>
              )}
            </div>
          )}

          {/* TAB 2: USAGE (1. Session Context + 2. GitHub Copilot Account Monthly Quota) */}
          {activeTab === "usage" && (
            <div className="mt-2.5 max-h-[62vh] space-y-3 overflow-y-auto pr-0.5">
              {/* Card 1: Current Session Context */}
              <div className="rounded-lg border border-slate-800 bg-slate-950/80 p-2.5">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-100">
                    <Cpu className="h-3.5 w-3.5 text-sky-400" />
                    <span>{t.ctrlContextTitle}</span>
                  </div>
                  <button
                    type="button"
                    disabled={usageLoading || !isLive || isBusyTurn}
                    onClick={() => void loadSessionContextInfo()}
                    className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-200 hover:bg-slate-700 disabled:opacity-40 cursor-pointer"
                  >
                    <RefreshCw
                      className={`h-2.5 w-2.5 ${usageLoading ? "animate-spin" : ""}`}
                    />
                    {t.ctrlRefresh}
                  </button>
                </div>

                {session?.usage &&
                session.usage.size > 0 &&
                usagePct !== null ? (
                  <div className="mt-2">
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="text-slate-400">
                        {t.ctrlContextWindow}
                      </span>
                      <span className="font-mono text-slate-200">
                        {formatTokens(session.usage.used)} /{" "}
                        {formatTokens(session.usage.size)} ({usagePct}%)
                      </span>
                    </div>
                    <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
                      <div
                        style={{ width: `${usagePct}%` }}
                        className={`h-full rounded-full transition-all ${contextBarColor(usagePct)}`}
                      />
                    </div>
                  </div>
                ) : (
                  <p className="mt-1.5 text-[11px] text-slate-400">
                    {isLive ? t.loading : t.ctrlStartSessionFirst}
                  </p>
                )}

                {usageError && (
                  <p className="mt-1.5 text-[11px] text-slate-400">
                    {usageError}
                  </p>
                )}

                {usageLoading && !contextOutput && !usageOutput && (
                  <div className="mt-2 flex items-center gap-1.5 text-[11px] text-slate-400">
                    <Loader2 className="h-3 w-3 animate-spin" />
                    <span>{t.loading}</span>
                  </div>
                )}

                {contextOutput && (
                  <pre className="mt-2 max-h-32 overflow-y-auto whitespace-pre-wrap rounded-md border border-slate-800 bg-slate-900/90 p-2 font-mono text-[10px] leading-relaxed text-slate-200">
                    {contextOutput}
                  </pre>
                )}

                {usageOutput && (
                  <div className="mt-2">
                    <div className="mb-1 text-[10px] font-medium uppercase tracking-wider text-slate-500">
                      {t.ctrlSessionTurnUsage}
                    </div>
                    <pre className="max-h-28 overflow-y-auto whitespace-pre-wrap rounded-md border border-slate-800 bg-slate-900/90 p-2 font-mono text-[10px] leading-relaxed text-slate-300">
                      {usageOutput}
                    </pre>
                  </div>
                )}

                <div className="mt-2 flex items-center justify-between gap-2 border-t border-slate-800/80 pt-2">
                  <button
                    type="button"
                    disabled={!isLive}
                    onClick={() => {
                      setMenuOpen(false);
                      onSendPrompt("/compact");
                    }}
                    className="inline-flex items-center gap-1 rounded border border-amber-500/40 bg-amber-950/50 px-2 py-0.5 text-[10px] font-medium text-amber-300 hover:bg-amber-900/50 disabled:opacity-40 cursor-pointer"
                  >
                    {t.ctrlCompactContext}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setMenuOpen(false);
                      onSendPrompt("/context");
                    }}
                    className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] text-slate-400 hover:bg-slate-800 hover:text-slate-200 cursor-pointer"
                  >
                    <Send className="h-2.5 w-2.5" />
                    {t.ctrlSendToChat} (`/context`)
                  </button>
                </div>
              </div>

              {/* Card 2: GitHub Copilot Account Monthly Quota */}
              <div className="rounded-lg border border-slate-800 bg-slate-950/80 p-2.5">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-100">
                    <Gauge className="h-3.5 w-3.5 text-emerald-400" />
                    <span>{t.ctrlAccountQuotaTitle}</span>
                  </div>
                  <button
                    type="button"
                    disabled={accountUsageLoading}
                    onClick={() => {
                      void onRefreshAccountUsage();
                      if (onRefreshCopilotAccounts) {
                        void onRefreshCopilotAccounts();
                      }
                    }}
                    className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-200 hover:bg-slate-700 disabled:opacity-40 cursor-pointer"
                  >
                    <RefreshCw
                      className={`h-2.5 w-2.5 ${accountUsageLoading ? "animate-spin" : ""}`}
                    />
                    {t.ctrlRefresh}
                  </button>
                </div>

                {/* Quick Account Switcher (Project binding + Global account) */}
                {copilotAccounts &&
                  (copilotAccounts.accounts.length > 0 || projectAccount) &&
                  (onSetProjectAccount || onSwitchGlobalAccount) && (
                    <div className="mt-2 rounded-md border border-slate-800/90 bg-slate-900/70 p-2 space-y-1.5">
                      {onSetProjectAccount && (
                        <div className="flex items-center justify-between gap-2 text-[10px]">
                          <span className="inline-flex items-center gap-1 text-slate-400 shrink-0">
                            <User className="h-3 w-3 text-indigo-400" />
                            <span>{t.copilotAccountSwitchProject}</span>
                          </span>
                          <select
                            disabled={copilotAccountSwitching}
                            value={
                              projectAccount ? accountRefKey(projectAccount) : "__global__"
                            }
                            onChange={(e) => {
                              const val = e.target.value;
                              if (val === "__global__") {
                                void onSetProjectAccount(null);
                                return;
                              }
                              const picked = copilotAccounts.accounts.find(
                                (a) => accountRefKey(a) === val,
                              );
                              if (picked) {
                                void onSetProjectAccount({
                                  login: picked.login,
                                  host: picked.host,
                                });
                              }
                            }}
                            className="min-w-0 max-w-[190px] truncate rounded border border-slate-700 bg-slate-950 px-1.5 py-0.5 text-[10px] font-mono text-slate-200 focus:border-indigo-500 focus:outline-none disabled:opacity-50"
                          >
                            <option value="__global__">
                              {t.copilotAccountProjectFollowsGlobalShort}
                              {copilotAccounts.active
                                ? ` (@${copilotAccounts.active.login})`
                                : ""}
                            </option>
                            {copilotAccounts.accounts.map((acc) => {
                              const hostBadge = formatAccountHostBadge(acc.host);
                              return (
                                <option
                                  key={accountRefKey(acc)}
                                  value={accountRefKey(acc)}
                                >
                                  @{acc.login}
                                  {hostBadge ? ` (${hostBadge})` : ""}
                                </option>
                              );
                            })}
                            {projectAccount &&
                              !copilotAccounts.accounts.some(
                                (a) => accountRefKey(a) === accountRefKey(projectAccount),
                              ) && (
                                <option value={accountRefKey(projectAccount)}>
                                  @{projectAccount.login}{" "}
                                  {t.copilotAccountMissingSuffix}
                                </option>
                              )}
                          </select>
                        </div>
                      )}
                      {onSwitchGlobalAccount && copilotAccounts.accounts.length > 1 && (
                        <div className="flex items-center justify-between gap-2 text-[10px]">
                          <span className="text-slate-400 shrink-0">
                            {t.copilotAccountSwitchGlobal}
                          </span>
                          <select
                            disabled={copilotAccountSwitching}
                            value={
                              copilotAccounts.active
                                ? accountRefKey(copilotAccounts.active)
                                : ""
                            }
                            onChange={(e) => {
                              const picked = copilotAccounts.accounts.find(
                                (a) => accountRefKey(a) === e.target.value,
                              );
                              if (picked) {
                                void onSwitchGlobalAccount(
                                  picked.login,
                                  picked.host,
                                );
                              }
                            }}
                            className="min-w-0 max-w-[190px] truncate rounded border border-slate-700 bg-slate-950 px-1.5 py-0.5 text-[10px] font-mono text-slate-200 focus:border-indigo-500 focus:outline-none disabled:opacity-50"
                          >
                            {copilotAccounts.accounts.map((acc) => {
                              const hostBadge = formatAccountHostBadge(acc.host);
                              return (
                                <option
                                  key={accountRefKey(acc)}
                                  value={accountRefKey(acc)}
                                >
                                  @{acc.login}
                                  {hostBadge ? ` (${hostBadge})` : ""}
                                </option>
                              );
                            })}
                          </select>
                        </div>
                      )}
                      {onOpenCopilotLogin && copilotAccounts.accounts.length < 2 && (
                        <button
                          type="button"
                          onClick={() => void onOpenCopilotLogin()}
                          className="w-full text-left text-[10px] text-indigo-300 hover:text-indigo-200 underline-offset-2 hover:underline cursor-pointer"
                        >
                          + {t.copilotAccountAddBtn}
                        </button>
                      )}
                    </div>
                  )}

                {accountUsageLoading && !accountUsage && (
                  <div className="mt-2 flex items-center gap-2 py-2 text-[11px] text-slate-400">
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    <span>{t.ctrlAccountLoading}</span>
                  </div>
                )}

                {accountUsageError && (
                  <p className="mt-2 rounded-md border border-rose-500/30 bg-rose-950/30 px-2 py-1.5 text-[11px] text-rose-200">
                    {accountUsageError}
                  </p>
                )}

                {accountUsage && (
                  <div className="mt-2 space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                      <div className="flex items-center gap-1.5">
                        {accountUsage.login && (
                          <span className="font-mono text-slate-200">
                            @{accountUsage.login}
                          </span>
                        )}
                        <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-medium text-emerald-300">
                          {formatPlanLabel(accountUsage.plan)}
                        </span>
                      </div>
                      {accountUsage.quota_reset_date && (
                        <div className="inline-flex items-center gap-1 text-[10px] text-slate-400">
                          <Calendar className="h-3 w-3 text-slate-500" />
                          <span>
                            {t.ctrlAccountMonthlyReset}:{" "}
                            <span className="font-mono text-slate-200">
                              {accountUsage.quota_reset_date}
                            </span>
                          </span>
                        </div>
                      )}
                    </div>

                    {primaryAccountQuota && (
                      <div>
                        <div className="flex items-center justify-between text-[11px]">
                          <span className="text-slate-300">
                            {primaryAccountQuota.token_based_billing
                              ? t.ctrlAccountAiCredits
                              : t.ctrlAccountPremiumRequests}
                          </span>
                          {primaryAccountQuota.unlimited ? (
                            <span className="font-mono text-emerald-300">
                              {t.ctrlAccountUnlimited}
                            </span>
                          ) : (
                            <span className="font-mono text-slate-200">
                              {formatPercent(primaryAccountQuota.percent_used)}{" "}
                              {t.ctrlAccountUsed}
                            </span>
                          )}
                        </div>
                        {!primaryAccountQuota.unlimited && (
                          <>
                            <div className="mt-1.5 h-2 w-full overflow-hidden rounded-full bg-slate-800">
                              <div
                                style={{
                                  width: `${Math.max(0, Math.min(100, primaryAccountQuota.percent_used))}%`,
                                }}
                                className={`h-full rounded-full transition-all ${quotaBarColor(primaryAccountQuota.percent_used)}`}
                              />
                            </div>
                            <div className="mt-1 flex items-center justify-between font-mono text-[10px] text-slate-400">
                              <span>
                                {formatNumber(primaryAccountQuota.used)} /{" "}
                                {formatNumber(primaryAccountQuota.entitlement)}
                              </span>
                              <span>
                                {formatNumber(primaryAccountQuota.remaining)}{" "}
                                {t.ctrlAccountRemaining} (
                                {formatPercent(
                                  primaryAccountQuota.percent_remaining,
                                )}
                                )
                              </span>
                            </div>
                          </>
                        )}
                      </div>
                    )}

                    <div className="grid grid-cols-2 gap-1.5 text-[10px]">
                      {accountUsage.chat && (
                        <div className="flex items-center justify-between rounded border border-slate-800/80 bg-slate-900/70 px-2 py-1">
                          <span className="text-slate-400">
                            {t.ctrlAccountChat}
                          </span>
                          <span className="font-mono text-slate-200">
                            {accountUsage.chat.unlimited
                              ? t.ctrlAccountUnlimited
                              : `${formatNumber(accountUsage.chat.used)} / ${formatNumber(accountUsage.chat.entitlement)}`}
                          </span>
                        </div>
                      )}
                      {accountUsage.completions && (
                        <div className="flex items-center justify-between rounded border border-slate-800/80 bg-slate-900/70 px-2 py-1">
                          <span className="text-slate-400">
                            {t.ctrlAccountCompletions}
                          </span>
                          <span className="font-mono text-slate-200">
                            {accountUsage.completions.unlimited
                              ? t.ctrlAccountUnlimited
                              : `${formatNumber(accountUsage.completions.used)} / ${formatNumber(accountUsage.completions.entitlement)}`}
                          </span>
                        </div>
                      )}
                      {primaryAccountQuota &&
                        !primaryAccountQuota.unlimited && (
                          <div className="col-span-2 flex items-center justify-between rounded border border-slate-800/80 bg-slate-900/70 px-2 py-1">
                            <span className="text-slate-400">
                              {t.ctrlAccountOverage}
                            </span>
                            <span className="font-mono text-slate-300">
                              {primaryAccountQuota.overage_permitted
                                ? t.ctrlAccountOverageAllowed
                                : t.ctrlAccountOverageBlocked}
                              {primaryAccountQuota.overage_count > 0
                                ? ` (${formatNumber(primaryAccountQuota.overage_count)})`
                                : ""}
                            </span>
                          </div>
                        )}
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* TAB 3: MCP Servers */}
          {activeTab === "mcp" && (
            <div className="mt-2.5">
              <div className="flex items-center justify-between pb-2">
                <span className="text-xs font-semibold text-slate-100">
                  {t.ctrlMcpTitle}
                </span>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    disabled={mcpLoading || !isLive || isBusyTurn}
                    onClick={() => {
                      setMcpError(null);
                      void onRefreshMcp().catch((err) =>
                        setMcpError(String(err)),
                      );
                    }}
                    className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-200 hover:bg-slate-700 disabled:opacity-40 cursor-pointer"
                  >
                    <RefreshCw
                      className={`h-2.5 w-2.5 ${mcpLoading ? "animate-spin" : ""}`}
                    />
                    {t.ctrlRefresh}
                  </button>
                  <button
                    type="button"
                    disabled={
                      Boolean(mcpActionBusy) || !isLive || isBusyTurn
                    }
                    onClick={() => void handleMcpAction("reload", "/mcp reload")}
                    className="inline-flex items-center gap-1 rounded border border-indigo-500/40 bg-indigo-950/50 px-1.5 py-0.5 text-[10px] text-indigo-300 hover:bg-indigo-900/50 disabled:opacity-40 cursor-pointer"
                  >
                    {t.ctrlMcpReload}
                  </button>
                </div>
              </div>

              {mcpError && (
                <p className="mb-2 rounded-lg border border-rose-500/30 bg-rose-950/30 px-2.5 py-1.5 text-[11px] text-rose-200">
                  {mcpError}
                </p>
              )}

              {mcpLoading && mcpServers.length === 0 ? (
                <div className="flex items-center justify-center gap-2 py-5 text-xs text-slate-400">
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  <span>{t.loading}</span>
                </div>
              ) : mcpServers.length === 0 ? (
                <div className="space-y-2 py-3">
                  <p className="text-[11px] text-slate-400">
                    {!isLive ? t.ctrlStartSessionFirst : t.ctrlMcpEmpty}
                  </p>
                  {mcpRawOutput && (
                    <pre className="max-h-36 overflow-y-auto whitespace-pre-wrap rounded-lg border border-slate-800 bg-slate-950 p-2 font-mono text-[10px] text-slate-300">
                      {mcpRawOutput}
                    </pre>
                  )}
                </div>
              ) : (
                <div className="max-h-56 space-y-1 overflow-y-auto">
                  {mcpServers.map((srv) => {
                    const isDisabled = srv.status === "disabled";
                    const busy = mcpActionBusy === srv.name;
                    return (
                      <div
                        key={srv.name}
                        className="flex items-center justify-between gap-2 rounded-lg border border-slate-800 bg-slate-950/80 px-2.5 py-1.5"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5">
                            <span
                              className={`h-2 w-2 shrink-0 rounded-full ${mcpDotClass(srv.status)}`}
                            />
                            <span className="truncate font-mono text-xs font-medium text-slate-100">
                              {srv.name}
                            </span>
                            {srv.scope && (
                              <span className="rounded bg-slate-800 px-1 py-0.5 text-[9px] text-slate-400">
                                {srv.scope}
                              </span>
                            )}
                          </div>
                          {srv.rawLine && (
                            <div className="truncate text-[10px] text-slate-400">
                              {srv.rawLine}
                            </div>
                          )}
                        </div>
                        <div className="flex shrink-0 items-center gap-1">
                          <button
                            type="button"
                            onClick={() => {
                              setMenuOpen(false);
                              onInsertPrompt(`Use the ${srv.name} MCP server `);
                            }}
                            title={`${t.ctrlMcpUse} ${srv.name}`}
                            className="rounded border border-slate-700 bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-200 hover:bg-slate-700 cursor-pointer"
                          >
                            {t.ctrlMcpUse}
                          </button>
                          <button
                            type="button"
                            disabled={busy || !isLive || isBusyTurn}
                            onClick={() =>
                              void handleMcpAction(
                                srv.name,
                                `/mcp show ${srv.name}`,
                                srv.name,
                              )
                            }
                            title={t.ctrlMcpInspect}
                            className="rounded border border-slate-700 bg-slate-800 p-1 text-slate-300 hover:bg-slate-700 disabled:opacity-40 cursor-pointer"
                          >
                            <Eye className="h-3 w-3" />
                          </button>
                          <button
                            type="button"
                            disabled={busy || !isLive || isBusyTurn}
                            onClick={() =>
                              void handleMcpAction(
                                srv.name,
                                isDisabled
                                  ? `/mcp enable ${srv.name}`
                                  : `/mcp disable ${srv.name}`,
                              )
                            }
                            title={
                              isDisabled ? t.ctrlMcpEnable : t.ctrlMcpDisable
                            }
                            className={`rounded border p-1 disabled:opacity-40 cursor-pointer ${
                              isDisabled
                                ? "border-emerald-500/40 bg-emerald-950/50 text-emerald-300 hover:bg-emerald-900/50"
                                : "border-slate-700 bg-slate-800 text-slate-300 hover:border-rose-500/40 hover:text-rose-300"
                            }`}
                          >
                            {busy ? (
                              <Loader2 className="h-3 w-3 animate-spin" />
                            ) : (
                              <Power className="h-3 w-3" />
                            )}
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {mcpDetailName && mcpDetailOutput && (
                <div className="mt-2 border-t border-slate-800 pt-2">
                  <div className="mb-1 flex items-center justify-between text-[10px] text-slate-400">
                    <span>
                      {t.ctrlMcpDetailsTitle}:{" "}
                      <span className="font-mono text-slate-200">
                        {mcpDetailName}
                      </span>
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        setMcpDetailName(null);
                        setMcpDetailOutput("");
                      }}
                      className="text-slate-400 hover:text-slate-200 cursor-pointer"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </div>
                  <pre className="max-h-32 overflow-y-auto whitespace-pre-wrap rounded-lg border border-slate-800 bg-slate-950 p-2 font-mono text-[10px] text-slate-300">
                    {mcpDetailOutput}
                  </pre>
                </div>
              )}

              <div className="mt-2 flex items-center justify-end border-t border-slate-800 pt-2">
                <button
                  type="button"
                  onClick={() => {
                    setMenuOpen(false);
                    onSendPrompt("/mcp list");
                  }}
                  className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-[10px] text-slate-400 hover:bg-slate-800 hover:text-slate-200 cursor-pointer"
                >
                  <Send className="h-2.5 w-2.5" />
                  {t.ctrlSendToChat} (`/mcp list`)
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
