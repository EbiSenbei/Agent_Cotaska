import React, { useEffect, useMemo, useRef, useState } from "react";
import DueDatePopover from "./DueDatePopover";
import PickupMark from "./PickupMark";
import { buildTaskTree } from "../lib/taskTree";
import { useExitPresence } from "../hooks/useExitPresence";

// 優先度アイコン定義
const PRIORITY = {
  high:   { label: "!!", cls: "priority-high"   },
  medium: { label: "!",  cls: "priority-medium" },
};
const LIST_LAYOUTS = [
  { key: "section", label: "セクション別", icon: "M1 2h5M3 5h10M1 9h5M3 12h10" },
  { key: "flat", label: "区切りなし", icon: "M1 2h12M1 5.3h12M1 8.6h12M1 12h12" },
];
const QUICK_ADD_PRIORITY_LABELS = { high: "高", medium: "中", normal: "低" };
const MAX_TASK_TREE_DEPTH = 5;
const VIRTUALIZE_THRESHOLD = 120;
const VIRTUAL_ROW_HEIGHT = 41;
const VIRTUAL_OVERSCAN = 10;

function formatLocalDate(date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function addLocalDays(date, days) {
  const next = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  next.setDate(next.getDate() + days);
  return next;
}

function normalizeDateParts(year, month, day) {
  const y = Number(year);
  const m = Number(month);
  const d = Number(day);
  if (!Number.isInteger(y) || !Number.isInteger(m) || !Number.isInteger(d)) return null;
  const parsed = new Date(y, m - 1, d);
  if (parsed.getFullYear() !== y || parsed.getMonth() !== m - 1 || parsed.getDate() !== d) return null;
  return formatLocalDate(parsed);
}

function extractQuickAddDate(rawTitle) {
  const raw = String(rawTitle || "");
  const today = new Date();
  const keywordPatterns = [
    { pattern: /(^|\s)(今日)(?=\s|$)/, days: 0 },
    { pattern: /(^|\s)(明日)(?=\s|$)/, days: 1 },
    { pattern: /(^|\s)(明後日)(?=\s|$)/, days: 2 },
  ];

  for (const item of keywordPatterns) {
    const match = raw.match(item.pattern);
    if (!match) continue;
    const dueDate = formatLocalDate(addLocalDays(today, item.days));
    const title = raw.replace(match[0], match[1] || " ").replace(/\s+/g, " ").trim();
    return { title, dueDate, dateLabel: match[2] };
  }

  const fullDateMatch = raw.match(/(^|\s)(\d{4})[/-](\d{1,2})[/-](\d{1,2})(?=\s|$)/);
  if (fullDateMatch) {
    const dueDate = normalizeDateParts(fullDateMatch[2], fullDateMatch[3], fullDateMatch[4]);
    if (dueDate) {
      const title = raw.replace(fullDateMatch[0], fullDateMatch[1] || " ").replace(/\s+/g, " ").trim();
      return { title, dueDate, dateLabel: fullDateMatch[0].trim() };
    }
  }

  const slashDateMatch = raw.match(/(^|\s)(\d{1,2})\/(\d{1,2})(?=\s|$)/);
  if (slashDateMatch) {
    const dueDate = normalizeDateParts(today.getFullYear(), slashDateMatch[2], slashDateMatch[3]);
    if (dueDate) {
      const title = raw.replace(slashDateMatch[0], slashDateMatch[1] || " ").replace(/\s+/g, " ").trim();
      return { title, dueDate, dateLabel: slashDateMatch[0].trim() };
    }
  }

  const jpDateMatch = raw.match(/(^|\s)(\d{1,2})月(\d{1,2})日?(?=\s|$)/);
  if (jpDateMatch) {
    const dueDate = normalizeDateParts(today.getFullYear(), jpDateMatch[2], jpDateMatch[3]);
    if (dueDate) {
      const title = raw.replace(jpDateMatch[0], jpDateMatch[1] || " ").replace(/\s+/g, " ").trim();
      return { title, dueDate, dateLabel: jpDateMatch[0].trim() };
    }
  }

  return { title: raw.trim(), dueDate: null, dateLabel: "" };
}

function getQuickAddListToken(rawTitle) {
  return String(rawTitle || "").match(/(?:^|\s)~([^\s~]*)$/);
}

function extractQuickAddPriority(rawTitle) {
  const raw = String(rawTitle || "");
  const match = raw.match(/(^|\s)!(高|中|低|high|medium|normal)(?=\s|$)/i);
  if (!match) return { title: raw.trim(), priority: null };
  const value = match[2].toLowerCase();
  const priority = value === "高" || value === "high"
    ? "high"
    : value === "中" || value === "medium"
      ? "medium"
      : "normal";
  return { title: raw.replace(match[0], match[1] || " ").replace(/\s+/g, " ").trim(), priority };
}

function extractQuickAddTags(rawTitle) {
  const tags = [];
  const title = String(rawTitle || "").replace(/(^|\s)#([^\s#]+)/g, (_match, prefix, tag) => {
    if (!tags.includes(tag)) tags.push(tag);
    return prefix || " ";
  }).replace(/\s+/g, " ").trim();
  return { title, tags };
}

function normalizeListName(list) {
  if (!list) return "";
  if (typeof list === "string") return list;
  return String(list.name || "").trim();
}

/**
 * MainPane — ヘッダー・クイック追加バー・タスクリスト表示（flex: 1）
 *
 * Props:
 *   viewTitle        : string
 *   tasks            : Task[]               — 表示するタスク（フラット）
 *   sections         : { label, tasks }[] | null — セクション表示（今日・次の7日間）
 *   flatTasks        : Task[] | null        — 区切りなし表示のタスク（CHG-166）
 *   selectedTaskId   : number | null
 *   isTrashed        : boolean          — ゴミ箱ビューかどうか
 *   isCompleted      : boolean          — 完了ビューかどうか
 *   onTaskClick      : (task) => void
 *   onAddTask        : (title) => void  — null のとき入力欄を非表示
 *   onAddSubtask     : (parentTask, title) => void
 *   onToggleComplete : (task) => void
 *   onTrashTask      : (task) => void   — ゴミ箱移動
 *   onDuplicateTask  : (task) => void   — タスク複製
 *   onSetTaskList    : (task, listId) => void   — リスト変更
 *   onRestoreTask    : (task) => void   — ゴミ箱から復元
 *   onDeleteTask     : (task) => void   — 完全削除
 *   lists            : List[]           — リスト一覧
 */
