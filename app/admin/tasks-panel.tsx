"use client";

import { useCallback, useEffect, useState } from "react";
import type { Task } from "@/lib/admin/types";
import type {
  ExtensionItem,
  QuizDetail,
  RetroactiveTaskApplyResult,
  RetroactiveTaskPreview,
  TaskReport,
} from "@/lib/repositories/types";
import {
  parseTaskDescriptionAndResources,
  serializeTaskDescriptionAndResources,
  type TaskResourceLink,
} from "@/lib/admin/task-resources";
import { request, formatDateTime, formatDateInput } from "./api-client";
import QuizBuilderModal from "./quiz-builder-modal";
import styles from "./panels.module.css";

type Props = { canManage: boolean };

const STATES = ["Draft", "Scheduled", "Live", "Closed", "Archived"] as const;

type AssignMode = "all" | "college" | "users";

type TaskForm = {
  title: string;
  description: string;
  resources: TaskResourceLink[];
  assignMode: AssignMode;
  assignValue: string;
  type: "proof_link" | "quiz" | "both";
  maxPoints: string;
  deadline: string;
  graceMinutes: string;
  penaltyRate: string;
  penaltyCap: string;
  cutoffDays: string;
  correctionWindowDays: string;
  isMandatory: boolean;
  state: string;
  scheduledAt: string;
};

const emptyForm: TaskForm = {
  title: "",
  description: "",
  resources: [],
  assignMode: "all",
  assignValue: "",
  type: "proof_link",
  maxPoints: "100",
  deadline: "",
  graceMinutes: "60",
  penaltyRate: "10",
  penaltyCap: "50",
  cutoffDays: "3",
  correctionWindowDays: "3",
  isMandatory: true,
  state: "Draft",
  scheduledAt: "",
};

function parseAssignedTo(raw: string | undefined): { assignMode: AssignMode; assignValue: string } {
  const value = (raw ?? "all").trim();
  if (!value || value.toLowerCase() === "all") return { assignMode: "all", assignValue: "" };
  if (value.toLowerCase().startsWith("college:")) {
    return { assignMode: "college", assignValue: value.slice("college:".length).trim() };
  }
  if (value.toLowerCase().startsWith("users:")) {
    return { assignMode: "users", assignValue: value.slice("users:".length).trim() };
  }
  return { assignMode: "college", assignValue: value };
}

function serializeAssignedTo(mode: AssignMode, value: string): string {
  if (mode === "all") return "all";
  const cleaned = value.trim();
  if (!cleaned) return "all";
  return `${mode}:${cleaned}`;
}

const stateBadge = (state: string) =>
  state === "Live"
    ? styles.badgeLive
    : state === "Scheduled"
    ? styles.badgeScheduled
    : state === "Closed"
    ? styles.badgeClosed
    : styles.badgeDraft;

