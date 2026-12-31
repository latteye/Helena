import { useEffect, useRef, useState } from "react";
import { Check, ChevronDown } from "lucide-react";

interface BaseRefDropdownProps {
  value: string;
  options: string[];
  onChange: (value: string) => void;
}

export function BaseRefDropdown({
  value,
  options,
  onChange,
}: BaseRefDropdownProps) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onMouseDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("mousedown", onMouseDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("mousedown", onMouseDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  return (
    <div ref={rootRef} className="relative inline-block">
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        disabled={options.length === 0}
        title={value}
        aria-haspopup="listbox"
        aria-expanded={open}
        className="inline-flex max-w-[140px] items-center gap-1.5 rounded-md border border-slate-700 bg-slate-950 px-2 py-1 font-mono text-xs text-slate-200 transition hover:border-slate-600 focus:border-indigo-500 focus:outline-none disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer"
      >
        <span className="truncate">{value || "—"}</span>
        <ChevronDown
          className={`h-3 w-3 shrink-0 text-slate-400 transition-transform ${
            open ? "rotate-180" : ""
          }`}
        />
      </button>

      {open && options.length > 0 && (
        <div
          role="listbox"
          className="absolute left-0 top-full z-40 mt-1 max-h-64 w-max min-w-full max-w-[min(420px,80vw)] overflow-y-auto rounded-md border border-slate-700 bg-slate-900 py-1 shadow-xl"
        >
          {options.map((refName) => {
            const selected = refName === value;
            return (
              <button
                key={refName}
                type="button"
                role="option"
                aria-selected={selected}
                title={refName}
                onClick={() => {
                  onChange(refName);
                  setOpen(false);
                }}
                className={`flex w-full items-center justify-between gap-3 px-2.5 py-1.5 text-left font-mono text-xs whitespace-nowrap transition cursor-pointer ${
                  selected
                    ? "bg-indigo-500/20 text-indigo-200"
                    : "text-slate-200 hover:bg-slate-800"
                }`}
              >
                <span className="truncate">{refName}</span>
                {selected && (
                  <Check className="h-3 w-3 shrink-0 text-indigo-400" />
                )}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
