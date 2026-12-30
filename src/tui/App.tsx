import React, { useCallback, useEffect, useRef, useState } from "react";
import pathModule from "node:path";
import { Box, Text, useApp, useInput } from "ink";
import type { RuntimeOptions } from "../cli/runtime.js";
import {
  runAgent,
  type AgentEvent,
  type ApprovalDecision,
  type ApprovalRequest
} from "../agent/session.js";
import { createAgentSession, restoreAgentSession, type AgentSession } from "../agent/conversation.js";
import { applyPreparedChanges, type PreparedChange } from "../agent/changes.js";
import { parseSkillInput } from "../agent/skill-input.js";
import { MessageList, type UiMessage } from "./components/MessageList.js";
import { InputArea } from "./components/InputArea.js";
import { SlashCommandMenu } from "./components/SlashCommandMenu.js";
import { SkillMenu } from "./components/SkillMenu.js";
import { ModelMenu } from "./components/ModelMenu.js";
import { PluginMenu } from "./components/PluginMenu.js";
import { StatusLine } from "./components/StatusLine.js";
import { disposeSlashCommandResources, executeSlashCommand, parseReviewSlashCommand } from "./slash-commands.js";
import { getSlashCommandSuggestions } from "./slash-command-catalog.js";
import { runReview, type ReviewEvent } from "../review/session.js";
import {
  createSession,
  forkSession,
  listSessions,
  resumeSession,
  type CreateSessionOptions,
  type ResumeSessionResult
} from "../sessions/store.js";
import { formatSessionList } from "../sessions/render.js";
import { parseSessionCommand, type SessionCommand } from "./session-commands.js";
import { discoverSkills } from "../skills/discovery.js";
import { resolveSkillRegistry } from "../skills/registry.js";
import type { DiscoveredSkill } from "../skills/types.js";
import { DeepSeekClient } from "../model/deepseek.js";
import { compactAgentSession } from "../agent/compaction.js";
import { parsePluginInput } from "../agent/plugin-input.js";
import { discoverAvailablePlugins } from "../plugins/discovery.js";
import { installPlugin } from "../plugins/install.js";
import type { AvailablePlugin } from "../plugins/types.js";
import {
  indexAtDisplayColumn,
  nextCharacterIndex,
  previousCharacterIndex,
  textDisplayWidth
} from "./input-area-editing.js";
import { appendPromptHistory, MAX_PROMPT_HISTORY_ENTRIES } from "../history/store.js";

interface AppProps {
  readonly runtime: RuntimeOptions;
  readonly appVersion: string;
  readonly initialPersistent?: ResumeSessionResult;
  readonly initialPromptHistory?: readonly string[];
}

type AppStatus = "idle" | "working" | "approving" | "confirming" | "applying" | "error";

