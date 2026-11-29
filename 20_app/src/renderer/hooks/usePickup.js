import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createLatestRequest } from "../lib/latestRequest";
import { mapFileTask } from "../lib/taskViewModel";

const emptyTasks = [];

export function usePickup(project) {
  const session = project?.projectSessionId;
  const projectId = project?.projectId;
  const [state, setState] = useState(null);
  const [failure, setFailure] = useState(null);
  const gate = useRef(createLatestRequest());
  const activeSession = useRef(session);
  activeSession.current = session;

  const invoke = useCallback(async (method, payload = {}, report = true) => {
    if (!session || session !== activeSession.current) return;
    const isLatest = gate.current.begin();
    if (method !== "getState") setFailure(null);
    try {
      const result = await window.cotaskaAPI.pickup[method]({ projectSessionId: session, ...payload });
      if (!result.ok) throw new Error(result.error);
      if (isLatest() && activeSession.current === session && result.projectSessionId === session) {
        setState(result);
        if (report) setFailure(null);
      }
    } catch (error) {
      if (activeSession.current !== session) return;
      if (isLatest() || method !== "getState") setFailure({ session, message: error.message });
      if (method !== "getState") await invoke("getState", {}, false);
    }
  }, [session]);

  useEffect(() => {
    if (!session) return undefined;
    invoke("getState");
    const stopPickup = window.cotaskaAPI.pickup.onChanged(({ projectSessionId, warning }) => {
      if (projectSessionId !== session) return;
      if (warning) setFailure({ session, message: warning });
      invoke("getState", {}, false);
    });
    const stopTasks = window.cotaskaAPI.onTasksChanged(({ projectId: changedProject } = {}) => {
      if (!changedProject || changedProject === projectId) invoke("getState", {}, false);
    });
    return () => {
      gate.current.invalidate();
      stopPickup();
      stopTasks();
    };
  }, [session, projectId, invoke]);

  const current = state?.projectSessionId === session ? state : null;
  const activeTasks = useMemo(() => current?.activeTasks.map(mapFileTask) ?? emptyTasks, [current]);
  const completedTasks = useMemo(() => current?.completedTasks.map(mapFileTask) ?? emptyTasks, [current]);
  const pickedIds = useMemo(() => new Set([...activeTasks, ...completedTasks].map(task => task.id)), [activeTasks, completedTasks]);
  return {
    activeTasks, completedTasks, pickedIds,
    ready: Boolean(current),
    error: (failure?.session === session ? failure?.message : null) || current?.warning,
    retry: () => invoke("getState"),
    setPicked: (task, picked) => invoke("setPicked", { taskId: task.id, picked }),
    reorder: (taskIds) => invoke("reorder", { revision: current?.revision, taskIds }),
  };
}
