import React, { useEffect, useRef } from "react";
import {
  Bell,
  Check,
  CheckCircle2,
  Network,
  ShieldAlert,
  X,
} from "lucide-react";
import type { I18nStrings } from "../i18n";
import { baseProjectId } from "../utils/workspaceTabs";
import type {
  AgentSessionSnapshot,
  PeerInboxItem,
  PendingPermission,
  ProjectProfile,
} from "../types";

export interface CompletedTurnNotice {
  id: string;
  projectId: string;
  projectName: string;
  preview: string;
  timestampMs: number;
}

interface Props {
  open: boolean;
  onClose: () => void;
  projects: ProjectProfile[];
  sessionsByProject: Record<string, AgentSessionSnapshot>;
  completedNotices: CompletedTurnNotice[];
  onJumpToWorkspace: (projectId: string) => void;
  onRespondPermission: (
    projectId: string,
    requestId: string,
    optionId: string | null,
  ) => Promise<void>;
  onMarkPeerRead: (projectId: string) => Promise<void>;
  onDismissCompleted: (id: string) => void;
  onClearCompleted: () => void;
  t: I18nStrings;
}

function formatAge(timestampMs: number): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - timestampMs) / 1000));
  if (diffSec < 60) return `${diffSec}s`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m`;
  const diffHr = Math.floor(diffMin / 60);
  return `${diffHr}h`;
}

export const AttentionInbox: React.FC<Props> = ({
  open,
  onClose,
  projects,
  sessionsByProject,
  completedNotices,
  onJumpToWorkspace,
  onRespondPermission,
  onMarkPeerRead,
  onDismissCompleted,
  onClearCompleted,
  t,
}) => {
  const panelRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    const onMouseDown = (e: MouseEvent) => {
      if (panelRef.current && !panelRef.current.contains(e.target as Node)) {
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("mousedown", onMouseDown);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("mousedown", onMouseDown);
    };
  }, [open, onClose]);

  if (!open) return null;

  const projectNameById = new Map(projects.map((p) => [p.id, p.name]));

  const permissionItems: Array<{
    projectId: string;
    projectName: string;
    perm: PendingPermission;
  }> = [];

  const peerItems: Array<{
    projectId: string;
    projectName: string;
    msg: PeerInboxItem;
  }> = [];

  for (const snap of Object.values(sessionsByProject)) {
    const baseId = baseProjectId(snap.project_id);
    const projectName = projectNameById.get(baseId) ?? baseId;
    for (const perm of snap.pending_permissions) {
      permissionItems.push({ projectId: snap.project_id, projectName, perm });
    }
    for (const msg of snap.peer_inbox) {
      if (!msg.read) {
        peerItems.push({ projectId: snap.project_id, projectName, msg });
      }
    }
  }

  permissionItems.sort((a, b) => b.perm.timestamp_ms - a.perm.timestamp_ms);
  peerItems.sort((a, b) => b.msg.timestamp_ms - a.msg.timestamp_ms);

  const totalCount =
    permissionItems.length + peerItems.length + completedNotices.length;

  return (
    <div
      ref={panelRef}
      className="fixed top-14 left-4 z-50 flex max-h-[78vh] w-[390px] max-w-[calc(100vw-2rem)] flex-col overflow-hidden rounded-2xl border border-slate-700 bg-slate-900 shadow-2xl"
    >
      {/* Header */}
      <div className="flex items-center justify-between border-b border-slate-800 bg-slate-950/90 px-4 py-3">
        <div className="flex items-center gap-2">
          <Bell className="h-4 w-4 text-indigo-400" />
          <h3 className="text-xs font-semibold text-slate-100">
            {t.inboxTitle}
          </h3>
          {totalCount > 0 && (
            <span className="rounded-full bg-indigo-600/30 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-indigo-300">
              {totalCount}
            </span>
          )}
        </div>
        <button
          type="button"
          onClick={onClose}
          className="rounded-md p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
          aria-label={t.cancel}
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      {/* Body */}
      <div className="flex-1 overflow-y-auto p-3 space-y-3">
        {totalCount === 0 ? (
          <div className="py-10 text-center text-xs text-slate-400">
            {t.inboxEmpty}
          </div>
        ) : (
          <>
            {/* 1. Pending Permissions */}
            {permissionItems.length > 0 && (
              <section className="space-y-2">
                <div className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider text-amber-300">
                  <ShieldAlert className="h-3.5 w-3.5" />
                  <span>
                    {t.inboxSectionPermissions} ({permissionItems.length})
                  </span>
                </div>
                {permissionItems.map(({ projectId, projectName, perm }) => {
                  const allowOpt =
                    perm.options.find((o) =>
                      o.kind.toLowerCase().includes("allow_once"),
                    ) ??
                    perm.options.find((o) =>
                      o.kind.toLowerCase().includes("allow"),
                    ) ??
                    perm.options[0];
                  return (
                    <div
                      key={`${projectId}-${perm.request_id}`}
                      className="rounded-xl border border-amber-500/40 bg-amber-950/30 p-2.5 text-xs"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate font-semibold text-amber-200">
                          {projectName}
                        </span>
                        <span className="shrink-0 font-mono text-[10px] text-slate-400">
                          {formatAge(perm.timestamp_ms)}
                        </span>
                      </div>
                      <div className="mt-1 font-medium text-slate-100">
                        {perm.title}
                      </div>
                      {perm.command_preview && (
                        <div className="mt-1 truncate rounded bg-slate-950/80 px-2 py-1 font-mono text-[10px] text-slate-300">
                          {perm.command_preview}
                        </div>
                      )}
                      <div className="mt-2 flex items-center gap-1.5">
                        {allowOpt && (
                          <button
                            type="button"
                            onClick={() =>
                              void onRespondPermission(
                                projectId,
                                perm.request_id,
                                allowOpt.option_id,
                              )
                            }
                            className="inline-flex items-center gap-1 rounded-md bg-emerald-600 px-2 py-1 text-[11px] font-medium text-white hover:bg-emerald-500"
                          >
                            <Check className="h-3 w-3" />
                            {allowOpt.name || t.inboxAllow}
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() =>
                            void onRespondPermission(
                              projectId,
                              perm.request_id,
                              null,
                            )
                          }
                          className="rounded-md border border-rose-500/40 bg-rose-950/60 px-2 py-1 text-[11px] font-medium text-rose-300 hover:bg-rose-900/60"
                        >
                          {t.inboxDeny}
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            onJumpToWorkspace(projectId);
                            onClose();
                          }}
                          className="ml-auto text-[11px] text-indigo-300 hover:text-indigo-200"
                        >
                          {t.inboxJumpToWorkspace} →
                        </button>
                      </div>
                    </div>
                  );
                })}
              </section>
            )}

            {/* 2. Unread Peer Messages */}
            {peerItems.length > 0 && (
              <section className="space-y-2">
                <div className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider text-sky-300">
                  <Network className="h-3.5 w-3.5" />
                  <span>
                    {t.inboxSectionPeers} ({peerItems.length})
                  </span>
                </div>
                {peerItems.map(({ projectId, projectName, msg }) => (
                  <div
                    key={msg.id}
                    className="rounded-xl border border-sky-500/35 bg-sky-950/25 p-2.5 text-xs"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate font-semibold text-sky-200">
                        {msg.from_project_name} → {projectName}
                      </span>
                      <span className="shrink-0 font-mono text-[10px] text-slate-400">
                        {formatAge(msg.timestamp_ms)}
                      </span>
                    </div>
                    <p className="mt-1 line-clamp-2 whitespace-pre-wrap text-[11px] text-slate-200">
                      {msg.message}
                    </p>
                    <div className="mt-2 flex items-center justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => void onMarkPeerRead(projectId)}
                        className="text-[11px] text-slate-400 hover:text-slate-200"
                      >
                        {t.wsPeerMarkRead}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          onJumpToWorkspace(projectId);
                          onClose();
                        }}
                        className="text-[11px] font-medium text-indigo-300 hover:text-indigo-200"
                      >
                        {t.inboxJumpToWorkspace} →
                      </button>
                    </div>
                  </div>
                ))}
              </section>
            )}

            {/* 3. Completed Turns */}
            {completedNotices.length > 0 && (
              <section className="space-y-2">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider text-emerald-300">
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    <span>
                      {t.inboxSectionCompleted} ({completedNotices.length})
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={onClearCompleted}
                    className="text-[10px] text-slate-400 hover:text-slate-200"
                  >
                    {t.inboxClearCompleted}
                  </button>
                </div>
                {completedNotices.map((notice) => (
                  <div
                    key={notice.id}
                    className="rounded-xl border border-slate-800 bg-slate-950/70 p-2.5 text-xs"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate font-semibold text-slate-100">
                        {notice.projectName}
                      </span>
                      <div className="flex items-center gap-1.5">
                        <span className="font-mono text-[10px] text-slate-500">
                          {formatAge(notice.timestampMs)}
                        </span>
                        <button
                          type="button"
                          onClick={() => onDismissCompleted(notice.id)}
                          className="text-slate-500 hover:text-slate-200"
                          aria-label={t.cancel}
                        >
                          <X className="h-3 w-3" />
                        </button>
                      </div>
                    </div>
                    <p className="mt-1 line-clamp-2 text-[11px] text-slate-300">
                      {notice.preview || t.inboxCompletedBody}
                    </p>
                    <div className="mt-1.5 flex justify-end">
                      <button
                        type="button"
                        onClick={() => {
                          onDismissCompleted(notice.id);
                          onJumpToWorkspace(notice.projectId);
                          onClose();
                        }}
                        className="text-[11px] font-medium text-indigo-300 hover:text-indigo-200"
                      >
                        {t.inboxJumpToWorkspace} →
                      </button>
                    </div>
                  </div>
                ))}
              </section>
            )}
          </>
        )}
      </div>
    </div>
  );
};