export function App({ runtime, appVersion, initialPersistent, initialPromptHistory = [] }: AppProps): React.ReactElement {
  const { exit } = useApp();
  const [activeRuntime, setActiveRuntime] = useState(runtime);
  const [messages, setMessages] = useState<readonly UiMessage[]>(() => replayMessages(initialPersistent));
  const [agentSession, setAgentSession] = useState<AgentSession>(() =>
    initialPersistent === undefined
      ? createAgentSession(runtime)
      : restoreAgentSession(runtime, initialPersistent.loaded.reduced.effectiveMessages)
  );
  const [persistent, setPersistent] = useState<ResumeSessionResult | undefined>(initialPersistent);
  const persistentRef = useRef<ResumeSessionResult | undefined>(initialPersistent);
  const [input, setInput] = useState("");
  const [cursorIndex, setCursorIndex] = useState(0);
  const [slashSelection, setSlashSelection] = useState(0);
  const [dismissedSlashInput, setDismissedSlashInput] = useState<string | undefined>(undefined);
  const [skills, setSkills] = useState<readonly DiscoveredSkill[]>([]);
  const [skillMenuStatus, setSkillMenuStatus] = useState<"loading" | "ready" | "error">("loading");
  const [skillMenuError, setSkillMenuError] = useState<string | undefined>(undefined);
  const [skillSelection, setSkillSelection] = useState(0);
  const [dismissedSkillInput, setDismissedSkillInput] = useState<string | undefined>(undefined);
  const [plugins, setPlugins] = useState<readonly AvailablePlugin[]>([]);
  const [pluginMenuStatus, setPluginMenuStatus] = useState<"loading" | "ready" | "error">("loading");
  const [pluginMenuError, setPluginMenuError] = useState<string | undefined>(undefined);
  const [pluginSelection, setPluginSelection] = useState(0);
  const [dismissedPluginInput, setDismissedPluginInput] = useState<string | undefined>(undefined);
  const [models, setModels] = useState<readonly string[]>([]);
  const [modelMenuStatus, setModelMenuStatus] = useState<"loading" | "ready" | "error">("loading");
  const [modelMenuError, setModelMenuError] = useState<string | undefined>(undefined);
  const [modelSelection, setModelSelection] = useState(0);
  const [promptHistory, setPromptHistory] = useState<readonly string[]>(() =>
    initialPromptHistory.length > 0 ? initialPromptHistory : promptHistoryFrom(initialPersistent)
  );
  const [historyIndex, setHistoryIndex] = useState<number | undefined>(undefined);
  const historyDraft = useRef("");
  const preferredCursorColumn = useRef<number | undefined>(undefined);
  const [status, setStatus] = useState<AppStatus>("idle");
  const [statusText, setStatusText] = useState(() => readyStatus(initialPersistent?.handle.sessionId));
  const [pendingChanges, setPendingChanges] = useState<readonly PreparedChange[]>([]);
  const [pendingChangeMessageId, setPendingChangeMessageId] = useState<string | undefined>(undefined);
  const [pendingApproval, setPendingApproval] = useState<ApprovalRequest | undefined>(undefined);
  const approvalResolver = useRef<((decision: ApprovalDecision) => void) | undefined>(undefined);
  const changeMessageSequence = useRef(0);
  const skillMenuVisible = status === "idle"
    && input.trim() === "/skills"
    && dismissedSkillInput !== input;
  const selectedSkillIndex = Math.min(skillSelection, Math.max(0, skills.length - 1));
  const pluginInstallMenuVisible = status === "idle" && input.trim() === "/plugins";
  const pluginMentionQuery = /^@([^\s]*)$/u.exec(input)?.[1]?.toLowerCase();
  const pluginMentionMenuVisible = status === "idle" && pluginMentionQuery !== undefined;
  const pluginMenuMode = pluginMentionMenuVisible ? "mention" as const : "install" as const;
  const visiblePlugins = pluginMenuMode === "mention"
    ? plugins.filter((plugin) => plugin.installed && plugin.name.startsWith(pluginMentionQuery ?? ""))
    : plugins;
  const pluginMenuVisible = (pluginInstallMenuVisible || pluginMentionMenuVisible)
    && dismissedPluginInput !== input;
  const selectedPluginIndex = Math.min(pluginSelection, Math.max(0, visiblePlugins.length - 1));
  const modelMenuVisible = status === "idle" && input.trim() === "/model";
  const selectedModelIndex = Math.min(modelSelection, Math.max(0, models.length - 1));
  const slashSuggestions = getSlashCommandSuggestions(input);
  const slashMenuVisible = status === "idle"
    && !skillMenuVisible
    && !modelMenuVisible
    && !pluginMenuVisible
    && dismissedSlashInput !== input
    && slashSuggestions.length > 0;
  const selectedSlashIndex = Math.min(slashSelection, Math.max(0, slashSuggestions.length - 1));

  useEffect(() => {
    return () => {
      disposeSlashCommandResources();
    };
  }, []);

  useEffect(() => {
    return () => {
      void persistent?.handle.close();
    };
  }, [persistent]);

  useEffect(() => {
    if (!skillMenuVisible) {
      return;
    }

    let cancelled = false;
    setSkillMenuStatus("loading");
    setSkillMenuError(undefined);

    void discoverSkills(runtime.cwd)
      .then((discovered) => {
        if (cancelled) {
          return;
        }
        setSkills(resolveSkillRegistry(discovered));
        setSkillSelection(0);
        setSkillMenuStatus("ready");
      })
      .catch((error: unknown) => {
        if (cancelled) {
          return;
        }
        setSkills([]);
        setSkillMenuError(error instanceof Error ? error.message : String(error));
        setSkillMenuStatus("error");
      });

    return () => {
      cancelled = true;
    };
  }, [runtime.cwd, skillMenuVisible]);

  useEffect(() => {
    if (!pluginMenuVisible) return;
    let cancelled = false;
    setPluginMenuStatus("loading");
    setPluginMenuError(undefined);
    void discoverAvailablePlugins(runtime.cwd)
      .then((discovered) => {
        if (cancelled) return;
        setPlugins(discovered);
        setPluginSelection(0);
        setPluginMenuStatus("ready");
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setPlugins([]);
        setPluginMenuError(error instanceof Error ? error.message : String(error));
        setPluginMenuStatus("error");
      });
    return () => { cancelled = true; };
  }, [runtime.cwd, pluginMenuVisible, pluginMenuMode]);

  useEffect(() => {
    if (!modelMenuVisible) {
      return;
    }

    let cancelled = false;
    setModelMenuStatus("loading");
    setModelMenuError(undefined);

    const client = new DeepSeekClient({ apiKey: activeRuntime.apiKey, baseUrl: activeRuntime.baseUrl });
    void client.listModels()
      .then((availableModels) => {
        if (cancelled) {
          return;
        }
        const nextModels = [...new Set([activeRuntime.model, ...availableModels])];
        setModels(nextModels);
        setModelSelection(Math.max(0, nextModels.indexOf(activeRuntime.model)));
        setModelMenuStatus("ready");
      })
      .catch((error: unknown) => {
        if (cancelled) {
          return;
        }
        setModels([]);
        setModelMenuError(error instanceof Error ? error.message : String(error));
        setModelMenuStatus("error");
      });

    return () => {
      cancelled = true;
    };
  }, [activeRuntime, modelMenuVisible]);

  const sessionOptions: CreateSessionOptions = {
    cwd: activeRuntime.cwd,
    model: activeRuntime.model,
    appVersion,
    maxHistoryTurns: agentSession.maxHistoryTurns,
    secrets: [activeRuntime.apiKey]
  };

  const submit = useCallback(
    (prompt: string) => {
      setInput("");
      setCursorIndex(0);
      setSlashSelection(0);
      setDismissedSlashInput(undefined);
      setSkillSelection(0);
      setDismissedSkillInput(undefined);
      setPluginSelection(0);
      setDismissedPluginInput(undefined);
      setPromptHistory((current) => appendHistoryEntry(current, prompt));
      void appendPromptHistory(activeRuntime.cwd, prompt, [activeRuntime.apiKey]).catch(() => undefined);
      setHistoryIndex(undefined);
      historyDraft.current = "";
      preferredCursorColumn.current = undefined;
      setPendingChanges([]);
      setPendingChangeMessageId(undefined);
      setPendingApproval(undefined);

      let sessionCommand: SessionCommand | undefined;
      try {
        sessionCommand = parseSessionCommand(prompt);
      } catch (error: unknown) {
        showInputError(error, "Session command usage error.");
        return;
      }

      if (sessionCommand !== undefined) {
        setStatus("working");
        setStatusText("Updating session...");
        void executeSessionCommand(sessionCommand);
        return;
      }

      setMessages((current) => [...current, { role: "user", content: prompt }]);

      let reviewRequest: ReturnType<typeof parseReviewSlashCommand>;

      try {
        reviewRequest = parseReviewSlashCommand(prompt);
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : String(error);
        setMessages((current) => [...current, { role: "system", content: message }]);
        setStatus("error");
        setStatusText("Review usage error. Press Enter to continue or Ctrl+C to exit.");
        return;
      }

      if (reviewRequest !== undefined) {
        setStatus("working");
        setStatusText(reviewRequest.userFacingHint);

        void runReview({
          runtime: activeRuntime,
          request: reviewRequest,
          onEvent: (event) => {
            setStatusText(formatReviewStatus(event));
          }
        })
          .then((result) => {
            setMessages((current) => [...current, { role: "assistant", content: result.formatted }]);
            setStatus("idle");
            setStatusText(readyStatus(persistentRef.current?.handle.sessionId));
          })
          .catch((error: unknown) => {
            const message = error instanceof Error ? error.message : String(error);
            setMessages((current) => [...current, { role: "system", content: message }]);
            setStatus("error");
            setStatusText("Review failed. Press Enter to continue or Ctrl+C to exit.");
          });
        return;
      }

      const slashCommand = executeSlashCommand(prompt, { runtime: activeRuntime });

      if (slashCommand.handled) {
        setStatus("working");
        setStatusText("Running command...");

        void slashCommand.output
          .then((output) => {
            setMessages((current) => [...current, { role: "system", content: output.content }]);
            setStatus("idle");
            setStatusText(withSessionStatus(output.statusText, persistentRef.current?.handle.sessionId));
          })
          .catch((error: unknown) => {
            const message = error instanceof Error ? error.message : String(error);
            setMessages((current) => [...current, { role: "system", content: message }]);
            setStatus("error");
            setStatusText("Command failed. Press Enter to continue or Ctrl+C to exit.");
          });
        return;
      }

      let parsedPrompt: ReturnType<typeof parseSkillInput>;
      let parsedPlugin: ReturnType<typeof parsePluginInput>;

      try {
        parsedPlugin = parsePluginInput(prompt);
        parsedPrompt = parseSkillInput(parsedPlugin.prompt);
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : String(error);
        setMessages((current) => [...current, { role: "system", content: message }]);
        setStatus("error");
        setStatusText("Input error. Press Enter to continue or Ctrl+C to exit.");
        return;
      }

      setStatus("working");
      setStatusText("Reading workspace and requesting model...");

      void ensurePersistentSession()
        .then((active) => runAgent({
          session: active.session,
          prompt: parsedPrompt.prompt,
          recorder: active.persistent.handle,
          ...(parsedPrompt.skillName === undefined ? {} : { skillName: parsedPrompt.skillName }),
          ...(parsedPlugin.pluginName === undefined ? {} : { pluginName: parsedPlugin.pluginName }),
          onEvent: (event) => {
            setMessages((current) => [...current, formatAgentEvent(event)]);
            setStatusText(formatAgentStatus(event));
          },
          requestApproval: (request) => {
            return new Promise<ApprovalDecision>((resolve) => {
              approvalResolver.current = resolve;
              setPendingApproval(request);
              setStatus("approving");
              setStatusText(`Approve ${formatApprovalKind(request)}? Press y once, a for session, n to deny.`);
            });
          }
        }))
        .then((result) => {
          const changeMessageId = result.changes.length > 0
            ? `change-${changeMessageSequence.current += 1}`
            : undefined;
          setAgentSession(result.session);
          setMessages((current) => [
            ...current,
            { role: "assistant", content: result.message.length > 0 ? result.message : "Done." },
            ...(changeMessageId === undefined
              ? []
              : [{ kind: "change" as const, id: changeMessageId, diff: result.diff, status: "pending" as const }])
          ]);
          setPendingChanges(result.changes);
          setPendingChangeMessageId(changeMessageId);

          if (result.changes.length > 0) {
            setStatus("confirming");
            setStatusText("Review the proposed changes.");
          } else {
            setStatus("idle");
            setStatusText(readyStatus(persistentRef.current?.handle.sessionId));
          }
        })
        .catch((error: unknown) => {
          const message = error instanceof Error ? error.message : String(error);
          setMessages((current) => [...current, { role: "system", content: message }]);
          setStatus("error");
          setStatusText("Request failed. Press Enter to continue or Ctrl+C to exit.");
        });
    },
    [agentSession, persistent, activeRuntime, appVersion]
  );

  async function ensurePersistentSession(): Promise<{ readonly session: AgentSession; readonly persistent: ResumeSessionResult }> {
    if (persistent !== undefined) {
      return { session: agentSession, persistent };
    }
    const created = await createSession(sessionOptions);
    persistentRef.current = created;
    setPersistent(created);
    return { session: agentSession, persistent: created };
  }

  async function executeSessionCommand(command: SessionCommand): Promise<void> {
    try {
      if (command.type === "sessions") {
        const rendered = formatSessionList(await listSessions(activeRuntime.cwd));
        setMessages((current) => [...current, { role: "system", content: rendered }]);
        setStatus("idle");
        setStatusText(readyStatus(persistentRef.current?.handle.sessionId));
        return;
      }

      if (command.type === "compact") {
        const current = persistentRef.current;
        if (current === undefined) {
          throw new Error("There is no current session to compact. Complete at least two chat turns first.");
        }
        setStatusText("Compacting conversation context...");
        const before = await current.handle.load();
        const client = new DeepSeekClient({ apiKey: activeRuntime.apiKey, baseUrl: activeRuntime.baseUrl });
        const compacted = await compactAgentSession(agentSession, client);
        await current.handle.recordCompaction({
          trigger: "manual",
          formatVersion: compacted.formatVersion,
          compactedThroughSequence: before.reduced.stableSequence,
          summary: compacted.summary,
          replacementHistory: compacted.replacementHistory,
          originalCharacterCount: compacted.originalCharacterCount,
          compactedCharacterCount: compacted.compactedCharacterCount,
          retainedMessageCount: compacted.retainedMessageCount
        });
        const loaded = await current.handle.load();
        const nextPersistent = { ...current, loaded };
        persistentRef.current = nextPersistent;
        setAgentSession(compacted.session);
        setMessages((messages) => [...messages, {
          role: "system",
          content: `Context compacted from ${compacted.originalCharacterCount} to ${compacted.compactedCharacterCount} characters; the most recent turn was retained verbatim.`
        }]);
        setStatus("idle");
        setStatusText(readyStatus(current.handle.sessionId));
        return;
      }

      if (command.type === "resume" && command.sessionId === undefined) {
        const recent = formatSessionList(await listSessions(activeRuntime.cwd));
        setMessages((current) => [...current, { role: "system", content: `Usage: /resume <session-id>\n\n${recent}` }]);
        setStatus("idle");
        setStatusText(readyStatus(persistentRef.current?.handle.sessionId));
        return;
      }

      if (command.type === "resume" && command.sessionId === persistentRef.current?.handle.sessionId) {
        setMessages((current) => [...current, { role: "system", content: `Already using session ${command.sessionId}.` }]);
        setStatus("idle");
        setStatusText(readyStatus(command.sessionId));
        return;
      }

      if (command.type === "fork" && persistentRef.current === undefined) {
        throw new Error("There is no current session to fork. Complete a chat turn first.");
      }

      const next = command.type === "resume"
        ? await resumeSession(sessionOptions, command.sessionId ?? "")
        : await forkSession(persistentRef.current!.handle, sessionOptions);
      const previous = persistentRef.current;
      try {
        await previous?.handle.close();
      } catch (error: unknown) {
        await next.handle.close().catch(() => undefined);
        persistentRef.current = undefined;
        setPersistent(undefined);
        setAgentSession(createAgentSession(activeRuntime));
        throw error;
      }
      const nextAgentSession = restoreAgentSession(activeRuntime, next.loaded.reduced.effectiveMessages);
      const notice = command.type === "fork"
        ? `Forked as ${next.handle.sessionId}. Conversation history was copied; working files are shared.`
        : `Resumed session ${next.handle.sessionId}.`;
      persistentRef.current = next;
      setPersistent(next);
      setAgentSession(nextAgentSession);
      setMessages([...replayMessages(next), { role: "system", content: [notice, ...next.compatibilityWarnings].join("\n") }]);
      setStatus("idle");
      setStatusText(readyStatus(next.handle.sessionId));
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      setMessages((current) => [...current, { role: "system", content: message }]);
      setStatus("error");
      setStatusText("Session command failed. Press Enter to continue or Ctrl+C to exit.");
    }
  }

  function showInputError(error: unknown, statusMessage: string): void {
    const message = error instanceof Error ? error.message : String(error);
    setMessages((current) => [...current, { role: "system", content: message }]);
    setStatus("error");
    setStatusText(`${statusMessage} Press Enter to continue or Ctrl+C to exit.`);
  }

  const applyChanges = useCallback(() => {
    const changes = pendingChanges;
    const changeMessageId = pendingChangeMessageId;
    setStatus("applying");
    setStatusText("Applying changes...");

    void applyPreparedChanges(changes)
      .then(() => {
        setMessages((current) => [
          ...updateChangeMessage(current, changeMessageId, "applied"),
          { role: "system", content: `Applied ${changes.length} change${changes.length === 1 ? "" : "s"}.` }
        ]);
        setPendingChanges([]);
        setPendingChangeMessageId(undefined);
        setStatus("idle");
        setStatusText(readyStatus(persistentRef.current?.handle.sessionId));
      })
      .catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        setMessages((current) => [
          ...updateChangeMessage(current, changeMessageId, "failed", message),
          { role: "system", content: message }
        ]);
        setPendingChanges([]);
        setPendingChangeMessageId(undefined);
        setStatus("error");
        setStatusText("Apply failed. Press Enter to continue or Ctrl+C to exit.");
      });
  }, [pendingChanges, pendingChangeMessageId]);

  const answerApproval = useCallback((decision: ApprovalDecision) => {
    const resolve = approvalResolver.current;
    approvalResolver.current = undefined;
    setPendingApproval(undefined);
    setStatus("working");
    setStatusText(decision === "reject" ? "Tool call denied; continuing..." : "Tool call approved; running...");
    resolve?.(decision);
  }, []);

  useInput((inputChar, key) => {
    if (key.ctrl && inputChar === "c") {
      setStatusText("Closing session...");
      const handle = persistentRef.current?.handle;
      if (handle === undefined) {
        disposeSlashCommandResources();
        exit();
        return;
      }
      void handle.close().finally(() => {
        disposeSlashCommandResources();
        exit();
      });
      return;
    }

    if (status === "approving") {
      if (inputChar.toLowerCase() === "y") {
        answerApproval("approve_once");
      } else if (inputChar.toLowerCase() === "a") {
        answerApproval("approve_for_session");
      } else if (inputChar.toLowerCase() === "n" || key.escape) {
        answerApproval("reject");
      }
      return;
    }

    if (status === "working" || status === "applying") {
      return;
    }

    if (status === "confirming") {
      if (inputChar.toLowerCase() === "y") {
        applyChanges();
      } else if (inputChar.toLowerCase() === "n" || key.escape) {
        setMessages((current) => updateChangeMessage(current, pendingChangeMessageId, "discarded"));
        setPendingChanges([]);
        setPendingChangeMessageId(undefined);
        setStatus("idle");
        setStatusText("No files changed.");
      }
      return;
    }

    if (status === "error" && key.return) {
      setStatus("idle");
      setStatusText(readyStatus(persistentRef.current?.handle.sessionId));
      return;
    }

    if (pluginMenuVisible && key.escape) {
      setDismissedPluginInput(input);
      return;
    }

    if (pluginMenuVisible && (key.upArrow || key.downArrow)) {
      if (pluginMenuStatus === "ready" && visiblePlugins.length > 0) {
        setPluginSelection((current) => {
          const offset = key.upArrow ? -1 : 1;
          return (current + offset + visiblePlugins.length) % visiblePlugins.length;
        });
      }
      return;
    }

    if (pluginMenuVisible && (key.tab || key.return)) {
      const selected = pluginMenuStatus === "ready" ? visiblePlugins[selectedPluginIndex] : undefined;
      if (selected === undefined) return;
      if (pluginMenuMode === "mention") {
        const nextInput = `@${selected.name} `;
        setInput(nextInput);
        setCursorIndex(nextInput.length);
        setPluginSelection(0);
        setDismissedPluginInput(undefined);
        setHistoryIndex(undefined);
        preferredCursorColumn.current = undefined;
        return;
      }
      if (!selected.installable) {
        setMessages((current) => [...current, { role: "system", content: `Plugin ${selected.name} is already installed.` }]);
        setInput("");
        setCursorIndex(0);
        return;
      }
      setStatus("working");
      setStatusText(`Installing plugin ${selected.name}...`);
      setInput("");
      setCursorIndex(0);
      void installPlugin(selected)
        .then((installed) => discoverAvailablePlugins(activeRuntime.cwd).then((available) => ({ installed, available })))
        .then(({ installed, available }) => {
          setPlugins(available);
          setMessages((current) => [...current, {
            role: "system",
            content: `Installed plugin ${installed.name} ${installed.version} in the user plugin directory. Mention it with @${installed.name}.`
          }]);
          setStatus("idle");
          setStatusText(withSessionStatus(`Plugin installed: ${installed.name}`, persistentRef.current?.handle.sessionId));
        })
        .catch((error: unknown) => {
          setMessages((current) => [...current, { role: "system", content: error instanceof Error ? error.message : String(error) }]);
          setStatus("error");
          setStatusText("Plugin installation failed. Press Enter to continue or Ctrl+C to exit.");
        });
      return;
    }

    if (skillMenuVisible && key.escape) {
      setDismissedSkillInput(input);
      return;
    }

    if (modelMenuVisible && key.escape) {
      setInput("");
      setCursorIndex(0);
      setModelSelection(0);
      return;
    }

    if (modelMenuVisible && (key.upArrow || key.downArrow)) {
      if (modelMenuStatus === "ready" && models.length > 0) {
        setModelSelection((current) => {
          const offset = key.upArrow ? -1 : 1;
          return (current + offset + models.length) % models.length;
        });
      }
      return;
    }

    if (modelMenuVisible && key.return) {
      const selected = modelMenuStatus === "ready" ? models[selectedModelIndex] : undefined;
      if (selected !== undefined) {
        const nextRuntime = { ...activeRuntime, model: selected };
        setActiveRuntime(nextRuntime);
        setAgentSession((current) => ({ ...current, runtime: nextRuntime }));
        setMessages((current) => [...current, {
          role: "system",
          content: selected === activeRuntime.model ? `Already using model ${selected}.` : `Switched to model ${selected}.`
        }]);
        setStatusText(withSessionStatus(`Model: ${selected}`, persistentRef.current?.handle.sessionId));
        setInput("");
        setCursorIndex(0);
        setModelSelection(0);
      }
      return;
    }

    if (skillMenuVisible && (key.upArrow || key.downArrow)) {
      if (skillMenuStatus === "ready" && skills.length > 0) {
        setSkillSelection((current) => {
          const offset = key.upArrow ? -1 : 1;
          return (current + offset + skills.length) % skills.length;
        });
      }
      return;
    }

    if (skillMenuVisible && (key.tab || key.return)) {
      const selected = skillMenuStatus === "ready" ? skills[selectedSkillIndex] : undefined;

      if (selected !== undefined) {
        const nextInput = `/skill:${selected.name} `;
        setInput(nextInput);
        setCursorIndex(nextInput.length);
        setSkillSelection(0);
        setDismissedSkillInput(undefined);
        setHistoryIndex(undefined);
        preferredCursorColumn.current = undefined;
      }
      return;
    }

    if (slashMenuVisible && key.escape) {
      setDismissedSlashInput(input);
      return;
    }

    if (slashMenuVisible && (key.upArrow || key.downArrow)) {
      setSlashSelection((current) => {
        const offset = key.upArrow ? -1 : 1;
        return (current + offset + slashSuggestions.length) % slashSuggestions.length;
      });
      return;
    }

    if (slashMenuVisible && (key.tab || key.return)) {
      const selected = slashSuggestions[selectedSlashIndex];
      const isCompleteCommand = selected !== undefined
        && input.toLowerCase() === `/${selected.name}`;

      if (selected !== undefined && (key.tab || !isCompleteCommand)) {
        setInput(selected.completion);
        setCursorIndex(selected.completion.length);
        setSlashSelection(0);
        setDismissedSlashInput(undefined);
        return;
      }
    }

    if (key.return) {
      if (key.shift) {
        setInput((current) => insertAt(current, cursorIndex, "\n"));
        setCursorIndex((current) => current + 1);
        setHistoryIndex(undefined);
        preferredCursorColumn.current = undefined;
        return;
      }

      const prompt = input.trim();

      if (prompt.length > 0) {
        submit(prompt);
      }

      return;
    }

    if (key.leftArrow) {
      setCursorIndex((current) => Math.max(0, previousCharacterIndex(input, current)));
      preferredCursorColumn.current = undefined;
      return;
    }

    if (key.rightArrow) {
      setCursorIndex((current) => nextCharacterIndex(input, current));
      preferredCursorColumn.current = undefined;
      return;
    }

    if (key.upArrow || key.downArrow) {
      if (historyIndex !== undefined || input.length === 0) {
        const nextHistoryIndex = navigateHistory(
          promptHistory,
          historyIndex,
          key.upArrow ? -1 : 1
        );

        if (nextHistoryIndex !== historyIndex) {
          if (historyIndex === undefined) {
            historyDraft.current = input;
          }
          const nextInput = nextHistoryIndex === undefined
            ? historyDraft.current
            : promptHistory[nextHistoryIndex] ?? "";
          setHistoryIndex(nextHistoryIndex);
          setInput(nextInput);
          setCursorIndex(nextInput.length);
        }
        return;
      }

      const nextCursor = moveCursorVertically(
        input,
        cursorIndex,
        key.upArrow ? -1 : 1,
        preferredCursorColumn.current
      );
      preferredCursorColumn.current = nextCursor.preferredColumn;
      setCursorIndex(nextCursor.cursorIndex);
      return;
    }

    // Ink 5 reports the common terminal DEL byte (0x7f), emitted by the
    // Backspace/Delete key on macOS terminals, as `key.delete`.
    if (key.backspace || key.delete) {
      if (cursorIndex > 0) {
        const previousIndex = previousCharacterIndex(input, cursorIndex);
        setInput((current) => current.slice(0, previousIndex) + current.slice(cursorIndex));
        setCursorIndex(previousIndex);
        setHistoryIndex(undefined);
      }
      preferredCursorColumn.current = undefined;
      return;
    }

    if (key.ctrl && inputChar.toLowerCase() === "d") {
      if (cursorIndex < input.length) {
        const nextIndex = nextCharacterIndex(input, cursorIndex);
        setInput((current) => current.slice(0, cursorIndex) + current.slice(nextIndex));
        setHistoryIndex(undefined);
      }
      preferredCursorColumn.current = undefined;
      return;
    }

    if (!key.ctrl && !key.meta && inputChar.length > 0) {
      setInput((current) => insertAt(current, cursorIndex, inputChar));
      setCursorIndex((current) => current + inputChar.length);
      setSlashSelection(0);
      setDismissedSlashInput(undefined);
      setSkillSelection(0);
      setDismissedSkillInput(undefined);
      setPluginSelection(0);
      setDismissedPluginInput(undefined);
      setHistoryIndex(undefined);
      preferredCursorColumn.current = undefined;
    }
  });

  return (
    <Box flexDirection="column" paddingX={1}>
      <StatusLine status={statusText} />
      <Box marginTop={1} flexDirection="column">
        <MessageList messages={messages} />
        <CommandApprovalView request={pendingApproval} />
      </Box>
      <InputArea
        value={input}
        cursorIndex={cursorIndex}
        disabled={status === "working" || status === "applying" || status === "approving" || status === "confirming"}
      />
      {slashMenuVisible ? (
        <SlashCommandMenu suggestions={slashSuggestions} selectedIndex={selectedSlashIndex} />
      ) : null}
      {modelMenuVisible ? (
        <ModelMenu
          status={modelMenuStatus}
          models={models}
          currentModel={activeRuntime.model}
          selectedIndex={selectedModelIndex}
          {...(modelMenuError === undefined ? {} : { error: modelMenuError })}
        />
      ) : null}
      {skillMenuVisible ? (
        <SkillMenu
          status={skillMenuStatus}
          skills={skills}
          selectedIndex={selectedSkillIndex}
          {...(skillMenuError === undefined ? {} : { error: skillMenuError })}
        />
      ) : null}
      {pluginMenuVisible ? (
        <PluginMenu
          status={pluginMenuStatus}
          plugins={visiblePlugins}
          selectedIndex={selectedPluginIndex}
          mode={pluginMenuMode}
          {...(pluginMenuError === undefined ? {} : { error: pluginMenuError })}
        />
      ) : null}
    </Box>
  );
}

