import { useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  Check,
  ChevronUp,
  Loader2,
  Plus,
  RefreshCw,
  User,
} from "lucide-react";
import type { I18nDict } from "../i18n";
import type { CopilotAccountRef, CopilotAccountsState } from "../types";

export function normalizeCopilotHost(host?: string | null): string {
  const raw = (host ?? "").trim().toLowerCase();
  if (!raw) return "github.com";
  const withoutScheme = raw
    .replace(/^https?:\/\//, "")
    .replace(/\/+$/, "");
  return withoutScheme || "github.com";
}

export function accountRefKey(acc: CopilotAccountRef): string {
  return `${normalizeCopilotHost(acc.host)}|${acc.login.trim().toLowerCase()}`;
}

export function accountRefsEqual(
  a?: CopilotAccountRef | null,
  b?: CopilotAccountRef | null,
): boolean {
  if (!a || !b) return false;
  return accountRefKey(a) === accountRefKey(b);
}

export function formatAccountHostBadge(host?: string | null): string | null {
  const norm = normalizeCopilotHost(host);
  return norm === "github.com" ? null : norm;
}

interface Props {
  accountsState: CopilotAccountsState | null;
  switching: boolean;
  onSwitchGlobal: (login: string, host: string) => Promise<void>;
  onRefresh: () => Promise<void>;
  onAddAccount: () => Promise<void>;
  t: I18nDict;
}

export function CopilotAccountSwitcher({
  accountsState,
  switching,
  onSwitchGlobal,
  onRefresh,
  onAddAccount,
  t,
}: Props) {
  const [open, setOpen] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent) => {
      if (
        containerRef.current &&
        !containerRef.current.contains(e.target as Node)
      ) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
      }
    };
    window.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  const active = accountsState?.active ?? null;
  const accounts = accountsState?.accounts ?? [];
  const envOverride = accountsState?.env_override_var ?? null;
  const activeHostBadge = formatAccountHostBadge(active?.host);

  async function handleRefresh() {
    setRefreshing(true);
    try {
      await onRefresh();
    } finally {
      setRefreshing(false);
    }
  }

  async function handlePick(login: string, host: string) {
    if (
      active &&
      accountRefsEqual(active, { login, host })
    ) {
      setOpen(false);
      return;
    }
    setOpen(false);
    await onSwitchGlobal(login, host);
  }

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        onClick={() => {
          const next = !open;
          setOpen(next);
          if (next) {
            void handleRefresh();
          }
        }}
        disabled={switching}
        className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 hover:bg-slate-800 cursor-pointer transition ${
          envOverride
            ? "text-amber-300"
            : active
              ? "text-slate-300 hover:text-slate-100"
              : "text-slate-400 hover:text-slate-200"
        }`}
        title={
          envOverride
            ? t.copilotAccountEnvOverride.replace("{var}", envOverride)
            : active
              ? `${t.copilotAccountsTitle}: @${active.login}${activeHostBadge ? ` (${activeHostBadge})` : ""}`
              : t.copilotAccountsTitle
        }
      >
        {switching ? (
          <Loader2 className="w-3 h-3 animate-spin text-indigo-400" />
        ) : (
          <User className="w-3 h-3 text-slate-400" />
        )}
        <span className="font-mono max-w-[140px] truncate">
          {switching
            ? t.copilotAccountSwitching
            : active
              ? `@${active.login}`
              : t.copilotAccountNoneLabel}
        </span>
        {activeHostBadge && !switching && (
          <span className="hidden lg:inline rounded bg-slate-800 px-1 text-[9px] text-slate-400 font-mono max-w-[100px] truncate">
            {activeHostBadge}
          </span>
        )}
        {envOverride && !switching && (
          <AlertTriangle className="w-3 h-3 text-amber-400 shrink-0" />
        )}
        <ChevronUp
          className={`w-3 h-3 text-slate-500 transition-transform ${
            open ? "rotate-180" : ""
          }`}
        />
      </button>

      {open && (
        <div className="absolute bottom-full right-0 mb-1.5 z-50 w-72 rounded-xl border border-slate-700 bg-slate-900/98 shadow-2xl backdrop-blur-md overflow-hidden">
          {/* Header */}
          <div className="flex items-center justify-between border-b border-slate-800 px-3 py-2">
            <span className="text-[11px] font-semibold text-slate-200">
              {t.copilotAccountsTitle}
            </span>
            <button
              type="button"
              onClick={() => void handleRefresh()}
              disabled={refreshing}
              className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] text-slate-400 hover:bg-slate-800 hover:text-slate-200 cursor-pointer disabled:opacity-50"
              title={t.ctrlRefresh}
            >
              <RefreshCw
                className={`w-3 h-3 ${refreshing ? "animate-spin" : ""}`}
              />
              <span>{t.ctrlRefresh}</span>
            </button>
          </div>

          {/* Env override warning */}
          {envOverride && (
            <div className="flex items-start gap-2 border-b border-amber-500/30 bg-amber-950/40 px-3 py-2 text-[10px] text-amber-200 leading-relaxed">
              <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0 mt-0.5" />
              <span>
                {t.copilotAccountEnvOverride.replace("{var}", envOverride)}
              </span>
            </div>
          )}

          {/* Account list */}
          <div className="max-h-60 overflow-y-auto p-1.5 space-y-0.5">
            {accounts.length === 0 ? (
              <div className="px-2.5 py-3 text-center text-[11px] text-slate-400">
                {t.copilotAccountNoAccounts}
              </div>
            ) : (
              accounts.map((acc) => {
                const hostBadge = formatAccountHostBadge(acc.host);
                const isCurrent = acc.is_active;
                return (
                  <button
                    key={accountRefKey(acc)}
                    type="button"
                    disabled={switching}
                    onClick={() => void handlePick(acc.login, acc.host)}
                    className={`w-full flex items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left transition cursor-pointer disabled:opacity-50 ${
                      isCurrent
                        ? "bg-indigo-500/15 text-slate-100 border border-indigo-500/30"
                        : "text-slate-300 hover:bg-slate-800 hover:text-slate-100 border border-transparent"
                    }`}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className="font-mono text-xs font-medium truncate">
                          @{acc.login}
                        </span>
                        {isCurrent && (
                          <span className="rounded bg-emerald-500/15 px-1.5 py-0.2 text-[9px] font-medium text-emerald-300 shrink-0">
                            {t.copilotAccountActiveBadge}
                          </span>
                        )}
                      </div>
                      <div className="text-[10px] text-slate-400 font-mono truncate">
                        {hostBadge ?? "github.com"}
                      </div>
                    </div>
                    {isCurrent && (
                      <Check className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                    )}
                  </button>
                );
              })
            )}
          </div>

          {/* Footer: Add Account */}
          <div className="border-t border-slate-800 p-1.5">
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                void onAddAccount();
              }}
              className="w-full inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-700/80 bg-slate-800/70 hover:bg-slate-800 px-2.5 py-1.5 text-[11px] text-slate-200 transition cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5 text-indigo-400" />
              <span>{t.copilotAccountAddBtn}</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
