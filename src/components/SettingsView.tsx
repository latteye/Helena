import { useEffect, useRef, useState } from "react";
import {
  Bell,
  Check,
  Coffee,
  FolderOpen,
  Moon,
  Palette,
  Save,
  Sun,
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
  LanguageSetting,
  LibrarySnapshot,
  SyncMode,
} from "../types";
import { playNotificationChime } from "../utils/sound";

interface Props {
  settings: AppSettings;
  snapshot: LibrarySnapshot;
  t: I18nDict;
  onSettingsChanged: (next: AppSettings) => Promise<void>;
  onNotify: (msg: string, isError?: boolean) => void;
  onRegisterDirtyGuard?: (guard: DirtyGuardRegistration | null) => void;
}

export function SettingsView({
  settings,
  snapshot,
  t,
  onSettingsChanged,
  onNotify,
  onRegisterDirtyGuard,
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
  const [themeFilter, setThemeFilter] = useState<"all" | ThemeBase>("all");
  const [defaultSyncMode, setDefaultSyncMode] = useState<SyncMode>(
    snapshot.config.default_sync_mode,
  );

  useEffect(() => {
    setLibraryPath(settings.library_path);
    setLanguage(settings.language);
    setTheme(settings.theme || "helena-dark");
    setDesktopNotifications(settings.desktop_notifications ?? true);
    setNotificationSound(settings.notification_sound ?? true);
    setAutoKeepAwake(settings.auto_keep_awake ?? false);
  }, [
    settings.library_path,
    settings.language,
    settings.theme,
    settings.desktop_notifications,
    settings.notification_sound,
    settings.auto_keep_awake,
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
      const nextSettings: AppSettings = {
        library_path: trimmedLibrary,
        language,
        theme,
        desktop_notifications: desktopNotifications,
        notification_sound: notificationSound,
        auto_keep_awake: autoKeepAwake,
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
