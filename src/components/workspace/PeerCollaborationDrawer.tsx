import React from "react";
import { Eye, Loader2, Network, Send, X } from "lucide-react";
import type { I18nStrings } from "../../i18n";
import type {
  AgentRunStatus,
  AgentSessionSnapshot,
  PeerObservationPayload,
  ProjectAgentStatusBadge,
  ProjectProfile,
} from "../../types";

export type PeerComposeMode = "ask" | "delegate" | "review";

interface Props {
  session: AgentSessionSnapshot | null;
  otherProjects: ProjectProfile[];
  badgesByProject: Record<string, ProjectAgentStatusBadge>;
  unreadPeerCount: number;
  peerObserveLoading: string | null;
  peerObservation: PeerObservationPayload | null;
  peerMode: PeerComposeMode;
  peerTargetId: string;
  peerMsgText: string;
  peerIncludeContext: boolean;
  peerDeliverToAgent: boolean;
  peerWaitReply: boolean;
  peerBusy: boolean;
  peerTextareaRef: React.RefObject<HTMLTextAreaElement | null>;
  statusDotClass: (status: AgentRunStatus) => string;
  statusLabel: (status: AgentRunStatus, t: I18nStrings) => string;
  onClose: () => void;
  onTogglePeerPolicy: (field: "allow_observe" | "allow_message") => void;
  onMarkInboxRead: () => void;
  onObservePeer: (targetId: string) => void;
  onInjectObservation: (obs: PeerObservationPayload) => void;
  onClearObservation: () => void;
  onSelectProject: (projectId: string) => void;
  onSetPeerMode: (mode: PeerComposeMode) => void;
  onSetPeerTargetId: (id: string) => void;
  onSetPeerMsgText: React.Dispatch<React.SetStateAction<string>>;
  onSetPeerIncludeContext: (checked: boolean) => void;
  onSetPeerDeliverToAgent: (checked: boolean) => void;
  onSetPeerWaitReply: (checked: boolean) => void;
  onSendPeerMessage: () => void;
  t: I18nStrings;
}

