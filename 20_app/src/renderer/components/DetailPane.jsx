import React, { useEffect, useState, useRef, useMemo } from "react";
import DueDatePopover from "./DueDatePopover";
import PickupMark from "./PickupMark";
import TaskAttachments from './TaskAttachments';
import DocumentPreview, { documentAttachmentName } from './DocumentPreview';
import { createTaskDraftSaver } from "../lib/taskDraftSaver";
import { findUrlAtIndex, formatCompletedAt, formatDatetime, markdown, renderMarkdownEditorHtml } from "../lib/markdownEditor";

const PRIORITY_LABEL = { normal: "低", medium: "中", high: "高" };
const PRIORITY_COLOR = { normal: "#aaa", medium: "#f39c12", high: "#e74c3c" };
const SUBTASK_PANEL_MIN_HEIGHT = 120;
const SUBTASK_PANEL_MAX_HEIGHT = 520;

function formatCompactDate(value) {
  const match = String(value || "").match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (!match) return "";
  return `${match[2].padStart(2, "0")}/${match[3].padStart(2, "0")}`;
}
const SUBTASK_PANEL_DEFAULT_HEIGHT = 260;
const SUBTASK_PANEL_STORAGE_KEY = "cotaska.detailSubtasksHeight";
const DETAIL_CONTENT_FONT_MIN = 10;
const DETAIL_CONTENT_FONT_MAX = 28;
const DETAIL_CONTENT_FONT_DEFAULT = 14;
const DETAIL_CONTENT_FONT_STORAGE_KEY = "cotaska.detailContentFontSize";
const EDITOR_LINK_TOOLTIP = "リンク先を表示(Ctrl＋クリック)";

const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