function insertAt(value: string, cursorIndex: number, inserted: string): string {
  return value.slice(0, cursorIndex) + inserted + value.slice(cursorIndex);
}

function moveCursorVertically(
  value: string,
  cursorIndex: number,
  direction: -1 | 1,
  preferredColumn: number | undefined
): { readonly cursorIndex: number; readonly preferredColumn: number } {
  const lines = value.split("\n");
  let lineIndex = 0;
  let lineStart = 0;

  while (lineIndex < lines.length - 1 && cursorIndex > lineStart + (lines[lineIndex]?.length ?? 0)) {
    lineStart += (lines[lineIndex]?.length ?? 0) + 1;
    lineIndex += 1;
  }

  const column = textDisplayWidth((lines[lineIndex] ?? "").slice(0, cursorIndex - lineStart));
  const targetLineIndex = Math.max(0, Math.min(lines.length - 1, lineIndex + direction));
  const targetColumn = preferredColumn ?? column;

  if (targetLineIndex === lineIndex) {
    return { cursorIndex, preferredColumn: targetColumn };
  }

  let targetLineStart = 0;
  for (let index = 0; index < targetLineIndex; index += 1) {
    targetLineStart += (lines[index]?.length ?? 0) + 1;
  }

  return {
    cursorIndex: targetLineStart + indexAtDisplayColumn(lines[targetLineIndex] ?? "", targetColumn),
    preferredColumn: targetColumn
  };
}

