import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Brain,
  Check,
  ChevronDown,
  Cpu,
  Loader2,
  Search,
  X,
} from "lucide-react";
import type { I18nStrings } from "../i18n";
import type { SessionConfigOption } from "../types";
import { findConfigOption } from "../utils/slashCommands";

interface Props {
  configOptions: SessionConfigOption[];
  configLoading?: boolean;
  onConfigChange: (configId: string, value: string) => Promise<void> | void;
  t: I18nStrings;
}

type ActivePopover = "model" | "effort" | null;

function currentChoiceLabel(opt?: SessionConfigOption): string {
  if (!opt) return "";
  return (
    opt.options.find((c) => c.value === opt.current_value)?.name ||
    opt.current_value ||
    opt.name
  );
}

export const QuickModelEffortPicker: React.FC<Props> = ({
  configOptions,
  configLoading = false,
  onConfigChange,
  t,
}) => {
  const [openPopover, setOpenPopover] = useState<ActivePopover>(null);
  const [modelSearch, setModelSearch] = useState("");
  const rootRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  const modelOpt = findConfigOption(configOptions, "model");
  const effortOpt = findConfigOption(configOptions, "reasoning_effort");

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

  useEffect(() => {
    if (!openPopover) return;
    const onMouseDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpenPopover(null);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpenPopover(null);
      }
    };
    document.addEventListener("mousedown", onMouseDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onMouseDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [openPopover]);

  useEffect(() => {
    if (openPopover === "model") {
      setModelSearch("");
      window.setTimeout(() => searchRef.current?.focus(), 20);
    }
  }, [openPopover]);

  if (!modelOpt && !effortOpt) {
    if (!configLoading) return null;
    return (
      <span className="inline-flex items-center gap-1 text-[10px] text-slate-500">
        <Loader2 className="h-2.5 w-2.5 animate-spin" />
        <span>{t.ctrlLoadingOptions}</span>
      </span>
    );
  }

  return (
    <div ref={rootRef} className="relative inline-flex items-center gap-1.5">
      {modelOpt && (
        <button
          type="button"
          onClick={() =>
            setOpenPopover((cur) => (cur === "model" ? null : "model"))
          }
          title={`${t.ctrlModel}: ${currentChoiceLabel(modelOpt)} — ${t.wsQuickSwitchModelHint}`}
          className={`inline-flex max-w-[180px] items-center gap-1 rounded px-1.5 py-0.5 text-[10px] transition cursor-pointer ${
            openPopover === "model"
              ? "bg-indigo-500/20 text-indigo-200 ring-1 ring-indigo-500/40"
              : "text-slate-400 hover:bg-slate-800 hover:text-slate-200"
          }`}
        >
          <Cpu className="h-2.5 w-2.5 shrink-0 text-indigo-400/90" />
          <span className="truncate font-medium">
            {currentChoiceLabel(modelOpt)}
          </span>
          <ChevronDown className="h-2.5 w-2.5 shrink-0 opacity-70" />
        </button>
      )}

      {effortOpt && (
        <button
          type="button"
          onClick={() =>
            setOpenPopover((cur) => (cur === "effort" ? null : "effort"))
          }
          title={`${t.ctrlEffort}: ${currentChoiceLabel(effortOpt)} — ${t.wsQuickSwitchEffortHint}`}
          className={`inline-flex max-w-[110px] items-center gap-1 rounded px-1.5 py-0.5 text-[10px] transition cursor-pointer ${
            openPopover === "effort"
              ? "bg-violet-500/20 text-violet-200 ring-1 ring-violet-500/40"
              : "text-slate-400 hover:bg-slate-800 hover:text-slate-200"
          }`}
        >
          <Brain className="h-2.5 w-2.5 shrink-0 text-violet-400/90" />
          <span className="truncate font-medium">
            {currentChoiceLabel(effortOpt)}
          </span>
          <ChevronDown className="h-2.5 w-2.5 shrink-0 opacity-70" />
        </button>
      )}

      {/* Quick Model Switcher Popover */}
      {openPopover === "model" && modelOpt && (
        <div className="absolute right-0 bottom-full z-40 mb-1.5 w-[280px] overflow-hidden rounded-xl border border-slate-700 bg-slate-900 shadow-2xl">
          <div className="flex items-center justify-between border-b border-slate-800 px-2.5 py-1.5">
            <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-slate-200">
              <Cpu className="h-3 w-3 text-indigo-400" />
              {t.ctrlModel}
            </span>
            <button
              type="button"
              onClick={() => setOpenPopover(null)}
              className="rounded p-0.5 text-slate-400 hover:bg-slate-800 hover:text-slate-200"
            >
              <X className="h-3 w-3" />
            </button>
          </div>
          {modelOpt.options.length > 6 && (
            <div className="border-b border-slate-800 p-1.5">
              <div className="flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-950 px-2 py-1">
                <Search className="h-3 w-3 shrink-0 text-slate-500" />
                <input
                  ref={searchRef}
                  type="text"
                  value={modelSearch}
                  onChange={(e) => setModelSearch(e.target.value)}
                  placeholder={t.ctrlSearchModels}
                  className="w-full bg-transparent text-[11px] text-slate-100 placeholder-slate-500 focus:outline-none"
                />
                {modelSearch && (
                  <button
                    type="button"
                    onClick={() => setModelSearch("")}
                    className="text-slate-500 hover:text-slate-300"
                  >
                    <X className="h-3 w-3" />
                  </button>
                )}
              </div>
            </div>
          )}
          <div className="max-h-60 overflow-y-auto p-1">
            {filteredModels.map((choice) => {
              const active = choice.value === modelOpt.current_value;
              return (
                <button
                  key={choice.value}
                  type="button"
                  onClick={() => {
                    setOpenPopover(null);
                    void onConfigChange(modelOpt.id, choice.value);
                  }}
                  title={choice.description || choice.name}
                  className={`flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left text-[11px] transition cursor-pointer ${
                    active
                      ? "bg-indigo-500/20 font-medium text-indigo-200"
                      : "text-slate-200 hover:bg-slate-800"
                  }`}
                >
                  <div className="min-w-0 flex-1">
                    <div className="truncate">{choice.name}</div>
                    {choice.description && (
                      <div className="truncate text-[10px] text-slate-400">
                        {choice.description}
                      </div>
                    )}
                  </div>
                  {active && (
                    <Check className="h-3.5 w-3.5 shrink-0 text-indigo-300" />
                  )}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Quick Thinking Effort Switcher Popover */}
      {openPopover === "effort" && effortOpt && (
        <div className="absolute right-0 bottom-full z-40 mb-1.5 w-[200px] overflow-hidden rounded-xl border border-slate-700 bg-slate-900 shadow-2xl">
          <div className="flex items-center justify-between border-b border-slate-800 px-2.5 py-1.5">
            <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-slate-200">
              <Brain className="h-3 w-3 text-violet-400" />
              {t.ctrlEffort}
            </span>
            <button
              type="button"
              onClick={() => setOpenPopover(null)}
              className="rounded p-0.5 text-slate-400 hover:bg-slate-800 hover:text-slate-200"
            >
              <X className="h-3 w-3" />
            </button>
          </div>
          <div className="p-1">
            {effortOpt.options.map((choice) => {
              const active = choice.value === effortOpt.current_value;
              return (
                <button
                  key={choice.value}
                  type="button"
                  onClick={() => {
                    setOpenPopover(null);
                    void onConfigChange(effortOpt.id, choice.value);
                  }}
                  title={choice.description || choice.name}
                  className={`flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left text-[11px] transition cursor-pointer ${
                    active
                      ? "bg-violet-500/20 font-medium text-violet-200"
                      : "text-slate-200 hover:bg-slate-800"
                  }`}
                >
                  <span className="truncate">{choice.name}</span>
                  {active && (
                    <Check className="h-3.5 w-3.5 shrink-0 text-violet-300" />
                  )}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
};