function MainPane({
  viewTitle, tasks, sections, progressSections, completedSectionTasks = [], selectedTaskId, isTrashed, isCompleted,
  completedHasMore = false, completedSectionHasMore = false, onLoadMoreCompleted,
  isSearchMode, onSearchChange, searchSort = { key: "id", direction: "asc" }, onSearchSortChange,
  listSort = { key: "order", direction: "asc" }, onListSortChange, showListSort = false,
  listLayout = "section", onListLayoutChange, flatTasks = null, showFlatCompleted = false, onShowFlatCompleted,
  onTaskClick, onTaskDoubleClick, onAddTask, onAddSubtask, onToggleComplete,
  onTrashTask, onRestoreTask, onDeleteTask, onBulkRestoreTasks, onBulkDeleteTasks, onDuplicateTask, onSetTaskList, onSetTaskDue,
  onReorderTask,
  canNestTask,
  lists,
  tags = [],
  onSetTaskTags,
  pickup,
  isPickupMode = false,
  showPickupCompleted,
  onShowPickupCompleted,
  onMovePickupTask,
  onBrowseTasks,
}) {
  const inputRef    = useRef(null);
  const inlineInputRef = useRef(null);
  const composingInlineInput = useRef(null);
  const submittingInlineInput = useRef(null);
  const contextMenuRef = useRef(null);
  const headerMenuRef = useRef(null);
  const taskListRef = useRef(null);
  const searchTimer = useRef(null);
  const dragHandleTaskIdRef = useRef(null);
  const pickupDragAction = useRef(null);
  const [localSearch, setLocalSearch] = useState("");
  const [contextMenu, setContextMenu] = useState(null);
  const [headerMenuOpen, setHeaderMenuOpen] = useState(false);
  const [contextMenuPos, setContextMenuPos] = useState(null);
  const [pathCopyNotice, setPathCopyNotice] = useState(null);
  const pathCopyPresence = useExitPresence(pathCopyNotice);
  const [inlineInput, setInlineInput] = useState(null); // { parentId, value }
  const [expanded, setExpanded] = useState({});
  const [completedSectionExpanded, setCompletedSectionExpanded] = useState(true);
  const [sectionCollapsed, setSectionCollapsed] = useState({});
  const [dueEditorTaskId, setDueEditorTaskId] = useState(null);
  const [draggingTaskId, setDraggingTaskId] = useState(null);
  const [dropTarget, setDropTarget] = useState(null);
  const [hoveredSectionKey, setHoveredSectionKey] = useState(null);
  const [quickAddValue, setQuickAddValue] = useState("");
  const [quickAddList, setQuickAddList] = useState(null);
  const [quickAddListIndex, setQuickAddListIndex] = useState(0);
  const [quickAddError, setQuickAddError] = useState("");
  const [isQuickAdding, setIsQuickAdding] = useState(false);
  const [taskListScrollTop, setTaskListScrollTop] = useState(0);
  const [taskListViewportHeight, setTaskListViewportHeight] = useState(0);
  const dragEnabled = isPickupMode ? pickup.ready && tasks.length > 1 : Boolean(onReorderTask) && !isTrashed && !isCompleted && !isSearchMode;
  const standardMenu = !isPickupMode && !isSearchMode && !isCompleted && !isTrashed;
  const canSetPicked = (task) => pickup?.ready && !isTrashed && !task.is_invalid &&
    (task.status !== "done" || pickup.pickedIds.has(task.id));
  const menuIndex = isPickupMode && contextMenu ? tasks.findIndex(task => task.id === contextMenu.task.id) : -1;
  const listNames = useMemo(
    () => Array.from(new Set((lists || []).map(normalizeListName).filter(Boolean))),
    [lists]
  );
  const listToken = getQuickAddListToken(quickAddValue);
  const listQuery = listToken ? listToken[1] || "" : "";
  const quickAddListCandidates = useMemo(() => {
    if (!listToken) return [];
    const normalizedQuery = listQuery.toLowerCase();
    return listNames
      .filter((name) => !normalizedQuery || name.toLowerCase().includes(normalizedQuery))
      .slice(0, 8);
  }, [listNames, listQuery, listToken]);
  const showQuickAddListCandidates = Boolean(listToken) && !quickAddList && quickAddListCandidates.length > 0;

  useEffect(() => {
    if (!headerMenuOpen) return undefined;
    const closeMenu = (event) => {
      if (event.key === "Escape" || !headerMenuRef.current?.contains(event.target)) {
        setHeaderMenuOpen(false);
      }
    };
    window.addEventListener("keydown", closeMenu);
    document.addEventListener("mousedown", closeMenu);
    return () => {
      window.removeEventListener("keydown", closeMenu);
      document.removeEventListener("mousedown", closeMenu);
    };
  }, [headerMenuOpen]);

  const selectQuickAddList = (name) => {
    setQuickAddList(name);
    setQuickAddListIndex(0);
    inputRef.current?.focus();
  };

  useEffect(() => {
    if (!onAddTask) return undefined;
    const focusQuickAdd = (event) => {
      if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== "k") return;
      event.preventDefault();
      inputRef.current?.focus();
    };
    window.addEventListener("keydown", focusQuickAdd);
    return () => window.removeEventListener("keydown", focusQuickAdd);
  }, [onAddTask]);

  const { dateLabel, payload: quickAddPayload } = useMemo(() => {
    const raw = quickAddValue.trim();
    const currentListToken = getQuickAddListToken(raw);
    const exactList = currentListToken
      ? listNames.find((name) => name.toLowerCase() === (currentListToken[1] || "").toLowerCase())
      : null;
    const selectedList = quickAddList || exactList || null;
    const titleWithoutList = selectedList && currentListToken
      ? raw.slice(0, currentListToken.index).trim()
      : raw;
    const priorityParsed = extractQuickAddPriority(titleWithoutList);
    const tagParsed = extractQuickAddTags(priorityParsed.title);
    const parsed = extractQuickAddDate(tagParsed.title);
    const title = parsed.title || tagParsed.title || priorityParsed.title || titleWithoutList || raw;
    return {
      dateLabel: parsed.dateLabel,
      payload: {
        title,
        due_date: parsed.dueDate,
        list: selectedList,
        priority: priorityParsed.priority,
        tags: tagParsed.tags,
      },
    };
  }, [quickAddValue, listNames, quickAddList]);

  const submitQuickAdd = async () => {
    if (isQuickAdding) return;
    if (!quickAddPayload.title.trim()) return;
    setQuickAddError("");
    setIsQuickAdding(true);
    try {
      await onAddTask?.(quickAddPayload);
      setQuickAddValue("");
      setQuickAddList(null);
      setQuickAddListIndex(0);
    } catch (error) {
      console.error("[quick-add] task creation failed", error);
      setQuickAddError(error?.message || "タスクの登録に失敗しました。");
      inputRef.current?.focus();
    } finally {
      setIsQuickAdding(false);
    }
  };

  const handleKeyDown = (e) => {
    if (e.key !== "Enter" || e.nativeEvent?.isComposing || e.isComposing) return;
    if (showQuickAddListCandidates && !quickAddList) {
      e.preventDefault();
      selectQuickAddList(quickAddListCandidates[quickAddListIndex] || quickAddListCandidates[0]);
      return;
    }
    e.preventDefault();
    submitQuickAdd();
  };

  const handleQuickAddKeyDown = (e) => {
    if (e.key === "ArrowDown" && showQuickAddListCandidates) {
      e.preventDefault();
      setQuickAddListIndex((prev) => Math.min(prev + 1, quickAddListCandidates.length - 1));
      return;
    }
    if (e.key === "ArrowUp" && showQuickAddListCandidates) {
      e.preventDefault();
      setQuickAddListIndex((prev) => Math.max(prev - 1, 0));
      return;
    }
    if (e.key === "Escape") {
      setQuickAddList(null);
      setQuickAddListIndex(0);
      return;
    }
    handleKeyDown(e);
  };

  const handleQuickAddChange = (e) => {
    const next = e.target.value;
    setQuickAddValue(next);
    setQuickAddListIndex(0);
    setQuickAddList(null);
    setQuickAddError("");
  };

  // 検索インプット「debounce 300ms
  const handleSearchInput = (e) => {
    const val = e.target.value;
    setLocalSearch(val);
    clearTimeout(searchTimer.current);
    searchTimer.current = setTimeout(() => onSearchChange?.(val), 300);
  };
  const handleSearchClear = () => {
    setLocalSearch("");
    clearTimeout(searchTimer.current);
    onSearchChange?.("");
  };
  const handleSearchSortKeyChange = (e) => {
    onSearchSortChange?.({ ...searchSort, key: e.target.value });
  };
  const handleSearchSortDirectionToggle = () => {
    onSearchSortChange?.({
      ...searchSort,
      direction: searchSort.direction === "asc" ? "desc" : "asc",
    });
  };
  const handleListSortKeyChange = (e) => {
    onListSortChange?.({ ...listSort, key: e.target.value });
  };
  const handleListSortDirectionToggle = () => {
    onListSortChange?.({
      ...listSort,
      direction: listSort.direction === "asc" ? "desc" : "asc",
    });
  };

  useEffect(() => {
    const el = taskListRef.current;
    if (!el) return undefined;

    const updateViewport = () => setTaskListViewportHeight(el.clientHeight || 0);
    updateViewport();

    if (typeof ResizeObserver === "undefined") {
      window.addEventListener("resize", updateViewport);
      return () => window.removeEventListener("resize", updateViewport);
    }

    const observer = new ResizeObserver(updateViewport);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const el = taskListRef.current;
    if (!el) return;
    el.scrollTop = 0;
    setTaskListScrollTop(0);
  }, [viewTitle, isSearchMode, searchSort.key, searchSort.direction, listSort.key, listSort.direction, listLayout]);

  useEffect(() => {
    if (!contextMenu) return;
    const close = () => setContextMenu(null);
    const closeOnEscape = (event) => {
      if (event.key !== "Escape") return;
      close();
      contextMenu.trigger?.focus();
    };
    setContextMenuPos({ top: contextMenu.y, left: contextMenu.x });
    window.addEventListener("mousedown", close);
    window.addEventListener("keydown", closeOnEscape);
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("keydown", closeOnEscape);
    };
  }, [contextMenu]);

  useEffect(() => { setContextMenu(null); }, [viewTitle]);

  useEffect(() => {
    if (!contextMenu || !contextMenuRef.current) return;
    const MARGIN = 8;
    const rect = contextMenuRef.current.getBoundingClientRect();
    const viewportWidth = window.innerWidth;
    const viewportHeight = window.innerHeight;

    let top = contextMenu.y;
    let left = contextMenu.x;

    if (rect.bottom > viewportHeight - MARGIN) {
      top = Math.max(MARGIN, top - (rect.bottom - (viewportHeight - MARGIN)));
    }
    if (rect.right > viewportWidth - MARGIN) {
      left = Math.max(MARGIN, left - (rect.right - (viewportWidth - MARGIN)));
    }

    if (top !== contextMenu.y || left !== contextMenu.x) {
      setContextMenuPos({ top, left });
    }
  }, [contextMenu]);

  useEffect(() => {
    if (!pathCopyNotice) return undefined;
    const timer = window.setTimeout(() => setPathCopyNotice(null), 2400);
    return () => window.clearTimeout(timer);
  }, [pathCopyNotice]);

  const handleCopyTaskFilePath = async (task) => {
    if (!task || task.is_invalid) return;
    try {
      const result = await window.cotaskaAPI?.shell?.copyTaskFilePath?.(task.id);
      setPathCopyNotice({
        type: result?.ok ? "success" : "error",
        message: result?.ok ? "パスをコピーしました。" : (result?.error || "パスをコピーできませんでした。"),
      });
    } catch (error) {
      setPathCopyNotice({ type: "error", message: error?.message || "パスをコピーできませんでした。" });
    } finally {
      setContextMenu(null);
    }
  };

  useEffect(() => {
    if (!inlineInput) return;
    inlineInputRef.current?.focus();
  }, [inlineInput]);

  const renderInlineInput = (parentTask, depth = 1) => {
    if (!inlineInput || inlineInput.parentId !== parentTask.id) return null;
    return (
      <div key={`inline-${parentTask.id}`} className="inline-add-row" style={{ "--task-depth": depth }}>
        <span className="subtask-indent" />
        <input
          ref={inlineInputRef}
          className="inline-add-input"
          type="text"
          placeholder="サブタスクを追加（Enterで登録）"
          value={inlineInput.value}
          onChange={(e) => setInlineInput((prev) => ({ ...prev, value: e.target.value }))}
          onCompositionStart={(e) => { composingInlineInput.current = e.currentTarget; }}
          onCompositionEnd={() => { composingInlineInput.current = null; }}
          onKeyDown={async (e) => {
            const input = e.currentTarget;
            // The IME can clear isComposing on the key that confirms conversion.
            if (composingInlineInput.current === input || e.nativeEvent.isComposing || e.keyCode === 229) return;
            if (e.key === "Escape") {
              setInlineInput(null);
              return;
            }
            if (e.key !== "Enter" || e.repeat) return;
            if (submittingInlineInput.current === input) return;
            const title = inlineInput.value.trim();
            if (!title) {
              setInlineInput(null);
              return;
            }
            submittingInlineInput.current = input;
            try {
              await onAddSubtask?.(parentTask, title);
              if (inlineInputRef.current === input) setInlineInput(null);
            } finally {
              if (submittingInlineInput.current === input) submittingInlineInput.current = null;
            }
          }}
          onBlur={() => {
            composingInlineInput.current = null;
            setInlineInput(null);
          }}
        />
      </div>
    );
  };

  const resetDragState = () => {
    setDraggingTaskId(null);
    setDropTarget(null);
    setHoveredSectionKey(null);
    dragHandleTaskIdRef.current = null;
    pickupDragAction.current = null;
  };

  const getRowDropModeByPoint = (clientY, targetTask, draggedTaskId = draggingTaskId, rowElement = null) => {
    const rect = rowElement?.getBoundingClientRect?.() || { top: 0, height: 0 };
    const y = clientY - rect.top;
    const ratio = rect.height > 0 ? y / rect.height : 0;
    if (isPickupMode) return ratio < 0.5 ? "before" : "after";
    if (ratio >= 0.3 && ratio <= 0.7) {
      const allowed = canNestTask?.(draggedTaskId, targetTask.id) ?? true;
      return allowed ? "child" : "invalid-child";
    }
    return ratio < 0.3 ? "before" : "after";
  };

  // タスク行を描画する関数
  const renderTaskRow = (task, showSep, depth = 1, childCount = 0, sectionMeta = null) => {
    const isInvalid = Boolean(task.is_invalid);
    const isSubtask = depth > 1;
    const isHierarchyWarning = Boolean(task.hierarchyWarning);
    const canDragTask = dragEnabled && (isPickupMode || (!task.hierarchyOverLimit && !task.hierarchyCycle)) && task.status !== "done" && !isInvalid;
    // 完了タスクは並び順の再採番対象外のため、混在表示ではドロップ先にしない
    const canDropOnTask = dragEnabled && !isInvalid && (!isPickupMode || canDragTask) && !(flatTasks && task.status === "done");
    const showPickupMark = !isTrashed && !isInvalid && pickup?.pickedIds.has(task.id);
    const rowClassName = [
      "task-row",
      selectedTaskId === task.id ? "selected" : "",
      task.status === "done" ? "task-row--done" : "",
      isSubtask ? "task-row--subtask" : "",
      canDragTask ? "task-row--draggable" : "",
      draggingTaskId === task.id ? "task-row--dragging" : "",
      dropTarget?.taskId === task.id && dropTarget.mode === "before" && draggingTaskId !== task.id ? "task-row--drop-before" : "",
      dropTarget?.taskId === task.id && dropTarget.mode === "after" && draggingTaskId !== task.id ? "task-row--drop-after" : "",
      dropTarget?.taskId === task.id && dropTarget.mode === "child" && draggingTaskId !== task.id ? "task-row--drop-child" : "",
      dropTarget?.taskId === task.id && dropTarget.mode === "invalid-child" && draggingTaskId !== task.id ? "task-row--drop-invalid" : "",
      isInvalid ? "task-row--invalid" : "",
      isHierarchyWarning ? "task-row--hierarchy-warning" : "",
    ].filter(Boolean).join(" ");

    return (
    <React.Fragment key={task.id}>
      <div
        className={rowClassName}
        data-task-id={task.id}
        data-section-type={sectionMeta?.type || ""}
        data-section-label={sectionMeta?.label || ""}
        style={{ "--task-depth": depth }}
        onClick={() => onTaskClick?.(task)}
        onDoubleClick={() => onTaskDoubleClick?.(task)}
        draggable={canDragTask}
        onDragStart={(e) => {
          if (!canDragTask || dragHandleTaskIdRef.current !== task.id) {
            e.preventDefault();
            return;
          }
          e.dataTransfer.effectAllowed = "move";
          e.dataTransfer.setData("text/plain", String(task.id));
          if (isPickupMode) pickupDragAction.current = onMovePickupTask;
          setDraggingTaskId(task.id);
        }}
        onDragEnd={() => {
          resetDragState();
        }}
        onDragOver={(e) => {
          if (!canDropOnTask || !draggingTaskId || draggingTaskId === task.id) return;
          e.preventDefault();
          e.stopPropagation();
          e.dataTransfer.dropEffect = "move";
          setHoveredSectionKey(null);
          setDropTarget({ taskId: task.id, mode: getRowDropModeByPoint(e.clientY, task, draggingTaskId, e.currentTarget) });
        }}
        onDragLeave={(e) => {
          if (e.currentTarget.contains(e.relatedTarget)) return;
          if (dropTarget?.taskId === task.id) setDropTarget(null);
        }}
        onDrop={async (e) => {
          if (!canDropOnTask || (isPickupMode && !pickupDragAction.current)) return;
          e.preventDefault();
          e.stopPropagation();
          const draggedTaskId = e.dataTransfer.getData("text/plain") || draggingTaskId;
          const mode = getRowDropModeByPoint(e.clientY, task, draggedTaskId, e.currentTarget);
          if (!draggedTaskId || draggedTaskId === task.id || mode === "invalid-child") {
            resetDragState();
            return;
          }
          if (isPickupMode) {
            const move = pickupDragAction.current;
            resetDragState();
            await move(draggedTaskId, task.id, mode);
            return;
          }
          await onReorderTask?.({
            draggedTaskId,
            targetTaskId: task.id,
            toSectionType: sectionMeta?.type || null,
            toSectionLabel: sectionMeta?.label || null,
            mode,
          });
          if (mode === "child") {
            setExpanded((prev) => ({ ...prev, [task.id]: true }));
          }
          resetDragState();
        }}
        onContextMenu={(e) => {
          if ((!isInvalid && standardMenu) || canSetPicked(task)) {
            e.preventDefault();
            setContextMenu({ x: e.clientX, y: e.clientY, task });
          }
        }}
      >
        {!isPickupMode && depth <= MAX_TASK_TREE_DEPTH && (
          <button
            className={`expand-btn${childCount === 0 && !(inlineInput && inlineInput.parentId === task.id) ? " expand-btn--hidden" : ""}`}
            onClick={(e) => {
              e.stopPropagation();
              setExpanded((prev) => ({ ...prev, [task.id]: !prev[task.id] }));
            }}
            title="展開/折りたたみ"
          >
            {expanded[task.id] ? "▾" : "▸"}
          </button>
        )}
        {isSubtask && <span className="subtask-indent" />}
        <span
          className={`drag-handle${canDragTask ? "" : " drag-handle--disabled"}`}
          onMouseDown={(e) => {
            e.stopPropagation();
            if (canDragTask) dragHandleTaskIdRef.current = task.id;
          }}
          onClick={(e) => e.stopPropagation()}
          title={canDragTask ? (isPickupMode ? "ドラッグで並べ替え" : "ドラッグして並び替え・親子変更") : undefined}
          aria-hidden="true"
        >
          ⠇
        </span>
        {!isTrashed && (
          <input
            type="checkbox"
            checked={task.status === "done"}
            disabled={isInvalid}
            onChange={(e) => { e.stopPropagation(); onToggleComplete?.(task); }}
            onClick={(e) => e.stopPropagation()}
          />
        )}
        {!isTrashed && (
          <span className={`progress-status-badge ${isInvalid ? "invalid" : task.progressStatus === "完了" ? "done" : task.progressStatus === "仕掛" ? "in-progress" : task.progressStatus === "保留" ? "on-hold" : "not-started"}`}>
            {task.progressStatus || "未着"}
          </span>
        )}
        {isInvalid && <span className="task-warning-mark" title="タスクファイルの読み込みエラー">!</span>}
        {!isInvalid && isHierarchyWarning && <span className="task-warning-mark hierarchy" title={task.hierarchyWarning}>!</span>}
        {showPickupMark ? <PickupMark /> : pickup && !isTrashed && <span className="pickup-mark-slot" aria-hidden="true" />}
        {isPickupMode ? (
          <span className="pickup-task-label">
            <span className="task-title" title={task.title}>{task.title}</span>
            <span className="pickup-original-list" title={task.list || "リストなし"}>{task.list || "リストなし"}</span>
          </span>
        ) : <span className="task-title">{task.title}</span>}
        {!isTrashed && PRIORITY[task.priority] && (
          <span className={`priority-icon ${PRIORITY[task.priority].cls}`}>
            {PRIORITY[task.priority].label}
          </span>
        )}
        {isPickupMode && canSetPicked(task) && (
          <button
            type="button"
            className="pickup-row-menu"
            aria-label={`${task.title}の操作`}
            aria-expanded={contextMenu?.task.id === task.id}
            onClick={(event) => {
              event.stopPropagation();
              const trigger = event.currentTarget;
              const rect = trigger.getBoundingClientRect();
              setContextMenu({ x: rect.left, y: rect.bottom, task, trigger });
            }}
          >⋯</button>
        )}
        {!isTrashed && (
          <span
            className="task-due-anchor"
            onClick={(e) => {
              e.stopPropagation();
              if (!isInvalid && onSetTaskDue) setDueEditorTaskId(task.id);
            }}
          >
            <span className={`task-due${task.overdue ? " overdue" : ""}${task.due ? "" : " task-due--empty"}`}>
              {task.due || "未設定"}
            </span>
            {onSetTaskDue && dueEditorTaskId === task.id && (
              <DueDatePopover
                className="due-dialog--floating"
                placementMode="main-auto"
                value={task.due_date}
                onChange={async (nextDue) => {
                  await onSetTaskDue(task, nextDue);
                  setDueEditorTaskId(null);
                }}
                onClear={async () => {
                  await onSetTaskDue(task, null);
                  setDueEditorTaskId(null);
                }}
                onClose={() => setDueEditorTaskId(null)}
              />
            )}
          </span>
        )}
        {dropTarget?.taskId === task.id && dropTarget.mode === "child" && (
          <span className="drop-child-hint">子にする</span>
        )}
        {dropTarget?.taskId === task.id && dropTarget.mode === "invalid-child" && (
          <span className="drop-child-hint drop-child-hint--invalid">不可</span>
        )}
        {/* ゴミ箱ビュー: 復元・完全削除ボタン */}
        {isTrashed && (
          <span className="task-actions">
            <button
              className="task-action-btn restore"
              title="復元"
              onClick={(e) => { e.stopPropagation(); onRestoreTask?.(task); }}
            >↩</button>
            <button
              className="task-action-btn delete"
              title="完全削除"
              onClick={(e) => { e.stopPropagation(); onDeleteTask?.(task); }}
            >✕</button>
          </span>
        )}
      </div>
      {showSep && <div className="task-separator" />}
    </React.Fragment>
    );
  };

  const renderVirtualizedItems = (items) => {
    if (items.length <= VIRTUALIZE_THRESHOLD || draggingTaskId) return items.map(render => render());

    const viewportHeight = taskListViewportHeight || VIRTUAL_ROW_HEIGHT * 20;
    const startIndex = Math.min(Math.max(0, items.length - 1), Math.max(0, Math.floor(taskListScrollTop / VIRTUAL_ROW_HEIGHT) - VIRTUAL_OVERSCAN));
    const visibleCount = Math.ceil(viewportHeight / VIRTUAL_ROW_HEIGHT) + VIRTUAL_OVERSCAN * 2;
    const endIndex = Math.min(items.length, startIndex + visibleCount);
    const topHeight = startIndex * VIRTUAL_ROW_HEIGHT;
    const bottomHeight = Math.max(0, (items.length - endIndex) * VIRTUAL_ROW_HEIGHT);

    return [
      topHeight > 0 ? <div key="virtual-top-spacer" className="task-virtual-spacer" style={{ height: topHeight }} /> : null,
      ...items.slice(startIndex, endIndex).map(render => render()),
      bottomHeight > 0 ? <div key="virtual-bottom-spacer" className="task-virtual-spacer" style={{ height: bottomHeight }} /> : null,
    ].filter(Boolean);
  };

  const renderTaskTree = (list, sectionMeta = null, options = {}) => {
    const { roots, byParent } = buildTaskTree(list);
    const items = [];

    const pushNode = (task, depth, showSep) => {
      const children = depth < MAX_TASK_TREE_DEPTH ? (byParent[task.id] || []) : [];
      const parentExpanded = expanded[task.id] || inlineInput?.parentId === task.id;
      items.push(() => renderTaskRow(task, showSep, depth, children.length, sectionMeta));
      if (parentExpanded) {
        children.forEach((child) => {
          pushNode(child, depth + 1, false);
        });
        items.push(() => renderInlineInput(task, depth + 1));
      }
    };

    roots.forEach((parent, idx) => {
      pushNode(parent, 1, idx < roots.length - 1);
    });

    return options.virtualize ? renderVirtualizedItems(items) : items.map(render => render());
  };

  // フラットリスト（ゴミ箱・完了・リスト・受信トレイ・検索）
  const renderFlatList = () => (
    <>
      {isSearchMode && localSearch && (
        <div className="search-results-count">
          {tasks.length > 0 ? `${tasks.length} 件見つかりました` : ""}
        </div>
      )}
      {tasks.length === 0 && (
        <div className="task-empty">
          {isTrashed    ? "ゴミ箱は空です"                    :
           isSearchMode ? (localSearch ? "一致するタスクがありません" : "キーワードを入力してください") :
           "タスクがありません"}
        </div>
      )}
      {isTrashed && tasks.length > 0 && (
        <div className="section-header">🗑️ ゴミ箱</div>
      )}
      {renderTaskTree(tasks, { type: "flat", label: viewTitle }, { virtualize: true })}
      {isCompleted && completedHasMore && (
        <div className="task-load-more">
          <button type="button" className="task-load-more-btn" onClick={() => onLoadMoreCompleted?.()}>
            次を読み込む
          </button>
        </div>
      )}
    </>
  );

  // CHG-166: 区切りなし表示。移動しても日付・進捗は変更しない
  const renderFlatLayout = () => (
    <>
      <div className="flat-list-heading">
        <span>{flatTasks.length}件</span>
        {completedSectionTasks.length > 0 && (
          <label>
            <input type="checkbox" checked={showFlatCompleted} onChange={(event) => onShowFlatCompleted?.(event.target.checked)} />
            完了も表示
          </label>
        )}
      </div>
      {flatTasks.length === 0 && <div className="task-empty">タスクがありません</div>}
      {renderTaskTree(flatTasks, { type: "flat", label: viewTitle })}
      {showFlatCompleted && completedSectionHasMore && (
        <div className="task-load-more">
          <button type="button" className="task-load-more-btn" onClick={() => onLoadMoreCompleted?.()}>
            完了タスクをさらに読み込む
          </button>
        </div>
      )}
    </>
  );

  const renderProgressSections = () => {
    const totalCount = progressSections.reduce((s, sec) => s + sec.tasks.length, 0);
    return (
      <>
        {totalCount === 0 && (
          <div className="task-empty">タスクがありません</div>
        )}
        {progressSections.map((section) => (
          <div
            key={section.label}
            className={`drop-section${hoveredSectionKey === `progress:${section.label}` ? " drop-section--hover" : ""}`}
            data-drop-section-type="progress"
            data-drop-section-label={section.label}
            onDragOver={(e) => {
              if (!dragEnabled || !draggingTaskId) return;
              e.preventDefault();
              e.dataTransfer.dropEffect = "move";
              setHoveredSectionKey(`progress:${section.label}`);
              setDropTarget(null);
            }}
            onDragLeave={() => {
              if (hoveredSectionKey === `progress:${section.label}`) setHoveredSectionKey(null);
            }}
            onDrop={(e) => {
              if (!dragEnabled) return;
              e.preventDefault();
              e.stopPropagation();
              const draggedTaskId = e.dataTransfer.getData("text/plain") || draggingTaskId;
              if (!draggedTaskId) return;
              onReorderTask?.({
                draggedTaskId,
                toSectionType: "progress",
                toSectionLabel: section.label,
              });
              resetDragState();
            }}
          >
            <div
              className="section-header section-header--collapsible"
              onClick={() => setSectionCollapsed((prev) => ({ ...prev, [`progress:${section.label}`]: !prev[`progress:${section.label}`] }))}
            >
              {sectionCollapsed[`progress:${section.label}`] ? "▸" : "▾"} {section.label} ({section.tasks.length})
            </div>
            {!sectionCollapsed[`progress:${section.label}`] && renderTaskTree(section.tasks, { type: "progress", label: section.label })}
          </div>
        ))}
      </>
    );
  };

  // セクション別リスト（今日・次の7日間）
  const renderSections = () => {
    const totalCount = sections.reduce((s, sec) => s + sec.tasks.length, 0);
    return (
      <>
        {totalCount === 0 && !progressSections && (
          <div className="task-empty">タスクがありません</div>
        )}
        {sections.map((section) => (
          <div
            key={section.label}
            className={`drop-section${hoveredSectionKey === `date:${section.label}` ? " drop-section--hover" : ""}`}
            data-drop-section-type="date"
            data-drop-section-label={section.label}
            onDragOver={(e) => {
              if (!dragEnabled || !draggingTaskId) return;
              e.preventDefault();
              e.dataTransfer.dropEffect = "move";
              setHoveredSectionKey(`date:${section.label}`);
              setDropTarget(null);
            }}
            onDragLeave={() => {
              if (hoveredSectionKey === `date:${section.label}`) setHoveredSectionKey(null);
            }}
            onDrop={(e) => {
              if (!dragEnabled) return;
              e.preventDefault();
              e.stopPropagation();
              const draggedTaskId = e.dataTransfer.getData("text/plain") || draggingTaskId;
              if (!draggedTaskId) return;
              onReorderTask?.({
                draggedTaskId,
                toSectionType: "date",
                toSectionLabel: section.label,
              });
              resetDragState();
            }}
          >
            <div
              className={`section-header section-header--collapsible${section.label.includes("遅延") ? " overdue" : ""}`}
              onClick={() => setSectionCollapsed((prev) => ({ ...prev, [`date:${section.label}`]: !prev[`date:${section.label}`] }))}
            >
              {sectionCollapsed[`date:${section.label}`] ? "▸" : "▾"} {section.label} ({section.tasks.length})
            </div>
            {!sectionCollapsed[`date:${section.label}`] && renderTaskTree(section.tasks, { type: "date", label: section.label })}
          </div>
        ))}
      </>
    );
  };

  return (
    <div className={`main-pane${isPickupMode ? " main-pane--pickup" : ""}`}>
      {/* ヘッダー */}
      <div className="main-header">
        {isSearchMode ? (
          /* 検索バー */
          <div className="search-header">
            <div className="search-bar">
              <span className="search-icon">🔍</span>
              <input
                className="search-input"
                type="text"
                placeholder="タスクを検索..."
                value={localSearch}
                onChange={handleSearchInput}
                autoFocus
                onKeyDown={(e) => e.key === "Escape" && handleSearchClear()}
              />
              {localSearch && (
                <button className="search-clear-btn" onClick={handleSearchClear}>✕</button>
              )}
            </div>
            <div className="search-sort">
              <span className="search-sort-icon" title="並び替え">⇅</span>
              <select
                className="search-sort-select"
                value={searchSort.key}
                onChange={handleSearchSortKeyChange}
                aria-label="検索結果の並び替え項目"
              >
                <option value="id">ID</option>
                <option value="date">日付</option>
                <option value="title">名前</option>
              </select>
              <button
                className="search-sort-direction"
                type="button"
                onClick={handleSearchSortDirectionToggle}
                title={searchSort.direction === "asc" ? "昇順" : "降順"}
                aria-label="検索結果の昇順と降順を切り替え"
              >
                {searchSort.direction === "asc" ? "↑" : "↓"}
              </button>
            </div>
          </div>
        ) : (
          /* 通常ヘッダー */
          <>
            <div className="view-title">{viewTitle}</div>
            <div className="header-actions">
              {isPickupMode && (
                <label className="pickup-completed-toggle">
                  <input type="checkbox" checked={showPickupCompleted} onChange={event => onShowPickupCompleted(event.target.checked)} />
                  完了済みを表示
                </label>
              )}
              {showListSort && (
                <div className="list-layout" role="group" aria-label="一覧の表示方法">
                  {LIST_LAYOUTS.map(({ key, label, icon }) => (
                    <button
                      key={key}
                      type="button"
                      title={label}
                      aria-label={label}
                      aria-pressed={listLayout === key}
                      onClick={() => onListLayoutChange?.(key)}
                    >
                      <svg viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true"><path d={icon} /></svg>
                      <span>{label}</span>
                    </button>
                  ))}
                </div>
              )}
              {showListSort && (
                <div className="list-sort">
                  <span className="list-sort-icon" title="並び替え">⇅</span>
                  <select
                    className="list-sort-select"
                    value={listSort.key}
                    onChange={handleListSortKeyChange}
                    aria-label="リスト表示の並び替え項目"
                  >
                    <option value="order">標準</option>
                    <option value="id">ID</option>
                    <option value="date">日付</option>
                    <option value="title">名前</option>
                  </select>
                  <button
                    className="list-sort-direction"
                    type="button"
                    onClick={handleListSortDirectionToggle}
                    title={listSort.direction === "asc" ? "昇順" : "降順"}
                    aria-label="リスト表示の昇順と降順を切り替え"
                    disabled={listSort.key === "order"}
                  >
                    {listSort.direction === "asc" ? "↑" : "↓"}
                  </button>
                </div>
              )}
              {isTrashed ? (
                <div className="header-menu-wrap" ref={headerMenuRef}>
                  <button
                    className="h-icon header-menu-trigger"
                    type="button"
                    title="メニュー"
                    aria-label="ゴミ箱のメニュー"
                    aria-expanded={headerMenuOpen}
                    onClick={() => setHeaderMenuOpen((open) => !open)}
                  >
                    ⋯
                  </button>
                  {headerMenuOpen && (
                    <div className="header-menu" role="menu">
                      <button
                        type="button"
                        role="menuitem"
                        disabled={tasks.length === 0}
                        onClick={() => {
                          setHeaderMenuOpen(false);
                          onBulkRestoreTasks?.(tasks);
                        }}
                      >
                        一括戻す
                      </button>
                      <button
                        className="header-menu-danger"
                        type="button"
                        role="menuitem"
                        disabled={tasks.length === 0}
                        onClick={() => {
                          setHeaderMenuOpen(false);
                          onBulkDeleteTasks?.(tasks);
                        }}
                      >
                        一括削除
                      </button>
                    </div>
                  )}
                </div>
              ) : !isPickupMode && <div className="h-icon" title="メニュー">⋯</div>}
            </div>
          </>
        )}
      </div>

      {/* クイック追加バー（ゴミ箱・完了ビューでは非表示） */}
      {onAddTask && (
        <div className="quick-add">
          <span className="qa-icon">＋</span>
          <input
            ref={inputRef}
            type="text"
            placeholder="タスクを追加（Enterで登録、Ctrl+Kでフォーカス）"
            value={quickAddValue}
            onChange={handleQuickAddChange}
            onKeyDown={handleQuickAddKeyDown}
            disabled={isQuickAdding}
            aria-describedby={quickAddError ? "quick-add-error" : undefined}
          />
          <button type="button" className="qa-submit" onClick={submitQuickAdd} disabled={isQuickAdding || !quickAddValue.trim()}>
            {isQuickAdding ? "登録中…" : "登録"}
          </button>
          {quickAddList && (
            <button
              className="qa-list-chip"
              type="button"
              title="選択中のリストを解除"
              onClick={() => setQuickAddList(null)}
            >
              {quickAddList} ×
            </button>
          )}
          <div className="qa-preview" aria-live="polite">
            {quickAddPayload.due_date && (
              <span className="qa-date-chip" title={"保存予定の日付: " + quickAddPayload.due_date}>
                日付 {dateLabel || quickAddPayload.due_date}
              </span>
            )}
            {quickAddPayload.priority && (
              <span className="qa-metadata-chip">
                優先度 {QUICK_ADD_PRIORITY_LABELS[quickAddPayload.priority]}
              </span>
            )}
            {quickAddPayload.tags.map((tag) => (
              <span className="qa-metadata-chip" key={tag}>タグ {tag}</span>
            ))}
          </div>
          {showQuickAddListCandidates && (
            <div className="qa-list-suggest" role="listbox" aria-label="リスト候補">
              {quickAddListCandidates.map((name, index) => (
                <button
                  key={name}
                  type="button"
                  className={`qa-list-suggest-item${index === quickAddListIndex ? " active" : ""}`}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => selectQuickAddList(name)}
                >
                  {name}
                </button>
              ))}
            </div>
          )}
          {quickAddError && <div id="quick-add-error" className="qa-error" role="alert">{quickAddError}</div>}
        </div>
      )}

      {/* タスクリスト */}
      <div
        ref={taskListRef}
        className="task-list"
        onScroll={(e) => setTaskListScrollTop(e.currentTarget.scrollTop)}
      >
        {pickup?.error && !isTrashed && <p className="pickup-error" role="alert">{pickup.error} <button type="button" onClick={pickup.retry}>再読込</button></p>}
        {isPickupMode ? (
          <>
            {pickup.ready && <>
              <div className="pickup-list-heading"><span>作業順・{tasks.length}件</span>{tasks.length > 1 && <span>ドラッグで並べ替え</span>}</div>
              {tasks.length > 0 ? tasks.map(task => renderTaskRow(task, true)) : (
                <div className="pickup-empty">
                  <strong>優先して取り組みたいタスクを追加してください</strong>
                  <p>通常のタスク一覧や検索結果の右クリックメニュー、または詳細から追加できます。</p>
                  <button type="button" className="task-load-more-btn" onClick={onBrowseTasks}>タスク一覧を開く</button>
                </div>
              )}
              {showPickupCompleted && (
                <>
                  <div className="pickup-list-heading">完了済み・{completedSectionTasks.length}件</div>
                  {completedSectionTasks.map(task => renderTaskRow(task, true))}
                </>
              )}
            </>}
          </>
        ) : flatTasks ? renderFlatLayout() : sections ? (
          <>
            {renderSections()}
            {progressSections && progressSections.length > 0 && renderProgressSections()}
          </>
        ) : (progressSections ? renderProgressSections() : renderFlatList())}
        {/* CHG-011: 完了セクション */}
        {!isPickupMode && !flatTasks && !isTrashed && !isCompleted && completedSectionTasks.length > 0 && (
          <>
            <div
              className="section-header section-header--completed"
              onClick={() => setCompletedSectionExpanded((prev) => !prev)}
            >
              {completedSectionExpanded ? "▾" : "▸"} ✅ 完了 ({completedSectionTasks.length})
            </div>
            {completedSectionExpanded && (
              <>
                {renderTaskTree(completedSectionTasks, { type: "completed", label: "完了" })}
                {completedSectionHasMore && (
                  <div className="task-load-more">
                    <button type="button" className="task-load-more-btn" onClick={() => onLoadMoreCompleted?.()}>
                      次を読み込む
                    </button>
                  </div>
                )}
              </>
            )}
          </>
        )}
      </div>

      {/* T-014-04: コンテキストメニュー */}
      {contextMenu && (
        <div
          ref={contextMenuRef}
          className="context-menu"
          style={{ top: contextMenuPos?.top ?? contextMenu.y, left: contextMenuPos?.left ?? contextMenu.x }}
          onClick={(e) => e.stopPropagation()}
          onMouseDown={(e) => e.stopPropagation()}
        >
          {canSetPicked(contextMenu.task) && (
            <button
              type="button"
              autoFocus={Boolean(contextMenu.trigger)}
              className="ctx-item ctx-item--pickup"
              onClick={() => {
                const { task } = contextMenu;
                setContextMenu(null);
                pickup.setPicked(task, !pickup.pickedIds.has(task.id));
              }}
            >
              {pickup.pickedIds.has(contextMenu.task.id) ? "ピックアップを解除" : "ピックアップに追加"}
              <PickupMark decorative />
            </button>
          )}
          {menuIndex >= 0 && [-1, 1].filter(offset => tasks[menuIndex + offset]).map(offset => (
            <button key={offset} type="button" className="ctx-item" onClick={() => {
              const { task, trigger } = contextMenu;
              setContextMenu(null);
              trigger?.focus();
              onMovePickupTask(task.id, tasks[menuIndex + offset].id, offset < 0 ? "before" : "after");
            }}>{offset < 0 ? "一つ上へ" : "一つ下へ"}</button>
          ))}
          {standardMenu && <>
          {/* サブタスクの追加 */}
          <button
            className={`ctx-item${contextMenu.task.hierarchyOverLimit || (contextMenu.task.hierarchyDepth || 1) >= MAX_TASK_TREE_DEPTH ? " ctx-item--disabled" : ""}`}
            onClick={() => {
              if (contextMenu.task.hierarchyOverLimit || (contextMenu.task.hierarchyDepth || 1) >= MAX_TASK_TREE_DEPTH) return;
              setExpanded((prev) => ({ ...prev, [contextMenu.task.id]: true }));
              setInlineInput({ parentId: contextMenu.task.id, value: "", mode: "subtask" });
              setContextMenu(null);
            }}
          >
            ➕ サブタスクの追加
          </button>
          <div className="ctx-separator"></div>

          {/* リスト設定（サブメニュー） */}
          <div className="ctx-item ctx-item--has-sub">
            <span>📁 リスト設定</span>
            <div className="ctx-submenu">
              <button
                className="ctx-item"
                onClick={() => {
                  onSetTaskList?.(contextMenu.task, null);
                  setContextMenu(null);
                }}
              >
                リストなし
              </button>
              {lists?.map((list) => (
                <button
                  key={list.name}
                  className="ctx-item"
                  onClick={() => {
                    onSetTaskList?.(contextMenu.task, list.name);
                    setContextMenu(null);
                  }}
                >
                  {list.name}
                </button>
              ))}
            </div>
          </div>

          {/* タグ設定（サブメニュー） */}
          <div className="ctx-item ctx-item--has-sub">
            <span>🏷️ タグ設定</span>
            <div className="ctx-submenu">
              {tags.length === 0 && (
                <button className="ctx-item ctx-item--disabled">タグなし</button>
              )}
              {tags.map((tag) => {
                const hasTag = (contextMenu.task.tags || []).includes(tag);
                return (
                  <button
                    key={tag}
                    className="ctx-item"
                    onClick={() => {
                      const current = contextMenu.task.tags || [];
                      const next = hasTag ? current.filter((t) => t !== tag) : [...current, tag];
                      onSetTaskTags?.(contextMenu.task, next);
                      setContextMenu(null);
                    }}
                  >
                    {hasTag ? "✓ " : "   "}{tag}
                  </button>
                );
              })}
            </div>
          </div>
          <div className="ctx-separator"></div>

          {/* 複製する */}
          <button
            className="ctx-item"
            onClick={() => {
              onDuplicateTask?.(contextMenu.task);
              setContextMenu(null);
            }}
          >
            📋 複製する
          </button>

          {/* パスのコピー */}
          <button
            className="ctx-item"
            onClick={() => handleCopyTaskFilePath(contextMenu.task)}
          >
            📄 パスのコピー
          </button>

          {/* ごみ箱に移動 */}
          <button
            className="ctx-item ctx-item--danger"
            onClick={() => {
              onTrashTask?.(contextMenu.task);
              setContextMenu(null);
            }}
          >
            🗑️ ごみ箱に移動
          </button>
          </>}
        </div>
      )}
      {pathCopyPresence.presentValue && (
        <div
          className={`copy-toast${pathCopyPresence.presentValue.type === "error" ? " copy-toast--error" : ""}`}
          data-motion-state={pathCopyPresence.motionState}
          role="status"
          aria-live="polite"
          onTransitionEnd={pathCopyPresence.handleTransitionEnd}
        >
          {pathCopyPresence.presentValue.message}
        </div>
      )}

    </div>
  );
}

export default MainPane;
export { extractQuickAddDate, extractQuickAddPriority, extractQuickAddTags };