function navigateHistory(
  history: readonly string[],
  currentIndex: number | undefined,
  direction: -1 | 1
): number | undefined {
  if (history.length === 0) {
    return currentIndex;
  }
  if (currentIndex === undefined) {
    return direction === -1 ? history.length - 1 : undefined;
  }
  const nextIndex = currentIndex + direction;
  return nextIndex >= history.length ? undefined : Math.max(0, nextIndex);
}

function promptHistoryFrom(persistent: ResumeSessionResult | undefined): readonly string[] {
  if (persistent === undefined) {
    return [];
  }
  return persistent.loaded.reduced.messages
    .filter((message) => message.role === "user")
    .map((message) => message.content);
}

function appendHistoryEntry(history: readonly string[], prompt: string): readonly string[] {
  if (history[history.length - 1] === prompt) {
    return history;
  }
  return [...history, prompt].slice(-MAX_PROMPT_HISTORY_ENTRIES);
}

function updateChangeMessage(
  messages: readonly UiMessage[],
  id: string | undefined,
  status: "applied" | "discarded" | "failed",
  error?: string
): readonly UiMessage[] {
  if (id === undefined) {
    return messages;
  }

  return messages.map((message) =>
    "kind" in message && message.id === id
      ? { ...message, status, ...(error === undefined ? {} : { error }) }
      : message
  );
}