export const PeerCollaborationDrawer: React.FC<Props> = ({
  session,
  otherProjects,
  badgesByProject,
  unreadPeerCount,
  peerObserveLoading,
  peerObservation,
  peerMode,
  peerTargetId,
  peerMsgText,
  peerIncludeContext,
  peerDeliverToAgent,
  peerWaitReply,
  peerBusy,
  peerTextareaRef,
  statusDotClass,
  statusLabel,
  onClose,
  onTogglePeerPolicy,
  onMarkInboxRead,
  onObservePeer,
  onInjectObservation,
  onClearObservation,
  onSelectProject,
  onSetPeerMode,
  onSetPeerTargetId,
  onSetPeerMsgText,
  onSetPeerIncludeContext,
  onSetPeerDeliverToAgent,
  onSetPeerWaitReply,
  onSendPeerMessage,
  t,
}) => {
  return (
    <aside className="flex w-80 shrink-0 flex-col border-l border-slate-800 bg-slate-900 overflow-hidden">
      <div className="flex items-center justify-between border-b border-slate-800 px-3.5 py-2.5">
        <div className="flex items-center gap-2 text-xs font-semibold text-slate-100">
          <Network className="h-4 w-4 text-indigo-400" />
          {t.wsPeerDrawerTitle}
        </div>
        <button
          type="button"
          onClick={onClose}
          className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      <div className="flex-1 overflow-y-auto p-3 space-y-4 text-xs">
        {/* Peer Bridge MCP Hint */}
        <div className="rounded-lg border border-indigo-500/35 bg-indigo-950/50 p-2.5 text-[11px] leading-relaxed text-indigo-200">
          {t.wsPeerMcpHint}
        </div>

        {/* This Project's Privacy / Collaboration Policy */}
        {session && (
          <div className="space-y-1.5 rounded-xl border border-slate-800 bg-slate-950/60 p-3">
            <div className="text-[11px] font-semibold text-slate-200">
              {t.wsPeerPolicyTitle}
            </div>
            <label className="flex cursor-pointer items-center justify-between gap-2 py-0.5 text-[11px] text-slate-300">
              <span>{t.wsPeerAllowObserve}</span>
              <input
                type="checkbox"
                checked={session.peer_policy.allow_observe}
                onChange={() => onTogglePeerPolicy("allow_observe")}
                className="accent-indigo-500"
              />
            </label>
            <label className="flex cursor-pointer items-center justify-between gap-2 py-0.5 text-[11px] text-slate-300">
              <span>{t.wsPeerAllowMessage}</span>
              <input
                type="checkbox"
                checked={session.peer_policy.allow_message}
                onChange={() => onTogglePeerPolicy("allow_message")}
                className="accent-indigo-500"
              />
            </label>
          </div>
        )}

        {/* Peer Inbox */}
        {session && session.peer_inbox.length > 0 && (
          <div className="space-y-2 rounded-xl border border-slate-800 bg-slate-950/60 p-3">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-semibold text-slate-200">
                {t.wsPeerInbox} ({session.peer_inbox.length})
              </span>
              {unreadPeerCount > 0 && (
                <button
                  type="button"
                  onClick={onMarkInboxRead}
                  className="text-[10px] font-medium text-indigo-300 hover:underline"
                >
                  {t.wsPeerMarkRead}
                </button>
              )}
            </div>
            <div className="space-y-1.5 max-h-40 overflow-y-auto">
              {session.peer_inbox
                .slice()
                .reverse()
                .map((msg) => (
                  <div
                    key={msg.id}
                    className={`rounded-lg border p-2 text-[11px] ${
                      msg.read
                        ? "border-slate-800 bg-slate-900/50 text-slate-300"
                        : "border-amber-500/40 bg-amber-950/40 text-slate-100"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="font-semibold text-sky-300">
                        {msg.from_project_name}
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          onSetPeerTargetId(msg.from_project_id);
                          onSetPeerMode("ask");
                          onSetPeerDeliverToAgent(true);
                          onSetPeerMsgText((prev) =>
                            prev.trim()
                              ? prev
                              : `Re: "${msg.message.slice(0, 80).replace(/\n/g, " ")}"\n`,
                          );
                          setTimeout(
                            () => peerTextareaRef.current?.focus(),
                            30,
                          );
                        }}
                        className="text-[10px] font-medium text-indigo-300 hover:text-indigo-200"
                      >
                        {t.peerQuickReply}
                      </button>
                    </div>
                    <div className="mt-0.5 whitespace-pre-wrap">
                      {msg.message}
                    </div>
                  </div>
                ))}
            </div>
          </div>
        )}

        {/* Other Projects Live Board */}
        <div className="space-y-2">
          <div className="text-[11px] font-semibold text-slate-200">
            {t.wsPeerOtherProjects}
          </div>
          {otherProjects.length === 0 ? (
            <p className="text-[11px] text-slate-400">
              {t.wsPeerNoOtherProjects}
            </p>
          ) : (
            <div className="space-y-1.5">
              {otherProjects.map((p) => {
                const b = badgesByProject[p.id];
                const st: AgentRunStatus = b?.status ?? "stopped";
                return (
                  <div
                    key={p.id}
                    className="rounded-lg border border-slate-800 bg-slate-950/70 p-2.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-1.5">
                        <span
                          className={`h-2 w-2 shrink-0 rounded-full ${statusDotClass(st)}`}
                        />
                        <span className="truncate font-medium text-slate-100">
                          {p.name}
                        </span>
                      </div>
                      <span className="shrink-0 text-[10px] text-slate-400">
                        {statusLabel(st, t)}
                      </span>
                    </div>
                    {b?.active_tool_title && st === "working" && (
                      <div className="mt-1 truncate font-mono text-[10px] text-indigo-300">
                        {b.active_tool_title}
                      </div>
                    )}
                    <div className="mt-2 flex items-center gap-1.5">
                      <button
                        type="button"
                        disabled={peerObserveLoading === p.id}
                        onClick={() => onObservePeer(p.id)}
                        className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-800 px-2 py-0.5 text-[10px] font-medium text-slate-200 hover:bg-slate-700"
                      >
                        {peerObserveLoading === p.id ? (
                          <Loader2 className="h-3 w-3 animate-spin" />
                        ) : (
                          <Eye className="h-3 w-3" />
                        )}
                        {t.wsPeerObserve}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          onSetPeerTargetId(p.id);
                          onSetPeerMode("delegate");
                          onSetPeerDeliverToAgent(true);
                          onSetPeerWaitReply(true);
                          setTimeout(
                            () => peerTextareaRef.current?.focus(),
                            30,
                          );
                        }}
                        className="inline-flex items-center gap-1 rounded border border-indigo-500/35 bg-indigo-950/60 px-2 py-0.5 text-[10px] font-medium text-indigo-300 hover:bg-indigo-900/60"
                      >
                        <Send className="h-2.5 w-2.5" />
                        {t.peerDelegateAction}
                      </button>
                      <button
                        type="button"
                        onClick={() => onSelectProject(p.id)}
                        className="ml-auto text-[10px] text-slate-400 hover:text-slate-100"
                      >
                        {t.wsPeerSwitchTo} →
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Live Observation Result Card */}
        {peerObservation && (
          <div className="space-y-2 rounded-xl border border-sky-500/40 bg-slate-950 p-3">
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold text-sky-300">
                {peerObservation.project.name}
              </span>
              <button
                type="button"
                onClick={onClearObservation}
                className="text-slate-400 hover:text-slate-200"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
            {peerObservation.git && peerObservation.git.length > 0 && (
              <div className="space-y-1 text-[11px]">
                {peerObservation.git.map((g) => (
                  <div
                    key={g.name}
                    className="rounded border border-slate-800 bg-slate-900/70 px-2 py-1"
                  >
                    <div className="font-mono text-slate-200">
                      {g.name} ({g.branch})
                    </div>
                    <div className="text-[10px] text-slate-400">
                      {g.changed_files.length} changed files
                    </div>
                  </div>
                ))}
              </div>
            )}
            {peerObservation.agent.recent_turns.length > 0 ? (
              <div className="max-h-36 space-y-1 overflow-y-auto text-[11px]">
                {peerObservation.agent.recent_turns
                  .slice(-4)
                  .map((turn, idx) => (
                    <div
                      key={idx}
                      className="rounded bg-slate-900/70 p-1.5 text-slate-300"
                    >
                      <span className="font-semibold text-indigo-300">
                        {turn.role}:{" "}
                      </span>
                      {turn.text.slice(0, 180)}
                    </div>
                  ))}
              </div>
            ) : (
              <div className="text-[11px] text-slate-400">
                {t.wsPeerNoRecentTurns}
              </div>
            )}
            <button
              type="button"
              onClick={() => onInjectObservation(peerObservation)}
              className="w-full rounded-lg bg-indigo-600 py-1.5 text-center text-[11px] font-medium text-white hover:bg-indigo-500"
            >
              {t.wsPeerInjectContext}
            </button>
          </div>
        )}

        {/* Direct Peer Message Composer */}
        {otherProjects.length > 0 && (
          <div className="space-y-2 rounded-xl border border-slate-800 bg-slate-950/70 p-3">
            <div className="flex items-center justify-between gap-2">
              <div className="text-[11px] font-semibold text-slate-200">
                {t.wsPeerSendTitle}
              </div>
            </div>
            <div className="grid grid-cols-3 gap-1 rounded-lg border border-slate-800 bg-slate-900 p-0.5 text-[10px]">
              {(
                [
                  ["ask", t.peerModeAsk],
                  ["delegate", t.peerModeDelegate],
                  ["review", t.peerModeReview],
                ] as const
              ).map(([modeKey, label]) => (
                <button
                  key={modeKey}
                  type="button"
                  onClick={() => {
                    onSetPeerMode(modeKey);
                    if (modeKey === "delegate" || modeKey === "review") {
                      onSetPeerDeliverToAgent(true);
                      onSetPeerWaitReply(true);
                    }
                  }}
                  className={`rounded-md py-1 font-medium transition ${
                    peerMode === modeKey
                      ? "bg-indigo-600 text-white"
                      : "text-slate-400 hover:text-slate-200"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
            <select
              value={peerTargetId}
              onChange={(e) => onSetPeerTargetId(e.target.value)}
              className="w-full rounded-md border border-slate-700 bg-slate-900 px-2 py-1 text-xs text-slate-100 focus:border-indigo-500 focus:outline-none"
            >
              {otherProjects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
            <textarea
              ref={peerTextareaRef}
              rows={3}
              wrap="soft"
              value={peerMsgText}
              onChange={(e) => onSetPeerMsgText(e.target.value)}
              placeholder={t.wsPeerMessagePlaceholder}
              className="w-full resize-none overflow-x-hidden break-words rounded-md border border-slate-700 bg-slate-900 p-2 text-xs text-slate-100 placeholder-slate-500 focus:border-indigo-500 focus:outline-none"
            />
            <label className="flex cursor-pointer items-center gap-2 text-[11px] text-slate-300">
              <input
                type="checkbox"
                checked={peerIncludeContext}
                onChange={(e) => onSetPeerIncludeContext(e.target.checked)}
                className="accent-indigo-500"
              />
              {t.peerIncludeContext}
            </label>
            <label className="flex cursor-pointer items-center gap-2 text-[11px] text-slate-300">
              <input
                type="checkbox"
                checked={peerDeliverToAgent}
                onChange={(e) => onSetPeerDeliverToAgent(e.target.checked)}
                className="accent-indigo-500"
              />
              {t.wsPeerDeliverToAgent}
            </label>
            {peerDeliverToAgent && (
              <label className="flex cursor-pointer items-center gap-2 text-[11px] text-slate-300">
                <input
                  type="checkbox"
                  checked={peerWaitReply}
                  onChange={(e) => onSetPeerWaitReply(e.target.checked)}
                  className="accent-indigo-500"
                />
                {t.wsPeerWaitReply}
              </label>
            )}
            <button
              type="button"
              disabled={peerBusy || !peerTargetId || !peerMsgText.trim()}
              onClick={onSendPeerMessage}
              className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-indigo-600 py-1.5 text-xs font-medium text-white hover:bg-indigo-500 disabled:opacity-40"
            >
              {peerBusy ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Send className="h-3.5 w-3.5" />
              )}
              {t.wsPeerSendBtn}
            </button>
          </div>
        )}
      </div>
    </aside>
  );
};
