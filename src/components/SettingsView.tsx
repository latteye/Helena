import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertCircle,
  Bell,
  Check,
  CheckCircle2,
  Coffee,
  FolderOpen,
  GitPullRequest,
  Globe,
  Loader2,
  Moon,
  Palette,
  Plus,
  RefreshCw,
  Save,
  Sun,
  Terminal,
  User,
  Volume2,
} from "lucide-react";
import type { DirtyGuardRegistration } from "../App";
import { api, pickDirectory } from "../api";
import type { I18nDict } from "../i18n";
import {
  applyThemeToDocument,
  DEVELOPER_THEMES,
  type ThemeBase,
} from "../themes";
import type {
  AppSettings,
  CopilotAccountsState,
  GhCliStatus,
  LanguageSetting,
  LibrarySnapshot,
  SyncMode,
  TerminalDetectionResult,
} from "../types";
import {
  accountRefKey,
  formatAccountHostBadge,
} from "./CopilotAccountSwitcher";
import { playNotificationChime } from "../utils/sound";

interface Props {
  settings: AppSettings;
  snapshot: LibrarySnapshot;
  t: I18nDict;
  onSettingsChanged: (next: AppSettings) => Promise<void>;
  onNotify: (msg: string, isError?: boolean) => void;
  onRegisterDirtyGuard?: (guard: DirtyGuardRegistration | null) => void;
  copilotAccounts?: CopilotAccountsState | null;
  copilotAccountSwitching?: boolean;
  onSwitchGlobalAccount?: (login: string, host: string) => Promise<void>;
  onRefreshCopilotAccounts?: () => Promise<void>;
  onOpenCopilotLogin?: () => Promise<void>;
}