function replayMessages(persistent: ResumeSessionResult | undefined): readonly UiMessage[] {
  if (persistent === undefined) {
    return [];
  }
  return persistent.loaded.reduced.messages.map((message) => ({ role: message.role, content: message.content }));
}

function readyStatus(sessionId: string | undefined): string {
  return sessionId === undefined ? "Ready" : `Ready · Session ${sessionId}`;
}

function withSessionStatus(status: string, sessionId: string | undefined): string {
  return sessionId === undefined ? status : `${status} · Session ${sessionId}`;
}

function CommandApprovalView({ request }: { readonly request: ApprovalRequest | undefined }): React.ReactElement | null {
  if (request === undefined) {
    return null;
  }

  return (
    <Box borderStyle="round" borderColor="yellow" paddingX={1} marginTop={1} flexDirection="column">
      <Text color="yellow">{formatApprovalTitle(request)}</Text>
      <Text>{formatApprovalDetails(request)}</Text>
      {request.reason.length > 0 ? <Text color="gray">{request.reason}</Text> : null}
      <Text color="gray">Press y to run once, a to allow for this session, n to deny.</Text>
    </Box>
  );
}

function formatAgentEvent(event: AgentEvent): UiMessage {
  if (event.type === "memory_warning") {
    return { role: "system", content: `Memory warning: ${event.message}` };
  }

  if (event.type === "skill_selected") {
    return {
      role: "system",
      content: `Using skill: ${event.name} (${event.source})`
    };
  }

  if (event.type === "plugin_selected") {
    return { role: "system", content: `Using plugin: ${event.name} ${event.version}` };
  }

  if (event.type === "tool_call") {
    return {
      role: "system",
      content: formatToolCall(event)
    };
  }

  if (event.type === "approval_requested") {
    return {
      role: "system",
      content: `Approval requested for ${formatApprovalKind(event.request)}: ${formatApprovalDetails(event.request)}`
    };
  }

  if (event.type === "approval_granted") {
    return {
      role: "system",
      content: `Approval granted: ${formatApprovalDetails(event.request)}`
    };
  }

  if (event.type === "approval_denied") {
    return {
      role: "system",
      content: `Approval denied: ${formatApprovalDetails(event.request)}`
    };
  }

  if (event.type === "command_finished") {
    return {
      role: "system",
      content: formatCommandFinishedSummary(event.observation)
    };
  }

  if (event.type === "hook_completed") {
    const detail = event.record.reason ?? event.record.error;
    return {
      role: "system",
      content: `Hook ${event.record.hookId} (${event.record.event}): ${event.record.status}${detail === undefined ? "" : ` — ${detail}`}`
    };
  }

  if (event.observation.ok) {
    return { role: "system", content: formatToolObservation(event.observation) };
  }

  return {
    role: "system",
    content: `Runtime ${event.observation.tool} failed: ${event.observation.error}`
  };
}

