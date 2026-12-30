"use client";

import { useEffect, useState, useMemo, useCallback, useRef } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import styles from "../portal.module.css";
import { validateAndExtractDriveKey } from "@/lib/admin/validation";
import type {
  LeaderboardResult,
  LeaderboardStateInfo,
  ParticipantTaskView,
  QuizDetail,
} from "@/lib/repositories/types";
import { isParticipantAccepted, type Participant } from "@/lib/admin/types";
import { areMissionsReleased, MISSIONS_RELEASE_LABEL } from "@/lib/missions-release";
import type { ParticipantScoreBreakdown } from "@/lib/leaderboard/types";
import { ECellLogoMark } from "@/app/_components/ecell-logo";

type QuizResult = {
  completed: true;
  score: number;
  maxQuizPoints: number;
  correctCount?: number;
  totalQuestions?: number;
  submittedAt: string;
};

type ActiveQuiz = {
  taskId: string;
  quiz: QuizDetail;
  startedAt: string;
  expiresAt: number;
  answers: Record<string, number[]>;
};

const formatIST = (dateString?: string | null) => {
  if (!dateString) return "N/A";
  return new Intl.DateTimeFormat("en-IN", {
    timeZone: "Asia/Kolkata",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  }).format(new Date(dateString));
};

function formatDeadlineCountdown(deadline: string, now: number | null): string {
  if (now === null) return "Checking deadline…";
  const deadlineAt = Date.parse(deadline);
  if (Number.isNaN(deadlineAt)) return "Deadline unavailable";
  const remainingMinutes = Math.ceil((deadlineAt - now) / 60_000);
  if (remainingMinutes <= 0) return "Deadline passed";

  const days = Math.floor(remainingMinutes / 1440);
  const hours = Math.floor((remainingMinutes % 1440) / 60);
  const minutes = remainingMinutes % 60;
  return `Due in ${days}d ${hours}h ${minutes}m`;
}

function resolveTier(rank: number | null, totalParticipants: number | null): "legend" | "avenger" | "defender" | "recruit" | null {
  if (totalParticipants === null || totalParticipants <= 0) return null;
  if (!rank || rank <= 0) return "recruit";
  const pct = (rank / totalParticipants) * 100;
  if (pct <= 5) return "legend";
  if (pct <= 20) return "avenger";
  if (pct <= 50) return "defender";
  return "recruit";
}