function getTextareaIndexFromPoint(textarea, clientX, clientY) {
  if (!textarea) return null;

  const rect = textarea.getBoundingClientRect();
  const style = window.getComputedStyle(textarea);
  const lineHeight = Number.parseFloat(style.lineHeight) || Number.parseFloat(style.fontSize) * 1.5 || 21;
  const paddingLeft = Number.parseFloat(style.paddingLeft) || 0;
  const paddingTop = Number.parseFloat(style.paddingTop) || 0;
  const x = clientX - rect.left + textarea.scrollLeft - paddingLeft;
  const y = clientY - rect.top + textarea.scrollTop - paddingTop;
  if (x < 0 || y < 0) return null;

  const lines = String(textarea.value || "").split("\n");
  const lineIndex = Math.max(0, Math.min(lines.length - 1, Math.floor(y / lineHeight)));
  let index = 0;
  for (let i = 0; i < lineIndex; i += 1) {
    index += lines[i].length + 1;
  }

  const line = lines[lineIndex] || "";
  const canvas = getTextareaIndexFromPoint.canvas || document.createElement("canvas");
  getTextareaIndexFromPoint.canvas = canvas;
  const context = canvas.getContext("2d");
  context.font = `${style.fontStyle} ${style.fontVariant} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;

  let charIndex = 0;
  for (let i = 1; i <= line.length; i += 1) {
    const width = context.measureText(line.slice(0, i)).width;
    if (width >= x) {
      const previousWidth = context.measureText(line.slice(0, i - 1)).width;
      charIndex = x - previousWidth > width - x ? i : i - 1;
      return index + charIndex;
    }
  }

  return index + line.length;
}

function DetailPane({
  task,
  projectId,
  tasks = [],
  onClose,
  onSelectTask,
  onSaved,
  onToggleComplete,
  onSetTaskDue,
  lists = [],
  tags = [],
  onSetTaskTags,
  onAddTag,
  onStartAiChat,
  expanded = false,
  onToggleExpanded,
  pickup,
}) {
  if (!task) {
    return (
      <div className="detail-pane detail-pane--empty">
        <span className="detail-empty-msg">タスクを選択してください</span>
      </div>
    );
  }

  return (
    <DetailPaneBody
      task={task}
      projectId={projectId}
      tasks={tasks}
      onClose={onClose}
      onSelectTask={onSelectTask}
      onSaved={onSaved}
      onToggleComplete={onToggleComplete}
      onSetTaskDue={onSetTaskDue}
      lists={lists}
      tags={tags}
      onSetTaskTags={onSetTaskTags}
      onAddTag={onAddTag}
      onStartAiChat={onStartAiChat}
      expanded={expanded}
      onToggleExpanded={onToggleExpanded}
      pickup={pickup}
    />
  );
}

function DetailPaneBody({
  task,
  projectId,
  tasks = [],
  onSelectTask,
  onSaved,
  onToggleComplete,
  onSetTaskDue,
  lists = [],
  tags = [],
  onSetTaskTags,
  onAddTag,
  onStartAiChat,
  expanded = false,
  onToggleExpanded,
  pickup,
}) {
  const isInvalid = Boolean(task.is_invalid);
  const canUsePickup = Boolean(pickup) && !isInvalid && Number(task.delete_flag) !== 1;
  const isPicked = pickup?.pickedIds.has(task.id) ?? false;
  const hierarchyWarning = !isInvalid ? String(task.hierarchyWarning || "") : "";
  const [priority, setPriority] = useState(task.priority ?? "normal");
  const [status, setStatus] = useState(task.status);
  const [completed, setCompleted] = useState(task.status === "done");
  const [progressStatus, setProgressStatus] = useState(
    task.progressStatus || (task.status === "done" ? "完了" : "未着")
  );
  const [titleText, setTitleText] = useState(task.title || "");
  const [contentText, setContentText] = useState(task.content || "");
  const committedContent = useRef(contentText);
  const contentComposition = useRef(null);
  const [listName, setListName] = useState(task.list ?? "");
  const [taskTags, setTaskTags] = useState(task.tags || []);
  const [newTagName, setNewTagName] = useState("");
  const [previewMode, setPreviewMode] = useState(false);
  const [actionsOpen, setActionsOpen] = useState(false);
  const actionsMenuRef = useRef(null);
  const actionsButtonRef = useRef(null);
  useEffect(() => { setActionsOpen(false); }, [task.id]);
  useEffect(() => {
    if (!actionsOpen) return;
    const closeOutside = (event) => {
      if (!actionsMenuRef.current?.contains(event.target)) setActionsOpen(false);
    };
    const closeEscape = (event) => {
      if (event.key === "Escape") {
        setActionsOpen(false);
        actionsButtonRef.current?.focus();
      }
    };
    document.addEventListener("pointerdown", closeOutside);
    document.addEventListener("keydown", closeEscape);
    return () => {
      document.removeEventListener("pointerdown", closeOutside);
      document.removeEventListener("keydown", closeEscape);
    };
  }, [actionsOpen]);
  const [documentPreview, setDocumentPreview] = useState(null);
  useEffect(() => { setDocumentPreview(null); }, [task.id]);
  const [dueEditorOpen, setDueEditorOpen] = useState(null);
  const [completedAt, setCompletedAt] = useState(task.completed_at || null);
  const [metaOpen, setMetaOpen] = useState(true);
  const [subtasksOpen, setSubtasksOpen] = useState(true);
  const [subtaskPanelHeight, setSubtaskPanelHeight] = useState(() => {
    if (typeof window === "undefined") return SUBTASK_PANEL_DEFAULT_HEIGHT;
    const saved = Number(window.localStorage?.getItem(SUBTASK_PANEL_STORAGE_KEY));
    if (!Number.isFinite(saved)) return SUBTASK_PANEL_DEFAULT_HEIGHT;
    return clamp(saved, SUBTASK_PANEL_MIN_HEIGHT, SUBTASK_PANEL_MAX_HEIGHT);
  });
  const [detailContentFontSize, setDetailContentFontSize] = useState(() => {
    if (typeof window === "undefined") return DETAIL_CONTENT_FONT_DEFAULT;
    const saved = Number(window.localStorage?.getItem(DETAIL_CONTENT_FONT_STORAGE_KEY));
    if (!Number.isFinite(saved)) return DETAIL_CONTENT_FONT_DEFAULT;
    return clamp(saved, DETAIL_CONTENT_FONT_MIN, DETAIL_CONTENT_FONT_MAX);
  });
  const [fontSizeIndicator, setFontSizeIndicator] = useState(null);
  const fontSizeIndicatorTimerRef = useRef(null);
  const detailContentFontSizeRef = useRef(detailContentFontSize);
  const [subtaskNodeExpanded, setSubtaskNodeExpanded] = useState({});
  const subtaskResizeRef = useRef(null);
  const detailPaneRef = useRef(null);
  const markdownHighlightRef = useRef(null);
  const previewRef = useRef(null);
  const pastePending = useRef(false);
  const activeImageTask = useRef(task.id);
  activeImageTask.current = task.id;
  const [imageError, setImageError] = useState('');
  const [pastingImage, setPastingImage] = useState(false);
  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      for (const img of previewRef.current?.querySelectorAll('img') || []) {
        const reference = img.dataset.imageReference || img.getAttribute('src');
        img.dataset.imageReference = reference;
        if (/^https?:/i.test(reference)) continue;
        img.removeAttribute('src');
        try {
          const result = await window.cotaskaAPI.attachments.readImage(task.id, reference);
          if (!result?.ok) throw new Error(result?.error || 'Image could not be loaded');
          if (!cancelled) img.src = result.result.url;
        } catch (error) {
          if (!cancelled) { img.alt = `Image unavailable: ${img.alt || reference}`; img.title = error.message; }
        }
      }
    };
    load();
    const unsubscribe = window.cotaskaAPI?.attachments?.onChanged?.((event) => { if (event.taskId === task.id) load(); });
    return () => { cancelled = true; unsubscribe?.(); };
  }, [task.id, contentText, previewMode]);

  const footerContextMenuRef = useRef(null);
  const [openExternalError, setOpenExternalError] = useState("");
  const [footerContextMenu, setFooterContextMenu] = useState(null);
  const [footerContextMenuPos, setFooterContextMenuPos] = useState(null);
  const [pathCopyMessage, setPathCopyMessage] = useState("");
  const [hoveredEditorUrl, setHoveredEditorUrl] = useState(null);

  const parentTask = tasks.find((candidate) =>
    candidate.id === task.parent && !candidate.is_invalid
  );
  const sortedTasks = useMemo(() => [...tasks].sort((a, b) =>
    (a.sort_order || 0) - (b.sort_order || 0) || String(a.id).localeCompare(String(b.id))
  ), [tasks]);
  const relatedTasksByParent = useMemo(() => sortedTasks.reduce((acc, candidate) => {
    if (!candidate.parent || candidate.is_invalid || candidate.hierarchyOverLimit || candidate.hierarchyCycle) return acc;
    if (!acc[candidate.parent]) acc[candidate.parent] = [];
    acc[candidate.parent].push(candidate);
    return acc;
  }, {}), [sortedTasks]);

  const collectRelatedSubtasks = (parentId, depth = 1, seen = new Set()) => {
    if (depth > 5 || seen.has(parentId)) return [];
    const nextSeen = new Set(seen);
    nextSeen.add(parentId);
    return (relatedTasksByParent[parentId] || []).flatMap((child) => [
      { task: child, depth },
      ...collectRelatedSubtasks(child.id, depth + 1, nextSeen),
    ]);
  };

  const relatedSubtasks = collectRelatedSubtasks(task.id);

  useEffect(() => {
    window.localStorage?.setItem(SUBTASK_PANEL_STORAGE_KEY, String(subtaskPanelHeight));
  }, [subtaskPanelHeight]);

  useEffect(() => {
    detailContentFontSizeRef.current = detailContentFontSize;
    window.localStorage?.setItem(DETAIL_CONTENT_FONT_STORAGE_KEY, String(detailContentFontSize));
    window.cotaskaAPI?.settings?.update?.({ detailTextSize: detailContentFontSize });
  }, [detailContentFontSize]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const result = await window.cotaskaAPI?.settings?.get?.();
      const configured = Number(result?.settings?.detailTextSize);
      if (!cancelled && Number.isFinite(configured)) {
        const next = clamp(configured, DETAIL_CONTENT_FONT_MIN, DETAIL_CONTENT_FONT_MAX);
        detailContentFontSizeRef.current = next;
        setDetailContentFontSize(next);
      }
    })();

    const handleSettingsFontSize = (event) => {
      const configured = Number(event.detail);
      if (Number.isFinite(configured)) {
        const next = clamp(configured, DETAIL_CONTENT_FONT_MIN, DETAIL_CONTENT_FONT_MAX);
        detailContentFontSizeRef.current = next;
        setDetailContentFontSize(next);
      }
    };
    window.addEventListener("cotaska:detailTextSizeChanged", handleSettingsFontSize);
    return () => {
      cancelled = true;
      window.removeEventListener("cotaska:detailTextSizeChanged", handleSettingsFontSize);
    };
  }, []);

  useEffect(() => () => {
    clearTimeout(fontSizeIndicatorTimerRef.current);
  }, []);

  useEffect(() => {
    setFooterContextMenu(null);
    setPathCopyMessage("");
  }, [task.id]);

  useEffect(() => {
    if (!footerContextMenu) return undefined;
    setFooterContextMenuPos({ top: footerContextMenu.y, left: footerContextMenu.x });
    const close = (event) => {
      if (footerContextMenuRef.current?.contains(event.target)) return;
      setFooterContextMenu(null);
      setFooterContextMenuPos(null);
    };
    window.addEventListener("click", close);
    window.addEventListener("contextmenu", close);
    return () => {
      window.removeEventListener("click", close);
      window.removeEventListener("contextmenu", close);
    };
  }, [footerContextMenu]);

  useEffect(() => {
    if (!footerContextMenu || !footerContextMenuRef.current) return;
    const MARGIN = 8;
    const rect = footerContextMenuRef.current.getBoundingClientRect();
    const viewportWidth = window.innerWidth;
    const viewportHeight = window.innerHeight;

    let top = footerContextMenu.y;
    let left = footerContextMenu.x;

    if (rect.bottom > viewportHeight - MARGIN) {
      top = Math.max(MARGIN, top - (rect.bottom - (viewportHeight - MARGIN)));
    }
    if (rect.right > viewportWidth - MARGIN) {
      left = Math.max(MARGIN, left - (rect.right - (viewportWidth - MARGIN)));
    }

    if (top !== footerContextMenu.y || left !== footerContextMenu.x) {
      setFooterContextMenuPos({ top, left });
    }
  }, [footerContextMenu]);

  useEffect(() => {
    if (!pathCopyMessage) return undefined;
    const timer = window.setTimeout(() => setPathCopyMessage(""), 2400);
    return () => window.clearTimeout(timer);
  }, [pathCopyMessage]);

  useEffect(() => {
    const handleResizeMove = (event) => {
      const drag = subtaskResizeRef.current;
      if (!drag) return;
      const deltaY = event.clientY - drag.startY;
      const viewportMax = Math.max(
        SUBTASK_PANEL_MIN_HEIGHT,
        Math.min(SUBTASK_PANEL_MAX_HEIGHT, window.innerHeight - 260)
      );
      setSubtaskPanelHeight(clamp(drag.startHeight - deltaY, SUBTASK_PANEL_MIN_HEIGHT, viewportMax));
    };

    const handleResizeEnd = () => {
      subtaskResizeRef.current = null;
      document.body.classList.remove("is-resizing-detail-sections");
    };

    window.addEventListener("mousemove", handleResizeMove);
    window.addEventListener("mouseup", handleResizeEnd);
    window.addEventListener("blur", handleResizeEnd);

    return () => {
      window.removeEventListener("mousemove", handleResizeMove);
      window.removeEventListener("mouseup", handleResizeEnd);
      window.removeEventListener("blur", handleResizeEnd);
      document.body.classList.remove("is-resizing-detail-sections");
    };
  }, []);

  const handleSubtaskPanelResizeStart = (event) => {
    event.preventDefault();
    subtaskResizeRef.current = {
      startY: event.clientY,
      startHeight: subtaskPanelHeight,
    };
    document.body.classList.add("is-resizing-detail-sections");
  };

  const showFontSizeIndicator = (nextSize) => {
    setFontSizeIndicator(nextSize);
    clearTimeout(fontSizeIndicatorTimerRef.current);
    fontSizeIndicatorTimerRef.current = setTimeout(() => {
      setFontSizeIndicator(null);
    }, 1200);
  };

  const adjustDetailContentFontSize = (delta) => {
    const next = clamp(
      detailContentFontSizeRef.current + delta,
      DETAIL_CONTENT_FONT_MIN,
      DETAIL_CONTENT_FONT_MAX
    );
    detailContentFontSizeRef.current = next;
    setDetailContentFontSize(next);
    showFontSizeIndicator(next);
  };

  useEffect(() => {
    const isTextZoomShortcut = (event) => {
      if (!event.ctrlKey || event.altKey || event.metaKey) return 0;
      const key = String(event.key || "").toLowerCase();
      const code = String(event.code || "");
      if (
        event.key === "+" ||
        event.key === "=" ||
        key === "+" ||
        key === "=" ||
        key === "add" ||
        key === "plus" ||
        code === "Equal" ||
        code === "Semicolon" ||
        code === "NumpadAdd"
      ) {
        return 1;
      }
      if (
        event.key === "-" ||
        event.key === "_" ||
        key === "-" ||
        key === "_" ||
        key === "subtract" ||
        key === "minus" ||
        code === "Minus" ||
        code === "NumpadSubtract"
      ) {
        return -1;
      }
      return 0;
    };

    const handleDetailShortcutKeyDown = (event) => {
      const delta = isTextZoomShortcut(event);
      if (delta === 0) return;
      event.preventDefault();
      event.stopPropagation();
      adjustDetailContentFontSize(delta);
    };

    const handleDetailShortcutWheel = (event) => {
      if (!event.ctrlKey) return;
      event.preventDefault();
      event.stopPropagation();
      adjustDetailContentFontSize(event.deltaY < 0 ? 1 : -1);
    };

    const removeMainShortcutListener = window.cotaskaAPI?.onDetailContentFontAdjust?.((delta) => {
      adjustDetailContentFontSize(Number(delta) > 0 ? 1 : -1);
    });

    const pane = detailPaneRef.current;
    window.addEventListener("keydown", handleDetailShortcutKeyDown, true);
    document.addEventListener("keydown", handleDetailShortcutKeyDown, true);
    document.addEventListener("wheel", handleDetailShortcutWheel, { capture: true, passive: false });
    window.addEventListener("wheel", handleDetailShortcutWheel, { capture: true, passive: false });
    pane?.addEventListener("wheel", handleDetailShortcutWheel, { capture: true, passive: false });

    return () => {
      removeMainShortcutListener?.();
      window.removeEventListener("keydown", handleDetailShortcutKeyDown, true);
      document.removeEventListener("keydown", handleDetailShortcutKeyDown, true);
      document.removeEventListener("wheel", handleDetailShortcutWheel, { capture: true });
      window.removeEventListener("wheel", handleDetailShortcutWheel, { capture: true });
      pane?.removeEventListener("wheel", handleDetailShortcutWheel, { capture: true });
    };
  }, []);

  const progressBadgeClass = (targetTask) => {
    if (targetTask.is_invalid) return "invalid";
    if (targetTask.status === "done" || targetTask.progressStatus === "完了") return "done";
    if (targetTask.progressStatus === "仕掛") return "in-progress";
    if (targetTask.progressStatus === "保留") return "on-hold";
    return "not-started";
  };

  const handleSelectRelatedTask = (targetTask) => {
    if (!targetTask || targetTask.is_invalid) return;
    onSelectTask?.(targetTask);
  };

  const renderRelatedSubtaskRows = (parentId, depth = 1, seen = new Set()) => {
    if (depth > 5 || seen.has(parentId)) return null;
    const nextSeen = new Set(seen);
    nextSeen.add(parentId);

    return (relatedTasksByParent[parentId] || []).map((subtask) => {
      const children = depth < 5 ? (relatedTasksByParent[subtask.id] || []) : [];
      const isExpanded = subtaskNodeExpanded[subtask.id] !== false;
      return (
        <React.Fragment key={subtask.id}>
          <div
            className={`detail-subtask-row${subtask.status === "done" ? " detail-subtask-row--done" : ""}`}
            style={{ "--task-depth": depth }}
            onClick={() => handleSelectRelatedTask(subtask)}
            role="button"
            tabIndex={0}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                handleSelectRelatedTask(subtask);
              }
            }}
          >
            <button
              type="button"
              className={`detail-subtask-expand${children.length === 0 ? " detail-subtask-expand--hidden" : ""}`}
              onClick={(e) => {
                e.stopPropagation();
                setSubtaskNodeExpanded((prev) => ({ ...prev, [subtask.id]: !isExpanded }));
              }}
              title="展開/折りたたみ"
            >
              {isExpanded ? "▼" : "▶"}
            </button>
            <input
              type="checkbox"
              checked={subtask.status === "done"}
              onChange={async (e) => {
                e.stopPropagation();
                await onToggleComplete?.(subtask);
              }}
              onClick={(e) => e.stopPropagation()}
            />
            <span className={`progress-status-badge ${progressBadgeClass(subtask)}`}>
              {subtask.progressStatus || (subtask.status === "done" ? "完了" : "未着")}
            </span>
            <span className="detail-subtask-title">{subtask.title}</span>
            {subtask.due && <span className={`detail-subtask-due${subtask.overdue ? " overdue" : ""}`}>{subtask.due}</span>}
            <span className="detail-subtask-meta">{subtask.id}</span>
          </div>
          {isExpanded && renderRelatedSubtaskRows(subtask.id, depth + 1, nextSeen)}
        </React.Fragment>
      );
    });
  };

  const savedCallback = useRef(onSaved);
  savedCallback.current = onSaved;
  const [saveError, setSaveError] = useState("");
  const mounted = useRef(true);
  const [draftSaver] = useState(() => createTaskDraftSaver({
    key: `${projectId || ''}/${task.id}`,
    write: (patch) => window.cotaskaAPI.tasks.update({ id: task.id, ...patch, _projectId: projectId }),
    onSaved: () => { if (mounted.current) { setSaveError(""); savedCallback.current?.(); } },
    onError: (error) => { if (mounted.current) setSaveError(error.message); else window.alert(`タスク ${task.id} を保存できませんでした: ${error.message}`); },
  }));
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; draftSaver.dispose().catch(() => {}); };
  }, [draftSaver]);
  useEffect(() => {
    setTitleText(draftSaver.value("title", task.title || ""));
    if (contentComposition.current) {
      contentComposition.current.refreshPending = true;
    } else {
      committedContent.current = draftSaver.value("content", task.content || "");
      setContentText(committedContent.current);
    }
    setPriority(draftSaver.value("priority", task.priority || "normal"));
    const nextStatus = draftSaver.value("status", task.status);
    setStatus(nextStatus); setCompleted(nextStatus === "done");
    if (!draftSaver.isDirty("status")) setCompletedAt(task.completed_at || null);
    setProgressStatus(draftSaver.value("progress_status", task.progressStatus || (task.status === "done" ? "完了" : "未着")));
    setListName(draftSaver.value("list", task.list || ""));
    setTaskTags(draftSaver.value("tags", task.tags || []));
  }, [task, draftSaver]);
  const persist = async (patch) => {
    if (isInvalid) return;
    try { await draftSaver.save(patch); } catch { /* Retry remains available in the pane. */ }
  };
  const debouncedSave = (patch) => { if (!isInvalid) draftSaver.stage(patch); };

  const commitContent = (value) => {
    setContentText(value);
    if (committedContent.current === value) return;
    committedContent.current = value;
    debouncedSave({ content: value });
  };
  const cancelContentComposition = (composition) => {
    contentComposition.current = null;
    if (composition.refreshPending) {
      committedContent.current = draftSaver.value("content", task.content || "");
    }
    setContentText(committedContent.current);
  };
  const handleContentCompositionEnd = (event) => {
    const composition = contentComposition.current;
    if (!composition) return;
    const value = event.currentTarget.value;
    if (isInvalid || composition.initialValue === value) {
      cancelContentComposition(composition);
      return;
    }
    contentComposition.current = null;
    commitContent(value);
  };

  const handlePriorityChange = async (e) => {
    if (isInvalid) return;
    const nextPriority = e.target.value;
    setPriority(nextPriority);
    await persist({ priority: nextPriority });
  };

  const handleComplete = async (e) => {
    if (isInvalid) return;
    const done = e.target.checked;
    const nextStatus = done ? "done" : "todo";
    const nextCompletedAt = done ? (completedAt || new Date().toISOString()) : null;
    setCompleted(done);
    setCompletedAt(nextCompletedAt);
    const nextProgressStatus = done ? "完了" : "仕掛";
    setProgressStatus(nextProgressStatus);
    setStatus(nextStatus);

    if (onToggleComplete) {
      try { await draftSaver.flush(); } catch { return; }
      await onToggleComplete(task);
      return;
    }

    await persist({ status: nextStatus, progress_status: nextProgressStatus });
  };

  const handleProgressStatusChange = async (e) => {
    if (isInvalid) return;
    const next = e.target.value;
    setProgressStatus(next);
    const nextStatus = next === "完了" ? "done" : "todo";
    const nextCompletedAt = nextStatus === "done" ? (completedAt || new Date().toISOString()) : null;
    setCompleted(nextStatus === "done");
    setCompletedAt(nextCompletedAt);
    setStatus(nextStatus);
    await persist({ progress_status: next, status: nextStatus });
  };

  const isDone = status === "done" || progressStatus === "完了";
  const completedAtText = isDone ? formatCompletedAt(completedAt || task.completed_at) : "";
  const validationLocation = [
    task.validation_error_line ? `行 ${task.validation_error_line}` : "",
    task.validation_error_column ? `列 ${task.validation_error_column}` : "",
  ].filter(Boolean).join(" / ");

  const handleDueDateChange = async (nextDue) => {
    if (isInvalid) return;
    if (onSetTaskDue) {
      await onSetTaskDue(task, nextDue);
    } else {
      await persist({ due_date: nextDue || null });
    }
    setDueEditorOpen(null);
  };

  const handleDeadlineDateChange = async (nextDeadline) => {
    if (isInvalid) return;
    await persist({ deadline_date: nextDeadline || null });
    setDueEditorOpen(null);
  };

  const handleListChange = async (e) => {
    if (isInvalid) return;
    const newListName = e.target.value;
    setListName(newListName);
    await persist({ list: newListName || null });
  };

  const handleAddTagToTask = async (name) => {
    if (isInvalid) return;
    const tag = String(name || "").trim();
    if (!tag || taskTags.includes(tag)) return;

    if (onAddTag) {
      await onAddTag(tag);
    }

    const next = [...taskTags, tag].slice(0, 10);
    setTaskTags(next);
    await onSetTaskTags?.(task, next);
    setNewTagName("");
  };

  const handleRemoveTagFromTask = async (tag) => {
    if (isInvalid) return;
    const next = taskTags.filter((t) => t !== tag);
    setTaskTags(next);
    await onSetTaskTags?.(task, next);
  };

  const handleOpenInExternalApp = async () => {
    setOpenExternalError("");

    try {
      const result = await window.cotaskaAPI?.shell?.openTaskFile?.(task.id);
      if (!result?.ok) {
        setOpenExternalError(result?.error || "既定アプリで開けませんでした。");
      }
    } catch (error) {
      setOpenExternalError(error?.message || "既定アプリ起動に失敗しました。");
    }
  };

  const handleDetailFooterContextMenu = (event) => {
    if (isInvalid) return;
    event.preventDefault();
    event.stopPropagation();
    setOpenExternalError("");
    setFooterContextMenu({ x: event.clientX, y: event.clientY });
  };

  const handleCopyTaskFilePath = async () => {
    if (isInvalid) return;
    setOpenExternalError("");
    try {
      const result = await window.cotaskaAPI?.shell?.copyTaskFilePath?.(task.id);
      if (result?.ok) {
        setPathCopyMessage("パスをコピーしました。");
      } else {
        setOpenExternalError(result?.error || "パスをコピーできませんでした。");
      }
    } catch (error) {
      setOpenExternalError(error?.message || "パスをコピーできませんでした。");
    } finally {
      setFooterContextMenu(null);
      setFooterContextMenuPos(null);
    }
  };

  const handlePreviewLinkClick = async (event) => {
    if (isInvalid) return;
    const anchor = event.target?.closest?.("a");
    if (!anchor) return;

    event.preventDefault();
    event.stopPropagation();

    const href = String(anchor.getAttribute("href") || "").trim();
    if (!href) return;

    const attachmentName = documentAttachmentName(href);
    if (attachmentName) { setDocumentPreview(attachmentName); return; }

    setOpenExternalError("");
    try {
      const result = await window.cotaskaAPI?.shell?.openTaskTarget?.(task.id, href);
      if (!result?.ok) {
        setOpenExternalError(result?.error || "リンク先を開けませんでした。");
      }
    } catch (error) {
      setOpenExternalError(error?.message || "リンク先の起動に失敗しました。");
    }
  };

  const openTaskTarget = async (target) => {
    const href = String(target || "").trim();
    if (!href) return;

    setOpenExternalError("");
    try {
      const result = await window.cotaskaAPI?.shell?.openTaskTarget?.(task.id, href);
      if (!result?.ok) {
        setOpenExternalError(result?.error || "リンク先を開けませんでした。");
      }
    } catch (error) {
      setOpenExternalError(error?.message || "リンク先の起動に失敗しました。");
    }
  };

  const handleEditorMouseMove = (event) => {
    if (isInvalid) return;
    const index = getTextareaIndexFromPoint(event.currentTarget, event.clientX, event.clientY);
    const match = findUrlAtIndex(contentText, index);
    setHoveredEditorUrl(match?.url || null);
  };

  const handleEditorClick = async (event) => {
    if (isInvalid || !event.ctrlKey) return;

    const target = event.currentTarget;
    const match = findUrlAtIndex(contentText, target.selectionStart);
    const url = match?.url || hoveredEditorUrl;
    if (!url) return;

    event.preventDefault();
    event.stopPropagation();
    await openTaskTarget(url);
  };

  const highlightedContentHtml = renderMarkdownEditorHtml(contentText);
  const detailContentFontStyle = { fontSize: `${detailContentFontSize}px` };
  const handleEditorScroll = (event) => {
    if (markdownHighlightRef.current) {
      markdownHighlightRef.current.scrollTop = event.currentTarget.scrollTop;
      markdownHighlightRef.current.scrollLeft = event.currentTarget.scrollLeft;
    }
  };

  return (
    <div
      ref={detailPaneRef}
      className="detail-pane"
      style={{ "--detail-content-font-size": `${detailContentFontSize}px` }}
    >
      {fontSizeIndicator !== null && (
        <div className="detail-font-size-indicator" aria-live="polite">
          文字サイズ {fontSizeIndicator}px
        </div>
      )}
      {saveError && <div role="alert">{saveError}<button type="button" onClick={() => draftSaver.flush().catch(() => {})}>保存を再試行</button></div>}
      <div className="detail-header">
        <input type="checkbox" className="d-check" aria-label="タスクを完了" checked={completed} onChange={handleComplete} disabled={isInvalid} />

        <div className="detail-actions">
          {canUsePickup && (task.status !== "done" || isPicked) && (
            <button
              type="button"
              className="icon-action-btn detail-pickup-btn"
              aria-label="ピックアップ"
              aria-pressed={isPicked}
              title={isPicked ? "ピックアップを解除" : "ピックアップに追加"}
              disabled={!pickup.ready}
              onClick={() => pickup.setPicked(task, !isPicked)}
            >
              <PickupMark decorative />
            </button>
          )}
          <button
            type="button"
            className="icon-action-btn detail-ai-chat-btn"
            onClick={() => onStartAiChat?.(task)}
            title="AIへチャット"
            aria-label="AIへチャット"
            disabled={isInvalid}
          >
            AI
          </button>
          <button
            type="button"
            className={`icon-action-btn detail-expand-btn${expanded ? " is-active" : ""}`}
            onClick={onToggleExpanded}
            title={expanded ? "元のサイズに戻す" : "タスク詳細を拡大"}
            aria-label={expanded ? "タスク詳細を元のサイズに戻す" : "タスク詳細を拡大"}
            aria-pressed={expanded}
          >
            {expanded ? "↙" : "⛶"}
          </button>
          <button
            type="button"
            className="icon-action-btn"
            onClick={() => {
              if (contentComposition.current) cancelContentComposition(contentComposition.current);
              setPreviewMode((prev) => !prev);
            }}
            title={previewMode ? "編集モードへ切替" : "プレビュー表示へ切替"}
            aria-label={previewMode ? "編集モードへ切替" : "プレビュー表示へ切替"}
          >
            {previewMode ? "✏" : "🔍"}
          </button>
          <div className="detail-more-actions" ref={actionsMenuRef}
            onBlur={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget)) setActionsOpen(false);
            }}>
            <button type="button" className="icon-action-btn" ref={actionsButtonRef}
              onClick={() => setActionsOpen((open) => !open)}
              title="その他の操作" aria-label="その他の操作" aria-expanded={actionsOpen}>
              …
            </button>
            {actionsOpen && (
              <div className="detail-actions-popover" role="group" aria-label="その他の操作">
                <button type="button" onClick={() => {
                  setActionsOpen(false);
                  actionsButtonRef.current?.focus();
                  openTaskTarget(".");
                }}>タスクフォルダを開く</button>
                <button type="button" onClick={() => {
                  setActionsOpen(false);
                  actionsButtonRef.current?.focus();
                  handleOpenInExternalApp();
                }}>新しいアプリで開く</button>
              </div>
            )}
          </div>
        </div>

        <textarea
          className={`header-title${completed ? " completed" : ""}${isInvalid ? " invalid" : ""}`}
          aria-label="タスク名"
          value={titleText.replace(/[\r\n]/g, "")}
          placeholder="タスク名"
          rows={1}
          readOnly={isInvalid}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.nativeEvent.isComposing && event.keyCode !== 229) {
              event.preventDefault();
            }
          }}
          onChange={(event) => {
            if (isInvalid) return;
            const nextTitle = event.target.value.replace(/[\r\n]/g, "");
            setTitleText(nextTitle);
            debouncedSave({ title: nextTitle });
          }}
        />
      </div>
      {canUsePickup && pickup.error && (
        <div className="detail-open-error" role="alert">{pickup.error} <button type="button" onClick={pickup.retry}>再読込</button></div>
      )}
      {(openExternalError || pathCopyMessage) && (
        <div className={`detail-open-error${pathCopyMessage && !openExternalError ? " detail-open-error--success" : ""}`}>
          {openExternalError || pathCopyMessage}
        </div>
      )}
      {hierarchyWarning && (
        <div className="detail-validation-error detail-validation-error--warning">
          <div className="detail-validation-title">
            <span className="detail-validation-mark">!</span>
            階層の確認が必要です
          </div>
          <div className="detail-validation-body">
            <div>{hierarchyWarning}</div>
            <div>このタスクは一覧上では1階層目相当として表示されます。</div>
          </div>
        </div>
      )}
      {isInvalid && (
        <div className="detail-validation-error">
          <div className="detail-validation-title">
            <span className="detail-validation-mark">!</span>
            タスクファイルの読み込みに失敗しました
          </div>
          <div className="detail-validation-body">
            <div>対象ファイル: {task.validation_file_path || "不明"}</div>
            {task.validation_error_name && <div>種類: {task.validation_error_name}</div>}
            {validationLocation && <div>位置: {validationLocation}</div>}
            {task.validation_error && <div>内容: {task.validation_error}</div>}
          </div>
        </div>
      )}

      {/* === detail-meta: メタ情報集約セクション === */}
      <div className="detail-meta">
        <span className="meta-section-header" onClick={() => setMetaOpen((prev) => !prev)}>
          {metaOpen ? "▼" : "▶"} メタ情報
        </span>

        {metaOpen && (
          <>
            {/* Row 1: 進捗 + 日付 + 期限 + 優先度 */}
            <div className="meta-row meta-row--primary">
              <div className="meta-item meta-item--progress">
                <span className="meta-item-label">進捗:</span>
                <select className="meta-select" value={progressStatus} onChange={handleProgressStatusChange} disabled={isInvalid}>
                  {isInvalid && <option value="要確認">要確認</option>}
                  <option value="未着">未着</option>
                  <option value="仕掛">仕掛</option>
                  <option value="保留">保留</option>
                  <option value="完了">完了</option>
                </select>
              </div>
              <span className="meta-due-anchor meta-due-anchor--compact" onClick={(e) => e.stopPropagation()}>
                <span className="meta-item-label">日付:</span>
                <button
                  type="button"
                  className={`meta-date-field${task.overdue ? " overdue" : ""}${task.due_date ? "" : " unset"}`}
                  onClick={() => {
                    if (!isInvalid) setDueEditorOpen("date");
                  }}
                  title={task.due || "日付を設定"}
                  aria-label="日付を編集"
                  disabled={isInvalid}
                >
                  <span>{formatCompactDate(task.due_date) || "未設定"}</span>
                  <span className="meta-date-field-icon" aria-hidden="true">▣</span>
                </button>
                {dueEditorOpen === "date" && (
                  <DueDatePopover
                    className="due-dialog--floating"
                    placementMode="main-auto"
                    value={task.due_date}
                    onChange={handleDueDateChange}
                    onClear={() => handleDueDateChange(null)}
                    onClose={() => setDueEditorOpen(null)}
                  />
                )}
              </span>
              <span className="meta-due-anchor meta-due-anchor--compact" onClick={(e) => e.stopPropagation()}>
                <span className="meta-item-label">期限:</span>
                <button
                  type="button"
                  className={`meta-date-field${task.deadlineOverdue ? " overdue" : ""}${task.deadline_date ? "" : " unset"}`}
                  onClick={() => {
                    if (!isInvalid) setDueEditorOpen("deadline");
                  }}
                  title={task.deadline || "期限を設定"}
                  aria-label="期限を編集"
                  disabled={isInvalid}
                >
                  <span>{formatCompactDate(task.deadline_date) || "未設定"}</span>
                  <span className="meta-date-field-icon" aria-hidden="true">▣</span>
                </button>
                {dueEditorOpen === "deadline" && (
                  <DueDatePopover
                    className="due-dialog--floating"
                    placementMode="main-auto"
                    value={task.deadline_date}
                    onChange={handleDeadlineDateChange}
                    onClear={() => handleDeadlineDateChange(null)}
                    onClose={() => setDueEditorOpen(null)}
                  />
                )}
              </span>
              <div className="meta-item meta-item--priority">
                <span className="meta-item-label">優先度:</span>
                <select
                  className="meta-select"
                  value={priority}
                  onChange={handlePriorityChange}
                  style={{ color: PRIORITY_COLOR[priority] }}
                  title="優先度を変更"
                  disabled={isInvalid}
                >
                  <option value="normal">{PRIORITY_LABEL.normal}</option>
                  <option value="medium">{PRIORITY_LABEL.medium}</option>
                  <option value="high">{PRIORITY_LABEL.high}</option>
                </select>
              </div>
            </div>

            {/* Row 2: リスト + タグ選択 + タグ入力 */}
            <div className="meta-row">
              <select className="meta-select" value={listName} onChange={handleListChange} title="リストを設定" style={{ minWidth: 90 }} disabled={isInvalid}>
                <option value="">リストなし</option>
                {lists.map((l) => (
                  <option key={l.name} value={l.name}>
                    {l.name}
                  </option>
                ))}
              </select>

              <select
                className="meta-tag-select"
                value=""
                disabled={isInvalid}
                onChange={(e) => {
                  if (e.target.value) handleAddTagToTask(e.target.value);
                }}
              >
                <option value="">タグ選択...</option>
                {tags
                  .filter((t) => !taskTags.includes(t))
                  .map((tag) => (
                    <option key={tag} value={tag}>
                      #{tag}
                    </option>
                  ))}
              </select>

              <input
                className="meta-tag-input"
                type="text"
                placeholder="新タグ"
                value={newTagName}
                disabled={isInvalid}
                onChange={(e) => setNewTagName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") handleAddTagToTask(newTagName);
                }}
              />

              <button className="meta-tag-add-btn" onClick={() => handleAddTagToTask(newTagName)} disabled={isInvalid}>
                追加
              </button>
            </div>

            {/* Row 3: タグチップス */}
            <div className="meta-tag-row">
              {taskTags.map((tag) => (
                <span key={tag} className="tag">
                  #{tag}
                  <button className="tag-remove-btn" onClick={() => handleRemoveTagFromTask(tag)} title="タグを削除" disabled={isInvalid}>
                    x
                  </button>
                </span>
              ))}
              {taskTags.length === 0 && <span className="tag-empty">タグを追加してください</span>}
            </div>
          </>
        )}
      </div>

      {parentTask && (
        <div className="detail-parent-link-wrap">
          <button
            type="button"
            className="detail-parent-link"
            onClick={() => handleSelectRelatedTask(parentTask)}
            title={`親タスクへ移動: ${parentTask.title}`}
          >
            <span className="detail-parent-label">親タスク</span>
            <span className="detail-parent-title">{parentTask.title}</span>
            <span className="detail-parent-id">{parentTask.id}</span>
            <span className="detail-parent-arrow">›</span>
          </button>
        </div>
      )}

      {/* === detail-body: メモ本文 === */}
      {!isInvalid && documentPreview && <DocumentPreview key={`${task.id}/${documentPreview}`} taskId={task.id} name={documentPreview} onClose={() => setDocumentPreview(null)} />}
      <div className="detail-body">
        <div className="body-section-header">▼ タスク詳細</div>
        {imageError && <p className="task-attachments-error" role="alert">{imageError}</p>}

        {previewMode ? (
          <div
            ref={previewRef}
            className={`detail-preview${contentText ? "" : " detail-preview--empty"}`}
            style={detailContentFontStyle}
            onClick={handlePreviewLinkClick}
            dangerouslySetInnerHTML={{
              __html: contentText ? markdown.render(contentText) : "<p>プレビューはありません。</p>",
            }}
          />
        ) : (
          <div className={`markdown-editor-shell${isInvalid ? " markdown-editor-shell--readonly" : ""}`}>
            <div
              ref={markdownHighlightRef}
              className="markdown-editor-highlight"
              style={detailContentFontStyle}
              aria-hidden="true"
              dangerouslySetInnerHTML={{ __html: highlightedContentHtml }}
            />
            <textarea
              className={`detail-content markdown-editor-input${hoveredEditorUrl ? " markdown-editor-input--link-hover" : ""}`}
              style={detailContentFontStyle}
              value={contentText}
              placeholder="メモを入力..."
              wrap="off"
              readOnly={isInvalid || pastingImage}
              spellCheck={false}
              title={hoveredEditorUrl ? EDITOR_LINK_TOOLTIP : ""}
              onPaste={async (event) => {
                if (!Array.from(event.clipboardData?.items || []).some((item) => item.type.startsWith('image/'))) return;
                event.preventDefault();
                if (isInvalid || task.delete_flag === 1 || pastePending.current || contentComposition.current) return;
                const target = event.currentTarget;
                const start = target.selectionStart, end = target.selectionEnd;
                const original = target.value;
                pastePending.current = true;
                setPastingImage(true);
                setImageError('');
                try {
                  const result = await window.cotaskaAPI.attachments.pasteImage(task.id);
                  if (!result?.ok) throw new Error(result?.error || 'Image could not be saved');
                  if (!target.isConnected || activeImageTask.current !== task.id || target.value !== original) return;
                  const reference = `![Image](<${result.result.relativePath}>)`;
                  const nextContent = original.slice(0, start) + reference + original.slice(end);
                  commitContent(nextContent);
                  requestAnimationFrame(() => { target.focus(); target.setSelectionRange(start + reference.length, start + reference.length); });
                } catch (error) { setImageError(error.message); }
                finally { pastePending.current = false; setPastingImage(false); }
              }}
              onScroll={handleEditorScroll}
              onMouseMove={handleEditorMouseMove}
              onMouseLeave={() => setHoveredEditorUrl(null)}
              onClick={handleEditorClick}
              onCompositionStart={(event) => {
                contentComposition.current = { initialValue: event.currentTarget.value, refreshPending: false };
              }}
              onCompositionEnd={handleContentCompositionEnd}
              onChange={(e) => {
                if (isInvalid) return;
                const nextContent = e.target.value;
                if (contentComposition.current) setContentText(nextContent);
                else commitContent(nextContent);
              }}
            />
          </div>
        )}
      </div>

      {!isInvalid && <TaskAttachments key={task.id} taskId={task.id} readOnly={task.delete_flag === 1} onPreview={setDocumentPreview} />}

      {relatedSubtasks.length > 0 && subtasksOpen && (
        <div
          className="detail-section-resize-handle"
          onMouseDown={handleSubtaskPanelResizeStart}
          title="Resize task detail and related subtasks"
          role="separator"
          aria-orientation="horizontal"
        />
      )}

      {relatedSubtasks.length > 0 && (
        <div
          className={`detail-subtasks${subtasksOpen ? " detail-subtasks--open" : " detail-subtasks--collapsed"}`}
          style={subtasksOpen ? { height: subtaskPanelHeight } : undefined}
        >
          <button
            type="button"
            className="detail-subtasks-header"
            onClick={() => setSubtasksOpen((prev) => !prev)}
            aria-expanded={subtasksOpen}
          >
            <span>{subtasksOpen ? "▼" : "▶"}関連サブタスク</span>
            <span className="detail-subtasks-count">{relatedSubtasks.length}</span>
          </button>
          {subtasksOpen && (
            <div className="detail-subtask-list">
              {renderRelatedSubtaskRows(task.id)}
            </div>
          )}
        </div>
      )}

      {/* === detail-footer: 登録日時・完了日時・ID === */}
      <div
        className="detail-footer"
        onContextMenu={handleDetailFooterContextMenu}
        title={isInvalid ? undefined : "右クリックでパスをコピー"}
      >
        {task.created_at && (
          <span className="d-task-id" style={{ marginRight: "auto" }}>登録日時：{formatDatetime(task.created_at)}</span>
        )}
        {completedAtText && (
          <span className="d-task-id" style={{ marginRight: 12 }}>完了日時：{completedAtText}</span>
        )}
        <span className="d-task-id">ID: {task.id}</span>
      </div>
      {footerContextMenu && (
        <div
          ref={footerContextMenuRef}
          className="context-menu detail-footer-context-menu"
          style={{ top: footerContextMenuPos?.top ?? footerContextMenu.y, left: footerContextMenuPos?.left ?? footerContextMenu.x }}
          onClick={(e) => e.stopPropagation()}
          onMouseDown={(e) => e.stopPropagation()}
        >
          <button
            className="ctx-item"
            onClick={handleCopyTaskFilePath}
          >
            📄 パスのコピー
          </button>
        </div>
      )}
    </div>
  );
}

export default DetailPane;