function formatToolCall(event: Extract<AgentEvent, { readonly type: "tool_call" }>): string {
  const { action } = event;

  if (action.tool === "read_file") {
    const requestedPath = action.arguments.path;
    const label = typeof requestedPath === "string" && pathModule.isAbsolute(requestedPath)
      ? pathModule.basename(requestedPath)
      : requestedPath;
    return `Model requested read_file${typeof label === "string" ? `: ${label}` : ""}`;
  }

  if (action.tool === "list_directory") {
    const path = action.arguments.path;
    return `Model requested list_directory${typeof path === "string" ? `: ${path}` : ""}`;
  }

  if (action.tool === "glob") {
    const pattern = action.arguments.pattern;
    const path = action.arguments.path;
    const patternText = typeof pattern === "string" ? `: ${pattern}` : "";
    const pathText = typeof path === "string" ? ` (${path})` : "";
    return `Model requested glob${patternText}${pathText}`;
  }

  if (action.tool === "shell") {
    const command = action.arguments.command;
    return `Model requested shell${typeof command === "string" ? `: ${command}` : ""}`;
  }

  if (action.tool === "mcp_call") {
    const server = action.arguments.server;
    const name = action.arguments.name;
    const target = typeof server === "string" && typeof name === "string" ? `${server}.${name}` : "";
    return `Model requested mcp_call${target.length > 0 ? `: ${target}` : ""}`;
  }

  if (action.tool === "web_search") {
    const query = action.arguments.query;
    return `Model requested web_search${typeof query === "string" ? `: ${query}` : ""}`;
  }

  if (action.tool === "web_fetch") {
    const url = action.arguments.url;
    return `Model requested web_fetch${typeof url === "string" ? `: ${url}` : ""}`;
  }

  const query = action.arguments.query;
  const include = action.arguments.include;
  const queryText = typeof query === "string" ? `: ${query}` : "";
  const includeText = typeof include === "string" ? ` (${include})` : "";
  return `Model requested grep${queryText}${includeText}`;
}