function formatQuizTime(milliseconds: number): string {
  const totalSeconds = Math.max(0, Math.ceil(milliseconds / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

export default function StudentDashboardPage() {
  const router = useRouter();

  const [participant, setParticipant] = useState<Participant | null>(null);
  const [tasks, setTasks] = useState<ParticipantTaskView[]>([]);
  const [missionsReleased, setMissionsReleased] = useState(false);
  const [scoreBreakdown, setScoreBreakdown] = useState<ParticipantScoreBreakdown | null>(null);
  const [scoreBreakdownError, setScoreBreakdownError] = useState<string | null>(null);
  const [leaderboardState, setLeaderboardState] = useState<LeaderboardStateInfo | null>(null);
  const [activeParticipantCount, setActiveParticipantCount] = useState<number | null>(null);
  const [leaderboardError, setLeaderboardError] = useState<string | null>(null);
  const [currentTime, setCurrentTime] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [submittingTaskId, setSubmittingTaskId] = useState<string | null>(null);
  const [editingProofTaskId, setEditingProofTaskId] = useState<string | null>(null);
  const [quizLoadingTaskId, setQuizLoadingTaskId] = useState<string | null>(null);
  const [quizSubmittingTaskId, setQuizSubmittingTaskId] = useState<string | null>(null);
  const [activeQuiz, setActiveQuiz] = useState<ActiveQuiz | null>(null);
  const [quizNow, setQuizNow] = useState<number | null>(null);
  const [quizErrors, setQuizErrors] = useState<Record<string, string>>({});
  const [quizResults, setQuizResults] = useState<Record<string, QuizResult>>({});
  const [hasWarnedAboutQuiz, setHasWarnedAboutQuiz] = useState(false);
  const [activeTab, setActiveTab] = useState<"all" | "action" | "review" | "completed">("all");
  const quizSubmissionInProgress = useRef(false);

  // Form states per task: { [taskId]: { driveLink: string, notes: string, error?: string, success?: string } }
  const [formInputs, setFormInputs] = useState<Record<string, { driveLink: string; notes: string; error?: string; success?: string }>>({});

  const loadData = useCallback(async () => {
    try {
      // Launch session, tasks, and leaderboard concurrently to eliminate request waterfalls
      const mePromise = fetch("/api/participant/me").then((r) => r.json());
      const tasksPromise = fetch("/api/participant/tasks");
      const leaderboardPromise = fetch("/api/leaderboard").then(async (response) => {
        if (!response.ok) throw new Error("Leaderboard request failed.");
        return (await response.json()) as LeaderboardResult;
      });

      const meData = await mePromise;
      if (!meData.authenticated || !meData.participant) {
        router.replace("/portal/login");
        return;
      }
      // Gate: only Active/Accepted participants can access the dashboard
      if (!isParticipantAccepted(meData.participant)) {
        router.replace("/portal/status");
        return;
      }
      setParticipant(meData.participant);

      // Load score breakdown without blocking the main dashboard UI
      void fetch(`/api/participant/breakdown?participantId=${encodeURIComponent(meData.participant.id)}`)
        .then(async (response) => {
          if (!response.ok) throw new Error("Score breakdown request failed.");
          return (await response.json()) as ParticipantScoreBreakdown;
        })
        .then((breakdown) => {
          setScoreBreakdown(breakdown);
          setScoreBreakdownError(null);
        })
        .catch(() => {
          setScoreBreakdownError("Score breakdown is unavailable. Refresh to try again.");
        });

      const [tasksRes, leaderboardResult] = await Promise.allSettled([
        tasksPromise,
        leaderboardPromise,
      ]);

      if (tasksRes.status === "fulfilled") {
        if (tasksRes.value.status === 403) {
          router.replace("/portal/status");
          return;
        }
        const tasksData = await tasksRes.value.json();
        if (tasksData.ok) {
          const released =
            typeof tasksData.missionsReleased === "boolean"
              ? tasksData.missionsReleased
              : areMissionsReleased();
          setMissionsReleased(released);
          setTasks(released && Array.isArray(tasksData.tasks) ? tasksData.tasks : []);
        }
      }

      if (leaderboardResult.status === "fulfilled") {
        setLeaderboardState(leaderboardResult.value.state);
        setActiveParticipantCount(leaderboardResult.value.totalParticipants);
        setLeaderboardError(null);
      } else {
        setLeaderboardError("Active participant count is unavailable.");
      }
    } catch {
      router.replace("/portal/login");
    } finally {
      setLoading(false);
    }
  }, [router]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  useEffect(() => {
    const updateTime = () => setCurrentTime(Date.now());
    updateTime();
    const intervalId = window.setInterval(updateTime, 60_000);
    return () => window.clearInterval(intervalId);
  }, []);

  useEffect(() => {
    if (!activeQuiz) return;
    const updateTime = () => setQuizNow(Date.now());
    updateTime();
    const intervalId = window.setInterval(updateTime, 1000);
    return () => window.clearInterval(intervalId);
  }, [activeQuiz]);

  const handleLogout = async () => {
    try {
      await fetch("/api/participant/logout", { method: "POST" });
    } finally {
      router.push("/portal/login");
    }
  };

  const handleInputChange = (taskId: string, field: "driveLink" | "notes", value: string) => {
    setFormInputs((prev) => ({
      ...prev,
      [taskId]: {
        driveLink: field === "driveLink" ? value : prev[taskId]?.driveLink || "",
        notes: field === "notes" ? value : prev[taskId]?.notes || "",
        error: undefined,
      },
    }));
  };

  const handleStartQuiz = async (taskId: string) => {
    if (!hasWarnedAboutQuiz) {
      const confirmed = window.confirm(
        "This quiz allows one attempt and has a timer. Once started, the timer cannot be paused. Start the quiz now?",
      );
      if (!confirmed) return;
      setHasWarnedAboutQuiz(true);
    }

    setQuizLoadingTaskId(taskId);
    setQuizErrors((previous) => ({ ...previous, [taskId]: "" }));
    try {
      const response = await fetch(`/api/participant/quizzes/${encodeURIComponent(taskId)}`, {
        cache: "no-store",
      });
      const body = await response.json();
      if (!response.ok) {
        throw new Error(body.error?.message || "Unable to start this quiz.");
      }

      const quiz = body.quiz as QuizDetail | undefined;
      const startedAt = typeof body.startedAt === "string" ? body.startedAt : "";
      const expiresAt = typeof body.expiresAt === "string" ? Date.parse(body.expiresAt) : Number.NaN;
      if (
        !quiz ||
        !Array.isArray(quiz.questions) ||
        !Number.isFinite(quiz.durationMinutes) ||
        quiz.durationMinutes <= 0 ||
        !startedAt ||
        Number.isNaN(Date.parse(startedAt)) ||
        !Number.isFinite(expiresAt)
      ) {
        throw new Error("The quiz response is incomplete. Please contact the program team.");
      }

      setActiveQuiz({
        taskId,
        quiz,
        startedAt,
        expiresAt,
        answers: Object.fromEntries(quiz.questions.map((question) => [question.id, []])),
      });
    } catch (error) {
      setQuizErrors((previous) => ({
        ...previous,
        [taskId]: error instanceof Error ? error.message : "Unable to start this quiz.",
      }));
    } finally {
      setQuizLoadingTaskId(null);
    }
  };

  const handleQuizAnswerChange = (questionId: string, optionIndex: number, checked: boolean) => {
    setActiveQuiz((previous) => {
      if (!previous) return previous;
      const selected = previous.answers[questionId] ?? [];
      const nextSelected = checked
        ? [...new Set([...selected, optionIndex])]
        : selected.filter((index) => index !== optionIndex);
      return {
        ...previous,
        answers: {
          ...previous.answers,
          [questionId]: nextSelected.sort((left, right) => left - right),
        },
      };
    });
  };

  const handleSubmitQuiz = useCallback(async (quizSession: ActiveQuiz) => {
    if (quizSubmissionInProgress.current || !participant) return;
    quizSubmissionInProgress.current = true;
    setQuizSubmittingTaskId(quizSession.taskId);
    setQuizErrors((previous) => ({ ...previous, [quizSession.taskId]: "" }));

    try {
      const response = await fetch(
        `/api/participant/quizzes/${encodeURIComponent(quizSession.taskId)}/submit`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            participantId: participant.id,
            answers: quizSession.answers,
            startedAt: quizSession.startedAt,
          }),
        },
      );
      const body = await response.json();
      if (!response.ok) {
        throw new Error(body.error?.message || "Quiz submission failed.");
      }

      const result: QuizResult = {
        completed: true,
        score: body.score,
        maxQuizPoints: body.maxPoints,
        correctCount: body.correctCount,
        totalQuestions: body.totalQuestions,
        submittedAt: new Date().toISOString(),
      };
      setQuizResults((previous) => ({ ...previous, [quizSession.taskId]: result }));
      setActiveQuiz(null);
      await loadData();
    } catch (error) {
      setQuizErrors((previous) => ({
        ...previous,
        [quizSession.taskId]: error instanceof Error ? error.message : "Quiz submission failed.",
      }));
    } finally {
      quizSubmissionInProgress.current = false;
      setQuizSubmittingTaskId(null);
    }
  }, [loadData, participant]);

  useEffect(() => {
    if (activeQuiz && quizNow !== null && quizNow >= activeQuiz.expiresAt) {
      void handleSubmitQuiz(activeQuiz);
    }
  }, [activeQuiz, handleSubmitQuiz, quizNow]);

  const handleSubmitProof = async (taskView: ParticipantTaskView) => {
    const input = formInputs[taskView.task.id] || { driveLink: "", notes: "" };
    const link = input.driveLink.trim();
    const isPreDeadlineEdit =
      editingProofTaskId === taskView.task.id &&
      taskView.submission?.status === "pending_review";

    if (!link) {
      setFormInputs((prev) => ({
        ...prev,
        [taskView.task.id]: { ...input, error: "Please enter a valid HTTPS Google Drive, Docs, or Photos link." },
      }));
      return;
    }

    const driveValidation = validateAndExtractDriveKey(link);
    if (!driveValidation.isValid) {
      setFormInputs((prev) => ({
        ...prev,
        [taskView.task.id]: {
          ...input,
          error: driveValidation.error ?? "Enter a valid HTTPS Google Drive, Docs, or Photos link.",
        },
      }));
      return;
    }

    setSubmittingTaskId(taskView.task.id);

    try {
      if (
        taskView.submission &&
        (taskView.submission.status === "needs_changes" || isPreDeadlineEdit)
      ) {
        const res = await fetch(`/api/submissions/${taskView.submission.id}/resubmit`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            participantId: participant?.id,
            driveLink: link,
            notes: input.notes.trim() || undefined,
            expectedRev: taskView.submission.rev,
            requestId: crypto.randomUUID(),
          }),
        });

        const body = await res.json();
        if (!res.ok) {
          throw new Error(body.error?.message || "Resubmission failed.");
        }

        setFormInputs((prev) => ({
          ...prev,
          [taskView.task.id]: {
            driveLink: "",
            notes: "",
            success: isPreDeadlineEdit
              ? "Proof link updated successfully. Your submission remains under review."
              : `Resubmission v${body.versionNo} successful! Your changes are now under review.`,
          },
        }));
      } else {
        // First submission flow
        const res = await fetch("/api/submissions", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            taskId: taskView.task.id,
            participantId: participant?.id,
            driveLink: link,
            notes: input.notes.trim() || undefined,
            requestId: crypto.randomUUID(),
          }),
        });

        const body = await res.json();
        if (!res.ok) {
          throw new Error(body.error?.message || "Submission failed.");
        }

        setFormInputs((prev) => ({
          ...prev,
          [taskView.task.id]: {
            driveLink: "",
            notes: "",
            success: "Task proof submitted successfully! Reviewers will evaluate your work.",
          },
        }));
      }

      if (isPreDeadlineEdit) setEditingProofTaskId(null);
      setSubmittingTaskId(null);

      // Refresh dashboard data in the background after submission succeeds
      void loadData();
    } catch (err) {
      setFormInputs((prev) => ({
        ...prev,
        [taskView.task.id]: {
          ...input,
          error: err instanceof Error ? err.message : "Failed to submit. Please try again.",
        },
      }));
    } finally {
      setSubmittingTaskId(null);
    }
  };

  const filteredTasks = useMemo(() => {
    return tasks.filter((t) => {
      const status = t.submission?.status || "missing";
      if (activeTab === "action") {
        return status === "missing" || status === "needs_changes";
      }
      if (activeTab === "review") {
        return status === "pending_review";
      }
      if (activeTab === "completed") {
        return status === "approved" || status === "rejected";
      }
      return true;
    });
  }, [tasks, activeTab]);

  const displayRank = scoreBreakdown?.rank ?? participant?.rank ?? null;
  const displayPoints = scoreBreakdown?.totalPoints ?? participant?.totalPoints ?? 0;
  const tier = useMemo(
    () => resolveTier(displayRank, activeParticipantCount),
    [displayRank, activeParticipantCount],
  );

  if (loading || !participant) {
    return (
      <div className={styles.authPage}>
        <ECellLogoMark variant="badge" loading priority />
        <p style={{ color: "#9ca3af", fontSize: 14 }}>Loading your ambassador dashboard...</p>
      </div>
    );
  }

  return (
    <div className={styles.container}>
      {/* Top Sticky Navigation */}
      <nav className={styles.navBar}>
        <Link href="/" className={styles.navBrand}>
          <ECellLogoMark variant="nav" priority />
          <div>
            <span className={styles.navBrandText}>Campus Ambassador Portal</span>
            <span className={styles.navBrandSub}>/ Earth-616</span>
          </div>
        </Link>

        <div className={styles.navProfile}>
          <div className={styles.profilePill}>
            <span style={{ color: "#fbbf24", fontWeight: 700 }}>{participant.name}</span>
            <span style={{ color: "#6b7280" }}>•</span>
            <span style={{ color: "#9ca3af" }}>{participant.college}</span>
            <span style={{ color: "#6b7280" }}>•</span>
            <span style={{ color: "#d1d5db", fontFamily: "monospace" }}>{participant.rollNumber}</span>
          </div>

          <Link href="/#leaderboard" className={styles.buttonSecondary} style={{ padding: "8px 12px", fontSize: 12 }}>
            Public Leaderboard ↗
          </Link>

          <button
            type="button"
            className={styles.buttonDanger}
            onClick={() => void handleLogout()}
            style={{ padding: "8px 14px", fontSize: 12 }}
          >
            Log Out
          </button>
        </div>
      </nav>

      {/* Main Container */}
      <main className={styles.mainContent}>
        {(scoreBreakdown?.isLeaderboardFrozen ??
          (leaderboardState?.status === "frozen" || leaderboardState?.status === "final")) && (
          <div className={styles.leaderboardFrozenBanner} role="status">
            <strong>Leaderboard frozen</strong>
            <span>
              {leaderboardState?.frozenAt
                ? `Leaderboard frozen on ${formatIST(leaderboardState.frozenAt)} IST. Your displayed rank and points reflect the frozen results.`
                : "Your displayed rank and points reflect the frozen results."}
            </span>
          </div>
        )}

        {/* Hero Stats Grid */}
        <section className={styles.statsGrid}>
          <div className={styles.statCard}>
            <span className={styles.statLabel}>Total Points</span>
            <span className={styles.statValue} style={{ color: "#e5ca7e" }}>
              {displayPoints}
            </span>
            <span className={styles.statMeta}>Cumulative score across all approved missions</span>
          </div>

          <div className={styles.statCard}>
            <span className={styles.statLabel}>Leaderboard Rank</span>
            <span className={styles.statValue}>
              {displayRank ? `#${displayRank}` : "Unranked"}
            </span>
            <span className={styles.statMeta}>Standard competition ranking (ties share rank)</span>
          </div>

          <div className={styles.statCard}>
            <span className={styles.statLabel}>Ambassador Tier</span>
            <div style={{ marginTop: 6 }}>
              {tier ? (
                <span
                  className={`${styles.tierBadge} ${
                    tier === "legend"
                      ? styles.tierLegend
                      : tier === "avenger"
                      ? styles.tierAvenger
                      : tier === "defender"
                      ? styles.tierDefender
                      : styles.tierRecruit
                  }`}
                >
                  ✦ {tier.toUpperCase()}
                </span>
              ) : (
                <span className={styles.statValue}>—</span>
              )}
            </div>
            <span className={styles.statMeta} style={{ marginTop: 6 }}>
              {!tier
                ? leaderboardError || "Active participant count unavailable"
                : tier === "legend"
                ? "Top 5% Tier Elite"
                : tier === "avenger"
                ? "Top 20% Competitive"
                : tier === "defender"
                ? "Top 50% Active"
                : "Recruit Ambassador"}
            </span>
          </div>

          <div className={styles.statCard}>
            <span className={styles.statLabel}>Missions Completed</span>
            {missionsReleased ? (
              <>
                <span className={styles.statValue} style={{ color: "#86efac" }}>
                  {tasks.filter((t) => t.submission?.status === "approved").length}
                  <span style={{ fontSize: 16, color: "#6b7280", fontWeight: 400 }}> / {tasks.length}</span>
                </span>
                <span className={styles.statMeta}>
                  {tasks.filter((t) => t.submission?.status === "needs_changes").length} need attention
                </span>
              </>
            ) : (
              <>
                <span className={styles.statValue} style={{ color: "#e5ca7e" }}>
                  —
                </span>
                <span className={styles.statMeta}>Coming {MISSIONS_RELEASE_LABEL}</span>
              </>
            )}
          </div>
        </section>

        {scoreBreakdownError && (
          <p className={styles.scoreBreakdownError} role="alert">{scoreBreakdownError}</p>
        )}
        {scoreBreakdown && (
          <section className={styles.scoreBreakdownSection} aria-labelledby="score-breakdown-heading">
            <div className={styles.scoreBreakdownHeading}>
              <div>
                <h2 id="score-breakdown-heading">My Score Breakdown</h2>
                <p>Task points, late penalties, and reviewer feedback.</p>
              </div>
              <strong>{scoreBreakdown.totalPoints} total points</strong>
            </div>
            {scoreBreakdown.tasks.length > 0 ? (
              <div className={styles.scoreBreakdownTableWrap}>
                <table className={styles.scoreBreakdownTable}>
                  <thead>
                    <tr>
                      <th scope="col">Task</th>
                      <th scope="col">Max</th>
                      <th scope="col">Awarded</th>
                      <th scope="col">Late by</th>
                      <th scope="col">Penalty</th>
                      <th scope="col">Final</th>
                      <th scope="col">Status / Feedback</th>
                    </tr>
                  </thead>
                  <tbody>
                    {scoreBreakdown.tasks.map((task) => (
                      <tr key={task.taskId}>
                        <th scope="row">{task.taskTitle}</th>
                        <td>{task.maxPoints}</td>
                        <td>{task.pointsAwarded ?? "—"}</td>
                        <td>{task.lateDays > 0 ? `${task.lateDays}d` : "—"}</td>
                        <td><span title={task.penaltyReason}>{task.penaltyCalculation}</span></td>
                        <td>{task.finalPoints}</td>
                        <td>
                          <strong>{task.reviewStatus.replace(/_/g, " ")}</strong>
                          {task.feedback && <small>{task.feedback}</small>}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className={styles.statMeta}>Your task score details will appear here after missions are assigned.</p>
            )}
          </section>
        )}

        {/* Missions Section */}
        <section style={{ display: "flex", flexDirection: "column", gap: 20 }}>
          <div className={styles.sectionHeader}>
            <div>
              <h2 className={styles.sectionTitle}>Program Missions & Submissions</h2>
              <p style={{ margin: "4px 0 0", color: "#9ca3af", fontSize: 13 }}>
                {missionsReleased
                  ? "Review assigned tasks, deadlines, late penalty policies, and reviewer feedback."
                  : "Assigned tasks, deadlines, and submissions will appear here once missions go live."}
              </p>
            </div>

            {missionsReleased && (
              <div className={styles.filterTabs}>
                <button
                  type="button"
                  className={`${styles.filterTab} ${activeTab === "all" ? styles.active : ""}`}
                  onClick={() => setActiveTab("all")}
                >
                  All ({tasks.length})
                </button>
                <button
                  type="button"
                  className={`${styles.filterTab} ${activeTab === "action" ? styles.active : ""}`}
                  onClick={() => setActiveTab("action")}
                >
                  Action Needed ({tasks.filter((t) => !t.submission || t.submission.status === "needs_changes").length})
                </button>
                <button
                  type="button"
                  className={`${styles.filterTab} ${activeTab === "review" ? styles.active : ""}`}
                  onClick={() => setActiveTab("review")}
                >
                  Under Review ({tasks.filter((t) => t.submission?.status === "pending_review").length})
                </button>
                <button
                  type="button"
                  className={`${styles.filterTab} ${activeTab === "completed" ? styles.active : ""}`}
                  onClick={() => setActiveTab("completed")}
                >
                  Completed ({tasks.filter((t) => t.submission?.status === "approved" || t.submission?.status === "rejected").length})
                </button>
              </div>
            )}
          </div>

          {!missionsReleased ? (
            <div className={styles.comingSoonCard}>
              <span className={styles.comingSoonBadge}>✦ COMING SOON</span>
              <h3 className={styles.comingSoonTitle}>Coming {MISSIONS_RELEASE_LABEL}</h3>
              <p className={styles.comingSoonText}>
                Program missions, deadlines, and submission links will automatically unlock here on {MISSIONS_RELEASE_LABEL}. Check back then to start completing tasks and earning points.
              </p>
            </div>
          ) : filteredTasks.length === 0 ? (
            <div style={{ textAlign: "center", padding: "48px 20px", color: "#6b7280" }}>
              No missions found in this category.
            </div>
          ) : (
            <div className={styles.missionList}>
              {filteredTasks.map((t) => {
                const sub = t.submission;
                const input = formInputs[t.task.id] || { driveLink: "", notes: "" };
                const isSubmitting = submittingTaskId === t.task.id;
                const quizAttempt = quizResults[t.task.id] ?? t.quizAttempt;
                const activeQuizForTask = activeQuiz?.taskId === t.task.id ? activeQuiz : null;
                const deadline = sub?.effectiveDeadline || t.task.deadline;

                const status = sub?.status || "missing";
                const isApproved = status === "approved";
                const isNeedsChanges = status === "needs_changes";
                const isRejected = status === "rejected";
                const isPending = status === "pending_review";
                const deadlineAt = Date.parse(deadline);
                const canEditExistingProof =
                  isPending &&
                  Boolean(sub?.driveLink) &&
                  currentTime !== null &&
                  !Number.isNaN(deadlineAt) &&
                  currentTime <= deadlineAt;
                const isEditingExistingProof =
                  editingProofTaskId === t.task.id && canEditExistingProof;
                const canSubmitProof =
                  t.canSubmit ||
                  t.canResubmit ||
                  isEditingExistingProof ||
                  (t.task.type === "both" &&
                    !sub?.driveLink &&
                    !t.timing.isLocked &&
                    !isApproved &&
                    !isRejected);

                return (
                  <div key={t.task.id} className={styles.missionCard}>
                    {/* Header */}
                    <div className={styles.missionHeader}>
                      <div className={styles.missionTitleGroup}>
                        <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
                          <h3 className={styles.missionTitle}>{t.task.title}</h3>
                          <span
                            style={{
                              background: "rgba(212, 173, 97, 0.12)",
                              border: "1px solid rgba(212, 173, 97, 0.3)",
                              padding: "2px 8px",
                              borderRadius: 6,
                              fontSize: 11,
                              fontWeight: 700,
                              color: "#e5ca7e",
                              textTransform: "uppercase",
                            }}
                          >
                            {t.task.type === "proof_link" ? "Proof Link" : t.task.type === "quiz" ? "Auto-scored Quiz" : "Hybrid Task"}
                          </span>
                          <span className={t.task.isMandatory === false ? styles.optionalTaskBadge : styles.mandatoryTaskBadge}>
                            {t.task.isMandatory === false ? "Optional" : "Mandatory"}
                          </span>
                          <span style={{ fontSize: 13, color: "#9ca3af" }}>Max: <strong>{t.task.maxPoints} pts</strong></span>
                        </div>

                        {t.task.description && (
                          <p className={styles.missionDescription}>{t.task.description}</p>
                        )}

                        <div className={styles.missionMetaRow}>
                          <span className={styles.metaItem}>
                            📅 Deadline (IST): <strong style={{ color: "#d1d5db" }}>{formatIST(deadline)}</strong>
                            <span className={styles.deadlineCountdown}>{formatDeadlineCountdown(deadline, currentTime)}</span>
                          </span>
                          <span>•</span>
                          <span className={styles.metaItem}>
                            ⏳ Grace Period: {t.task.graceMinutes}m
                          </span>
                          <span>•</span>
                          <span className={styles.metaItem}>
                            📉 Penalty Rate: {t.task.penaltyRate}%/day (max {t.task.penaltyCap}%)
                          </span>
                        </div>
                      </div>

                      {/* Status Badges */}
                      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                        {isApproved && <span className={`${styles.statusBadge} ${styles.statusApproved}`}>✓ Approved</span>}
                        {isPending && <span className={`${styles.statusBadge} ${styles.statusPending}`}>⏳ Under Review</span>}
                        {isNeedsChanges && <span className={`${styles.statusBadge} ${styles.statusNeedsChanges}`}>⚠ Needs Changes</span>}
                        {isRejected && <span className={`${styles.statusBadge} ${styles.statusRejected}`}>✕ Rejected</span>}
                        {status === "missing" && <span className={`${styles.statusBadge} ${styles.statusMissing}`}>Not Submitted</span>}

                        {t.timing.isLocked ? (
                          <span style={{ fontSize: 11, color: "#ef4444", fontWeight: 700, padding: "4px 8px", background: "rgba(239, 68, 68, 0.1)", borderRadius: 6 }}>
                            Cutoff Passed
                          </span>
                        ) : t.timing.isLate ? (
                          <span style={{ fontSize: 11, color: "#f59e0b", fontWeight: 700, padding: "4px 8px", background: "rgba(245, 158, 11, 0.1)", borderRadius: 6 }}>
                            Late: -{t.timing.penaltyPercent}%
                          </span>
                        ) : (
                          <span style={{ fontSize: 11, color: "#10b981", fontWeight: 700, padding: "4px 8px", background: "rgba(16, 185, 129, 0.1)", borderRadius: 6 }}>
                            On Time
                          </span>
                        )}
                      </div>
                    </div>

                    {t.task.type !== "proof_link" && (
                      <section className={styles.quizStep} aria-label="Quiz task">
                        <div className={styles.quizStepHeading}>
                          <strong>Step 1: Complete the Quiz</strong>
                          {quizAttempt?.completed && <span className={styles.quizCompletedBadge}>Completed</span>}
                        </div>
                        {quizAttempt?.completed ? (
                          <div className={styles.quizResult} role="status">
                            <strong>Score: {quizAttempt.score} / {quizAttempt.maxQuizPoints} pts</strong>
                            {typeof quizAttempt.correctCount === "number" && typeof quizAttempt.totalQuestions === "number"
                              ? <span>Correct: {quizAttempt.correctCount} / {quizAttempt.totalQuestions}</span>
                              : <span>Quiz submitted. Correct-answer summary is not available.</span>}
                            <small>Submitted {formatIST(quizAttempt.submittedAt)} IST</small>
                          </div>
                        ) : (
                          <>
                            <p className={styles.quizStepDescription}>
                              Complete the in-site, timed quiz. Your selections are saved as one attempt.
                            </p>
                            {quizErrors[t.task.id] && (
                              <p className={styles.quizError} role="alert">{quizErrors[t.task.id]}</p>
                            )}
                            {activeQuizForTask ? (
                              <div className={styles.quizRunner}>
                                <div className={styles.quizRunnerHeader}>
                                  <div>
                                    <h4>{activeQuizForTask.quiz.title}</h4>
                                    {activeQuizForTask.quiz.description && <p>{activeQuizForTask.quiz.description}</p>}
                                  </div>
                                  <div className={styles.quizTimer} role="timer" aria-live="off">
                                    Time left: {formatQuizTime(activeQuizForTask.expiresAt - (quizNow ?? Date.now()))}
                                  </div>
                                </div>
                                <p className={styles.quizInstructions}>
                                  Select every correct option for each question. The quiz submits automatically when the timer ends.
                                </p>
                                {activeQuizForTask.quiz.questions.map((question, questionIndex) => (
                                  <fieldset className={styles.quizQuestion} key={question.id}>
                                    <legend>
                                      <span>Question {questionIndex + 1}</span>
                                      <strong>{question.points} pts</strong>
                                    </legend>
                                    <p>{question.question}</p>
                                    <div className={styles.quizOptions}>
                                      {question.options.map((option, optionIndex) => (
                                        <label key={`${question.id}-${optionIndex}`}>
                                          <input
                                            type="checkbox"
                                            checked={(activeQuizForTask.answers[question.id] ?? []).includes(optionIndex)}
                                            onChange={(event) => handleQuizAnswerChange(question.id, optionIndex, event.target.checked)}
                                            disabled={quizSubmittingTaskId === t.task.id}
                                          />
                                          <span>{option}</span>
                                        </label>
                                      ))}
                                    </div>
                                  </fieldset>
                                ))}
                                <button
                                  type="button"
                                  className={styles.buttonPrimary}
                                  onClick={() => void handleSubmitQuiz(activeQuizForTask)}
                                  disabled={quizSubmittingTaskId === t.task.id}
                                >
                                  {quizSubmittingTaskId === t.task.id ? "Submitting Quiz..." : "Submit Quiz"}
                                </button>
                              </div>
                            ) : (
                              <button
                                type="button"
                                className={styles.buttonPrimary}
                                onClick={() => void handleStartQuiz(t.task.id)}
                                disabled={
                                  quizLoadingTaskId === t.task.id ||
                                  t.timing.isLocked ||
                                  (activeQuiz !== null && activeQuiz.taskId !== t.task.id)
                                }
                              >
                                {quizLoadingTaskId === t.task.id
                                  ? "Loading Quiz..."
                                  : t.timing.isLocked
                                  ? "Quiz cutoff passed"
                                  : "Start Quiz"}
                              </button>
                            )}
                          </>
                        )}
                      </section>
                    )}

                    {/* Needs Changes Alert Box */}
                    {isNeedsChanges && (
                      <div className={styles.feedbackBox}>
                        <span className={styles.feedbackTitle}>
                          ⚠ Action Required: Reviewer Requested Changes
                        </span>
                        <p className={styles.feedbackText}>
                          &ldquo;{sub?.reviewerFeedback || "Please review and update your submission proof."}&rdquo;
                        </p>
                        {sub?.correctionDeadline && (
                          <span style={{ fontSize: 12, color: "#fdba74", marginTop: 4 }}>
                            ⏰ Correction Window Closes: <strong>{formatIST(sub.correctionDeadline)}</strong>
                          </span>
                        )}
                        <span style={{ fontSize: 11, color: "#9ca3af", marginTop: 2 }}>
                          Rule 6 Invariance: Resubmission does not reset or add to your original submission penalty.
                        </span>
                      </div>
                    )}

                    {/* Rejected Box */}
                    {isRejected && (
                      <div className={styles.errorBanner}>
                        <strong>Submission Rejected:</strong> &ldquo;{sub?.reviewerFeedback || "Did not meet submission criteria."}&rdquo;
                        <span style={{ display: "block", fontSize: 11, marginTop: 4, color: "#fca5a5" }}>
                          Final Points: 0 pts. Contact an admin if you believe this was in error.
                        </span>
                      </div>
                    )}

                    {/* Approved Box */}
                    {isApproved && (
                      <div className={styles.successBanner}>
                        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 12 }}>
                          <div>
                            <strong>Mission Complete!</strong> Awarded: <strong>{sub?.pointsAwarded} pts</strong>
                            {Number(sub?.penaltyApplied) > 0 && (
                              <span style={{ color: "#f87171", marginLeft: 8 }}>
                                (-{sub?.penaltyApplied} pts late penalty)
                              </span>
                            )}
                          </div>
                          <div style={{ fontSize: 16, fontWeight: 900, color: "#86efac" }}>
                            +{sub?.finalPoints} Net Points
                          </div>
                        </div>
                      </div>
                    )}

                    {/* Pending Review Notice */}
                    {isPending && (
                      <div className={styles.infoBanner}>
                        Your submission (version {sub?.versionNo}) is in the reviewer queue. You will receive points and feedback once evaluated.
                        {input.success && <p className={styles.successBanner} role="status">{input.success}</p>}
                        {sub?.driveLink && (
                          <div style={{ marginTop: 6, fontSize: 12 }}>
                            Proof link: <a href={sub.driveLink} target="_blank" rel="noopener noreferrer" style={{ color: "#93c5fd", textDecoration: "underline" }}>{sub.driveLink}</a>
                          </div>
                        )}
                        {canEditExistingProof && (
                          <button
                            type="button"
                            className={styles.buttonSecondary}
                            onClick={() => {
                              setFormInputs((previous) => ({
                                ...previous,
                                [t.task.id]: {
                                  driveLink: sub?.driveLink ?? "",
                                  notes: sub?.notes ?? "",
                                },
                              }));
                              setEditingProofTaskId(t.task.id);
                            }}
                            style={{ marginTop: 10, width: "auto" }}
                          >
                            Edit proof before deadline
                          </button>
                        )}
                      </div>
                    )}

                    {t.task.type === "both" && (
                      <section className={styles.quizStep} aria-label="Proof link task">
                        <div className={styles.quizStepHeading}>
                          <strong>Step 2: Submit Google Drive Proof</strong>
                          {sub?.driveLink && <span className={styles.quizCompletedBadge}>Proof submitted</span>}
                        </div>
                        <p className={styles.quizStepDescription}>
                          Submit the proof link independently of the quiz. Completing either step does not block the other.
                        </p>
                      </section>
                    )}

                    {/* Submission / Resubmission Form */}
                    {canSubmitProof && (
                      <div className={styles.submitForm}>
                        <div className={styles.submitFormTitle}>
                          <span>
                            {isEditingExistingProof
                              ? "Update Proof Before Deadline"
                              : t.canResubmit
                              ? `Resubmit Proof (Version ${(sub?.versionNo || 1) + 1})`
                              : t.task.type === "both"
                              ? "Step 2: Submit Proof Link"
                              : "Submit Mission Proof"}
                          </span>
                          <span style={{ fontSize: 11, color: "#9ca3af", fontWeight: 400 }}>Public Drive, Docs, or Photos link required</span>
                        </div>

                        {input.error && <div className={styles.errorBanner}>{input.error}</div>}
                        {input.success && <div className={styles.successBanner}>{input.success}</div>}

                        <div className={styles.proofSharingNotice} role="note">
                          Set sharing to &ldquo;Anyone with the link can view&rdquo;. Private links are rejected.
                        </div>

                        <div className={styles.formGroup}>
                          <label className={styles.label} htmlFor={`link-${t.task.id}`}>
                            Google Drive, Docs, or Photos Proof Link *
                          </label>
                          <input
                            id={`link-${t.task.id}`}
                            type="url"
                            className={styles.input}
                            placeholder="https://drive.google.com/file/d/..."
                            value={input.driveLink}
                            onChange={(e) => handleInputChange(t.task.id, "driveLink", e.target.value)}
                            disabled={isSubmitting}
                          />
                        </div>

                        <div className={styles.formGroup}>
                          <label className={styles.label} htmlFor={`notes-${t.task.id}`}>
                            Notes / Context for Reviewer (Optional)
                          </label>
                          <textarea
                            id={`notes-${t.task.id}`}
                            className={styles.textarea}
                            placeholder="Add brief details about your submission, event numbers, or proof description..."
                            value={input.notes}
                            onChange={(e) => handleInputChange(t.task.id, "notes", e.target.value)}
                            disabled={isSubmitting}
                          />
                        </div>

                        <div className={styles.policyPreview}>
                          <span>ℹ️ Live Timing Status:</span>
                          <strong style={{ color: t.timing.isLate ? "#f59e0b" : "#10b981" }}>
                            {t.timing.label}
                          </strong>
                          {t.timing.isLate && (
                            <span>(Estimated penalty: -{t.timing.penaltyPercent}%)</span>
                          )}
                        </div>

                        {isEditingExistingProof && (
                          <p className={styles.quizStepDescription}>
                            Updating your proof before the deadline does not reset your original submission time or late-penalty calculation.
                          </p>
                        )}

                        <button
                          type="button"
                          className={styles.buttonPrimary}
                          onClick={() => void handleSubmitProof(t)}
                          disabled={isSubmitting}
                          style={{ alignSelf: "flex-start", width: "auto", minWidth: 180 }}
                        >
                          {isSubmitting
                            ? isEditingExistingProof
                              ? "Updating Proof..."
                              : "Submitting Proof..."
                            : t.canResubmit
                            ? `Submit Version ${(sub?.versionNo || 1) + 1} →`
                            : isEditingExistingProof
                            ? "Save Updated Proof →"
                            : "Submit Proof Link →"}
                        </button>
                        {isEditingExistingProof && (
                          <button
                            type="button"
                            className={styles.buttonSecondary}
                            onClick={() => setEditingProofTaskId(null)}
                            disabled={isSubmitting}
                            style={{ alignSelf: "flex-start", width: "auto" }}
                          >
                            Cancel edit
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </main>
    </div>
  );
}