export function SettingsView({
  settings,
  snapshot,
  t,
  onSettingsChanged,
  onNotify,
  onRegisterDirtyGuard,
  copilotAccounts = null,
  copilotAccountSwitching = false,
  onSwitchGlobalAccount,
  onRefreshCopilotAccounts,
  onOpenCopilotLogin,
}: Props) {
  const [libraryPath, setLibraryPath] = useState(settings.library_path);
  const [language, setLanguage] = useState<LanguageSetting>(settings.language);
  const [theme, setTheme] = useState<string>(settings.theme || "helena-dark");
  const [desktopNotifications, setDesktopNotifications] = useState<boolean>(
    settings.desktop_notifications ?? true,
  );
  const [notificationSound, setNotificationSound] = useState<boolean>(
    settings.notification_sound ?? true,
  );
  const [autoKeepAwake, setAutoKeepAwake] = useState<boolean>(
    settings.auto_keep_awake ?? false,
  );
  const [githubPrStatus, setGithubPrStatus] = useState<boolean>(
    settings.github_pr_status ?? true,
  );
  const [githubPrReviewPollMinutes, setGithubPrReviewPollMinutes] =
    useState<number>(settings.github_pr_review_poll_minutes ?? 10);
  const [externalTerminal, setExternalTerminal] = useState<string>(
    settings.external_terminal || "system",
  );
  const [terminalInfo, setTerminalInfo] =
    useState<TerminalDetectionResult | null>(null);
  const [ghStatus, setGhStatus] = useState<GhCliStatus | null>(null);
  const [probingGh, setProbingGh] = useState<boolean>(false);
  const [themeFilter, setThemeFilter] = useState<"all" | ThemeBase>("all");
  const [defaultSyncMode, setDefaultSyncMode] = useState<SyncMode>(
    snapshot.config.default_sync_mode,
  );

  const probeGh = useCallback(async () => {
    setProbingGh(true);
    try {
      const status = await api.checkGhCliStatus();
      setGhStatus(status);
    } catch (err) {
      setGhStatus({
        available: false,
        hosts: [],
        error: String(err),
      });
    } finally {
      setProbingGh(false);
    }
  }, []);

  useEffect(() => {
    void probeGh();
    void api
      .detectInstalledTerminals()
      .then((res) => setTerminalInfo(res))
      .catch(() => {});
  }, [probeGh]);

  useEffect(() => {
    setLibraryPath(settings.library_path);
    setLanguage(settings.language);
    setTheme(settings.theme || "helena-dark");
    setDesktopNotifications(settings.desktop_notifications ?? true);
    setNotificationSound(settings.notification_sound ?? true);
    setAutoKeepAwake(settings.auto_keep_awake ?? false);
    setGithubPrStatus(settings.github_pr_status ?? true);
    setGithubPrReviewPollMinutes(settings.github_pr_review_poll_minutes ?? 10);
    setExternalTerminal(settings.external_terminal || "system");
  }, [
    settings.library_path,
    settings.language,
    settings.theme,
    settings.desktop_notifications,
    settings.notification_sound,
    settings.auto_keep_awake,
    settings.github_pr_status,
    settings.github_pr_review_poll_minutes,
    settings.external_terminal,
  ]);

  useEffect(() => {
    setDefaultSyncMode(snapshot.config.default_sync_mode);
  }, [snapshot.config.default_sync_mode]);

  async function handleBrowseLibrary() {
    try {
      const dir = await pickDirectory(t.libraryPath);
      if (dir) setLibraryPath(dir);
    } catch (e) {
      onNotify(String(e), true);
    }
  }

  async function handleSelectTheme(themeId: string) {
    const prevTheme = theme;
    setTheme(themeId);
    applyThemeToDocument(themeId);
    try {
      const nextSettings: AppSettings = {
        ...settings,
        theme: themeId,
      };
      await api.updateAppSettings(nextSettings);
      await onSettingsChanged(nextSettings);
    } catch (err) {
      setTheme(prevTheme);
      applyThemeToDocument(prevTheme);
      onNotify(String(err), true);
    }
  }

  async function saveSettings(): Promise<boolean> {
    try {
      const trimmedLibrary = libraryPath.trim() || settings.library_path;
      const libraryChanged = trimmedLibrary !== settings.library_path;
      const clampedPollMinutes = Math.min(
        1440,
        Math.max(5, Number(githubPrReviewPollMinutes) || 10),
      );
      const nextSettings: AppSettings = {
        library_path: trimmedLibrary,
        language,
        theme,
        desktop_notifications: desktopNotifications,
        notification_sound: notificationSound,
        auto_keep_awake: autoKeepAwake,
        github_pr_status: githubPrStatus,
        github_pr_review_poll_minutes: clampedPollMinutes,
        external_terminal: externalTerminal || "system",
      };
      await api.updateAppSettings(nextSettings);
      if (!libraryChanged) {
        await api.saveLibraryConfig({
          ...snapshot.config,
          default_sync_mode: defaultSyncMode,
        });
      }
      await onSettingsChanged(nextSettings);
      onNotify(t.saved);
      return true;
    } catch (err) {
      onNotify(String(err), true);
      return false;
    }
  }

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    await saveSettings();
  }

  const isDirty =
    (libraryPath.trim() || settings.library_path) !== settings.library_path ||
    language !== settings.language ||
    desktopNotifications !== (settings.desktop_notifications ?? true) ||
    notificationSound !== (settings.notification_sound ?? true) ||
    autoKeepAwake !== (settings.auto_keep_awake ?? false) ||
    githubPrStatus !== (settings.github_pr_status ?? true) ||
    githubPrReviewPollMinutes !==
      (settings.github_pr_review_poll_minutes ?? 10) ||
    externalTerminal !== (settings.external_terminal || "system") ||
    defaultSyncMode !== snapshot.config.default_sync_mode;

  const dirtyHandlersRef = useRef<DirtyGuardRegistration>({
    isDirty: () => false,
    save: async () => true,
  });
  dirtyHandlersRef.current = {
    isDirty: () => isDirty,
    save: saveSettings,
  };

  useEffect(() => {
    if (!onRegisterDirtyGuard) return;
    onRegisterDirtyGuard({
      isDirty: () => dirtyHandlersRef.current.isDirty(),
      save: () => dirtyHandlersRef.current.save(),
    });
    return () => onRegisterDirtyGuard(null);
  }, [onRegisterDirtyGuard]);

  const visibleThemes = DEVELOPER_THEMES.filter(
    (item) => themeFilter === "all" || item.base === themeFilter,
  );

  return (
    <div className="h-full overflow-y-auto p-6">
      <div className="max-w-4xl space-y-6">
        {/* Developer Color Theme Gallery */}
        <section className="rounded-xl border border-slate-800 bg-slate-900/60 p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold text-slate-100 flex items-center gap-2">
                <Palette className="w-4 h-4 text-indigo-400" />
                {t.appearanceTitle}
              </h2>
              <p className="text-xs text-slate-400 mt-0.5">
                {t.appearanceSubtitle}
              </p>
            </div>
            <div className="inline-flex rounded-lg border border-slate-700 bg-slate-950 p-0.5">
              {(
                [
                  { id: "all", label: `${t.themeFilterAll} (${DEVELOPER_THEMES.length})` },
                  {
                    id: "dark",
                    label: `${t.themeFilterDark} (${DEVELOPER_THEMES.filter((x) => x.base === "dark").length})`,
                  },
                  {
                    id: "light",
                    label: `${t.themeFilterLight} (${DEVELOPER_THEMES.filter((x) => x.base === "light").length})`,
                  },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setThemeFilter(tab.id)}
                  className={`rounded-md px-2.5 py-1 text-xs transition cursor-pointer ${
                    themeFilter === tab.id
                      ? "bg-indigo-600 text-white font-medium"
                      : "text-slate-400 hover:text-slate-200"
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {visibleThemes.map((item) => {
              const isSelected = theme === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => void handleSelectTheme(item.id)}
                  className={`group rounded-xl border p-3 text-left transition cursor-pointer ${
                    isSelected
                      ? "border-indigo-500 ring-2 ring-indigo-500/30 bg-slate-950/70"
                      : "border-slate-800 bg-slate-950/40 hover:border-slate-600"
                  }`}
                >
                  {/* Mini IDE window preview */}
                  <div
                    className="rounded-lg overflow-hidden border mb-2.5 h-16 flex"
                    style={{
                      backgroundColor: item.colors.canvas,
                      borderColor: item.colors.borderStrong,
                    }}
                  >
                    <div
                      className="w-1/4 h-full p-1.5 flex flex-col gap-1 border-r"
                      style={{
                        backgroundColor: item.colors.sidebar,
                        borderColor: item.colors.borderStrong,
                      }}
                    >
                      <div
                        className="h-2 rounded-sm w-full"
                        style={{ backgroundColor: item.colors.accent }}
                      />
                      <div
                        className="h-1.5 rounded-sm w-4/5 opacity-60"
                        style={{ backgroundColor: item.colors.textMuted }}
                      />
                      <div
                        className="h-1.5 rounded-sm w-3/5 opacity-40"
                        style={{ backgroundColor: item.colors.textMuted }}
                      />
                    </div>
                    <div className="flex-1 p-2 flex flex-col justify-between">
                      <div className="flex items-center justify-between">
                        <div
                          className="h-2 rounded-sm w-1/2"
                          style={{ backgroundColor: item.colors.textStrong }}
                        />
                        <div className="flex gap-1">
                          {item.colors.swatches.map((hex, idx) => (
                            <span
                              key={idx}
                              className="w-2 h-2 rounded-full"
                              style={{ backgroundColor: hex }}
                            />
                          ))}
                        </div>
                      </div>
                      <div className="space-y-1">
                        <div
                          className="h-1.5 rounded-sm w-4/5 opacity-70"
                          style={{ backgroundColor: item.colors.textBody }}
                        />
                        <div
                          className="h-1.5 rounded-sm w-2/3 opacity-45"
                          style={{ backgroundColor: item.colors.textSecondary }}
                        />
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-slate-100 truncate flex items-center gap-1.5">
                        {item.name}
                        {isSelected && (
                          <Check className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
                        )}
                      </div>
                      <div className="text-[10px] text-slate-400 flex items-center gap-1 mt-0.5">
                        {item.base === "dark" ? (
                          <Moon className="w-2.5 h-2.5" />
                        ) : (
                          <Sun className="w-2.5 h-2.5" />
                        )}
                        {item.family}
                      </div>
                    </div>
                    {isSelected && (
                      <span className="rounded bg-indigo-950 border border-indigo-500/40 px-1.5 py-0.5 text-[10px] text-indigo-300 shrink-0">
                        {t.themeActive}
                      </span>
                    )}
                  </div>
                </button>
              );
            })}
          </div>
        </section>

        {/* General & Library Settings */}
        <form
          onSubmit={handleSave}
          className="rounded-xl border border-slate-800 bg-slate-900/60 p-5 space-y-5 max-w-2xl"
        >
          <h2 className="text-base font-semibold text-slate-100">
            {t.settingsTitle}
          </h2>

          <div>
            <label className="block text-xs font-medium text-slate-300 mb-1">
              {t.libraryPath}
            </label>
            <div className="flex gap-2">
              <input
                value={libraryPath}
                onChange={(e) => setLibraryPath(e.target.value)}
                className="flex-1 rounded-md bg-slate-950 border border-slate-700 px-3 py-1.5 text-sm font-mono text-slate-100 select-text"
              />
              <button
                type="button"
                onClick={handleBrowseLibrary}
                className="inline-flex items-center gap-1.5 rounded-md border border-slate-700 bg-slate-800 hover:bg-slate-700 px-3 py-1.5 text-xs text-slate-200 cursor-pointer"
              >
                <FolderOpen className="w-3.5 h-3.5" />
                {t.browse}
              </button>
            </div>
            <p className="text-xs text-slate-400 mt-1">{t.libraryPathHint}</p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1">
                {t.defaultSyncMode}
              </label>
              <select
                value={defaultSyncMode}
                onChange={(e) => setDefaultSyncMode(e.target.value as SyncMode)}
                className="w-full rounded-md bg-slate-950 border border-slate-700 px-3 py-1.5 text-sm text-slate-100"
              >
                <option value="auto">{t.syncModeAuto}</option>
                <option value="symlink">{t.syncModeSymlink}</option>
                <option value="copy">{t.syncModeCopy}</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1">
                {t.uiLanguage}
              </label>
              <select
                value={language}
                onChange={(e) =>
                  setLanguage(e.target.value as LanguageSetting)
                }
                className="w-full rounded-md bg-slate-950 border border-slate-700 px-3 py-1.5 text-sm text-slate-100"
              >
                <option value="auto">{t.langAuto}</option>
                <option value="en">English</option>
                <option value="zh">简体中文</option>
              </select>
            </div>
          </div>

          {/* Desktop Notifications & Keep Awake */}
          <div className="pt-4 border-t border-slate-800 space-y-3">
            <div>
              <h3 className="text-sm font-semibold text-slate-100 flex items-center gap-2">
                <Bell className="w-4 h-4 text-indigo-400" />
                {t.ergonomicsTitle}
              </h3>
              <p className="text-xs text-slate-400 mt-0.5">
                {t.ergonomicsSubtitle}
              </p>
            </div>

            <label className="flex items-start gap-3 rounded-lg border border-slate-800 bg-slate-950/50 p-3 cursor-pointer hover:border-slate-700">
              <input
                type="checkbox"
                checked={desktopNotifications}
                onChange={(e) => setDesktopNotifications(e.target.checked)}
                className="mt-0.5 rounded border-slate-600 bg-slate-900 accent-indigo-500"
              />
              <div className="min-w-0 flex-1">
                <div className="text-xs font-medium text-slate-200">
                  {t.desktopNotificationsLabel}
                </div>
                <div className="text-[11px] text-slate-400 mt-0.5">
                  {t.desktopNotificationsHint}
                </div>
              </div>
            </label>

            <div className="flex items-start justify-between gap-3 rounded-lg border border-slate-800 bg-slate-950/50 p-3 hover:border-slate-700">
              <label className="flex items-start gap-3 cursor-pointer flex-1 min-w-0">
                <input
                  type="checkbox"
                  checked={notificationSound}
                  onChange={(e) => setNotificationSound(e.target.checked)}
                  className="mt-0.5 rounded border-slate-600 bg-slate-900 accent-indigo-500"
                />
                <div className="min-w-0 flex-1">
                  <div className="text-xs font-medium text-slate-200 flex items-center gap-1.5">
                    <Volume2 className="w-3.5 h-3.5 text-slate-400" />
                    {t.notificationSoundLabel}
                  </div>
                  <div className="text-[11px] text-slate-400 mt-0.5">
                    {t.notificationSoundHint}
                  </div>
                </div>
              </label>
              <button
                type="button"
                onClick={() => playNotificationChime("complete")}
                className="shrink-0 rounded-md border border-slate-700 bg-slate-800 hover:bg-slate-700 px-2.5 py-1 text-[11px] text-slate-200 cursor-pointer"
              >
                {t.testSoundBtn}
              </button>
            </div>

            <label className="flex items-start gap-3 rounded-lg border border-slate-800 bg-slate-950/50 p-3 cursor-pointer hover:border-slate-700">
              <input
                type="checkbox"
                checked={autoKeepAwake}
                onChange={(e) => setAutoKeepAwake(e.target.checked)}
                className="mt-0.5 rounded border-slate-600 bg-slate-900 accent-indigo-500"
              />
              <div className="min-w-0 flex-1">
                <div className="text-xs font-medium text-slate-200 flex items-center gap-1.5">
                  <Coffee className="w-3.5 h-3.5 text-amber-400" />
                  {t.autoKeepAwakeLabel}
                </div>
                <div className="text-[11px] text-slate-400 mt-0.5">
                  {t.autoKeepAwakeHint}
                </div>
              </div>
            </label>
          </div>

          {/* External Terminal (OS-aware) */}
          <div className="pt-4 border-t border-slate-800 space-y-3">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="text-sm font-semibold text-slate-100 flex items-center gap-2">
                  <Terminal className="w-4 h-4 text-emerald-400" />
                  {t.externalTerminalTitle}
                  {terminalInfo && (
                    <span className="rounded-full border border-slate-700 bg-slate-800 px-2 py-0.5 text-[10px] font-mono font-normal text-slate-300">
                      {terminalInfo.os === "macos"
                        ? t.externalTerminalOsBadgeMacos
                        : terminalInfo.os === "windows"
                          ? t.externalTerminalOsBadgeWindows
                          : t.externalTerminalOsBadgeLinux}
                    </span>
                  )}
                </h3>
                <p className="text-xs text-slate-400 mt-0.5">
                  {t.externalTerminalSubtitle}
                </p>
              </div>
            </div>

            <div className="rounded-lg border border-slate-800 bg-slate-950/50 p-3 flex flex-wrap items-center justify-between gap-3">
              <label
                htmlFor="helena-external-terminal"
                className="text-xs font-medium text-slate-200"
              >
                {t.externalTerminalLabel}
              </label>
              <select
                id="helena-external-terminal"
                value={externalTerminal}
                onChange={(e) => setExternalTerminal(e.target.value)}
                className="rounded-md bg-slate-950 border border-slate-700 px-3 py-1.5 text-xs text-slate-100 min-w-[220px]"
              >
                {terminalInfo ? (
                  terminalInfo.options.map((opt) => (
                    <option
                      key={opt.id}
                      value={opt.id}
                      disabled={!opt.available && opt.id !== externalTerminal}
                    >
                      {opt.is_default
                        ? `${t.externalTerminalSystemDefault} (${opt.name})`
                        : opt.name}
                      {!opt.available
                        ? ` — ${t.externalTerminalNotInstalled}`
                        : ""}
                    </option>
                  ))
                ) : (
                  <option value="system">
                    {t.externalTerminalSystemDefault}
                  </option>
                )}
              </select>
            </div>
          </div>

          {/* GitHub Copilot Accounts (User Switch) */}
          <div className="pt-4 border-t border-slate-800 space-y-3">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="text-sm font-semibold text-slate-100 flex items-center gap-2">
                  <User className="w-4 h-4 text-indigo-400" />
                  {t.copilotAccountsTitle}
                </h3>
                <p className="text-xs text-slate-400 mt-0.5">
                  {t.copilotAccountsSubtitle}
                </p>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                {onRefreshCopilotAccounts && (
                  <button
                    type="button"
                    onClick={() => void onRefreshCopilotAccounts()}
                    disabled={copilotAccountSwitching}
                    className="inline-flex items-center gap-1.5 rounded-md border border-slate-700 bg-slate-800 hover:bg-slate-700 disabled:opacity-60 px-2.5 py-1.5 text-xs text-slate-200 cursor-pointer"
                  >
                    <RefreshCw
                      className={`w-3.5 h-3.5 ${copilotAccountSwitching ? "animate-spin" : ""}`}
                    />
                    {t.ctrlRefresh}
                  </button>
                )}
                {onOpenCopilotLogin && (
                  <button
                    type="button"
                    onClick={() => void onOpenCopilotLogin()}
                    className="inline-flex items-center gap-1.5 rounded-md border border-indigo-500/40 bg-indigo-500/15 hover:bg-indigo-500/25 px-2.5 py-1.5 text-xs text-indigo-200 cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    {t.copilotAccountAddBtn}
                  </button>
                )}
              </div>
            </div>

            {copilotAccounts?.env_override_var && (
              <div className="flex items-start gap-2 rounded-lg border border-amber-500/40 bg-amber-950/35 px-3 py-2 text-xs text-amber-200">
                <AlertCircle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                <span>
                  {t.copilotAccountEnvOverride.replace(
                    "{var}",
                    copilotAccounts.env_override_var,
                  )}
                </span>
              </div>
            )}

            <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-3 space-y-2">
              {!copilotAccounts || copilotAccounts.accounts.length === 0 ? (
                <div className="text-xs text-slate-400 space-y-1">
                  <p>{t.copilotAccountNoAccounts}</p>
                  <p className="text-[11px] text-slate-500">
                    {t.copilotAccountAddHint}
                  </p>
                </div>
              ) : (
                <div className="space-y-1.5">
                  {copilotAccounts.accounts.map((acc) => {
                    const hostBadge = formatAccountHostBadge(acc.host);
                    return (
                      <div
                        key={accountRefKey(acc)}
                        className={`flex items-center justify-between gap-3 rounded-lg border px-3 py-2 ${
                          acc.is_active
                            ? "border-emerald-500/35 bg-emerald-950/20"
                            : "border-slate-800 bg-slate-900/50"
                        }`}
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2">
                            <span className="font-mono text-xs font-medium text-slate-100 truncate">
                              @{acc.login}
                            </span>
                            {acc.is_active && (
                              <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/35 bg-emerald-500/15 px-2 py-0.5 text-[10px] font-medium text-emerald-300">
                                <CheckCircle2 className="w-3 h-3" />
                                {t.copilotAccountActiveBadge}
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] text-slate-400 font-mono truncate mt-0.5">
                            {hostBadge ?? "github.com"}
                          </div>
                        </div>
                        {!acc.is_active && onSwitchGlobalAccount && (
                          <button
                            type="button"
                            disabled={copilotAccountSwitching}
                            onClick={() =>
                              void onSwitchGlobalAccount(acc.login, acc.host)
                            }
                            className="shrink-0 inline-flex items-center gap-1.5 rounded-md border border-slate-700 bg-slate-800 hover:bg-slate-700 disabled:opacity-50 px-2.5 py-1 text-xs text-slate-200 cursor-pointer"
                          >
                            {copilotAccountSwitching ? (
                              <Loader2 className="w-3 h-3 animate-spin" />
                            ) : null}
                            {t.copilotAccountSwitchBtn}
                          </button>
                        )}
                      </div>
                    );
                  })}
                  {copilotAccounts.config_path && (
                    <p className="text-[10px] font-mono text-slate-500 pt-1 truncate">
                      {copilotAccounts.config_path}
                    </p>
                  )}
                </div>
              )}
            </div>
          </div>

          {/* GitHub CLI (`gh`) & PR Status Integration */}
          <div className="pt-4 border-t border-slate-800 space-y-3">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="text-sm font-semibold text-slate-100 flex items-center gap-2">
                  <GitPullRequest className="w-4 h-4 text-indigo-400" />
                  {t.githubCliTitle}
                </h3>
                <p className="text-xs text-slate-400 mt-0.5">
                  {t.githubCliSubtitle}
                </p>
              </div>
              <button
                type="button"
                onClick={() => void probeGh()}
                disabled={probingGh}
                className="shrink-0 inline-flex items-center gap-1.5 rounded-md border border-slate-700 bg-slate-800 hover:bg-slate-700 disabled:opacity-60 px-2.5 py-1.5 text-xs text-slate-200 cursor-pointer"
              >
                <RefreshCw
                  className={`w-3.5 h-3.5 ${probingGh ? "animate-spin" : ""}`}
                />
                {t.ghRedetect}
              </button>
            </div>

            <label className="flex items-start gap-3 rounded-lg border border-slate-800 bg-slate-950/50 p-3 cursor-pointer hover:border-slate-700">
              <input
                type="checkbox"
                checked={githubPrStatus}
                onChange={(e) => setGithubPrStatus(e.target.checked)}
                className="mt-0.5 rounded border-slate-600 bg-slate-900 accent-indigo-500"
              />
              <div className="min-w-0 flex-1">
                <div className="text-xs font-medium text-slate-200">
                  {t.githubPrStatusLabel}
                </div>
                <div className="text-[11px] text-slate-400 mt-0.5">
                  {t.githubPrStatusHint}
                </div>
              </div>
            </label>

            <div
              className={`rounded-lg border border-slate-800 bg-slate-950/50 p-3 space-y-2 transition ${
                githubPrStatus ? "" : "opacity-55"
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label
                  htmlFor="gh-pr-review-poll-select"
                  className="text-xs font-medium text-slate-200"
                >
                  {t.githubPrReviewPollLabel}
                </label>
                <select
                  id="gh-pr-review-poll-select"
                  value={githubPrReviewPollMinutes}
                  disabled={!githubPrStatus}
                  onChange={(e) =>
                    setGithubPrReviewPollMinutes(Number(e.target.value))
                  }
                  className="rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-100 focus:border-indigo-500 focus:outline-none disabled:cursor-not-allowed"
                >
                  <option value={5}>{t.ghInterval5m}</option>
                  <option value={10}>{t.ghInterval10m}</option>
                  <option value={15}>{t.ghInterval15m}</option>
                  <option value={30}>{t.ghInterval30m}</option>
                  <option value={60}>{t.ghInterval1h}</option>
                  <option value={120}>{t.ghInterval2h}</option>
                  <option value={180}>{t.ghInterval3h}</option>
                  <option value={360}>{t.ghInterval6h}</option>
                  <option value={720}>{t.ghInterval12h}</option>
                  <option value={1440}>{t.ghInterval24h}</option>
                </select>
              </div>
              <p className="text-[11px] text-slate-400">
                {t.githubPrReviewPollHint}
              </p>
            </div>

            <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-3 space-y-2.5">
              {probingGh && !ghStatus ? (
                <div className="flex items-center gap-2 text-xs text-slate-400">
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-indigo-400" />
                  <span>{t.ghDetecting}</span>
                </div>
              ) : ghStatus ? (
                <>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <Terminal className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                      <span className="text-xs font-medium text-slate-200">
                        GitHub CLI (`gh`)
                      </span>
                      {ghStatus.available ? (
                        <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 border border-emerald-500/30 px-2 py-0.5 text-[10px] font-medium text-emerald-300">
                          <CheckCircle2 className="w-3 h-3" />
                          {t.ghInstalled}
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 border border-amber-500/30 px-2 py-0.5 text-[10px] font-medium text-amber-300">
                          <AlertCircle className="w-3 h-3" />
                          {t.ghNotInstalled}
                        </span>
                      )}
                    </div>
                    {ghStatus.version && (
                      <span className="font-mono text-[11px] text-slate-400">
                        {ghStatus.version}
                      </span>
                    )}
                  </div>

                  {ghStatus.binary_path && (
                    <div className="font-mono text-[11px] text-slate-500 truncate">
                      {ghStatus.binary_path}
                    </div>
                  )}

                  {!ghStatus.available ? (
                    <p className="text-[11px] text-slate-400">
                      {t.ghInstallHint}
                    </p>
                  ) : (
                    <div className="pt-2 border-t border-slate-800/80 space-y-2">
                      <div className="text-[11px] font-medium text-slate-300 flex items-center gap-1.5">
                        <Globe className="w-3.5 h-3.5 text-indigo-400" />
                        <span>
                          {t.ghHostsTitle} ({ghStatus.hosts.length})
                        </span>
                      </div>
                      {ghStatus.hosts.length === 0 ? (
                        <p className="text-[11px] text-slate-400">
                          {t.ghNoHosts}
                        </p>
                      ) : (
                        <div className="space-y-1.5">
                          {ghStatus.hosts.map((h, idx) => (
                            <div
                              key={`${h.host}-${h.login}-${idx}`}
                              className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-slate-800 bg-slate-900/70 px-2.5 py-1.5 text-xs"
                            >
                              <div className="flex flex-wrap items-center gap-2 min-w-0">
                                <span
                                  className={`h-2 w-2 rounded-full shrink-0 ${
                                    h.authenticated
                                      ? "bg-emerald-400"
                                      : "bg-rose-400"
                                  }`}
                                />
                                <span className="font-mono text-slate-100 font-medium">
                                  {h.host}
                                </span>
                                {h.login && (
                                  <span className="font-mono text-[11px] text-indigo-300">
                                    @{h.login}
                                  </span>
                                )}
                                {h.git_protocol && (
                                  <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-slate-400">
                                    {h.git_protocol}
                                  </span>
                                )}
                              </div>
                              <div className="flex items-center gap-1.5">
                                {h.authenticated ? (
                                  <span
                                    className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${
                                      h.active
                                        ? "bg-emerald-500/15 text-emerald-300 border border-emerald-500/30"
                                        : "bg-slate-800 text-slate-400 border border-slate-700"
                                    }`}
                                  >
                                    {h.active
                                      ? t.ghHostActive
                                      : t.ghHostInactive}
                                  </span>
                                ) : (
                                  <span className="rounded-full bg-rose-500/15 border border-rose-500/30 px-2 py-0.5 text-[10px] font-medium text-rose-300">
                                    {t.ghHostAuthError}
                                  </span>
                                )}
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                      {ghStatus.error && (
                        <p className="text-[11px] text-rose-300 font-mono break-all">
                          {ghStatus.error}
                        </p>
                      )}
                    </div>
                  )}
                </>
              ) : null}
            </div>
          </div>

          <button
            type="submit"
            className="inline-flex items-center gap-1.5 rounded-md bg-indigo-600 hover:bg-indigo-500 px-4 py-2 text-xs font-medium text-white cursor-pointer"
          >
            <Save className="w-3.5 h-3.5" />
            {t.saveSettings}
          </button>
        </form>
      </div>
    </div>
  );
}