function formatToolObservation(observation: Extract<AgentEvent, { readonly type: "tool_observation" }>["observation"]): string {
  if (!observation.ok) {
    return `Runtime ${observation.tool} failed: ${observation.error}`;
  }

  if (observation.tool === "read_file") {
    return `Runtime read_file completed: ${observation.path} (${observation.size} bytes)`;
  }

  if (observation.tool === "write_file") {
    return `Runtime write_file completed: ${observation.operation} ${observation.path} (${observation.size} bytes)`;
  }

  if (observation.tool === "list_directory") {
    const header = `Runtime list_directory completed: ${observation.entryCount} item${
      observation.entryCount === 1 ? "" : "s"
    } in ${observation.path}`;
    const entries = observation.entries.map((entry) => {
      const suffix = entry.type === "directory" ? "/" : entry.type === "symlink" ? "@" : "";
      return `${entry.path}${suffix}`;
    });
    const truncated = observation.truncated ? ["...results truncated"] : [];
    return [header, ...entries, ...truncated].join("\n");
  }

  if (observation.tool === "glob") {
    const header = `Runtime glob completed: ${observation.matchCount} match${
      observation.matchCount === 1 ? "" : "es"
    } for ${observation.pattern}`;
    const truncated = observation.truncated ? ["...results truncated"] : [];
    return [header, ...observation.matches, ...truncated].join("\n");
  }

  if (observation.tool === "shell") {
    return formatCommandFinished(observation);
  }

  if (observation.tool === "mcp_call") {
    const status = observation.isError ? "business error" : "completed";
    return `Runtime mcp_call ${status}: ${observation.server}.${observation.name}\n${truncateForDisplay(
      JSON.stringify(observation.result, null, 2)
    )}`;
  }

  if (observation.tool === "web_search") {
    const lines = observation.results.map((result) => `${result.title}\n${result.url}\n${result.summary || result.snippet}`);
    return [`Runtime web_search completed: ${observation.resultCount} result${observation.resultCount === 1 ? "" : "s"}`, ...lines].join("\n\n");
  }

  if (observation.tool === "web_fetch") {
    return `Runtime web_fetch completed: ${observation.title || observation.url}\n${truncateForDisplay(observation.content)}`;
  }

  const header = `Runtime grep completed: ${observation.matchCount} match${
    observation.matchCount === 1 ? "" : "es"
  } after searching ${observation.searchedFiles} file${observation.searchedFiles === 1 ? "" : "s"}`;
  const matches = observation.matches.map((match) => `${match.path}:${match.line}: ${match.text}`);
  const truncated = observation.truncated ? ["...results truncated"] : [];
  return [header, ...matches, ...truncated].join("\n");
}