export default function TasksPanel({ canManage }: Props) {
  const [tasks, setTasks] = useState<Task[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [editing, setEditing] = useState<Task | null>(null);
  const [creating, setCreating] = useState(false);
  const [form, setForm] = useState<TaskForm>(emptyForm);
  const [saving, setSaving] = useState(false);

  const [report, setReport] = useState<TaskReport | null>(null);
  const [reportTask, setReportTask] = useState<Task | null>(null);
  const [reportLoading, setReportLoading] = useState(false);
  const [reportStatus, setReportStatus] = useState<string>("all");
  const [reportCollege, setReportCollege] = useState<string>("");
  const [reportReviewer, setReportReviewer] = useState<string>("");
  const [reportTiming, setReportTiming] = useState<string>("");
  const [quizTask, setQuizTask] = useState<Task | null>(null);

  const [extTask, setExtTask] = useState<Task | null>(null);
  const [extList, setExtList] = useState<ExtensionItem[]>([]);
  const [extLoading, setExtLoading] = useState(false);
  const [extMode, setExtMode] = useState<"single" | "college" | "users">("single");
  const [extParticipantId, setExtParticipantId] = useState("");
  const [extGroupLabel, setExtGroupLabel] = useState("");
  const [extDeadline, setExtDeadline] = useState("");
  const [extReason, setExtReason] = useState("");
  const [extSaving, setExtSaving] = useState(false);

  const [retroPreview, setRetroPreview] = useState<RetroactiveTaskPreview | null>(null);
  const [retroReason, setRetroReason] = useState("");
  const [retroBusy, setRetroBusy] = useState(false);
  const [quizMetaByTask, setQuizMetaByTask] = useState<
    Record<string, { questionCount: number; totalPoints: number }>
  >({});

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [tasksRes, quizzesRes] = await Promise.all([
        request<{ tasks: Task[] }>("/api/admin/tasks"),
        request<{ quizzes: QuizDetail[] }>("/api/admin/quizzes").catch(() => ({ quizzes: [] })),
      ]);
      setTasks(tasksRes.tasks);
      const nextMeta: Record<string, { questionCount: number; totalPoints: number }> = {};
      for (const q of quizzesRes.quizzes) {
        nextMeta[q.taskId] = {
          questionCount: q.questions.length,
          totalPoints: q.questions.reduce((sum, item) => sum + (item.points || 0), 0),
        };
      }
      setQuizMetaByTask(nextMeta);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to load tasks.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(timer);
  }, [load]);

  const openCreate = () => {
    setForm(emptyForm);
    setCreating(true);
    setEditing(null);
  };

  const openEdit = (task: Task) => {
    const parsedDesc = parseTaskDescriptionAndResources(task.description);
    const parsedAssign = parseAssignedTo(task.assignedTo);
    setForm({
      title: task.title,
      description: parsedDesc.description,
      resources: parsedDesc.resources,
      assignMode: parsedAssign.assignMode,
      assignValue: parsedAssign.assignValue,
      type: task.type,
      maxPoints: String(task.maxPoints),
      deadline: formatDateInput(task.deadline),
      graceMinutes: String(task.graceMinutes),
      penaltyRate: String(task.penaltyRate),
      penaltyCap: String(task.penaltyCap),
      cutoffDays: String(task.cutoffDays),
      correctionWindowDays: String(task.correctionWindowDays),
      isMandatory: task.isMandatory ?? true,
      state: task.state ?? "Draft",
      scheduledAt: task.scheduledAt ? formatDateInput(task.scheduledAt) : "",
    });
    setRetroPreview(null);
    setRetroReason("");
    setEditing(task);
    setCreating(false);
  };

  const closeModal = () => {
    setEditing(null);
    setCreating(false);
    setSaving(false);
    setRetroPreview(null);
    setRetroReason("");
  };

  const toPayload = () => ({
    title: form.title,
    description: serializeTaskDescriptionAndResources(form.description, form.resources),
    assignedTo: serializeAssignedTo(form.assignMode, form.assignValue),
    type: form.type,
    maxPoints: Number(form.maxPoints),
    deadline: form.deadline ? new Date(form.deadline).toISOString() : "",
    graceMinutes: Number(form.graceMinutes),
    penaltyRate: Number(form.penaltyRate),
    penaltyCap: Number(form.penaltyCap),
    cutoffDays: Number(form.cutoffDays),
    correctionWindowDays: Number(form.correctionWindowDays),
    isMandatory: form.isMandatory,
    state: form.state,
    scheduledAt: form.state === "Scheduled" && form.scheduledAt ? new Date(form.scheduledAt).toISOString() : null,
  });

  const runRetroPreview = async () => {
    if (!editing) return;
    setRetroBusy(true);
    setError(null);
    try {
      const preview = await request<RetroactiveTaskPreview>(`/api/admin/tasks/${editing.id}/retroactive`, {
        method: "POST",
        body: JSON.stringify({
          mode: "preview",
          deadline: form.deadline ? new Date(form.deadline).toISOString() : undefined,
          graceMinutes: Number(form.graceMinutes),
          penaltyRate: Number(form.penaltyRate),
          penaltyCap: Number(form.penaltyCap),
          cutoffDays: Number(form.cutoffDays),
        }),
      });
      setRetroPreview(preview);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to preview retroactive impact.");
    } finally {
      setRetroBusy(false);
    }
  };

  const runRetroApply = async () => {
    if (!editing) return;
    if (retroReason.trim().length < 10) {
      setError("Audit reason must be at least 10 characters to apply retroactive changes.");
      return;
    }
    setRetroBusy(true);
    setError(null);
    try {
      const res = await request<RetroactiveTaskApplyResult>(`/api/admin/tasks/${editing.id}/retroactive`, {
        method: "POST",
        body: JSON.stringify({
          mode: "apply",
          deadline: form.deadline ? new Date(form.deadline).toISOString() : undefined,
          graceMinutes: Number(form.graceMinutes),
          penaltyRate: Number(form.penaltyRate),
          penaltyCap: Number(form.penaltyCap),
          cutoffDays: Number(form.cutoffDays),
          reason: retroReason.trim(),
        }),
      });
      setNotice(`Applied retroactive policy update to "${editing.title}" (${res.affectedCount} submission(s) recalculated).`);
      closeModal();
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to apply retroactive changes.");
    } finally {
      setRetroBusy(false);
    }
  };

  const save = async () => {
    if (form.state === "Scheduled" && !form.scheduledAt) {
      setError("Please specify a scheduled release time.");
      return;
    }
    if (
      creating &&
      form.state === "Live" &&
      (form.type === "quiz" || form.type === "both")
    ) {
      setError("Create the task as Draft first, add questions in Quiz Builder, then publish it.");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      let createdQuizTask: Task | null = null;
      if (creating) {
        const created = await request<{ task: Task }>("/api/admin/tasks", {
          method: "POST",
          body: JSON.stringify(toPayload()),
        });
        if (created.task && (created.task.type === "quiz" || created.task.type === "both")) {
          createdQuizTask = created.task;
          setNotice(`Created "${form.title}". Add your quiz questions below before publishing.`);
        } else {
          setNotice(`Created task "${form.title}".`);
        }
      } else if (editing) {
        await request(`/api/admin/tasks/${editing.id}`, {
          method: "PATCH",
          body: JSON.stringify(toPayload()),
        });
        setNotice(`Updated "${form.title}".`);
      }
      closeModal();
      await load();
      if (createdQuizTask) {
        setQuizTask(createdQuizTask);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to save task.");
    } finally {
      setSaving(false);
    }
  };

  const changeState = async (task: Task, state: string) => {
    setError(null);
    if (
      state === "Live" &&
      (task.type === "quiz" || task.type === "both") &&
      (quizMetaByTask[task.id]?.questionCount ?? 0) === 0
    ) {
      setError(`Add at least one quiz question in Quiz Builder before publishing "${task.title}".`);
      setQuizTask(task);
      return;
    }
    try {
      await request(`/api/admin/tasks/${task.id}`, { method: "PATCH", body: JSON.stringify({ state }) });
      setNotice(`"${task.title}" is now ${state}.`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to change task state.");
    }
  };

  const duplicate = async (task: Task) => {
    setError(null);
    try {
      const result = await request<{ task: Task }>(`/api/admin/tasks/${task.id}/duplicate`, { method: "POST" });
      setNotice(`Duplicated as "${result.task.title}".`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to duplicate task.");
    }
  };

  const removeTask = async (task: Task) => {
    if (!window.confirm(`Delete "${task.title}"? This cannot be undone.`)) return;
    setError(null);
    try {
      await request(`/api/admin/tasks/${task.id}`, { method: "DELETE" });
      setNotice(`Deleted "${task.title}".`);
      if (editing?.id === task.id) closeModal();
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to delete task.");
    }
  };

  const fetchReport = useCallback(
    async (
      task: Task,
      opts: { status?: string; college?: string; reviewerId?: string; timing?: string }
    ) => {
      setReportLoading(true);
      setError(null);
      try {
        const params = new URLSearchParams();
        if (opts.status && opts.status !== "all" && opts.status !== "assigned") params.set("status", opts.status);
        if (opts.college) params.set("college", opts.college);
        if (opts.reviewerId) params.set("reviewerId", opts.reviewerId);
        if (opts.timing) params.set("timing", opts.timing);
        const qs = params.toString();
        const result = await request<TaskReport>(
          `/api/admin/tasks/${task.id}/report${qs ? `?${qs}` : ""}`
        );
        setReport(result);
      } catch (err) {
        setError(err instanceof Error ? err.message : "Unable to load task report.");
      } finally {
        setReportLoading(false);
      }
    },
    []
  );

  const openReport = async (task: Task) => {
    setReportTask(task);
    setReportStatus("all");
    setReportCollege("");
    setReportReviewer("");
    setReportTiming("");
    setReport(null);
    await fetchReport(task, {});
  };

  const openExtensions = async (task: Task) => {
    setExtTask(task);
    setExtList([]);
    setExtMode("single");
    setExtParticipantId("");
    setExtGroupLabel("");
    setExtDeadline("");
    setExtReason("");
    setExtLoading(true);
    setError(null);
    try {
      const res = await request<{ extensions: ExtensionItem[] }>(
        `/api/admin/extensions?taskId=${encodeURIComponent(task.id)}`
      );
      setExtList(res.extensions);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to load extensions.");
    } finally {
      setExtLoading(false);
    }
  };

  const grantExt = async () => {
    if (!extTask) return;
    const targetVal = extParticipantId.trim();
    if (!targetVal || !extDeadline || extReason.trim().length < 5) {
      setError("Target, new deadline, and a reason (min 5 chars) are required.");
      return;
    }
    setExtSaving(true);
    setError(null);
    try {
      const payload: Record<string, unknown> = {
        taskId: extTask.id,
        newDeadline: new Date(extDeadline).toISOString(),
        reason: extReason.trim(),
        groupLabel: extGroupLabel.trim() || null,
      };
      if (extMode === "single") {
        payload.participantId = targetVal;
      } else if (extMode === "college") {
        payload.college = targetVal;
      } else {
        payload.participantIds = targetVal
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean);
      }

      const res = await request<{ group?: boolean; grantedCount?: number; skippedCount?: number }>(
        "/api/admin/extensions",
        { method: "POST", body: JSON.stringify(payload) }
      );
      if (res.group) {
        setNotice(
          `Granted group extension on "${extTask.title}": ${res.grantedCount ?? 0} granted, ${res.skippedCount ?? 0} skipped.`
        );
      } else {
        setNotice(`Granted extension for ${targetVal} on "${extTask.title}".`);
      }
      setExtParticipantId("");
      setExtGroupLabel("");
      setExtDeadline("");
      setExtReason("");
      await openExtensions(extTask);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to grant extension.");
    } finally {
      setExtSaving(false);
    }
  };

  const revokeExt = async (extensionId: string) => {
    if (!extTask || !window.confirm("Revoke this extension and recalculate penalties?")) return;
    setError(null);
    try {
      await request(`/api/admin/extensions/${extensionId}`, { method: "DELETE" });
      setNotice("Extension revoked and penalties recalculated.");
      await openExtensions(extTask);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to revoke extension.");
    }
  };

  const reportExportUrl = (() => {
    if (!report) return "#";
    const params = new URLSearchParams();
    if (reportStatus && reportStatus !== "all" && reportStatus !== "assigned") params.set("status", reportStatus);
    if (reportCollege) params.set("college", reportCollege);
    if (reportReviewer) params.set("reviewerId", reportReviewer);
    if (reportTiming) params.set("timing", reportTiming);
    const qs = params.toString();
    return `/api/admin/tasks/${report.taskId}/report/export${qs ? `?${qs}` : ""}`;
  })();

  return (
    <div className={styles.wrap}>
      <div className={styles.card}>
        <div className={styles.cardHead}>
          <div>
            <h2>Task Store</h2>
            <p>Create, publish and close tasks. Changes apply to new submissions only.</p>
          </div>
          {canManage && (
            <button type="button" className={`${styles.btn} ${styles.btnPrimary}`} onClick={openCreate}>
              + New task
            </button>
          )}
        </div>

        {error && <div className={styles.error} style={{ margin: "12px 17px" }}>{error}</div>}
        {notice && <div className={styles.notice} style={{ margin: "12px 17px" }}>{notice}</div>}

        <div className={styles.tableWrap}>
          <table className={styles.table}>
            <thead>
              <tr>
                <th>Task</th>
                <th>Type</th>
                <th>State</th>
                <th>Deadline</th>
                <th>Max points</th>
                <th>Assigned</th>
                <th>Penalty</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr>
                  <td className={styles.tableEmpty} colSpan={8}>
                    Loading tasks…
                  </td>
                </tr>
              ) : tasks.length === 0 ? (
                <tr>
                  <td className={styles.tableEmpty} colSpan={8}>
                    No tasks yet. Create the first one.
                  </td>
                </tr>
              ) : (
                tasks.map((task) => (
                  <tr key={task.id}>
                    <td>
                      <strong>{task.title}</strong>
                      <small>{task.id}</small>
                    </td>
                    <td>
                      {task.type === "both" ? "Proof + quiz" : task.type === "quiz" ? "Quiz" : "Proof link"}
                      {(task.type === "quiz" || task.type === "both") && (
                        quizMetaByTask[task.id]?.questionCount ? (
                          <small style={{ display: "block", color: "#0f766e" }}>
                            {quizMetaByTask[task.id].questionCount} Q · {quizMetaByTask[task.id].totalPoints} pts
                          </small>
                        ) : (
                          <small style={{ display: "block", color: "#b45309" }}>
                            No quiz questions yet
                          </small>
                        )
                      )}
                    </td>
                    <td>
                      <span className={`${styles.badge} ${stateBadge(task.state ?? "Draft")}`}>{task.state ?? "Draft"}</span>
                      {task.state === "Scheduled" && task.scheduledAt && (
                        <small style={{ display: "block", color: "#6b7280", marginTop: "2px" }}>
                          {formatDateTime(task.scheduledAt)}
                        </small>
                      )}
                    </td>
                    <td>{formatDateTime(task.deadline)}</td>
                    <td>{task.maxPoints}</td>
                    <td>{task.assignedCount ?? "—"}</td>
                    <td>
                      {task.penaltyRate}% / day · cap {task.penaltyCap}%
                    </td>
                    <td>
                      <div className={styles.rowActions}>
                        <button type="button" className={`${styles.btn} ${styles.btnSmall}`} onClick={() => void openReport(task)}>
                          Report
                        </button>
                        {(task.type === "quiz" || task.type === "both") && (
                          <button
                            type="button"
                            className={`${styles.btn} ${styles.btnSmall}`}
                            onClick={() => setQuizTask(task)}
                          >
                            Quiz Builder
                          </button>
                        )}
                        {canManage && (
                          <button
                            type="button"
                            className={`${styles.btn} ${styles.btnSmall}`}
                            onClick={() => void openExtensions(task)}
                          >
                            Extensions
                          </button>
                        )}
                        {canManage && (
                          <>
                            <button type="button" className={`${styles.btn} ${styles.btnSmall}`} onClick={() => openEdit(task)}>
                              Edit
                            </button>
                            <button type="button" className={`${styles.btn} ${styles.btnSmall}`} onClick={() => void duplicate(task)}>
                              Duplicate
                            </button>
                            {task.state !== "Live" && task.state !== "Closed" && (
                              <button type="button" className={`${styles.btn} ${styles.btnSmall}`} onClick={() => void changeState(task, "Live")}>
                                Publish
                              </button>
                            )}
                            {task.state === "Live" && (
                              <button
                                type="button"
                                className={`${styles.btn} ${styles.btnSmall} ${styles.btnDanger}`}
                                onClick={() => void changeState(task, "Closed")}
                              >
                                Close
                              </button>
                            )}
                            <button
                              type="button"
                              className={`${styles.btn} ${styles.btnSmall} ${styles.btnDanger}`}
                              onClick={() => void removeTask(task)}
                            >
                              Delete
                            </button>
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {(creating || editing) && (
        <div className={styles.modalOverlay} role="dialog" aria-modal="true">
          <div className={styles.modal}>
            <div className={styles.modalHead}>
              <div>
                <h3>{creating ? "Create task" : `Edit ${editing?.title}`}</h3>
                <p>Penalty rules are snapshotted per submission when it is first received.</p>
              </div>
              <button type="button" className={styles.modalClose} onClick={closeModal} aria-label="Close">
                ×
              </button>
            </div>
            <div className={styles.modalBody}>
              <div className={styles.field}>
                <label>Title</label>
                <input className={styles.input} value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} />
              </div>
              <div className={styles.field}>
                <label>Description</label>
                <textarea
                  className={styles.textarea}
                  value={form.description}
                  onChange={(e) => setForm({ ...form, description: e.target.value })}
                />
              </div>
              <div className={styles.grid}>
                <div className={styles.field}>
                  <label>Type</label>
                  <select
                    className={styles.select}
                    value={form.type}
                    onChange={(e) => setForm({ ...form, type: e.target.value as TaskForm["type"] })}
                  >
                    <option value="proof_link">Proof link</option>
                    <option value="quiz">Quiz</option>
                    <option value="both">Proof + quiz</option>
                  </select>
                </div>
                <div className={styles.field}>
                  <label>State</label>
                  <select className={styles.select} value={form.state} onChange={(e) => setForm({ ...form, state: e.target.value })}>
                    {STATES.map((state) => (
                      <option key={state} value={state}>
                        {state}
                      </option>
                    ))}
                  </select>
                </div>
                {form.state === "Scheduled" && (
                  <div className={styles.field}>
                    <label>Scheduled release time (local time)</label>
                    <input
                      type="datetime-local"
                      className={styles.input}
                      value={form.scheduledAt}
                      onChange={(e) => setForm({ ...form, scheduledAt: e.target.value })}
                      required
                    />
                  </div>
                )}
                <div className={styles.field}>
                  <label>Max points</label>
                  <input
                    type="number"
                    className={styles.input}
                    value={form.maxPoints}
                    onChange={(e) => setForm({ ...form, maxPoints: e.target.value })}
                  />
                </div>
                <div className={styles.field}>
                  <label>Deadline (your local time)</label>
                  <input
                    type="datetime-local"
                    className={styles.input}
                    value={form.deadline}
                    onChange={(e) => setForm({ ...form, deadline: e.target.value })}
                  />
                </div>
                <div className={styles.field}>
                  <label>Grace (minutes)</label>
                  <input
                    type="number"
                    className={styles.input}
                    value={form.graceMinutes}
                    onChange={(e) => setForm({ ...form, graceMinutes: e.target.value })}
                  />
                </div>
                <div className={styles.field}>
                  <label>Penalty rate (% / day)</label>
                  <input
                    type="number"
                    className={styles.input}
                    value={form.penaltyRate}
                    onChange={(e) => setForm({ ...form, penaltyRate: e.target.value })}
                  />
                </div>
                <div className={styles.field}>
                  <label>Penalty cap (%)</label>
                  <input
                    type="number"
                    className={styles.input}
                    value={form.penaltyCap}
                    onChange={(e) => setForm({ ...form, penaltyCap: e.target.value })}
                  />
                </div>
                <div className={styles.field}>
                  <label>Cutoff (days)</label>
                  <input
                    type="number"
                    className={styles.input}
                    value={form.cutoffDays}
                    onChange={(e) => setForm({ ...form, cutoffDays: e.target.value })}
                  />
                </div>
                <div className={styles.field}>
                  <label>Correction window (days)</label>
                  <input
                    type="number"
                    className={styles.input}
                    value={form.correctionWindowDays}
                    onChange={(e) => setForm({ ...form, correctionWindowDays: e.target.value })}
                  />
                </div>
              </div>
              <label className={styles.hint} style={{ display: "flex", alignItems: "center", gap: 6 }}>
                <input type="checkbox" checked={form.isMandatory} onChange={(e) => setForm({ ...form, isMandatory: e.target.checked })} />
                Mandatory task
              </label>

              <div style={{ marginTop: 12, paddingTop: 12, borderTop: "1px solid #e2e8f0" }}>
                <div className={styles.grid}>
                  <div className={styles.field}>
                    <label>Assigned To</label>
                    <select
                      className={styles.select}
                      value={form.assignMode}
                      onChange={(e) => setForm({ ...form, assignMode: e.target.value as AssignMode })}
                    >
                      <option value="all">All active ambassadors</option>
                      <option value="college">Specific college(s)</option>
                      <option value="users">Specific participant ID(s)</option>
                    </select>
                  </div>
                  {form.assignMode !== "all" && (
                    <div className={styles.field}>
                      <label>{form.assignMode === "college" ? "College name(s), comma-separated" : "Participant ID(s), comma-separated"}</label>
                      <input
                        className={styles.input}
                        value={form.assignValue}
                        onChange={(e) => setForm({ ...form, assignValue: e.target.value })}
                        placeholder={form.assignMode === "college" ? "e.g. IIT BHU, BHU" : "e.g. CAP-0001, CAP-0002"}
                      />
                    </div>
                  )}
                </div>
              </div>

              <div style={{ marginTop: 12, paddingTop: 12, borderTop: "1px solid #e2e8f0" }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 6 }}>
                  <label style={{ fontSize: 12, fontWeight: 600 }}>Resources / Attachment Links</label>
                  <button
                    type="button"
                    className={`${styles.btn} ${styles.btnSmall}`}
                    onClick={() => setForm({ ...form, resources: [...form.resources, { label: "", url: "" }] })}
                  >
                    + Add Link
                  </button>
                </div>
                {form.resources.map((res, idx) => (
                  <div key={idx} style={{ display: "flex", gap: 6, marginBottom: 6 }}>
                    <input
                      className={styles.input}
                      style={{ flex: 1 }}
                      placeholder="Label (e.g. Poster template)"
                      value={res.label}
                      onChange={(e) => {
                        const next = [...form.resources];
                        next[idx] = { ...next[idx], label: e.target.value };
                        setForm({ ...form, resources: next });
                      }}
                    />
                    <input
                      className={styles.input}
                      style={{ flex: 2 }}
                      placeholder="https://…"
                      value={res.url}
                      onChange={(e) => {
                        const next = [...form.resources];
                        next[idx] = { ...next[idx], url: e.target.value };
                        setForm({ ...form, resources: next });
                      }}
                    />
                    <button
                      type="button"
                      className={`${styles.btn} ${styles.btnSmall}`}
                      onClick={() => setForm({ ...form, resources: form.resources.filter((_, i) => i !== idx) })}
                    >
                      ×
                    </button>
                  </div>
                ))}
              </div>

              {editing && editing.state === "Live" && canManage && (
                <div style={{ marginTop: 12, padding: 10, background: "#f8fafb", border: "1px solid #dbe2e6", borderRadius: 6 }}>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                    <span className={styles.hint}>
                      <strong>Retroactive deadline/penalty update:</strong> preview which existing submissions change before applying.
                    </span>
                    <button
                      type="button"
                      className={`${styles.btn} ${styles.btnSmall}`}
                      disabled={retroBusy}
                      onClick={() => void runRetroPreview()}
                    >
                      {retroBusy ? "Checking…" : "Preview Impact"}
                    </button>
                  </div>
                  {retroPreview && (
                    <div style={{ marginTop: 8 }}>
                      <p className={styles.hint}>
                        <strong>{retroPreview.affectedCount}</strong> submission(s) affected.
                      </p>
                      {retroPreview.impacts.length > 0 && (
                        <div style={{ maxHeight: 120, overflowY: "auto", fontSize: 12, marginBottom: 8 }}>
                          {retroPreview.impacts.slice(0, 15).map((imp) => (
                            <div key={imp.submissionId}>
                              {imp.participantName} ({imp.participantId}): penalty {imp.oldPenaltyPoints} → {imp.newPenaltyPoints}
                              {imp.oldFinalPoints !== imp.newFinalPoints ? `, final ${imp.oldFinalPoints ?? "—"} → ${imp.newFinalPoints ?? "—"}` : ""}
                            </div>
                          ))}
                        </div>
                      )}
                      <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                        <input
                          className={styles.input}
                          style={{ flex: 1 }}
                          placeholder="Audit reason (min 10 chars) to apply retroactively…"
                          value={retroReason}
                          onChange={(e) => setRetroReason(e.target.value)}
                        />
                        <button
                          type="button"
                          className={`${styles.btn} ${styles.btnPrimary} ${styles.btnSmall}`}
                          disabled={retroBusy || retroReason.trim().length < 10}
                          onClick={() => void runRetroApply()}
                        >
                          Apply Retroactively
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
            <div className={styles.modalFoot}>
              <button type="button" className={styles.btn} onClick={closeModal}>
                Cancel
              </button>
              <button type="button" className={`${styles.btn} ${styles.btnPrimary}`} disabled={saving} onClick={() => void save()}>
                {saving ? "Saving…" : creating ? "Create task" : "Save changes"}
              </button>
            </div>
          </div>
        </div>
      )}

      {(report || reportLoading) && (
        <div className={styles.modalOverlay} role="dialog" aria-modal="true">
          <div className={styles.modal} style={{ width: "min(900px, 96vw)" }}>
            <div className={styles.modalHead}>
              <div>
                <h3>{report ? report.taskTitle : "Task report"}</h3>
                <p>Eight PRD status counts plus participant drill-down.</p>
              </div>
              <button type="button" className={styles.modalClose} onClick={() => setReport(null)} aria-label="Close">
                ×
              </button>
            </div>
            <div className={styles.modalBody}>
              {reportLoading || !report ? (
                <p className={styles.hint}>Loading report…</p>
              ) : (
                <>
                  <div className={styles.metrics}>
                    {[
                      ["all", "Assigned", report.counts.assigned],
                      ["on_time", "On time", report.counts.onTime],
                      ["late", "Late", report.counts.late],
                      ["pending_review", "Pending review", report.counts.pendingReview],
                      ["approved", "Approved", report.counts.approved],
                      ["needs_changes", "Needs changes", report.counts.needsChanges],
                      ["rejected", "Rejected", report.counts.rejected],
                      ["missing", "Missing", report.counts.missing],
                    ].map(([key, label, value]) => {
                      const active = reportStatus === key;
                      return (
                        <button
                          key={String(key)}
                          type="button"
                          className={styles.metric}
                          style={{
                            textAlign: "left",
                            cursor: "pointer",
                            borderColor: active ? "#0f766e" : undefined,
                            background: active ? "#f0fdfa" : undefined,
                          }}
                          onClick={() => {
                            const nextStatus = String(key);
                            setReportStatus(nextStatus);
                            if (reportTask) {
                              void fetchReport(reportTask, {
                                status: nextStatus,
                                college: reportCollege,
                                reviewerId: reportReviewer,
                                timing: reportTiming,
                              });
                            }
                          }}
                        >
                          <span>{label}</span>
                          <strong>{value}</strong>
                        </button>
                      );
                    })}
                  </div>

                  <div className={styles.filters} style={{ margin: "10px 0" }}>
                    <select
                      className={styles.select}
                      value={reportCollege}
                      onChange={(e) => {
                        const val = e.target.value;
                        setReportCollege(val);
                        if (reportTask) {
                          void fetchReport(reportTask, {
                            status: reportStatus,
                            college: val,
                            reviewerId: reportReviewer,
                            timing: reportTiming,
                          });
                        }
                      }}
                    >
                      <option value="">All colleges</option>
                      {report.filters?.colleges.map((c) => (
                        <option key={c} value={c}>{c}</option>
                      ))}
                    </select>
                    <select
                      className={styles.select}
                      value={reportReviewer}
                      onChange={(e) => {
                        const val = e.target.value;
                        setReportReviewer(val);
                        if (reportTask) {
                          void fetchReport(reportTask, {
                            status: reportStatus,
                            college: reportCollege,
                            reviewerId: val,
                            timing: reportTiming,
                          });
                        }
                      }}
                    >
                      <option value="">All reviewers</option>
                      <option value="unassigned">Unassigned</option>
                      {report.filters?.reviewers.map((r) => (
                        <option key={r.id} value={r.id}>{r.name}</option>
                      ))}
                    </select>
                    <select
                      className={styles.select}
                      value={reportTiming}
                      onChange={(e) => {
                        const val = e.target.value;
                        setReportTiming(val);
                        if (reportTask) {
                          void fetchReport(reportTask, {
                            status: reportStatus,
                            college: reportCollege,
                            reviewerId: reportReviewer,
                            timing: val,
                          });
                        }
                      }}
                    >
                      <option value="">All timings</option>
                      <option value="on_time">On time</option>
                      <option value="late">Late</option>
                      <option value="missing">Missing</option>
                    </select>
                  </div>

                  <div className={styles.tableWrap} style={{ maxHeight: 340 }}>
                    <table className={styles.table}>
                      <thead>
                        <tr>
                          <th>Participant</th>
                          <th>College</th>
                          <th>Status</th>
                          <th>Submitted</th>
                          <th>Points</th>
                        </tr>
                      </thead>
                      <tbody>
                        {report.participants.length === 0 ? (
                          <tr>
                            <td className={styles.tableEmpty} colSpan={5}>
                              No assignments for this task.
                            </td>
                          </tr>
                        ) : (
                          report.participants.map((row) => (
                            <tr key={row.rowKey}>
                              <td>
                                <strong>{row.participant.name}</strong>
                                <small>{row.participant.rollNumber}</small>
                              </td>
                              <td>{row.participant.college}</td>
                              <td>{row.rowStatus.replace(/_/g, " ")}</td>
                              <td>{row.submittedAt ? formatDateTime(row.submittedAt) : "—"}</td>
                              <td>{row.finalPoints ?? "—"}</td>
                            </tr>
                          ))
                        )}
                      </tbody>
                    </table>
                  </div>
                </>
              )}
            </div>
            <div className={styles.modalFoot}>
              {report && (
                <a
                  className={`${styles.btn} ${styles.btnPrimary}`}
                  style={{ display: "inline-flex", alignItems: "center", textDecoration: "none" }}
                  href={reportExportUrl}
                  target="_blank"
                  rel="noreferrer"
                >
                  Export CSV ↓
                </a>
              )}
              <button type="button" className={styles.btn} onClick={() => setReport(null)}>
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {extTask && (
        <div className={styles.modalOverlay} role="dialog" aria-modal="true">
          <div className={styles.modal} style={{ width: "min(760px, 96vw)" }}>
            <div className={styles.modalHead}>
              <div>
                <h3>Extensions — {extTask.title}</h3>
                <p>Grant, view, or revoke participant deadline extensions.</p>
              </div>
              <button type="button" className={styles.modalClose} onClick={() => setExtTask(null)} aria-label="Close">
                ×
              </button>
            </div>
            <div className={styles.modalBody}>
              <div className={styles.grid} style={{ marginBottom: 12 }}>
                <div className={styles.field}>
                  <label>Target scope</label>
                  <select
                    className={styles.select}
                    value={extMode}
                    onChange={(e) => {
                      setExtMode(e.target.value as "single" | "college" | "users");
                      setExtParticipantId("");
                    }}
                  >
                    <option value="single">Single participant</option>
                    <option value="college">By college (group)</option>
                    <option value="users">Multiple participant IDs</option>
                  </select>
                </div>
                <div className={styles.field}>
                  <label>
                    {extMode === "single"
                      ? "Participant ID"
                      : extMode === "college"
                      ? "College name (exact)"
                      : "Participant IDs (comma-separated)"}
                  </label>
                  <input
                    className={styles.input}
                    value={extParticipantId}
                    onChange={(e) => setExtParticipantId(e.target.value)}
                    placeholder={
                      extMode === "single"
                        ? "e.g. CAP-0001"
                        : extMode === "college"
                        ? "e.g. IIT BHU"
                        : "e.g. CAP-0001, CAP-0002"
                    }
                  />
                </div>
                <div className={styles.field}>
                  <label>Group label (optional)</label>
                  <input
                    className={styles.input}
                    value={extGroupLabel}
                    onChange={(e) => setExtGroupLabel(e.target.value)}
                    placeholder="e.g. Exam Cohort"
                  />
                </div>
                <div className={styles.field}>
                  <label>New deadline</label>
                  <input
                    type="datetime-local"
                    className={styles.input}
                    value={extDeadline}
                    onChange={(e) => setExtDeadline(e.target.value)}
                  />
                </div>
                <div className={styles.field}>
                  <label>Reason (min 5 chars)</label>
                  <input
                    className={styles.input}
                    value={extReason}
                    onChange={(e) => setExtReason(e.target.value)}
                    placeholder="Medical / exam extension…"
                  />
                </div>
              </div>
              <button
                type="button"
                className={`${styles.btn} ${styles.btnPrimary} ${styles.btnSmall}`}
                disabled={extSaving || !extParticipantId.trim() || !extDeadline || extReason.trim().length < 5}
                onClick={() => void grantExt()}
              >
                {extSaving ? "Granting…" : "Grant Extension"}
              </button>

              <div className={styles.tableWrap} style={{ marginTop: 14, maxHeight: 280 }}>
                <table className={styles.table}>
                  <thead>
                    <tr>
                      <th>Participant</th>
                      <th>New Deadline</th>
                      <th>Reason</th>
                      <th>Status</th>
                      <th>Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {extLoading ? (
                      <tr><td className={styles.tableEmpty} colSpan={5}>Loading extensions…</td></tr>
                    ) : extList.length === 0 ? (
                      <tr><td className={styles.tableEmpty} colSpan={5}>No extensions granted yet.</td></tr>
                    ) : (
                      extList.map((ext) => (
                        <tr key={ext.id}>
                          <td>
                            <strong>{ext.participantName ?? ext.participantId}</strong>
                            <small>{ext.participantId}{ext.groupLabel ? ` · ${ext.groupLabel}` : ""}</small>
                          </td>
                          <td>{formatDateTime(ext.newDeadline)}</td>
                          <td>{ext.reason}</td>
                          <td>{ext.revokedAt ? "Revoked" : "Active"}</td>
                          <td>
                            {!ext.revokedAt && (
                              <button
                                type="button"
                                className={`${styles.btn} ${styles.btnSmall} ${styles.btnDanger}`}
                                onClick={() => void revokeExt(ext.id)}
                              >
                                Revoke
                              </button>
                            )}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
            <div className={styles.modalFoot}>
              <button type="button" className={styles.btn} onClick={() => setExtTask(null)}>
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {quizTask && (
        <QuizBuilderModal
          task={quizTask}
          canManage={canManage}
          onClose={() => setQuizTask(null)}
          onSaved={(msg) => {
            setNotice(msg);
            void load();
          }}
        />
      )}
    </div>
  );
}
