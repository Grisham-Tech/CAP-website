"use client";

import { useEffect, useState } from "react";
import type { Task } from "@/lib/admin/types";
import type { QuizDetail, QuizQuestion } from "@/lib/repositories/types";
import { normalizeCorrectOptionIndices } from "@/lib/admin/quiz-utils";
import { request } from "./api-client";
import styles from "./panels.module.css";

type EditableQuestion = {
  id: string;
  question: string;
  options: string[];
  points: string;
  correctOptionIndices: number[];
};

type Props = {
  task: Task;
  canManage: boolean;
  onClose: () => void;
  onSaved: (message: string) => void;
};

const makeQuestion = (index: number): EditableQuestion => ({
  id: `q-${Date.now()}-${index}-${Math.random().toString(36).slice(2, 5)}`,
  question: "",
  options: ["", ""],
  points: "10",
  correctOptionIndices: [0],
});

export default function QuizBuilderModal({ task, canManage, onClose, onSaved }: Props) {
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [title, setTitle] = useState(`${task.title} Quiz`);
  const [description, setDescription] = useState("");
  const [durationMinutes, setDurationMinutes] = useState("15");
  const [questions, setQuestions] = useState<EditableQuestion[]>([makeQuestion(1)]);

  useEffect(() => {
    let active = true;
    const load = async () => {
      setLoading(true);
      setError(null);
      try {
        const res = await request<{ quizzes: QuizDetail[] }>(
          `/api/admin/quizzes?taskId=${encodeURIComponent(task.id)}`
        );
        if (!active) return;
        const existing = res.quizzes[0];
        if (existing) {
          setTitle(existing.title);
          setDescription(existing.description ?? "");
          setDurationMinutes(String(existing.durationMinutes ?? 15));
          setQuestions(
            existing.questions.length > 0
              ? existing.questions.map((q: QuizQuestion) => ({
                  id: q.id,
                  question: q.question,
                  options: q.options.length >= 2 ? [...q.options] : ["", ""],
                  points: String(q.points),
                  correctOptionIndices: normalizeCorrectOptionIndices(q),
                }))
              : [makeQuestion(1)]
          );
        }
      } catch (err) {
        if (active) {
          setError(err instanceof Error ? err.message : "Unable to load quiz.");
        }
      } finally {
        if (active) setLoading(false);
      }
    };
    void load();
    return () => {
      active = false;
    };
  }, [task.id]);

  const quizTotalPoints = questions.reduce((sum, q) => {
    const pts = Number(q.points);
    return sum + (Number.isFinite(pts) && pts > 0 ? pts : 0);
  }, 0);

  const hybridMaxTotal = task.type === "both" ? task.maxPoints + quizTotalPoints : task.maxPoints;

  const updateQuestion = (idx: number, patch: Partial<EditableQuestion>) => {
    setQuestions((prev) => prev.map((q, i) => (i === idx ? { ...q, ...patch } : q)));
  };

  const toggleCorrect = (qIdx: number, optIdx: number) => {
    setQuestions((prev) =>
      prev.map((q, i) => {
        if (i !== qIdx) return q;
        const exists = q.correctOptionIndices.includes(optIdx);
        const next = exists
          ? q.correctOptionIndices.filter((n) => n !== optIdx)
          : [...q.correctOptionIndices, optIdx].sort((a, b) => a - b);
        return { ...q, correctOptionIndices: next };
      })
    );
  };

  const updateOption = (qIdx: number, optIdx: number, value: string) => {
    setQuestions((prev) =>
      prev.map((q, i) => {
        if (i !== qIdx) return q;
        const nextOpts = [...q.options];
        nextOpts[optIdx] = value;
        return { ...q, options: nextOpts };
      })
    );
  };

  const addOption = (qIdx: number) => {
    setQuestions((prev) =>
      prev.map((q, i) => {
        if (i !== qIdx || q.options.length >= 8) return q;
        return { ...q, options: [...q.options, ""] };
      })
    );
  };

  const removeOption = (qIdx: number, optIdx: number) => {
    setQuestions((prev) =>
      prev.map((q, i) => {
        if (i !== qIdx || q.options.length <= 2) return q;
        const nextOpts = q.options.filter((_, oi) => oi !== optIdx);
        const nextCorrect = q.correctOptionIndices
          .filter((ci) => ci !== optIdx)
          .map((ci) => (ci > optIdx ? ci - 1 : ci));
        return { ...q, options: nextOpts, correctOptionIndices: nextCorrect };
      })
    );
  };

  const addQuestion = () => {
    setQuestions((prev) => [...prev, makeQuestion(prev.length + 1)]);
  };

  const removeQuestion = (qIdx: number) => {
    setQuestions((prev) => (prev.length <= 1 ? prev : prev.filter((_, i) => i !== qIdx)));
  };

  const save = async () => {
    setError(null);
    const trimmedTitle = title.trim();
    if (trimmedTitle.length < 3) {
      setError("Quiz title must be at least 3 characters.");
      return;
    }

    const duration = Number(durationMinutes);
    if (!Number.isInteger(duration) || duration <= 0 || duration > 600) {
      setError("Duration must be an integer between 1 and 600 minutes.");
      return;
    }

    if (questions.length === 0) {
      setError("Add at least one question.");
      return;
    }

    const payloadQuestions = [];
    for (let i = 0; i < questions.length; i += 1) {
      const q = questions[i];
      const prompt = q.question.trim();
      if (prompt.length < 3) {
        setError(`Question ${i + 1}: prompt must be at least 3 characters.`);
        return;
      }
      const trimmedOptions = q.options.map((o) => o.trim());
      if (trimmedOptions.length < 2 || trimmedOptions.some((o) => o.length === 0)) {
        setError(`Question ${i + 1}: all options must be non-empty (2–8 options).`);
        return;
      }
      const pts = Number(q.points);
      if (!Number.isInteger(pts) || pts <= 0 || pts > 1000) {
        setError(`Question ${i + 1}: points must be a whole number from 1 to 1000.`);
        return;
      }
      const correct = Array.from(new Set(q.correctOptionIndices))
        .filter((idx) => idx >= 0 && idx < trimmedOptions.length)
        .sort((a, b) => a - b);
      if (correct.length === 0) {
        setError(`Question ${i + 1}: check at least one correct option.`);
        return;
      }
      payloadQuestions.push({
        id: q.id.trim() || `q-${i + 1}`,
        question: prompt,
        options: trimmedOptions,
        points: pts,
        correctOptionIndices: correct,
      });
    }

    setSaving(true);
    try {
      await request<{ quiz: QuizDetail }>("/api/admin/quizzes", {
        method: "POST",
        body: JSON.stringify({
          taskId: task.id,
          title: trimmedTitle,
          description: description.trim() || null,
          durationMinutes: duration,
          questions: payloadQuestions,
        }),
      });
      onSaved(`Saved quiz "${trimmedTitle}" (${payloadQuestions.length} questions, ${quizTotalPoints} pts).`);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to save quiz.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className={styles.modalOverlay} role="dialog" aria-modal="true" aria-label={`Quiz builder for ${task.title}`}>
      <div className={styles.modal} style={{ width: "min(860px, 96vw)" }}>
        <div className={styles.modalHead}>
          <div>
            <h3>Quiz Builder — {task.title}</h3>
            <p>
              {task.type === "both"
                ? `Hybrid task: Quiz ${quizTotalPoints} pts (auto) + Proof up to ${task.maxPoints} pts = ${hybridMaxTotal} max total`
                : `Quiz total: ${quizTotalPoints} pts · Task max: ${task.maxPoints} pts`}
            </p>
          </div>
          <button type="button" className={styles.modalClose} onClick={onClose} aria-label="Close">
            ×
          </button>
        </div>

        <div className={styles.modalBody}>
          {error && <div className={styles.error}>{error}</div>}
          {task.type === "quiz" && quizTotalPoints !== task.maxPoints && (
            <div className={styles.error}>
              Note: Quiz question points ({quizTotalPoints}) differ from task max points ({task.maxPoints}). Students are scored out of {quizTotalPoints} pts.
            </div>
          )}

          {loading ? (
            <p className={styles.hint}>Loading quiz…</p>
          ) : (
            <>
              <div className={styles.grid}>
                <div className={`${styles.field} ${styles.fieldFull}`}>
                  <label>Quiz Title</label>
                  <input
                    className={styles.input}
                    value={title}
                    disabled={!canManage}
                    onChange={(e) => setTitle(e.target.value)}
                    placeholder="e.g. Week 2 Entrepreneurship MCQ"
                  />
                </div>
                <div className={`${styles.field} ${styles.fieldFull}`}>
                  <label>Description / Instructions</label>
                  <textarea
                    className={styles.textarea}
                    value={description}
                    disabled={!canManage}
                    onChange={(e) => setDescription(e.target.value)}
                    placeholder="One attempt only. Check all options that apply for each question."
                  />
                </div>
                <div className={styles.field}>
                  <label>Duration (minutes)</label>
                  <input
                    className={styles.input}
                    type="number"
                    min={1}
                    max={600}
                    value={durationMinutes}
                    disabled={!canManage}
                    onChange={(e) => setDurationMinutes(e.target.value)}
                  />
                </div>
              </div>

              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginTop: 14, marginBottom: 8 }}>
                <strong>Questions ({questions.length})</strong>
                {canManage && (
                  <button type="button" className={`${styles.btn} ${styles.btnSmall}`} onClick={addQuestion}>
                    + Add Question
                  </button>
                )}
              </div>

              <div style={{ display: "grid", gap: 12 }}>
                {questions.map((q, qIdx) => (
                  <div
                    key={q.id}
                    style={{
                      border: "1px solid #d7e0e5",
                      borderRadius: 6,
                      padding: 12,
                      background: "#fafcfd",
                    }}
                  >
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
                      <strong>Question {qIdx + 1}</strong>
                      <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                        <label style={{ fontSize: 12, display: "flex", alignItems: "center", gap: 4 }}>
                          Points
                          <input
                            className={styles.input}
                            style={{ width: 70 }}
                            type="number"
                            min={1}
                            max={1000}
                            value={q.points}
                            disabled={!canManage}
                            onChange={(e) => updateQuestion(qIdx, { points: e.target.value })}
                          />
                        </label>
                        {canManage && questions.length > 1 && (
                          <button
                            type="button"
                            className={`${styles.btn} ${styles.btnSmall} ${styles.btnDanger}`}
                            onClick={() => removeQuestion(qIdx)}
                          >
                            Remove
                          </button>
                        )}
                      </div>
                    </div>

                    <div className={styles.field} style={{ marginBottom: 8 }}>
                      <input
                        className={styles.input}
                        value={q.question}
                        disabled={!canManage}
                        onChange={(e) => updateQuestion(qIdx, { question: e.target.value })}
                        placeholder="Enter question prompt…"
                      />
                    </div>

                    <div style={{ display: "grid", gap: 6 }}>
                      <span className={styles.hint}>Check every correct option (multi-correct exact-set scoring):</span>
                      {q.options.map((opt, optIdx) => (
                        <div key={optIdx} style={{ display: "flex", alignItems: "center", gap: 8 }}>
                          <input
                            type="checkbox"
                            checked={q.correctOptionIndices.includes(optIdx)}
                            disabled={!canManage}
                            onChange={() => toggleCorrect(qIdx, optIdx)}
                            aria-label={`Mark option ${optIdx + 1} as correct for question ${qIdx + 1}`}
                          />
                          <input
                            className={styles.input}
                            style={{ flex: 1 }}
                            value={opt}
                            disabled={!canManage}
                            onChange={(e) => updateOption(qIdx, optIdx, e.target.value)}
                            placeholder={`Option ${optIdx + 1}`}
                          />
                          {canManage && q.options.length > 2 && (
                            <button
                              type="button"
                              className={`${styles.btn} ${styles.btnSmall}`}
                              onClick={() => removeOption(qIdx, optIdx)}
                              aria-label={`Remove option ${optIdx + 1}`}
                            >
                              ×
                            </button>
                          )}
                        </div>
                      ))}
                      {canManage && q.options.length < 8 && (
                        <div>
                          <button
                            type="button"
                            className={`${styles.btn} ${styles.btnSmall}`}
                            onClick={() => addOption(qIdx)}
                          >
                            + Add Option
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </>
          )}
        </div>

        <div className={styles.modalFoot}>
          <button type="button" className={styles.btn} onClick={onClose}>
            Cancel
          </button>
          {canManage && (
            <button
              type="button"
              className={`${styles.btn} ${styles.btnPrimary}`}
              disabled={loading || saving}
              onClick={() => void save()}
            >
              {saving ? "Saving…" : "Save Quiz"}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