function formatAgentStatus(event: AgentEvent): string {
  if (event.type === "memory_warning") {
    return "Memory warning; continuing request...";
  }

  if (event.type === "skill_selected") {
    return `Using skill: ${event.name}`;
  }

  if (event.type === "plugin_selected") {
    return `Using plugin: ${event.name}`;
  }

  if (event.type === "tool_call") {
    return `Requesting tool: ${event.action.tool}`;
  }

  if (event.type === "approval_requested") {
    return `Waiting for ${formatApprovalKind(event.request)} approval...`;
  }

  if (event.type === "approval_granted") {
    return "Tool call approved; running...";
  }

  if (event.type === "approval_denied") {
    return "Tool call denied; continuing model request...";
  }

  if (event.type === "command_finished") {
    return "Shell command finished; continuing model request...";
  }

  if (event.type === "hook_completed") {
    return `Hook ${event.record.hookId}: ${event.record.status}`;
  }

  return event.observation.ok ? "Tool observation received; continuing model request..." : "Tool failed; continuing model request...";
}

function formatReviewStatus(event: ReviewEvent): string {
  if (event.type === "entered_review_mode") {
    return event.hint;
  }

  if (event.type === "diff_collected") {
    return `Collected diff (${event.byteLength} bytes); requesting review...`;
  }

  if (event.type === "model_request_started") {
    return "Reviewer is analyzing the diff...";
  }

  return "Review finished.";
}

function formatCommandFinished(observation: Extract<AgentEvent, { readonly type: "command_finished" }>["observation"]): string {
  if (!observation.ok) {
    return `Runtime ${observation.tool} failed: ${observation.error}`;
  }

  if (observation.tool !== "shell") {
    return formatToolObservation(observation);
  }

  const exitCode = observation.exitCode === null ? "null" : String(observation.exitCode);
  const timedOut = observation.timedOut ? " (timed out)" : "";
  const header = `Command finished${timedOut}: exitCode=${exitCode}, duration=${observation.durationMs}ms`;
  const stdout = observation.stdout.length > 0 ? `stdout:\n${truncateForDisplay(observation.stdout)}` : "stdout: (empty)";
  const stderr = observation.stderr.length > 0 ? `\nstderr:\n${truncateForDisplay(observation.stderr)}` : "";
  const truncated = observation.truncated ? "\n(output truncated)" : "";

  return `${header}\n${stdout}${stderr}${truncated}`;
}

function formatCommandFinishedSummary(
  observation: Extract<AgentEvent, { readonly type: "command_finished" }>["observation"]
): string {
  if (!observation.ok) {
    return `Command failed before completion: ${observation.error}`;
  }

  if (observation.tool !== "shell") {
    return `Runtime ${observation.tool} completed.`;
  }

  const exitCode = observation.exitCode === null ? "null" : String(observation.exitCode);
  const timedOut = observation.timedOut ? " (timed out)" : "";
  return `Command finished${timedOut}: ${observation.command} (exitCode=${exitCode})`;
}

function truncateForDisplay(value: string): string {
  const maxChars = 4_000;

  if (value.length <= maxChars) {
    return value;
  }

  return `${value.slice(0, maxChars)}\n...display truncated`;
}

function formatApprovalKind(request: ApprovalRequest): string {
  if (request.action.tool === "mcp_call") return "MCP tool call";
  if (isReadApproval(request)) return "external read";
  return "shell command";
}

function formatApprovalTitle(request: ApprovalRequest): string {
  if (request.action.tool === "mcp_call") return "MCP tool approval required";
  if (isReadApproval(request)) return "External read approval required";
  return "Shell command approval required";
}

function formatApprovalDetails(request: ApprovalRequest): string {
  if (isReadApproval(request)) return request.command;
  if (request.action.tool !== "mcp_call") {
    return request.command;
  }

  const server = request.action.arguments.server;
  const name = request.action.arguments.name;
  const toolArguments = request.action.arguments.arguments;
  const target = typeof server === "string" && typeof name === "string" ? `${server}.${name}` : request.command;
  const argsText = JSON.stringify(toolArguments ?? {});
  return `${target} ${argsText}`;
}

function isReadApproval(request: ApprovalRequest): boolean {
  return request.action.tool === "read_file" || request.action.tool === "list_directory"
    || request.action.tool === "glob" || request.action.tool === "grep";
}
