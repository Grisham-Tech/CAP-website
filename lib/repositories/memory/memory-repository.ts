import { AsyncLocalStorage } from "node:async_hooks";
import { calculateFinalScore, calculateSubmissionPenalty, describePenalty } from "@/lib/review-engine/penalty-calculator";
import { validateAndExtractDriveKey } from "@/lib/admin/validation";
import {
  buildQuizSummary,
  getQuizMaxPoints,
  matchesAssignedTo,
  QUIZ_TIMER_BUFFER_MS,
  sanitizeQuizQuestion,
  scoreQuizAttempt,
} from "@/lib/admin/quiz-utils";
import { ApiError } from "@/lib/admin/auth";
import type { AdminUser, Participant, QueueRow, Submission, Task } from "@/lib/admin/types";
import { getPrdSeedData } from "@/lib/repositories/seed/prd-seed";
import type {
  AnnouncementItem,
  AuditLogEntry,
  BenefitItem,
  BulkApproveItemResult,
  BulkApproveParams,
  BulkApproveResult,
  CreateParticipantParams,
  CreateScoreAdjustmentParams,
  CreateTaskParams,
  DecideParams,
  ExtensionItem,
  FaqItem,
  GrantExtensionParams,
  GrantExtensionResult,
  ImportParticipantRow,
  ImportParticipantsResult,
  LeaderboardEntry,
  LeaderboardResult,
  LeaderboardStateInfo,
  ListAuditLogsQuery,
  ListAuditLogsResult,
  ListParticipantsQuery,
  ListParticipantsResult,
  MilestoneItem,
  ParticipantDetail,
  ProgramInfoItem,
  PublicContent,
  QuizAttemptSummary,
  QuizDetail,
  QuizSummary,
  ListSubmissionsQuery,
  ListSubmissionsResult,
  ParticipantTaskView,
  RegisterParticipantInput,
  ResubmitParams,
  RetroactiveSubmissionImpact,
  RetroactiveTaskApplyResult,
  RetroactiveTaskPatch,
  RetroactiveTaskPreview,
  ReviseDecisionParams,
  RevokeExtensionResult,
  SaveQuizParams,
  ScoreAdjustmentDetail,
  SubmissionDetail,
  SubmissionsRepository,
  SubmitParams,
  SubmitQuizParams,
  SubmitQuizResult,
  TaskReport,
  TaskReportQuery,
  TestimonialItem,
} from "@/lib/repositories/types";

interface MemoryExtension {
  id: string;
  taskId: string;
  participantId: string;
  originalDeadline: string;
  newDeadline: string;
  reason: string;
  groupLabel?: string | null;
  grantedBy: string;
  grantedAt: string;
  revokedAt?: string | null;
  revokedBy?: string | null;
}

export class MemoryRepository implements SubmissionsRepository {
  private tasks!: Task[];
  private taskAssignments: Array<{ taskId: string; participantId: string; effectiveDeadlineAt: string }> = [];
  private adminUsers!: AdminUser[];
  private colleges!: string[];
  private participants!: ReturnType<typeof getPrdSeedData>["participants"];
  private submissions!: Submission[];
  private extensions: MemoryExtension[] = [];
  private scoreAdjustments: ScoreAdjustmentDetail[] = [];
  private quizzes: QuizDetail[] = [];
  private quizResponses: Array<{ id: string; quizId: string; taskId: string; participantId: string; answers: Record<string, number[] | number>; score: number; startedAt: string; submittedAt: string; isCompleted: boolean }> = [];
  private faqs: FaqItem[] = [];
  private benefits: BenefitItem[] = [];
  private programInfo: Record<string, ProgramInfoItem> = {};
  private milestones: MilestoneItem[] = [];
  private testimonials: TestimonialItem[] = [];
  private announcements: AnnouncementItem[] = [];
  private deletedParticipantIds = new Set<string>();
  private leaderboardState: LeaderboardStateInfo & { publishedSnapshot: LeaderboardEntry[] | null } = {
    status: "live",
    frozenAt: null,
    frozenBy: null,
    frozenByName: null,
    unfrozenAt: null,
    reason: null,
    resultsAnnouncedAt: null,
    publishedSnapshot: null,
  };
  private mutex: Promise<void> = Promise.resolve();
  private lockStorage = new AsyncLocalStorage<boolean>();

  constructor(seedData: ReturnType<typeof getPrdSeedData> = getPrdSeedData()) {
    this.seedSync(seedData);
  }

  public seedSync(seed: ReturnType<typeof getPrdSeedData> = getPrdSeedData()): void {
    this.tasks = seed.tasks;
    this.taskAssignments = seed.taskAssignments.map((assignment) => ({ ...assignment }));
    this.adminUsers = seed.adminUsers;
    this.colleges = seed.colleges;
    this.participants = seed.participants;
    this.submissions = seed.submissions;
    this.extensions = [];
    this.scoreAdjustments = [];
    this.deletedParticipantIds = new Set<string>();
    this.quizzes = [
      {
        id: "quiz-1",
        taskId: "task-quiz",
        title: "Quiz 2: Entrepreneurship",
        description: "Test your knowledge on startup fundamentals and campus outreach.",
        durationMinutes: 15,
        questions: [
          {
            id: "q1",
            question: "What is the primary role of a Campus Ambassador?",
            options: ["Campus outreach and leadership", "Taking classes", "Filing taxes", "Campus security"],
            points: 25,
            correctOptionIndices: [0],
          },
          {
            id: "q2",
            question: "How are task proofs submitted in CAP?",
            options: ["Public Google Drive link", "Uploading files to server", "Via WhatsApp", "Paper printout"],
            points: 25,
            correctOptionIndices: [0],
          },
        ],
        createdAt: new Date().toISOString(),
      },
    ];
    this.quizResponses = [];
    this.faqs = [
      {
        id: "faq-1",
        group: "about",
        question: "What is the Campus Ambassador Program?",
        answer: "Students represent the organisation on campus, complete missions (promotion, content, events, quizzes) and earn points that decide their place on a live leaderboard.",
        displayOrder: 1,
        status: "published",
        requiresConfirmation: false,
        updatedAt: new Date().toISOString(),
      },
      {
        id: "faq-2",
        group: "about",
        question: "Who is eligible to apply?",
        answer: "Eligibility will be announced by the CAP team.",
        displayOrder: 2,
        status: "published",
        requiresConfirmation: true,
        updatedAt: new Date().toISOString(),
      },
    ];
    this.benefits = [
      {
        id: "benefit-1",
        title: "Leadership and event management",
        description: "Opportunities to practise event coordination, teamwork and leadership.",
        icon: "pass",
        tier: "experience",
        displayOrder: 1,
        status: "published",
        requiresConfirmation: false,
      },
    ];
    this.programInfo = {
      duration: { key: "duration", value: "8 weeks (placeholder)", status: "placeholder", updatedAt: new Date().toISOString() },
      hours_per_week: { key: "hours_per_week", value: "~3-4 hrs (placeholder)", status: "placeholder", updatedAt: new Date().toISOString() },
      tasks_per_week: { key: "tasks_per_week", value: "1-2 (placeholder)", status: "placeholder", updatedAt: new Date().toISOString() },
      rewards: { key: "rewards", value: "To be announced", status: "placeholder", updatedAt: new Date().toISOString() },
    };
    this.milestones = [
      { id: "m-1", label: "Registration Opens", phase: "Application", isPeak: false, displayOrder: 1, status: "published" },
      { id: "m-2", label: "Week 1 Missions", phase: "Active", isPeak: true, displayOrder: 2, status: "published" },
    ];
    this.testimonials = [];
    this.announcements = [
      {
        id: "ann-1",
        title: "Welcome to Campus Ambassador Program",
        body: "Applications are opening soon. Stay tuned!",
        status: "published",
        createdAt: new Date().toISOString(),
      },
    ];
    this.leaderboardState = {
      status: "live",
      frozenAt: null,
      frozenBy: null,
      frozenByName: null,
      unfrozenAt: null,
      reason: null,
      resultsAnnouncedAt: null,
      publishedSnapshot: null,
    };
  }

  public async seed(seedData: ReturnType<typeof getPrdSeedData> = getPrdSeedData()): Promise<void> {
    this.seedSync(seedData);
  }

  /** Mirrors Drizzle's behavior: new participants receive the currently live tasks. */
  private assignLiveTasks(participantId: string): void {
    for (const task of this.tasks) {
      if (task.state !== "Live" && task.state !== "Scheduled") continue;
      const exists = this.taskAssignments.some(
        (assignment) => assignment.taskId === task.id && assignment.participantId === participantId
      );
      if (!exists) {
        this.taskAssignments.push({
          taskId: task.id,
          participantId,
          effectiveDeadlineAt: task.deadline,
        });
      }
    }
  }

  private participantStats(participantId: string): { completed: number; late: number } {
    const approved = this.submissions.filter(
      (submission) => submission.participantId === participantId && submission.status === "approved"
    );
    return {
      completed: approved.length,
      late: approved.filter((submission) => submission.isLate).length,
    };
  }

  private async lock<T>(fn: () => T | Promise<T>): Promise<T> {
    if (this.lockStorage.getStore()) {
      return await fn();
    }
    let unlock: () => void;
    const next = new Promise<void>((resolve) => {
      unlock = resolve;
    });
    const prev = this.mutex;
    this.mutex = next;
    await prev;
    try {
      return await this.lockStorage.run(true, () => fn());
    } finally {
      unlock!();
    }
  }

  public async withTransaction<T>(fn: (repo: SubmissionsRepository) => Promise<T>): Promise<T> {
    return this.lock(async () => {
      const prevSubmissions = JSON.parse(JSON.stringify(this.submissions));
      const prevParticipants = JSON.parse(JSON.stringify(this.participants));
      const prevExtensions = JSON.parse(JSON.stringify(this.extensions));
      try {
        return await fn(this);
      } catch (err) {
        this.submissions = prevSubmissions;
        this.participants = prevParticipants;
        this.extensions = prevExtensions;
        throw err;
      }
    });
  }

  private requesterCanAct(submission: Submission, user?: AdminUser): boolean {
    if (!user) return true;
    return user.role === "super_admin" || !submission.assignedReviewerId || submission.assignedReviewerId === user.id;
  }

  private toRow(
    submission: Submission | undefined,
    participant: (typeof this.participants)[0],
    task: Task,
    user?: AdminUser,
    isDuplicate: boolean = false
  ): QueueRow {
    const sanitizedParticipant = {
      ...participant,
      email: user?.role === "viewer" ? "" : participant.email,
    };
    const quizMax = task.type === "both" ? this.getQuizMaxForTask(task.id) : 0;
    const hybridQuizScore =
      task.type === "both" ? (this.getQuizSummaryForPair(task.id, participant.id)?.score ?? 0) : 0;

    if (!submission) {
      const effectiveTaskMaxPoints =
        task.type === "both" ? Math.max(0, task.maxPoints - quizMax) : task.maxPoints;
      return {
        rowKey: `${task.id}:${participant.id}`,
        id: null,
        participant: sanitizedParticipant,
        task: { ...task, maxPoints: effectiveTaskMaxPoints },
        submittedAt: null,
        versionNo: null,
        rev: null,
        driveLink: null,
        timing: { isLate: false, badge: "Not submitted", label: "Not submitted" },
        rowStatus: "missing",
        pointsAwarded: null,
        penaltyPoints: null,
        penaltyApplied: null,
        finalPoints: task.type === "both" && hybridQuizScore > 0 ? hybridQuizScore : null,
        assignedReviewer: null,
        flags: { duplicateLink: false },
      };
    }
    const effectiveTaskMaxPoints =
      submission.policySnapshot?.maxPoints !== undefined
        ? submission.policySnapshot.maxPoints
        : task.type === "both"
        ? Math.max(0, task.maxPoints - quizMax)
        : task.maxPoints;
    const reviewer = submission.assignedReviewerId
      ? this.adminUsers.find((u) => u.id === submission.assignedReviewerId) ?? null
      : null;
    return {
      rowKey: `${task.id}:${participant.id}`,
      id: submission.id,
      participant: sanitizedParticipant,
      task: { ...task, maxPoints: effectiveTaskMaxPoints },
      submittedAt: submission.submittedAt,
      versionNo: submission.versionNo,
      rev: submission.rev,
      driveLink: submission.driveLink,
      timing: {
        isLate: submission.isLate,
        badge: submission.isLate ? `Late ${submission.penaltyDays}d` : "On time",
        label: submission.isLate ? `Late by ${submission.penaltyDays} day${submission.penaltyDays === 1 ? "" : "s"}` : "On time",
      },
      rowStatus: submission.status,
      pointsAwarded: submission.pointsAwarded,
      penaltyPoints: submission.penaltyPoints,
      penaltyApplied: submission.penaltyApplied,
      finalPoints:
        task.type === "both"
          ? hybridQuizScore + (submission.finalPoints ?? 0)
          : submission.finalPoints,
      assignedReviewer: reviewer && { id: reviewer.id, name: reviewer.name },
      flags: {
        duplicateLink: isDuplicate,
      },
    };
  }

  public async list(query: ListSubmissionsQuery = {}, user?: AdminUser): Promise<ListSubmissionsResult> {
    const selectedTask =
      query.taskId && query.taskId !== "all"
        ? this.tasks.filter((task) => task.id === query.taskId)
        : query.taskId === "all"
          ? this.tasks
          : this.tasks.slice(0, 1);

    // O(1) indexed lookup maps
    const subMap = new Map<string, Submission>();
    const linkCounts = new Map<string, number>();
    for (const sub of this.submissions) {
      subMap.set(`${sub.taskId}:${sub.participantId}`, sub);
      if (sub.linkKey) {
        linkCounts.set(sub.linkKey, (linkCounts.get(sub.linkKey) || 0) + 1);
      }
    }

    let rows = selectedTask.flatMap((task) =>
      this.participants.map((participant) => {
        const sub = subMap.get(`${task.id}:${participant.id}`);
        const isDuplicate = sub ? (linkCounts.get(sub.linkKey) || 0) > 1 : false;
        return this.toRow(sub, participant, task, user, isDuplicate);
      })
    );

    const needle = query.search?.trim().toLowerCase();
    rows = rows.filter(
      (row) =>
        (!query.participantId || row.participant.id === query.participantId) &&
        (!query.college || row.participant.college === query.college) &&
        (!query.reviewerId ||
          (query.reviewerId === "me"
            ? row.assignedReviewer?.id === user?.id
            : query.reviewerId === "unassigned"
              ? !row.assignedReviewer
              : row.assignedReviewer?.id === query.reviewerId)) &&
        (!needle ||
          [
            row.participant.name,
            row.participant.id,
            row.participant.email,
            row.participant.rollNumber,
            row.participant.college,
          ].some((value) => value.toLowerCase().includes(needle)))
    );

    const counts = {
      all: rows.length,
      submitted: rows.filter((row) => row.rowStatus !== "missing").length,
      pending_review: rows.filter((row) => row.rowStatus === "pending_review").length,
      approved: rows.filter((row) => row.rowStatus === "approved").length,
      needs_changes: rows.filter((row) => row.rowStatus === "needs_changes").length,
      rejected: rows.filter((row) => row.rowStatus === "rejected").length,
      late: rows.filter((row) => row.timing.isLate).length,
      missing: rows.filter((row) => row.rowStatus === "missing").length,
    };

    if (query.status && query.status !== "all") {
      rows = rows.filter((row) =>
        query.status === "submitted"
          ? row.rowStatus !== "missing"
          : query.status === "late"
            ? row.timing.isLate
            : row.rowStatus === query.status
      );
    }

    rows.sort(
      (a, b) =>
        Number(!a.submittedAt) - Number(!b.submittedAt) || (b.submittedAt ?? "").localeCompare(a.submittedAt ?? "")
    );

    const pageSize = Math.min(Math.max(Number(query.pageSize) || 50, 1), 200);
    const page = Math.max(Number(query.page) || 1, 1);

    return {
      submissions: rows.slice((page - 1) * pageSize, page * pageSize),
      counts,
      total: rows.length,
      page,
      pageSize,
      filters: {
        tasks: this.tasks,
        reviewers: this.adminUsers.filter((item) => item.role !== "viewer"),
        colleges: this.colleges,
      },
    };
  }

  private getQuizSummaryForPair(taskId: string, participantId: string): QuizSummary | null {
    const resp = this.quizResponses.find(
      (r) => r.taskId === taskId && r.participantId === participantId && r.isCompleted
    );
    if (!resp) return null;
    const quiz = this.quizzes.find((q) => q.id === resp.quizId);
    if (!quiz) return null;
    return buildQuizSummary(quiz.title, quiz.questions, resp.answers, resp.submittedAt);
  }

  private getQuizMaxForTask(taskId: string): number {
    const quiz = this.quizzes.find((q) => q.taskId === taskId);
    if (!quiz) return 0;
    return getQuizMaxPoints(quiz.questions);
  }

  public async getById(id: string, user: AdminUser): Promise<SubmissionDetail> {
    if (id.startsWith("missing:")) {
      const parts = id.split(":");
      const taskId = parts[1];
      const participantId = parts[2];
      const participant = this.participants.find((p) => p.id === participantId);
      const task = this.tasks.find((t) => t.id === taskId);
      if (!participant || !task) throw new ApiError(404, "NOT_FOUND", "Participant or task was not found.");
      const row = this.toRow(undefined, participant, task, user);
      const activeExt = this.extensions.find(
        (e) => e.taskId === task.id && e.participantId === participant.id && !e.revokedAt
      );
      const effectiveDeadline = activeExt ? activeExt.newDeadline : task.deadline;
      const partSubs = this.submissions.filter((s) => s.participantId === participant.id);
      let duplicateFlagsCount = 0;
      let rejectionsCount = 0;
      for (const ps of partSubs) {
        if (ps.status === "rejected") rejectionsCount++;
        if (ps.linkKey && this.submissions.some((o) => o.linkKey === ps.linkKey && o.participantId !== participant.id)) {
          duplicateFlagsCount++;
        }
      }
      const quizSummary = this.getQuizSummaryForPair(task.id, participant.id);
      return {
        ...row,
        finalPoints: quizSummary ? quizSummary.score : row.finalPoints,
        versions: [],
        history: [],
        penaltyExplanation: "No penalty",
        deadlines: { effectiveDeadline, correctionDeadline: null },
        permissions: {
          canDecide: false,
          canClaim: false,
          canRelease: false,
          canReassign: false,
          canReopen: false,
          canRevise: false,
          assignedReviewerName: "Unassigned",
        },
        quizSummary,
        duplicateNotice: null,
        participantStats: { duplicateFlagsCount, rejectionsCount },
      };
    }

    const submission = this.submissions.find((item) => item.id === id);
    if (!submission) throw new ApiError(404, "NOT_FOUND", "Submission was not found.");

    const participant = this.participants.find((item) => item.id === submission.participantId);
    const task = this.tasks.find((item) => item.id === submission.taskId);
    if (!participant || !task) throw new ApiError(404, "NOT_FOUND", "Participant or task was not found.");

    const isDuplicate = this.submissions.some(
      (item) => item.id !== submission.id && item.linkKey === submission.linkKey
    );
    const row = this.toRow(submission, participant, task, user, isDuplicate);
    const reviewer = submission.assignedReviewerId
      ? this.adminUsers.find((item) => item.id === submission.assignedReviewerId)
      : null;

    const activeExt = this.extensions.find(
      (e) => e.taskId === task.id && e.participantId === participant.id && !e.revokedAt
    );
    const effectiveDeadline = activeExt ? activeExt.newDeadline : (submission.effectiveDeadline || task.deadline);

    const versions =
      submission.versions && submission.versions.length > 0
        ? submission.versions
        : [
          {
            versionNo: submission.versionNo,
            driveLink: submission.driveLink,
            submittedAt: submission.submittedAt,
            notes: submission.notes,
          },
        ];

    const policy = submission?.policySnapshot ?? task;
    const effectiveMaxPoints = policy.maxPoints ?? task.maxPoints;
    const effectivePenaltyRate = policy.penaltyRate ?? task.penaltyRate;

    let duplicateNotice: { otherParticipantId: string; otherParticipantName: string } | null = null;
    if (submission && submission.linkKey) {
      const otherSub = this.submissions.find(
        (s) => s.linkKey === submission.linkKey && s.participantId !== participant.id
      );
      if (otherSub) {
        const otherPart = this.participants.find((p) => p.id === otherSub.participantId);
        if (otherPart) {
          duplicateNotice = {
            otherParticipantId: otherPart.id,
            otherParticipantName: otherPart.name,
          };
        }
      }
    }

    const partSubs = this.submissions.filter((s) => s.participantId === participant.id);
    let duplicateFlagsCount = 0;
    let rejectionsCount = 0;
    for (const ps of partSubs) {
      if (ps.status === "rejected") rejectionsCount++;
      if (ps.linkKey && this.submissions.some((o) => o.linkKey === ps.linkKey && o.participantId !== participant.id)) {
        duplicateFlagsCount++;
      }
    }
    const participantStats = { duplicateFlagsCount, rejectionsCount };

    const quizSummary =
      task.type === "quiz" || task.type === "both"
        ? this.getQuizSummaryForPair(task.id, participant.id)
        : null;

    return {
      ...row,
      task: {
        ...row.task,
        maxPoints: effectiveMaxPoints,
        graceMinutes: policy.graceMinutes ?? task.graceMinutes,
        penaltyRate: effectivePenaltyRate,
        penaltyCap: policy.penaltyCap ?? task.penaltyCap,
        cutoffDays: policy.cutoffDays ?? task.cutoffDays,
        correctionWindowDays: policy.correctionWindowDays ?? task.correctionWindowDays,
      },
      versions,
      history: submission.history,
      penaltyExplanation: describePenalty(
        { penaltyPoints: submission.penaltyPoints, penaltyPercent: submission.penaltyPercent },
        effectiveMaxPoints
      ),
      deadlines: { effectiveDeadline, correctionDeadline: submission.correctionDeadline },
      permissions: {
        canDecide:
          task.type !== "quiz" &&
          submission.status === "pending_review" &&
          this.requesterCanAct(submission, user) &&
          user?.role !== "viewer",
        canClaim: !submission.assignedReviewerId && user?.role !== "viewer",
        canRelease:
          Boolean(submission.assignedReviewerId) &&
          (submission.assignedReviewerId === user?.id || user?.role === "super_admin") &&
          user?.role !== "viewer",
        canReassign: user?.role === "super_admin",
        canReopen: submission.status === "rejected" && user?.role === "super_admin",
        canRevise: user?.role === "super_admin" && submission.status !== "pending_review",
        assignedReviewerName: reviewer?.name ?? "Unassigned",
      },
      quizSummary,
      duplicateNotice,
      participantStats,
    };
  }

  private recalcLock: Promise<void> = Promise.resolve();

  public async recalculateTotalsAndRanks(): Promise<void> {
    const prevLock = this.recalcLock;
    let releaseLock: () => void = () => { };
    this.recalcLock = new Promise<void>((resolve) => {
      releaseLock = resolve;
    });
    await prevLock;
    try {
      // 1. Pre-group approved submissions and score adjustments by participantId in a single pass O(S)
      const approvedByParticipant = new Map<string, Submission[]>();
      for (const s of this.submissions) {
        if (s.status === "approved") {
          let list = approvedByParticipant.get(s.participantId);
          if (!list) {
            list = [];
            approvedByParticipant.set(s.participantId, list);
          }
          list.push(s);
        }
      }

      const adjustmentsByParticipant = new Map<string, number>();
      for (const a of this.scoreAdjustments) {
        adjustmentsByParticipant.set(
          a.participantId,
          (adjustmentsByParticipant.get(a.participantId) || 0) + a.pointsDelta
        );
      }

      // 2. Compute totals and metrics in O(P)
      // For `both` tasks, `submissions.finalPoints` stores only proof net and `quizResponses.score` stores quiz score.
      const metrics = this.participants.map((participant) => {
        const approved = approvedByParticipant.get(participant.id) || [];
        const approvedPoints = approved.reduce((sum, s) => sum + (s.finalPoints ?? 0), 0);
        const hybridQuizPoints = this.quizResponses
          .filter((qr) => {
            if (qr.participantId !== participant.id || !qr.isCompleted) return false;
            const task = this.tasks.find((t) => t.id === qr.taskId);
            return task?.type === "both";
          })
          .reduce((sum, qr) => sum + qr.score, 0);
        const adjPoints = adjustmentsByParticipant.get(participant.id) || 0;
        participant.totalPoints = approvedPoints + hybridQuizPoints + adjPoints;

        const tasksCompleted = approved.length;
        const lateCount = approved.filter((s) => s.penaltyDays > 0).length;
        const lastSubmissionAt =
          approved.length > 0
            ? approved.reduce(
              (latest, s) =>
                new Date(s.firstSubmittedAt).getTime() > new Date(latest).getTime()
                  ? s.firstSubmittedAt
                  : latest,
              approved[0].firstSubmittedAt
            )
            : null;
        const lastSubmissionMs = lastSubmissionAt ? new Date(lastSubmissionAt).getTime() : Infinity;

        return {
          participant,
          totalPoints: participant.totalPoints,
          tasksCompleted,
          lateCount,
          lastSubmissionAt,
          lastSubmissionMs,
        };
      });

      // Sort by PRD §11 & Section 11.2 tie-break rules:
      // 1. totalPoints DESC
      // 2. tasksCompleted DESC
      // 3. lateCount ASC (fewer late submissions is better)
      // 4. lastSubmissionMs ASC (earlier submission is better)
      // 5. name ASC for deterministic tie display
      metrics.sort((a, b) => {
        if (b.totalPoints !== a.totalPoints) return b.totalPoints - a.totalPoints;
        if (b.tasksCompleted !== a.tasksCompleted) return b.tasksCompleted - a.tasksCompleted;
        if (a.lateCount !== b.lateCount) return a.lateCount - b.lateCount;
        if (a.lastSubmissionMs !== b.lastSubmissionMs) return a.lastSubmissionMs - b.lastSubmissionMs;
        if (a.participant.rollNumber !== b.participant.rollNumber) {
          return a.participant.rollNumber.localeCompare(b.participant.rollNumber);
        }
        return a.participant.name.localeCompare(b.participant.name);
      });

      // Standard competition ranking: RANK() (1, 2, 2, 4)
      let currentRank = 1;
      for (let i = 0; i < metrics.length; i++) {
        if (i > 0) {
          const prev = metrics[i - 1];
          const curr = metrics[i];
          const isSame =
            prev.totalPoints === curr.totalPoints &&
            prev.tasksCompleted === curr.tasksCompleted &&
            prev.lateCount === curr.lateCount &&
            prev.lastSubmissionMs === curr.lastSubmissionMs;
          if (!isSame) {
            currentRank = i + 1;
          }
        }
        metrics[i].participant.rank = currentRank;
      }
    } finally {
      releaseLock();
    }
  }

  public async decide(params: DecideParams, actor: AdminUser): Promise<SubmissionDetail> {
    return this.lock(async () => {
      if (actor.role === "viewer") {
        throw new ApiError(403, "FORBIDDEN", "Viewers cannot decide submissions.");
      }

      const submission = this.submissions.find((item) => item.id === params.id);
      if (!submission) throw new ApiError(404, "NOT_FOUND", "Submission was not found.");

      const existingDecision = submission.history.find((item) => item.id === params.requestId);
      if (existingDecision) {
        return this.getById(params.id, actor);
      }

      if (submission.rev !== params.expectedRev || submission.versionNo !== params.versionNo || submission.status !== "pending_review") {
        throw new ApiError(409, "VERSION_CONFLICT", "This submission has changed. Reload the latest version.", {
          current: { rev: submission.rev, versionNo: submission.versionNo, rowStatus: submission.status },
          conflictingReview: submission.history.findLast((item) => item.type === "decision"),
        });
      }

      if (!this.requesterCanAct(submission, actor)) {
        throw new ApiError(403, "NOT_ASSIGNED", "This submission is assigned to another reviewer.");
      }

      const task = this.tasks.find((item) => item.id === submission.taskId)!;
      if (task.type === "quiz") throw new ApiError(422, "AUTO_SCORED", "Quiz submissions are auto-scored.");

      const policy = submission.policySnapshot ?? task;
      const effectiveMaxPoints = policy.maxPoints ?? task.maxPoints;
      const effectiveCorrectionWindowDays = policy.correctionWindowDays ?? task.correctionWindowDays;

      const reason = params.reasonFeedback?.trim();
      if ((params.decision === "needs_changes" || params.decision === "rejected") && (!reason || reason.length < 5)) {
        throw new ApiError(422, "REASON_REQUIRED", "Please provide at least 5 characters of feedback.");
      }
      if (
        params.decision === "approved" &&
        (!Number.isInteger(params.pointsAwarded) || params.pointsAwarded! < 0 || params.pointsAwarded! > effectiveMaxPoints)
      ) {
        throw new ApiError(422, "POINTS_OUT_OF_RANGE", `Award points from 0 to ${effectiveMaxPoints}.`);
      }
      if (params.decision === "needs_changes" && params.pointsAwarded != null) {
        throw new ApiError(422, "POINTS_NOT_ALLOWED", "Points are set only when approving.");
      }

      const awarded = params.decision === "rejected" ? 0 : params.decision === "approved" ? params.pointsAwarded! : null;
      const score = awarded === null ? null : calculateFinalScore(awarded, submission.penaltyPoints, effectiveMaxPoints);

      submission.status = params.decision;
      submission.pointsAwarded = awarded;
      submission.penaltyApplied = score?.penaltyApplied ?? null;
      submission.finalPoints = score?.finalPoints ?? null;
      submission.correctionDeadline =
        params.decision === "needs_changes"
          ? new Date(Date.now() + effectiveCorrectionWindowDays * 86_400_000).toISOString()
          : null;
      submission.assignedReviewerId ??= actor.id;
      submission.rev += 1;

      submission.history.push({
        id: params.requestId,
        type: "decision",
        at: new Date().toISOString(),
        actor: actor.name,
        text:
          params.decision === "approved"
            ? "Approved submission."
            : params.decision === "rejected"
              ? "Rejected submission."
              : "Requested changes.",
        versionNo: submission.versionNo,
        decision: params.decision,
        pointsAwarded: awarded,
        penaltyApplied: score?.penaltyApplied ?? null,
        finalPoints: score?.finalPoints ?? null,
        reason,
      });

      await this.recalculateTotalsAndRanks();
      return this.getById(params.id, actor);
    });
  }

  public async assign(id: string, reviewerId: string | null, expectedRev: number, actor: AdminUser): Promise<SubmissionDetail> {
    return this.lock(async () => {
      const submission = this.submissions.find((item) => item.id === id);
      if (!submission) throw new ApiError(404, "NOT_FOUND", "Submission was not found.");
      if (submission.rev !== expectedRev) {
        throw new ApiError(409, "VERSION_CONFLICT", "This submission has changed. Reload the latest version.");
      }
      if (
        actor.role !== "super_admin" &&
        !(
          (!submission.assignedReviewerId && reviewerId === actor.id) ||
          (submission.assignedReviewerId === actor.id && reviewerId === null)
        )
      ) {
        throw new ApiError(403, "FORBIDDEN", "Reviewers may only claim or release their own unassigned work.");
      }
      if (reviewerId && !this.adminUsers.some((user) => user.id === reviewerId && user.role !== "viewer")) {
        throw new ApiError(422, "VALIDATION_ERROR", "Reviewer is not active.");
      }

      submission.assignedReviewerId = reviewerId;
      submission.rev += 1;
      submission.history.push({
        id: crypto.randomUUID(),
        type: "assignment",
        at: new Date().toISOString(),
        actor: actor.name,
        text: reviewerId
          ? `Assigned to ${this.adminUsers.find((user) => user.id === reviewerId)?.name}.`
          : "Assignment cleared.",
        versionNo: submission.versionNo,
      });

      return this.getById(id, actor);
    });
  }

  public async reopen(
    id: string,
    reason: string,
    expectedRev: number,
    requestId: string,
    actor: AdminUser
  ): Promise<SubmissionDetail> {
    return this.lock(async () => {
      if (actor.role !== "super_admin") {
        throw new ApiError(403, "FORBIDDEN", "Only Super Admins can reopen rejected submissions.");
      }

      const submission = this.submissions.find((item) => item.id === id);
      if (!submission) throw new ApiError(404, "NOT_FOUND", "Submission was not found.");
      if (submission.status !== "rejected") {
        throw new ApiError(422, "INVALID_TRANSITION", "Only rejected submissions can be reopened.");
      }
      if (submission.rev !== expectedRev) {
        throw new ApiError(409, "VERSION_CONFLICT", "This submission has changed. Reload the latest version.");
      }
      if (reason.trim().length < 10) {
        throw new ApiError(422, "REASON_REQUIRED", "Please provide at least 10 characters for reopening.");
      }

      submission.status = "pending_review";
      submission.pointsAwarded = null;
      submission.penaltyApplied = null;
      submission.finalPoints = null;
      submission.rev += 1;
      submission.history.push({
        id: requestId,
        type: "reopened",
        at: new Date().toISOString(),
        actor: actor.name,
        text: "Reopened for review.",
        versionNo: submission.versionNo,
        decision: "reopened",
        reason: reason.trim(),
      });

      await this.recalculateTotalsAndRanks();
      return this.getById(id, actor);
    });
  }

  public async reviseDecision(
    params: ReviseDecisionParams,
    actor: AdminUser
  ): Promise<SubmissionDetail> {
    return this.lock(async () => {
      if (actor.role !== "super_admin") {
        throw new ApiError(403, "FORBIDDEN", "Only Super Admins can revise decisions.");
      }
      if (!params.reasonFeedback || params.reasonFeedback.trim().length < 5) {
        throw new ApiError(
          422,
          "REASON_REQUIRED",
          "Please provide at least 5 characters explaining the decision revision."
        );
      }

      const submission = this.submissions.find((s) => s.id === params.id);
      if (!submission) throw new ApiError(404, "NOT_FOUND", "Submission was not found.");

      const existingDecision = submission.history.find((item) => item.id === params.requestId);
      if (existingDecision) {
        return this.getById(params.id, actor);
      }

      if (submission.status === "pending_review") {
        throw new ApiError(
          422,
          "INVALID_STATE",
          "Submission is pending review. Use regular decision workflow instead of revision."
        );
      }

      if (submission.rev !== params.expectedRev) {
        throw new ApiError(409, "VERSION_CONFLICT", "This submission has changed. Reload the latest version.");
      }

      const task = this.tasks.find((t) => t.id === submission.taskId);
      if (!task) throw new ApiError(404, "NOT_FOUND", "Task was not found.");
      if (task.type === "quiz") {
        throw new ApiError(422, "AUTO_SCORED", "Quiz submissions cannot be manually revised.");
      }

      const policy = submission.policySnapshot ?? task;
      const effectiveMaxPoints = policy.maxPoints ?? task.maxPoints;
      const effectiveCorrectionWindowDays = policy.correctionWindowDays ?? task.correctionWindowDays;

      if (
        params.decision === "approved" &&
        (!Number.isInteger(params.pointsAwarded) ||
          params.pointsAwarded! < 0 ||
          params.pointsAwarded! > effectiveMaxPoints)
      ) {
        throw new ApiError(422, "POINTS_OUT_OF_RANGE", `Award points from 0 to ${effectiveMaxPoints}.`);
      }

      const awarded =
        params.decision === "rejected" ? 0 : params.decision === "approved" ? params.pointsAwarded! : null;
      const score =
        awarded === null ? null : calculateFinalScore(awarded, submission.penaltyPoints, effectiveMaxPoints);

      submission.status = params.decision;
      submission.pointsAwarded = awarded;
      submission.penaltyApplied = score?.penaltyApplied ?? null;
      submission.finalPoints = score?.finalPoints ?? null;
      submission.correctionDeadline =
        params.decision === "needs_changes"
          ? new Date(Date.now() + effectiveCorrectionWindowDays * 86_400_000).toISOString()
          : null;
      submission.rev += 1;

      submission.history.push({
        id: params.requestId,
        type: "decision",
        at: new Date().toISOString(),
        actor: actor.name,
        text: `Super Admin revised decision to ${params.decision}.`,
        versionNo: submission.versionNo,
        decision: params.decision,
        pointsAwarded: awarded,
        penaltyApplied: score?.penaltyApplied ?? null,
        finalPoints: score?.finalPoints ?? null,
        reason: params.reasonFeedback.trim(),
      });

      await this.recalculateTotalsAndRanks();
      return this.getById(params.id, actor);
    });
  }

  public async bulkApprove(
    params: BulkApproveParams,
    actor: AdminUser
  ): Promise<BulkApproveResult> {
    return this.lock(async () => {
      if (actor.role === "viewer") {
        throw new ApiError(403, "FORBIDDEN", "Viewers cannot approve submissions.");
      }

      let successCount = 0;
      let failureCount = 0;
      const results: BulkApproveItemResult[] = [];

      for (const item of params.items) {
        const submission = this.submissions.find((s) => s.id === item.id);
        if (!submission) {
          failureCount++;
          results.push({
            id: item.id,
            success: false,
            error: { code: "NOT_FOUND", message: "Submission was not found." },
          });
          continue;
        }

        const task = this.tasks.find((t) => t.id === submission.taskId);
        if (!task || task.type === "quiz") {
          failureCount++;
          results.push({
            id: item.id,
            success: false,
            error: { code: "AUTO_SCORED", message: "Quiz submissions cannot be approved manually." },
          });
          continue;
        }

        if (submission.status !== "pending_review") {
          failureCount++;
          results.push({
            id: item.id,
            success: false,
            error: {
              code: "INVALID_STATE",
              message: `Current status is ${submission.status}. Only pending submissions can be approved.`,
            },
          });
          continue;
        }

        if (!this.requesterCanAct(submission, actor)) {
          failureCount++;
          results.push({
            id: item.id,
            success: false,
            error: { code: "NOT_ASSIGNED", message: "This submission is assigned to another reviewer." },
          });
          continue;
        }

        if (submission.rev !== item.expectedRev) {
          failureCount++;
          results.push({
            id: item.id,
            success: false,
            error: { code: "VERSION_CONFLICT", message: "This submission has changed. Reload the latest version." },
          });
          continue;
        }

        const policy = submission.policySnapshot ?? task;
        const effectiveMaxPoints = policy.maxPoints ?? task.maxPoints;

        const points = item.pointsAwarded ?? effectiveMaxPoints;
        if (!Number.isInteger(points) || points < 0 || points > effectiveMaxPoints) {
          failureCount++;
          results.push({
            id: item.id,
            success: false,
            error: { code: "POINTS_OUT_OF_RANGE", message: `Award points from 0 to ${effectiveMaxPoints}.` },
          });
          continue;
        }

        const score = calculateFinalScore(points, submission.penaltyPoints, effectiveMaxPoints);

        submission.status = "approved";
        submission.pointsAwarded = points;
        submission.penaltyApplied = score.penaltyApplied;
        submission.finalPoints = score.finalPoints;
        submission.correctionDeadline = null;
        submission.assignedReviewerId ??= actor.id;
        submission.rev += 1;

        submission.history.push({
          id: `${params.requestId}-${item.id}`,
          type: "decision",
          at: new Date().toISOString(),
          actor: actor.name,
          text: params.comment?.trim() ? `Bulk approved: ${params.comment.trim()}` : "Bulk approved.",
          versionNo: submission.versionNo,
          decision: "approved",
          pointsAwarded: points,
          penaltyApplied: score.penaltyApplied,
          finalPoints: score.finalPoints,
        });

        successCount++;
        const detail = await this.getById(item.id, actor);
        results.push({
          id: item.id,
          success: true,
          submission: detail,
        });
      }

      if (successCount > 0) {
        await this.recalculateTotalsAndRanks();
      }

      return {
        totalRequested: params.items.length,
        successCount,
        failureCount,
        results,
      };
    });
  }

  public async submit(params: SubmitParams): Promise<SubmissionDetail> {
    return this.lock(async () => {
      const { isValid, linkKey, error } = validateAndExtractDriveKey(params.driveLink);
      if (!isValid || !linkKey) {
        throw new ApiError(422, "INVALID_DRIVE_LINK", error || "A valid Google Drive URL is required.");
      }

      const participant = this.participants.find((p) => p.id === params.participantId);
      if (!participant) {
        throw new ApiError(404, "NOT_FOUND", "Participant was not found.");
      }

      const task = this.tasks.find((t) => t.id === params.taskId);
      if (!task) {
        throw new ApiError(404, "NOT_FOUND", "Task was not found.");
      }
      if (task.type === "quiz") {
        throw new ApiError(422, "INVALID_TASK_TYPE", "Quiz tasks cannot be submitted via Drive link.");
      }
      if (task.state !== "Live") {
        throw new ApiError(409, "TASK_NOT_LIVE", "This task is not open for submissions.");
      }
      if (!matchesAssignedTo(task.assignedTo, { id: participant.id, college: participant.college })) {
        throw new ApiError(403, "FORBIDDEN", "This task is not assigned to you.");
      }

      const existing = this.submissions.find(
        (s) => s.taskId === params.taskId && s.participantId === params.participantId
      );
      if (existing) {
        if (existing.status === "needs_changes") {
          throw new ApiError(
            409,
            "SUBMISSION_EXISTS",
            "A submission already exists for this task. Please use resubmit to address requested changes."
          );
        }
        throw new ApiError(409, "SUBMISSION_EXISTS", "A submission already exists for this task.");
      }

      const activeExt = this.extensions.find(
        (e) => e.taskId === params.taskId && e.participantId === params.participantId && !e.revokedAt
      );
      const effectiveDeadline = activeExt ? activeExt.newDeadline : task.deadline;

      const now = new Date();
      const cutoffMs = task.cutoffDays * 86_400_000;
      if (now.getTime() > new Date(effectiveDeadline).getTime() + cutoffMs) {
        throw new ApiError(
          422,
          "CUTOFF_EXCEEDED",
          "Submission cutoff deadline has passed. Submissions are no longer accepted."
        );
      }

      const quizMaxPoints = task.type === "both" ? this.getQuizMaxForTask(task.id) : 0;
      const proofMaxPoints =
        task.type === "both" ? Math.max(0, task.maxPoints - quizMaxPoints) : task.maxPoints;

      const penalty = calculateSubmissionPenalty(now, {
        deadline: effectiveDeadline,
        graceMinutes: task.graceMinutes,
        penaltyRate: task.penaltyRate,
        penaltyCap: task.penaltyCap,
        maxPoints: proofMaxPoints,
        cutoffDays: task.cutoffDays,
      });

      const submissionId = crypto.randomUUID();
      const submission: Submission = {
        id: submissionId,
        participantId: params.participantId,
        taskId: params.taskId,
        driveLink: params.driveLink.trim(),
        linkKey,
        notes: params.notes?.trim() || null,
        submittedAt: now.toISOString(),
        firstSubmittedAt: now.toISOString(),
        versionNo: 1,
        rev: 1,
        isLate: penalty.isLate,
        penaltyDays: penalty.penaltyDays,
        penaltyPercent: penalty.penaltyPercent,
        penaltyPoints: penalty.penaltyPoints,
        status: "pending_review",
        assignedReviewerId: null,
        pointsAwarded: null,
        penaltyApplied: null,
        finalPoints: null,
        correctionDeadline: null,
        effectiveDeadline,
        policySnapshot: {
          deadline: effectiveDeadline,
          graceMinutes: task.graceMinutes,
          penaltyRate: task.penaltyRate,
          penaltyCap: task.penaltyCap,
          maxPoints: proofMaxPoints,
          cutoffDays: task.cutoffDays,
          correctionWindowDays: task.correctionWindowDays,
        },
        versions: [
          {
            versionNo: 1,
            driveLink: params.driveLink.trim(),
            submittedAt: now.toISOString(),
            notes: params.notes?.trim() || null,
          },
        ],
        history: [
          {
            id: params.requestId || crypto.randomUUID(),
            type: "submitted",
            at: now.toISOString(),
            actor: participant.name,
            text: `Submitted version 1${penalty.isLate
                ? ` - Late by ${penalty.penaltyDays} day${penalty.penaltyDays === 1 ? "" : "s"
                }, penalty fixed at -${penalty.penaltyPoints}`
                : ""
              }.`,
            versionNo: 1,
          },
        ],
      };

      this.submissions.push(submission);
      return this.getById(submissionId, { id: "system", name: "System", role: "super_admin", email: "" });
    });
  }

  public async resubmit(params: ResubmitParams): Promise<SubmissionDetail> {
    return this.lock(async () => {
      const { isValid, linkKey, error } = validateAndExtractDriveKey(params.driveLink);
      if (!isValid || !linkKey) {
        throw new ApiError(422, "INVALID_DRIVE_LINK", error || "A valid Google Drive URL is required.");
      }

      const submission = this.submissions.find((s) => s.id === params.submissionId);
      if (!submission) {
        throw new ApiError(404, "NOT_FOUND", "Submission was not found.");
      }

      if (submission.participantId !== params.participantId) {
        throw new ApiError(403, "FORBIDDEN", "You can only resubmit for your own submission.");
      }

      const now = new Date();
      if (submission.status === "pending_review") {
        if (submission.driveLink.startsWith("in-site-quiz://")) {
          throw new ApiError(422, "INVALID_TRANSITION", "Quiz-only submissions cannot be updated with a Drive link.");
        }
        const task = this.tasks.find((t) => t.id === submission.taskId);
        if (!task) throw new ApiError(404, "NOT_FOUND", "Task was not found.");
        const activeExt = this.extensions.find(
          (e) => e.taskId === submission.taskId && e.participantId === submission.participantId && !e.revokedAt
        );
        const effectiveDeadline = activeExt ? activeExt.newDeadline : task.deadline;
        if (now.getTime() > new Date(effectiveDeadline).getTime()) {
          throw new ApiError(
            422,
            "DEADLINE_PASSED",
            "Cannot edit a pending submission after the task deadline has passed."
          );
        }
      } else if (submission.status === "needs_changes") {
        if (submission.correctionDeadline && now.getTime() > new Date(submission.correctionDeadline).getTime()) {
          throw new ApiError(
            422,
            "CORRECTION_WINDOW_EXPIRED",
            "The correction window has expired. Resubmissions are closed for this task."
          );
        }
      } else {
        throw new ApiError(
          422,
          "INVALID_TRANSITION",
          `Cannot resubmit. Current status is ${submission.status}. Only submissions in "needs_changes" or pre-deadline "pending_review" can be updated.`
        );
      }

      if (params.expectedRev !== undefined && submission.rev !== params.expectedRev) {
        throw new ApiError(
          409,
          "VERSION_CONFLICT",
          "This submission has been updated. Please refresh and try again."
        );
      }

      const participant = this.participants.find((p) => p.id === submission.participantId);
      const newVersionNo = submission.versionNo + 1;

      // RULE 6: Penalty invariance! firstSubmittedAt, isLate, penaltyDays, penaltyPoints remain UNCHANGED.
      submission.versionNo = newVersionNo;
      submission.driveLink = params.driveLink.trim();
      submission.linkKey = linkKey;
      submission.notes = params.notes?.trim() || null;
      submission.submittedAt = now.toISOString();
      submission.status = "pending_review";
      submission.correctionDeadline = null;
      submission.rev += 1;

      if (!submission.versions) {
        submission.versions = [
          {
            versionNo: 1,
            driveLink: submission.driveLink,
            submittedAt: submission.firstSubmittedAt,
            notes: submission.notes,
          },
        ];
      }
      submission.versions.push({
        versionNo: newVersionNo,
        driveLink: params.driveLink.trim(),
        submittedAt: now.toISOString(),
        notes: params.notes?.trim() || null,
      });

      submission.history.push({
        id: params.requestId || crypto.randomUUID(),
        type: "resubmission",
        at: now.toISOString(),
        actor: participant?.name || "Participant",
        text: `Submitted version ${newVersionNo}.`,
        versionNo: newVersionNo,
      });

      return this.getById(submission.id, { id: "system", name: "System", role: "super_admin", email: "" });
    });
  }

  public async grantExtension(
    params: GrantExtensionParams,
    actor: AdminUser
  ): Promise<GrantExtensionResult> {
    return this.lock(async () => {
      if (actor.role !== "super_admin") {
        throw new ApiError(403, "FORBIDDEN", "Only Super Admins can grant extensions.");
      }
      if (!params.reason || params.reason.trim().length < 5) {
        throw new ApiError(422, "REASON_REQUIRED", "Extension reason must be at least 5 characters.");
      }

      const task = this.tasks.find((t) => t.id === params.taskId);
      if (!task) throw new ApiError(404, "NOT_FOUND", "Task was not found.");

      const participant = this.participants.find((p) => p.id === params.participantId);
      if (!participant) throw new ApiError(404, "NOT_FOUND", "Participant was not found.");

      const newDeadlineDate = new Date(params.newDeadline);
      if (isNaN(newDeadlineDate.getTime())) {
        throw new ApiError(422, "INVALID_DEADLINE", "Invalid extension deadline format.");
      }
      if (newDeadlineDate.getTime() <= new Date(task.deadline).getTime()) {
        throw new ApiError(422, "INVALID_DEADLINE", "Extension deadline must be after the task's base deadline.");
      }

      const existingIndex = this.extensions.findIndex(
        (e) => e.taskId === params.taskId && e.participantId === params.participantId && !e.revokedAt
      );
      let previousDeadline = task.deadline;
      if (existingIndex >= 0) {
        previousDeadline = this.extensions[existingIndex].newDeadline;
        this.extensions[existingIndex].revokedAt = new Date().toISOString();
        this.extensions[existingIndex].revokedBy = actor.id;
      }

      const extensionId = crypto.randomUUID();
      const extension: MemoryExtension = {
        id: extensionId,
        taskId: params.taskId,
        participantId: params.participantId,
        originalDeadline: task.deadline,
        newDeadline: newDeadlineDate.toISOString(),
        reason: params.reason.trim(),
        groupLabel: params.groupLabel || null,
        grantedBy: actor.id,
        grantedAt: new Date().toISOString(),
      };
      this.extensions.push(extension);

      // RULE 7: Recalculate late penalty if submission exists
      const submission = this.submissions.find(
        (s) => s.taskId === params.taskId && s.participantId === params.participantId
      );
      let penaltyRecalculated = false;

      if (submission) {
        penaltyRecalculated = true;
        const policy = submission.policySnapshot ?? task;
        const newPenalty = calculateSubmissionPenalty(submission.firstSubmittedAt, {
          deadline: newDeadlineDate.toISOString(),
          graceMinutes: policy.graceMinutes ?? task.graceMinutes,
          penaltyRate: policy.penaltyRate ?? task.penaltyRate,
          penaltyCap: policy.penaltyCap ?? task.penaltyCap,
          maxPoints: policy.maxPoints ?? task.maxPoints,
          cutoffDays: policy.cutoffDays ?? task.cutoffDays,
        });

        submission.effectiveDeadline = newDeadlineDate.toISOString();
        submission.isLate = newPenalty.isLate;
        submission.penaltyDays = newPenalty.penaltyDays;
        submission.penaltyPercent = newPenalty.penaltyPercent;
        submission.penaltyPoints = newPenalty.penaltyPoints;

        if (submission.status === "approved" && submission.pointsAwarded !== null) {
          const finalScore = calculateFinalScore(
            submission.pointsAwarded,
            newPenalty.penaltyPoints,
            policy.maxPoints ?? task.maxPoints
          );
          submission.penaltyApplied = finalScore.penaltyApplied;
          submission.finalPoints = finalScore.finalPoints;
        }

        submission.rev += 1;
        submission.history.push({
          id: crypto.randomUUID(),
          type: "extension",
          at: new Date().toISOString(),
          actor: actor.name,
          text: `Extension granted until ${newDeadlineDate.toISOString()}. Late penalty recalculated: ${describePenalty(
            newPenalty,
            task.maxPoints
          )}.`,
          versionNo: submission.versionNo,
          reason: params.reason.trim(),
        });

        await this.recalculateTotalsAndRanks();
      }

      return {
        extensionId,
        effectiveDeadline: newDeadlineDate.toISOString(),
        previousDeadline: new Date(previousDeadline).toISOString(),
        penaltyRecalculated,
      };
    });
  }

  public async revokeExtension(
    extensionId: string,
    actor: AdminUser
  ): Promise<RevokeExtensionResult> {
    return this.lock(async () => {
      if (actor.role !== "super_admin") {
        throw new ApiError(403, "FORBIDDEN", "Only Super Admins can revoke extensions.");
      }

      const extension = this.extensions.find((e) => e.id === extensionId && !e.revokedAt);
      if (!extension) {
        throw new ApiError(404, "NOT_FOUND", "Active extension was not found.");
      }

      const task = this.tasks.find((t) => t.id === extension.taskId);
      if (!task) throw new ApiError(404, "NOT_FOUND", "Task was not found.");

      extension.revokedAt = new Date().toISOString();
      extension.revokedBy = actor.id;

      // Check submission for penalty recalculation back to task.deadline
      const submission = this.submissions.find(
        (s) => s.taskId === extension.taskId && s.participantId === extension.participantId
      );
      let penaltyRecalculated = false;

      if (submission) {
        penaltyRecalculated = true;
        const policy = submission.policySnapshot ?? task;
        const revertedPenalty = calculateSubmissionPenalty(submission.firstSubmittedAt, {
          deadline: task.deadline,
          graceMinutes: policy.graceMinutes ?? task.graceMinutes,
          penaltyRate: policy.penaltyRate ?? task.penaltyRate,
          penaltyCap: policy.penaltyCap ?? task.penaltyCap,
          maxPoints: policy.maxPoints ?? task.maxPoints,
          cutoffDays: policy.cutoffDays ?? task.cutoffDays,
        });

        submission.effectiveDeadline = task.deadline;
        submission.isLate = revertedPenalty.isLate;
        submission.penaltyDays = revertedPenalty.penaltyDays;
        submission.penaltyPercent = revertedPenalty.penaltyPercent;
        submission.penaltyPoints = revertedPenalty.penaltyPoints;

        if (submission.status === "approved" && submission.pointsAwarded !== null) {
          const finalScore = calculateFinalScore(
            submission.pointsAwarded,
            revertedPenalty.penaltyPoints,
            policy.maxPoints ?? task.maxPoints
          );
          submission.penaltyApplied = finalScore.penaltyApplied;
          submission.finalPoints = finalScore.finalPoints;
        }

        submission.rev += 1;
        submission.history.push({
          id: crypto.randomUUID(),
          type: "extension",
          at: new Date().toISOString(),
          actor: actor.name,
          text: `Extension revoked. Reverted deadline to ${task.deadline}. Late penalty recalculated: ${describePenalty(
            revertedPenalty,
            task.maxPoints
          )}.`,
          versionNo: submission.versionNo,
        });

        await this.recalculateTotalsAndRanks();
      }

      return {
        extensionId,
        revoked: true,
        effectiveDeadline: new Date(task.deadline).toISOString(),
        penaltyRecalculated,
      };
    });
  }

  private buildLiveLeaderboardEntries(): LeaderboardEntry[] {
    const rankCounts = new Map<number, number>();
    this.participants.forEach((p) => {
      const r = p.rank ?? 1;
      rankCounts.set(r, (rankCounts.get(r) ?? 0) + 1);
    });

    // Pre-group approved submissions and score adjustments in O(N)
    const approvedByParticipant = new Map<string, Submission[]>();
    for (const s of this.submissions) {
      if (s.status === "approved") {
        let list = approvedByParticipant.get(s.participantId);
        if (!list) {
          list = [];
          approvedByParticipant.set(s.participantId, list);
        }
        list.push(s);
      }
    }

    const adjustmentsByParticipant = new Map<string, number>();
    for (const a of this.scoreAdjustments) {
      adjustmentsByParticipant.set(
        a.participantId,
        (adjustmentsByParticipant.get(a.participantId) || 0) + a.pointsDelta
      );
    }

    return [...this.participants]
      .sort((a, b) => (a.rank ?? 0) - (b.rank ?? 0) || a.name.localeCompare(b.name))
      .map((p) => {
        const approved = approvedByParticipant.get(p.id) || [];
        const lastSub =
          approved.length > 0
            ? approved.reduce(
              (latest, s) =>
                new Date(s.firstSubmittedAt).getTime() > new Date(latest).getTime()
                  ? s.firstSubmittedAt
                  : latest,
              approved[0].firstSubmittedAt
            )
            : null;
        const adjTotal = adjustmentsByParticipant.get(p.id) || 0;

        return {
          rank: p.rank ?? 1,
          participantId: p.id,
          name: p.name,
          college: p.college,
          rollNumber: p.rollNumber,
          totalPoints: p.totalPoints,
          tasksCompleted: approved.length,
          lateCount: approved.filter((s) => s.penaltyDays > 0).length,
          lastSubmissionAt: lastSub,
          scoreAdjustments: adjTotal,
          isTied: (rankCounts.get(p.rank ?? 1) ?? 0) > 1,
        };
      });
  }

  public async getLeaderboard(options?: { publicView?: boolean }): Promise<LeaderboardResult> {
    const isPublic = Boolean(options?.publicView);
    if (isPublic && this.leaderboardState.status === "frozen" && this.leaderboardState.publishedSnapshot) {
      return {
        state: this.leaderboardState,
        entries: this.leaderboardState.publishedSnapshot,
        totalParticipants: this.leaderboardState.publishedSnapshot.length,
        updatedAt: this.leaderboardState.frozenAt || new Date().toISOString(),
      };
    }

    const entries = this.buildLiveLeaderboardEntries();
    return {
      state: this.leaderboardState,
      entries,
      totalParticipants: entries.length,
      updatedAt: new Date().toISOString(),
    };
  }

  public async freezeLeaderboard(reason: string, actor: AdminUser): Promise<LeaderboardStateInfo> {
    return this.lock(async () => {
      if (actor.role !== "super_admin") {
        throw new ApiError(403, "FORBIDDEN", "Only Super Admins can freeze the leaderboard.");
      }
      if (!reason || reason.trim().length < 5) {
        throw new ApiError(422, "REASON_REQUIRED", "Please provide a reason of at least 5 characters to freeze.");
      }
      if (this.leaderboardState.status === "frozen") {
        throw new ApiError(409, "ALREADY_FROZEN", "Leaderboard is already frozen.");
      }

      const now = new Date().toISOString();
      this.leaderboardState.publishedSnapshot = this.buildLiveLeaderboardEntries();

      this.leaderboardState.status = "frozen";
      this.leaderboardState.frozenAt = now;
      this.leaderboardState.frozenBy = actor.id;
      this.leaderboardState.frozenByName = actor.name;
      this.leaderboardState.reason = reason.trim();

      return { ...this.leaderboardState };
    });
  }

  public async unfreezeLeaderboard(reason: string, actor: AdminUser): Promise<LeaderboardStateInfo> {
    return this.lock(async () => {
      if (actor.role !== "super_admin") {
        throw new ApiError(403, "FORBIDDEN", "Only Super Admins can unfreeze the leaderboard.");
      }
      if (this.leaderboardState.status !== "frozen") {
        throw new ApiError(409, "NOT_FROZEN", "Leaderboard is not frozen.");
      }

      const now = new Date().toISOString();
      this.leaderboardState.status = "live";
      this.leaderboardState.unfrozenAt = now;
      this.leaderboardState.reason = reason?.trim() || null;

      return { ...this.leaderboardState };
    });
  }

  public async publishLeaderboard(isFinal: boolean, actor: AdminUser): Promise<LeaderboardStateInfo> {
    return this.lock(async () => {
      if (actor.role !== "super_admin") {
        throw new ApiError(403, "FORBIDDEN", "Only Super Admins can publish leaderboard snapshots.");
      }

      const now = new Date().toISOString();
      this.leaderboardState.publishedSnapshot = this.buildLiveLeaderboardEntries();
      this.leaderboardState.lastPublishedAt = now;
      if (isFinal) {
        this.leaderboardState.status = "final";
        this.leaderboardState.resultsAnnouncedAt = now;
      }

      return { ...this.leaderboardState };
    });
  }

  public async createScoreAdjustment(
    params: CreateScoreAdjustmentParams,
    actor: AdminUser
  ): Promise<ScoreAdjustmentDetail> {
    return this.lock(async () => {
      if (actor.role !== "super_admin") {
        throw new ApiError(403, "FORBIDDEN", "Only Super Admins can make manual score adjustments.");
      }

      const participant = this.participants.find((p) => p.id === params.participantId);
      if (!participant) {
        throw new ApiError(404, "NOT_FOUND", "Participant was not found.");
      }

      if (!Number.isInteger(params.pointsDelta) || params.pointsDelta === 0) {
        throw new ApiError(422, "INVALID_POINTS_DELTA", "Points delta must be a non-zero integer.");
      }

      const adjustment: ScoreAdjustmentDetail = {
        id: params.requestId || crypto.randomUUID(),
        participantId: participant.id,
        participantName: participant.name,
        submissionId: params.submissionId || null,
        pointsDelta: params.pointsDelta,
        reason: params.reason ? params.reason.trim() : null,
        adjustedBy: actor.id,
        adjustedByName: actor.name,
        adjustedAt: new Date().toISOString(),
      };

      this.scoreAdjustments.unshift(adjustment);
      await this.recalculateTotalsAndRanks();

      return adjustment;
    });
  }

  public async findParticipant(identifier: string): Promise<Participant | null> {
    const term = identifier.trim().toLowerCase();
    const found = this.participants.find(
      (p) =>
        p.id.toLowerCase() === term ||
        p.email.toLowerCase() === term ||
        (p.rollNumber && p.rollNumber.toLowerCase() === term)
    );
    return found ? { ...found } : null;
  }

  public async registerParticipant(input: RegisterParticipantInput): Promise<Participant> {
    return this.lock(async () => {
      const email = input.email.trim().toLowerCase();
      const rollNumber = input.rollNumber ? input.rollNumber.trim().toUpperCase() : null;

      const existingEmail = this.participants.find((p) => p.email.toLowerCase() === email);
      if (existingEmail) {
        throw new ApiError(409, "PARTICIPANT_EXISTS", "A participant with this email is already registered.");
      }

      if (rollNumber) {
        const existingRoll = this.participants.find((p) => p.rollNumber?.toUpperCase() === rollNumber);
        if (existingRoll) {
          throw new ApiError(409, "PARTICIPANT_EXISTS", "A participant with this roll number is already registered.");
        }
      }

      const nextNum = this.participants.length + 1;
      const id = `CAP-${String(nextNum).padStart(4, "0")}`;

      const newParticipant: Participant = {
        id,
        name: input.name.trim(),
        email,
        college: input.college.trim(),
        rollNumber: rollNumber || "",
        branch: input.branch ? input.branch.trim() : null,
        year: input.year ? input.year.trim() : null,
        phone: input.phone ? input.phone.trim() : null,
        totalPoints: 0,
        rank: (this.participants.length + 1) as unknown as number,
        status: "Active",
      };

      this.participants.push(newParticipant);
      await this.recalculateTotalsAndRanks();
      return { ...newParticipant };
    });
  }

  public async getParticipantTasks(participantId: string): Promise<ParticipantTaskView[]> {
    const participant = this.participants.find((p) => p.id === participantId);
    if (!participant) {
      throw new ApiError(404, "NOT_FOUND", "Participant was not found.");
    }

    this.checkScheduledTasks();
    const now = new Date();
    const views: ParticipantTaskView[] = [];

    for (const task of this.tasks) {
      if (task.state !== "Live" && task.state !== "Closed") continue;

      const submission = this.submissions.find(
        (s) => s.taskId === task.id && s.participantId === participantId
      );

      let quizAttempt: QuizAttemptSummary | null = null;
      let quizMaxPoints = 0;
      if (task.type === "quiz" || task.type === "both") {
        const quiz = this.quizzes.find((q) => q.taskId === task.id);
        quizMaxPoints = quiz ? getQuizMaxPoints(quiz.questions) : 0;
        const qr = this.quizResponses.find(
          (r) => r.taskId === task.id && r.participantId === participantId
        );
        if (qr && qr.isCompleted && quiz) {
          const summary = buildQuizSummary(quiz.title, quiz.questions, qr.answers, qr.submittedAt);
          quizAttempt = {
            completed: true,
            score: summary.score,
            maxQuizPoints: summary.maxQuizPoints,
            correctCount: summary.correctCount,
            totalQuestions: summary.totalQuestions,
            submittedAt: qr.submittedAt,
            startedAt: qr.startedAt,
          };
        } else if (qr && !qr.isCompleted) {
          quizAttempt = {
            completed: false,
            score: 0,
            maxQuizPoints: quizMaxPoints,
            correctCount: 0,
            totalQuestions: quiz?.questions.length ?? 0,
            submittedAt: "",
            startedAt: qr.startedAt,
          };
        }
      }

      const hasActivity = Boolean(submission || quizAttempt?.completed);
      if (task.state === "Closed" && !hasActivity) continue;
      if (!hasActivity && !matchesAssignedTo(task.assignedTo, { id: participant.id, college: participant.college })) {
        continue;
      }

      const activeExt = this.extensions.find(
        (e) => e.taskId === task.id && e.participantId === participantId && !e.revokedAt
      );
      const effectiveDeadline = activeExt ? activeExt.newDeadline : task.deadline;
      const proofMaxPoints =
        task.type === "both" ? Math.max(0, task.maxPoints - quizMaxPoints) : task.maxPoints;

      const evalTime = submission?.firstSubmittedAt ? new Date(submission.firstSubmittedAt) : now;
      const penaltyRes = calculateSubmissionPenalty(evalTime, {
        deadline: effectiveDeadline,
        graceMinutes: task.graceMinutes,
        penaltyRate: task.penaltyRate,
        penaltyCap: task.penaltyCap,
        maxPoints: proofMaxPoints,
        cutoffDays: task.cutoffDays,
      });

      const isCutoffPassed = now.getTime() > new Date(effectiveDeadline).getTime() + task.cutoffDays * 86_400_000;
      const isDeadlinePassed = now.getTime() > new Date(effectiveDeadline).getTime();
      const canSubmit = task.state === "Live" && !submission && !isCutoffPassed && task.type !== "quiz";
      const canResubmit =
        Boolean(submission) &&
        ((submission!.status === "needs_changes" &&
          (!submission!.correctionDeadline || now.getTime() <= new Date(submission!.correctionDeadline).getTime())) ||
          (submission!.status === "pending_review" &&
            !submission!.driveLink.startsWith("in-site-quiz://") &&
            !isDeadlinePassed));

      let reviewerFeedback: string | null = null;
      if (submission?.history) {
        const lastDecision = [...submission.history].reverse().find(
          (h) => h.type === "decision" && (h.reason || h.text)
        );
        reviewerFeedback = lastDecision?.reason || lastDecision?.text || null;
      }

      views.push({
        task: { ...task },
        submission: submission
          ? {
            id: submission.id,
            status: submission.status,
            driveLink: submission.driveLink,
            notes: submission.notes,
            submittedAt: submission.submittedAt,
            versionNo: submission.versionNo,
            rev: submission.rev,
            pointsAwarded: submission.pointsAwarded,
            penaltyApplied: submission.penaltyApplied,
            finalPoints: submission.finalPoints,
            correctionDeadline: submission.correctionDeadline,
            reviewerFeedback,
            effectiveDeadline,
            history: submission.history,
          }
          : null,
        quizAttempt,
        timing: {
          isLate: penaltyRes.isLate,
          badge: penaltyRes.timingBadge,
          label: penaltyRes.timingLabel,
          penaltyPercent: penaltyRes.penaltyPercent,
          penaltyPoints: penaltyRes.penaltyPoints,
          isLocked: penaltyRes.isLocked || isCutoffPassed,
        },
        canSubmit,
        canResubmit,
      });
    }

    return views;
  }

  public async listScoreAdjustments(participantId?: string): Promise<ScoreAdjustmentDetail[]> {
    return this.scoreAdjustments.filter((a) => !participantId || a.participantId === participantId);
  }

  // ──────────────────────────────────────────────────────────────────────────
  // Participant Management (PRD §6.2 B, C & §9.5)
  // ──────────────────────────────────────────────────────────────────────────

  public async listParticipants(query: ListParticipantsQuery = {}): Promise<ListParticipantsResult> {
    return this.lock(() => {
      let filtered = this.participants.filter(
        (p) => query.includeDeleted || !this.deletedParticipantIds.has(p.id)
      );

      if (query.search && query.search.trim()) {
        const s = query.search.trim().toLowerCase();
        filtered = filtered.filter(
          (p) =>
            p.name.toLowerCase().includes(s) ||
            p.email.toLowerCase().includes(s) ||
            p.rollNumber.toLowerCase().includes(s) ||
            p.college.toLowerCase().includes(s)
        );
      }

      if (query.college) filtered = filtered.filter((p) => p.college === query.college);
      if (query.status && query.status !== "all") {
        filtered = "Active" === query.status ? filtered : [];
      }
      if (query.rankMin !== undefined) filtered = filtered.filter((p) => p.rank >= query.rankMin!);
      if (query.rankMax !== undefined) filtered = filtered.filter((p) => p.rank <= query.rankMax!);

      if (query.tasksCompleted !== undefined) {
        filtered = filtered.filter((p) => this.participantStats(p.id).completed === query.tasksCompleted);
      }
      if (query.lateCount !== undefined) {
        filtered = filtered.filter((p) => this.participantStats(p.id).late === query.lateCount);
      }

      if (query.sortField === "tasksCompleted" || query.sortField === "lateCount") {
        const dir = query.sortOrder === "asc" ? 1 : -1;
        filtered = [...filtered].sort((a, b) => {
          const av = query.sortField === "tasksCompleted" ? this.participantStats(a.id).completed : this.participantStats(a.id).late;
          const bv = query.sortField === "tasksCompleted" ? this.participantStats(b.id).completed : this.participantStats(b.id).late;
          return (av - bv) * dir;
        });
      } else if (query.sortField) {
        const dir = query.sortOrder === "asc" ? 1 : -1;
        const key = query.sortField as "name" | "email" | "college" | "rollNumber" | "totalPoints" | "rank";
        filtered = [...filtered].sort((a, b) => {
          const av = a[key];
          const bv = b[key];
          if (typeof av === "number" && typeof bv === "number") return (av - bv) * dir;
          return String(av).localeCompare(String(bv)) * dir;
        });
      }

      const total = filtered.length;
      const page = Math.max(1, query.page || 1);
      const pageSize = Math.min(200, Math.max(1, query.pageSize || 50));
      const paged = filtered.slice((page - 1) * pageSize, page * pageSize);

      const colleges = Array.from(new Set(this.participants.map((p) => p.college))).sort();
      const branches = ["Computer Science", "Electrical", "Mechanical", "Civil"];
      const years = ["1st Year", "2nd Year", "3rd Year", "4th Year"];

      return {
        participants: paged.map((p) => ({
          id: p.id,
          userId: null,
          name: p.name,
          email: p.email,
          phone: "9876543210",
          college: p.college,
          branch: "Engineering",
          year: "2nd Year",
          city: "Varanasi",
          rollNumber: p.rollNumber,
          socialHandles: null,
          status: "Active",
          totalPoints: p.totalPoints,
          rank: p.rank,
          tasksCompleted: this.participantStats(p.id).completed,
          lateCount: this.participantStats(p.id).late,
          termsAcceptedAt: new Date().toISOString(),
          deletedAt: this.deletedParticipantIds.has(p.id) ? new Date().toISOString() : null,
          createdAt: new Date().toISOString(),
        })),
        total,
        page,
        pageSize,
        filters: {
          colleges,
          branches,
          years,
          statuses: ["Pending Approval", "Active", "Inactive"],
        },
      };
    });
  }

  public async getParticipantById(id: string): Promise<ParticipantDetail | null> {
    return this.lock(() => {
      const p = this.participants.find((part) => part.id === id);
      if (!p || this.deletedParticipantIds.has(p.id)) return null;
      return {
        id: p.id,
        userId: null,
        name: p.name,
        email: p.email,
        phone: "9876543210",
        college: p.college,
        branch: "Engineering",
        year: "2nd Year",
        city: "Varanasi",
        rollNumber: p.rollNumber,
        socialHandles: null,
        status: "Active",
        totalPoints: p.totalPoints,
        rank: p.rank,
        tasksCompleted: this.participantStats(p.id).completed,
        lateCount: this.participantStats(p.id).late,
        termsAcceptedAt: new Date().toISOString(),
        deletedAt: null,
        createdAt: new Date().toISOString(),
      };
    });
  }

  public async getParticipantByEmail(email: string): Promise<ParticipantDetail | null> {
    return this.lock(() => {
      const p = this.participants.find((part) => part.email.toLowerCase() === email.toLowerCase().trim());
      if (!p || this.deletedParticipantIds.has(p.id)) return null;
      return {
        id: p.id,
        userId: null,
        name: p.name,
        email: p.email,
        phone: "9876543210",
        college: p.college,
        branch: "Engineering",
        year: "2nd Year",
        city: "Varanasi",
        rollNumber: p.rollNumber,
        socialHandles: null,
        status: "Active",
        totalPoints: p.totalPoints,
        rank: p.rank,
        tasksCompleted: this.participantStats(p.id).completed,
        lateCount: this.participantStats(p.id).late,
        termsAcceptedAt: new Date().toISOString(),
        deletedAt: null,
        createdAt: new Date().toISOString(),
      };
    });
  }

  public async createParticipant(params: CreateParticipantParams): Promise<ParticipantDetail> {
    return this.lock(() => {
      const id = `CAP-${Math.floor(1000 + Math.random() * 9000)}`;
      const p = {
        id,
        name: params.name,
        email: params.email.toLowerCase().trim(),
        rollNumber: params.rollNumber,
        college: params.college,
        totalPoints: 0,
        rank: this.participants.length + 1,
      };
      this.participants.push(p);
      this.assignLiveTasks(p.id);
      return {
        id: p.id,
        userId: params.userId ?? null,
        name: p.name,
        email: p.email,
        phone: params.phone ?? null,
        college: p.college,
        branch: params.branch ?? null,
        year: params.year ?? null,
        city: params.city ?? null,
        rollNumber: p.rollNumber,
        socialHandles: params.socialHandles ?? null,
        status: params.status || "Active",
        totalPoints: 0,
        rank: p.rank,
        tasksCompleted: 0,
        lateCount: 0,
        termsAcceptedAt: new Date().toISOString(),
        deletedAt: null,
        createdAt: new Date().toISOString(),
      };
    });
  }

  public async importParticipants(rows: ImportParticipantRow[]): Promise<ImportParticipantsResult> {
    return this.lock(() => {
      const result: ImportParticipantsResult = { created: 0, skipped: 0, errors: [] };
      const seen = new Set(this.participants.map((p) => p.email.toLowerCase()));

      let nextId = 1;
      for (const p of this.participants) {
        const match = /^CAP-(\d+)$/.exec(p.id);
        if (match) nextId = Math.max(nextId, Number(match[1]) + 1);
      }

      rows.forEach((row, index) => {
        const email = row.email?.toLowerCase().trim() ?? "";
        try {
          if (!row.name?.trim()) throw new Error("Name is required.");
          if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
            throw new Error("A valid email is required.");
          }
          if (!row.college?.trim()) throw new Error("College is required.");
          if (!row.rollNumber?.trim()) throw new Error("Roll number is required.");
          if (seen.has(email)) {
            result.skipped += 1;
            return;
          }

          const participantId = `CAP-${String(nextId).padStart(4, "0")}`;
          this.participants.push({
            id: participantId,
            name: row.name.trim(),
            email,
            rollNumber: row.rollNumber.trim(),
            college: row.college.trim(),
            totalPoints: 0,
            rank: this.participants.length + 1,
          });
          this.assignLiveTasks(participantId);
          nextId += 1;
          seen.add(email);
          result.created += 1;
        } catch (err) {
          result.errors.push({
            row: index + 1,
            email: email || undefined,
            message: err instanceof Error ? err.message : "Unknown import error",
          });
        }
      });

      return result;
    });
  }

  public async updateParticipant(id: string, patch: Partial<CreateParticipantParams>): Promise<ParticipantDetail> {
    return this.lock(() => {
      const p = this.participants.find((part) => part.id === id);
      if (!p) throw new ApiError(404, "NOT_FOUND", "Participant not found");
      if (patch.name) p.name = patch.name;
      if (patch.college) p.college = patch.college;
      if (patch.rollNumber) p.rollNumber = patch.rollNumber;
      return {
        id: p.id,
        userId: null,
        name: p.name,
        email: p.email,
        phone: patch.phone ?? null,
        college: p.college,
        branch: patch.branch ?? null,
        year: patch.year ?? null,
        city: patch.city ?? null,
        rollNumber: p.rollNumber,
        socialHandles: patch.socialHandles ?? null,
        status: patch.status || "Active",
        totalPoints: p.totalPoints,
        rank: p.rank,
        tasksCompleted: this.participantStats(p.id).completed,
        lateCount: this.participantStats(p.id).late,
        termsAcceptedAt: new Date().toISOString(),
        deletedAt: null,
        createdAt: new Date().toISOString(),
      };
    });
  }

  public async softDeleteParticipant(id: string): Promise<void> {
    return this.lock(async () => {
      this.deletedParticipantIds.add(id);
      await this.recalculateTotalsAndRanks();
    });
  }

  public async restoreParticipant(id: string): Promise<void> {
    return this.lock(async () => {
      this.deletedParticipantIds.delete(id);
      await this.recalculateTotalsAndRanks();
    });
  }

  public async bulkUpdateParticipantStatus(ids: string[]): Promise<number> {
    return ids.length;
  }

  // ──────────────────────────────────────────────────────────────────────────
  // Central Task Store & Task-wise reporting (PRD §6.2 D & §9.7)
  // ──────────────────────────────────────────────────────────────────────────

  private checkScheduledTasks() {
    const now = Date.now();
    for (const t of this.tasks) {
      if (t.state === "Scheduled" && t.scheduledAt && new Date(t.scheduledAt).getTime() <= now) {
        t.state = "Live";
      }
    }
  }

  public async listTasks(state?: string): Promise<Task[]> {
    return this.lock(() => {
      this.checkScheduledTasks();
      const tasks =
        state && state !== "all"
          ? this.tasks.filter((t) => t.state === state)
          : this.tasks;
      return tasks.map((task) => ({
        ...task,
        assignedCount: this.taskAssignments.filter((assignment) => assignment.taskId === task.id).length,
      }));
    });
  }

  public async getTaskById(id: string): Promise<Task | null> {
    return this.lock(() => {
      this.checkScheduledTasks();
      const task = this.tasks.find((t) => t.id === id);
      if (!task) return null;
      return {
        ...task,
        assignedCount: this.taskAssignments.filter((assignment) => assignment.taskId === id).length,
      };
    });
  }

  public async createTask(params: CreateTaskParams): Promise<Task> {
    return this.lock(() => {
      const id = `task-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      const task: Task = {
        id,
        title: params.title,
        description: params.description ?? null,
        type: params.type || "proof_link",
        maxPoints: params.maxPoints,
        deadline: typeof params.deadline === "string" ? params.deadline : params.deadline.toISOString(),
        graceMinutes: params.graceMinutes ?? 60,
        penaltyRate: params.penaltyRate ?? 10,
        penaltyCap: params.penaltyCap ?? 50,
        cutoffDays: params.cutoffDays ?? 3,
        correctionWindowDays: params.correctionWindowDays ?? 3,
        isMandatory: params.isMandatory ?? true,
        assignedTo: params.assignedTo || "all",
        state: params.state || "Draft",
        scheduledAt: params.scheduledAt
          ? typeof params.scheduledAt === "string"
            ? params.scheduledAt
            : params.scheduledAt.toISOString()
          : null,
      };
      this.tasks.push(task);
      for (const participant of this.participants) {
        this.taskAssignments.push({
          taskId: task.id,
          participantId: participant.id,
          effectiveDeadlineAt: task.deadline,
        });
      }
      return task;
    });
  }

  public async updateTask(id: string, patch: Partial<CreateTaskParams>): Promise<Task> {
    return this.lock(() => {
      const task = this.tasks.find((t) => t.id === id);
      if (!task) throw new ApiError(404, "NOT_FOUND", "Task not found");
      const previousDeadline = task.deadline;
      if (patch.title !== undefined) task.title = patch.title;
      if (patch.description !== undefined) task.description = patch.description;
      if (patch.type !== undefined) task.type = patch.type;
      if (patch.maxPoints !== undefined) task.maxPoints = patch.maxPoints;
      if (patch.deadline !== undefined) {
        task.deadline = typeof patch.deadline === "string" ? patch.deadline : patch.deadline.toISOString();
        // Keep materialized assignments in sync, preserving participant extensions.
        for (const assignment of this.taskAssignments) {
          if (assignment.taskId === id && assignment.effectiveDeadlineAt === previousDeadline) {
            assignment.effectiveDeadlineAt = task.deadline;
          }
        }
      }
      if (patch.graceMinutes !== undefined) task.graceMinutes = patch.graceMinutes;
      if (patch.penaltyRate !== undefined) task.penaltyRate = patch.penaltyRate;
      if (patch.penaltyCap !== undefined) task.penaltyCap = patch.penaltyCap;
      if (patch.cutoffDays !== undefined) task.cutoffDays = patch.cutoffDays;
      if (patch.correctionWindowDays !== undefined) task.correctionWindowDays = patch.correctionWindowDays;
      if (patch.isMandatory !== undefined) task.isMandatory = patch.isMandatory;
      if (patch.assignedTo !== undefined) task.assignedTo = patch.assignedTo;
      if (patch.state !== undefined) task.state = patch.state;
      if (patch.scheduledAt !== undefined) {
        task.scheduledAt = patch.scheduledAt
          ? typeof patch.scheduledAt === "string"
            ? patch.scheduledAt
            : patch.scheduledAt.toISOString()
          : null;
      }
      return task;
    });
  }

  public async duplicateTask(id: string): Promise<Task> {
    return this.lock(() => {
      const existing = this.tasks.find((t) => t.id === id);
      if (!existing) throw new ApiError(404, "NOT_FOUND", "Task not found");
      const clone: Task = {
        ...existing,
        id: `task-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        title: `Copy of ${existing.title}`,
        deadline: new Date(Date.now() + 7 * 86400000).toISOString(),
        state: "Draft",
        createdAt: new Date().toISOString(),
      };
      this.tasks.push(clone);
      for (const participant of this.participants) {
        this.taskAssignments.push({
          taskId: clone.id,
          participantId: participant.id,
          effectiveDeadlineAt: clone.deadline,
        });
      }
      return clone;
    });
  }

  public async deleteTask(id: string): Promise<void> {
    return this.lock(() => {
      const index = this.tasks.findIndex((t) => t.id === id);
      if (index === -1) {
        throw new ApiError(404, "NOT_FOUND", `Task '${id}' not found.`);
      }
      const task = this.tasks[index];
      if (this.submissions.some((s) => s.taskId === id)) {
        throw new ApiError(
          409,
          "CONFLICT",
          `Task '${task.title}' has participant submissions and cannot be deleted. Close or archive it instead.`
        );
      }
      if (this.quizResponses.some((r) => r.taskId === id)) {
        throw new ApiError(
          409,
          "CONFLICT",
          `Task '${task.title}' has participant quiz responses and cannot be deleted. Close or archive it instead.`
        );
      }
      this.taskAssignments = this.taskAssignments.filter((a) => a.taskId !== id);
      this.extensions = this.extensions.filter((e) => e.taskId !== id);
      this.quizzes = this.quizzes.filter((q) => q.taskId !== id);
      this.tasks.splice(index, 1);
    });
  }

  public async getTaskReport(taskId: string, query?: TaskReportQuery): Promise<TaskReport> {
    return this.lock(async () => {
      const task = this.tasks.find((t) => t.id === taskId);
      if (!task) throw new ApiError(404, "NOT_FOUND", "Task not found");
      const baseResult = await this.list({ taskId, pageSize: 1000 });
      let rows = baseResult.submissions;
      if (query?.status && query.status !== "all" && query.status !== "assigned") {
        if (query.status === "on_time" || query.status === "onTime") {
          rows = rows.filter((r) => r.rowStatus !== "missing" && !r.timing.isLate);
        } else if (query.status === "late") {
          rows = rows.filter((r) => r.rowStatus !== "missing" && r.timing.isLate);
        } else {
          rows = rows.filter((r) => r.rowStatus === query.status);
        }
      }
      if (query?.college) {
        const target = query.college.trim().toLowerCase();
        rows = rows.filter((r) => r.participant.college.trim().toLowerCase() === target);
      }
      if (query?.reviewerId) {
        rows =
          query.reviewerId === "unassigned"
            ? rows.filter((r) => !r.assignedReviewer)
            : rows.filter((r) => r.assignedReviewer?.id === query.reviewerId);
      }
      if (query?.timing === "on_time") {
        rows = rows.filter((r) => r.rowStatus !== "missing" && !r.timing.isLate);
      } else if (query?.timing === "late") {
        rows = rows.filter((r) => r.rowStatus !== "missing" && r.timing.isLate);
      } else if (query?.timing === "missing") {
        rows = rows.filter((r) => r.rowStatus === "missing");
      }

      return {
        taskId,
        taskTitle: task.title,
        counts: {
          assigned: baseResult.counts.all,
          onTime: baseResult.counts.all - baseResult.counts.late - baseResult.counts.missing,
          late: baseResult.counts.late,
          pendingReview: baseResult.counts.pending_review,
          approved: baseResult.counts.approved,
          needsChanges: baseResult.counts.needs_changes,
          rejected: baseResult.counts.rejected,
          missing: baseResult.counts.missing,
        },
        participants: rows,
        filters: {
          colleges: baseResult.filters.colleges,
          reviewers: baseResult.filters.reviewers,
        },
      };
    });
  }

  public async listExtensions(taskId?: string): Promise<ExtensionItem[]> {
    return this.lock(() =>
      this.extensions
        .filter((e) => !taskId || e.taskId === taskId)
        .map((e) => ({
          id: e.id,
          taskId: e.taskId,
          taskTitle: this.tasks.find((t) => t.id === e.taskId)?.title,
          participantId: e.participantId,
          participantName: this.participants.find((p) => p.id === e.participantId)?.name,
          groupLabel: null,
          originalDeadline: e.originalDeadline,
          newDeadline: e.newDeadline,
          reason: e.reason,
          grantedBy: e.grantedBy,
          grantedAt: e.grantedAt,
          revokedAt: e.revokedAt ?? null,
          revokedBy: e.revokedBy ?? null,
        }))
    );
  }

  public async listAuditLogs(
    query: ListAuditLogsQuery,
    actor: AdminUser
  ): Promise<ListAuditLogsResult> {
    if (actor.role === "viewer") {
      throw new ApiError(403, "FORBIDDEN", "Viewers cannot access audit logs.");
    }
    const page = Math.max(1, query.page || 1);
    const pageSize = Math.min(200, Math.max(1, query.pageSize || 50));
    const allLogs: AuditLogEntry[] = [];
    for (const sub of this.submissions) {
      for (const h of sub.history) {
        allLogs.push({
          id: h.id,
          entity: "submission",
          entityId: sub.id,
          action: h.decision ?? h.type,
          reason: h.reason ?? null,
          changedBy: h.actor,
          timestamp: h.at,
        });
      }
    }
    let filtered = allLogs;
    if (actor.role === "reviewer") {
      filtered = filtered.filter((l) => l.changedBy === actor.id || l.changedBy === actor.name);
    } else if (query.changedBy) {
      filtered = filtered.filter((l) => l.changedBy === query.changedBy);
    }
    if (query.entity) filtered = filtered.filter((l) => l.entity === query.entity);
    if (query.action) filtered = filtered.filter((l) => l.action === query.action);
    filtered.sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());
    const start = (page - 1) * pageSize;
    return {
      logs: filtered.slice(start, start + pageSize),
      total: filtered.length,
      page,
      pageSize,
    };
  }

  public async previewRetroactiveTaskUpdate(
    taskId: string,
    patch: RetroactiveTaskPatch
  ): Promise<RetroactiveTaskPreview> {
    return this.lock(() => {
      const task = this.tasks.find((t) => t.id === taskId);
      if (!task) throw new ApiError(404, "NOT_FOUND", "Task not found.");
      const nextDeadline = patch.deadline ?? task.deadline;
      const nextGrace = patch.graceMinutes ?? task.graceMinutes;
      const nextRate = patch.penaltyRate ?? task.penaltyRate;
      const nextCap = patch.penaltyCap ?? task.penaltyCap;
      const nextCutoff = patch.cutoffDays ?? task.cutoffDays;
      const quizMax = task.type === "both" ? this.getQuizMaxForTask(taskId) : 0;
      const proofMax = task.type === "both" ? Math.max(0, task.maxPoints - quizMax) : task.maxPoints;

      const impacts: RetroactiveSubmissionImpact[] = [];
      for (const sub of this.submissions) {
        if (sub.taskId !== taskId || sub.driveLink.startsWith("in-site-quiz://")) continue;
        const ext = this.extensions.find(
          (e) => e.taskId === taskId && e.participantId === sub.participantId && !e.revokedAt
        );
        const effDeadline = ext ? ext.newDeadline : nextDeadline;
        const recalc = calculateSubmissionPenalty(new Date(sub.firstSubmittedAt), {
          deadline: effDeadline,
          graceMinutes: nextGrace,
          penaltyRate: nextRate,
          penaltyCap: nextCap,
          maxPoints: proofMax,
          cutoffDays: nextCutoff,
        });
        let newFinal = sub.finalPoints;
        if (sub.status === "approved" && sub.pointsAwarded !== null) {
          const proofScore = calculateFinalScore(sub.pointsAwarded, recalc.penaltyPoints, proofMax);
          newFinal = proofScore.finalPoints;
        }
        if (sub.penaltyPoints !== recalc.penaltyPoints || sub.finalPoints !== newFinal) {
          impacts.push({
            submissionId: sub.id,
            participantId: sub.participantId,
            participantName:
              this.participants.find((p) => p.id === sub.participantId)?.name ?? sub.participantId,
            oldPenaltyPoints: sub.penaltyPoints,
            newPenaltyPoints: recalc.penaltyPoints,
            oldFinalPoints: sub.finalPoints,
            newFinalPoints: newFinal,
          });
        }
      }
      return {
        taskId,
        taskTitle: task.title,
        affectedCount: impacts.length,
        impacts,
      };
    });
  }

  public async applyRetroactiveTaskUpdate(
    taskId: string,
    patch: RetroactiveTaskPatch,
    reason: string,
    actor: AdminUser
  ): Promise<RetroactiveTaskApplyResult> {
    if (actor.role !== "super_admin") {
      throw new ApiError(403, "FORBIDDEN", "Only Super Admins can apply retroactive policy changes.");
    }
    if (!reason || reason.trim().length < 10) {
      throw new ApiError(422, "REASON_REQUIRED", "Audit reason must be at least 10 characters.");
    }
    const preview = await this.previewRetroactiveTaskUpdate(taskId, patch);
    return this.lock(async () => {
      const task = this.tasks.find((t) => t.id === taskId);
      if (!task) throw new ApiError(404, "NOT_FOUND", "Task not found.");
      if (patch.deadline) task.deadline = patch.deadline;
      if (patch.graceMinutes !== undefined) task.graceMinutes = patch.graceMinutes;
      if (patch.penaltyRate !== undefined) task.penaltyRate = patch.penaltyRate;
      if (patch.penaltyCap !== undefined) task.penaltyCap = patch.penaltyCap;
      if (patch.cutoffDays !== undefined) task.cutoffDays = patch.cutoffDays;

      const quizMax = task.type === "both" ? this.getQuizMaxForTask(taskId) : 0;
      const proofMax = task.type === "both" ? Math.max(0, task.maxPoints - quizMax) : task.maxPoints;

      for (const impact of preview.impacts) {
        const sub = this.submissions.find((s) => s.id === impact.submissionId);
        if (!sub) continue;
        const ext = this.extensions.find(
          (e) => e.taskId === taskId && e.participantId === sub.participantId && !e.revokedAt
        );
        const effDeadline = ext ? ext.newDeadline : task.deadline;
        const recalc = calculateSubmissionPenalty(new Date(sub.firstSubmittedAt), {
          deadline: effDeadline,
          graceMinutes: task.graceMinutes,
          penaltyRate: task.penaltyRate,
          penaltyCap: task.penaltyCap,
          maxPoints: proofMax,
          cutoffDays: task.cutoffDays,
        });
        sub.isLate = recalc.isLate;
        sub.penaltyDays = recalc.penaltyDays;
        sub.penaltyPoints = recalc.penaltyPoints;
        if (sub.status === "approved" && sub.pointsAwarded !== null) {
          const proofScore = calculateFinalScore(sub.pointsAwarded, recalc.penaltyPoints, proofMax);
          sub.penaltyApplied = proofScore.penaltyApplied;
          sub.finalPoints = proofScore.finalPoints;
        }
        sub.rev += 1;
      }

      await this.recalculateTotalsAndRanks();
      return {
        ...preview,
        applied: true,
        recalculatedParticipants: preview.affectedCount > 0,
      };
    });
  }

  // ──────────────────────────────────────────────────────────────────────────
  // Quizzes (PRD §6.1 D)
  // ──────────────────────────────────────────────────────────────────────────

  public async listQuizzes(): Promise<QuizDetail[]> {
    return this.lock(() => this.quizzes.map((quiz) => this.cloneQuiz(quiz)));
  }

  public async getQuizById(id: string): Promise<QuizDetail | null> {
    return this.lock(() => {
      const quiz = this.quizzes.find((q) => q.id === id);
      return quiz ? this.cloneQuiz(quiz) : null;
    });
  }

  public async saveQuiz(params: SaveQuizParams): Promise<QuizDetail> {
    return this.lock(() => {
      const task = this.tasks.find((t) => t.id === params.taskId);
      if (!task) {
        throw new ApiError(404, "NOT_FOUND", `Task '${params.taskId}' not found.`);
      }

      const index = params.id
        ? this.quizzes.findIndex((q) => q.id === params.id)
        : this.quizzes.findIndex((q) => q.taskId === params.taskId);

      if (params.id && index === -1) {
        throw new ApiError(404, "NOT_FOUND", `Quiz '${params.id}' not found.`);
      }

      if (index !== -1) {
        const conflict = this.quizzes.find(
          (q, i) => i !== index && q.taskId === params.taskId
        );
        if (conflict) {
          throw new ApiError(
            409,
            "CONFLICT",
            `Task '${params.taskId}' already has a quiz ('${conflict.id}').`
          );
        }
        const existing = this.quizzes[index];
        const updated: QuizDetail = {
          ...existing,
          taskId: params.taskId,
          title: params.title,
          description:
            params.description === undefined
              ? existing.description ?? null
              : params.description,
          durationMinutes: params.durationMinutes ?? existing.durationMinutes,
          questions: params.questions,
        };
        this.quizzes[index] = updated;
        return this.cloneQuiz(updated);
      }

      const created: QuizDetail = {
        id: params.id ?? `quiz-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        taskId: params.taskId,
        title: params.title,
        description: params.description ?? null,
        durationMinutes: params.durationMinutes ?? 15,
        questions: params.questions,
        createdAt: new Date().toISOString(),
      };
      this.quizzes.push(created);
      return this.cloneQuiz(created);
    });
  }

  public async deleteQuiz(id: string): Promise<void> {
    return this.lock(() => {
      const index = this.quizzes.findIndex((q) => q.id === id);
      if (index === -1) {
        throw new ApiError(404, "NOT_FOUND", `Quiz '${id}' not found.`);
      }
      if (this.quizResponses.some((r) => r.quizId === id)) {
        throw new ApiError(
          409,
          "CONFLICT",
          `Quiz '${id}' has participant responses and cannot be deleted.`
        );
      }
      this.quizzes.splice(index, 1);
    });
  }

  private cloneQuiz(quiz: QuizDetail): QuizDetail {
    return {
      ...quiz,
      questions: quiz.questions.map((question) => ({
        ...question,
        options: [...question.options],
        ...(question.correctOptionIndices
          ? { correctOptionIndices: [...question.correctOptionIndices] }
          : {}),
      })),
    };
  }

  public async getQuizByTaskId(taskId: string, sanitize = true): Promise<QuizDetail | null> {
    return this.lock(() => {
      const q = this.quizzes.find((quiz) => quiz.taskId === taskId);
      if (!q) return null;
      const questions = q.questions.map((qu) =>
        sanitize ? sanitizeQuizQuestion(qu) : { ...qu, options: [...qu.options] }
      );
      return {
        ...q,
        questions,
      };
    });
  }

  public async startQuiz(
    taskId: string,
    participantId: string
  ): Promise<QuizDetail & { startedAt?: string; expiresAt?: string }> {
    return this.lock(() => {
      const task = this.tasks.find((candidate) => candidate.id === taskId);
      if (!task) {
        throw new ApiError(404, "NOT_FOUND", `Task '${taskId}' not found.`);
      }
      if (task.type !== "quiz" && task.type !== "both") {
        throw new ApiError(409, "NOT_A_QUIZ", "This task does not have an in-site quiz.");
      }
      if (task.state !== "Live") {
        throw new ApiError(409, "QUIZ_NOT_OPEN", "This quiz is not open for attempts yet.");
      }

      const participant = this.participants.find((p) => p.id === participantId);
      if (participant && !matchesAssignedTo(task.assignedTo, { id: participant.id, college: participant.college })) {
        throw new ApiError(403, "FORBIDDEN", "This quiz is not assigned to you.");
      }

      const existing = this.quizResponses.find(
        (response) => response.taskId === taskId && response.participantId === participantId
      );
      if (existing && existing.isCompleted) {
        throw new ApiError(409, "ALREADY_SUBMITTED", "Single-attempt rule: You have already submitted this quiz.");
      }

      const quiz = this.quizzes.find((candidate) => candidate.taskId === taskId);
      if (!quiz) {
        throw new ApiError(404, "NOT_FOUND", "No quiz found for this task.");
      }

      const assignment = this.taskAssignments.find(
        (candidate) => candidate.taskId === taskId && candidate.participantId === participantId
      );
      const extension = this.extensions.find(
        (candidate) =>
          candidate.taskId === taskId && candidate.participantId === participantId && !candidate.revokedAt
      );
      const deadline = extension
        ? new Date(extension.newDeadline).getTime()
        : assignment
          ? new Date(assignment.effectiveDeadlineAt).getTime()
          : new Date(task.deadline).getTime();
      const closesAt = deadline + (task.graceMinutes ?? 0) * 60_000;
      if (Date.now() > closesAt) {
        throw new ApiError(409, "DEADLINE_PASSED", "The deadline for this quiz has passed.");
      }

      const now = new Date();
      let startedAt = existing?.startedAt;
      if (!startedAt) {
        startedAt = now.toISOString();
        this.quizResponses.push({
          id: `qr-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          quizId: quiz.id,
          taskId,
          participantId,
          answers: {},
          score: 0,
          startedAt,
          submittedAt: startedAt,
          isCompleted: false,
        });
      }

      const expiresAtMs = Math.min(
        new Date(startedAt).getTime() + quiz.durationMinutes * 60_000,
        closesAt
      );

      return {
        ...quiz,
        questions: quiz.questions.map((question) => sanitizeQuizQuestion(question)),
        startedAt,
        expiresAt: new Date(expiresAtMs).toISOString(),
      };
    });
  }

  public async submitQuiz(params: SubmitQuizParams): Promise<SubmitQuizResult> {
    return this.lock(async () => {
      const task = this.tasks.find((candidate) => candidate.id === params.taskId);
      if (!task) {
        throw new ApiError(404, "NOT_FOUND", `Task '${params.taskId}' not found.`);
      }
      if (task.type !== "quiz" && task.type !== "both") {
        throw new ApiError(409, "NOT_A_QUIZ", "This task does not have an in-site quiz.");
      }
      if (task.state !== "Live") {
        throw new ApiError(409, "QUIZ_NOT_OPEN", "This quiz is not open for attempts yet.");
      }

      const participant = this.participants.find((p) => p.id === params.participantId);
      if (participant && !matchesAssignedTo(task.assignedTo, { id: participant.id, college: participant.college })) {
        throw new ApiError(403, "FORBIDDEN", "This quiz is not assigned to you.");
      }

      const quiz = this.quizzes.find((q) => q.taskId === params.taskId);
      if (!quiz) throw new ApiError(404, "NOT_FOUND", "Quiz not found for this task");

      const existingResp = this.quizResponses.find(
        (r) => r.taskId === params.taskId && r.participantId === params.participantId
      );
      if (existingResp && existingResp.isCompleted) {
        throw new ApiError(409, "ALREADY_SUBMITTED", "Single-attempt rule: You have already submitted this quiz.");
      }

      const now = new Date();
      const extension = this.extensions.find(
        (candidate) =>
          candidate.taskId === params.taskId && candidate.participantId === params.participantId && !candidate.revokedAt
      );
      const assignment = this.taskAssignments.find(
        (candidate) =>
          candidate.taskId === params.taskId && candidate.participantId === params.participantId
      );
      const effectiveDeadlineMs = extension
        ? new Date(extension.newDeadline).getTime()
        : assignment
          ? new Date(assignment.effectiveDeadlineAt).getTime()
          : new Date(task.deadline).getTime();
      const closesAtMs = effectiveDeadlineMs + (task.graceMinutes ?? 0) * 60_000;
      if (now.getTime() > closesAtMs) {
        throw new ApiError(409, "DEADLINE_PASSED", "The deadline for this quiz has passed.");
      }

      // Require a server-persisted draft from startQuiz() so the timer cannot be bypassed client-side.
      if (!existingResp) {
        throw new ApiError(
          409,
          "QUIZ_NOT_STARTED",
          "Quiz attempt was not started. Please open the quiz before submitting."
        );
      }
      const effectiveStartedAt = new Date(existingResp.startedAt);
      const maxAllowedMs =
        effectiveStartedAt.getTime() + quiz.durationMinutes * 60_000 + QUIZ_TIMER_BUFFER_MS;
      if (now.getTime() > maxAllowedMs) {
        throw new ApiError(
          409,
          "QUIZ_TIME_EXPIRED",
          "The quiz timer has expired. Late quiz submissions are not accepted."
        );
      }

      const scored = scoreQuizAttempt(quiz.questions, params.answers);
      const normalizedAnswers: Record<string, number[]> = {};
      for (const entry of scored.answers) {
        normalizedAnswers[entry.questionId] = entry.selectedIndices;
      }

      let responseId: string;
      if (existingResp) {
        responseId = existingResp.id;
        existingResp.answers = normalizedAnswers;
        existingResp.score = scored.score;
        existingResp.submittedAt = now.toISOString();
        existingResp.isCompleted = true;
      } else {
        responseId = `qr-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
        this.quizResponses.push({
          id: responseId,
          quizId: quiz.id,
          taskId: params.taskId,
          participantId: params.participantId,
          answers: normalizedAnswers,
          score: scored.score,
          startedAt: effectiveStartedAt.toISOString(),
          submittedAt: now.toISOString(),
          isCompleted: true,
        });
      }

      // A quiz attempt implies an assignment; the admin queue/report read task assignments.
      if (!assignment) {
        this.taskAssignments.push({
          taskId: params.taskId,
          participantId: params.participantId,
          effectiveDeadlineAt: new Date(effectiveDeadlineMs).toISOString(),
        });
      }

      let subDetail: SubmissionDetail | null = null;
      if (task.type === "quiz") {
        const submissionId = `sub-${params.taskId}-${params.participantId}`;
        let existingSub = this.submissions.find(
          (s) => s.taskId === params.taskId && s.participantId === params.participantId
        );
        if (existingSub) {
          existingSub.status = "approved";
          existingSub.pointsAwarded = scored.score;
          existingSub.finalPoints = scored.score;
          existingSub.penaltyApplied = 0;
          existingSub.rev += 1;
        } else {
          existingSub = {
            id: submissionId,
            taskId: params.taskId,
            participantId: params.participantId,
            driveLink: `in-site-quiz://${quiz.id}/${responseId}`,
            linkKey: `quiz-${quiz.id}`,
            notes: null,
            submittedAt: now.toISOString(),
            firstSubmittedAt: now.toISOString(),
            versionNo: 1,
            rev: 1,
            isLate: false,
            penaltyDays: 0,
            penaltyPercent: 0,
            penaltyPoints: 0,
            status: "approved",
            assignedReviewerId: null,
            pointsAwarded: scored.score,
            penaltyApplied: 0,
            finalPoints: scored.score,
            correctionDeadline: null,
            effectiveDeadline: new Date(effectiveDeadlineMs).toISOString(),
            policySnapshot: {
              deadline: new Date(effectiveDeadlineMs).toISOString(),
              graceMinutes: task.graceMinutes,
              penaltyRate: task.penaltyRate,
              penaltyCap: task.penaltyCap,
              maxPoints: scored.maxQuizPoints,
              cutoffDays: task.cutoffDays,
              correctionWindowDays: task.correctionWindowDays,
            },
            versions: [],
            history: [
              {
                id: crypto.randomUUID(),
                type: "submitted",
                at: now.toISOString(),
                actor: participant?.name ?? params.participantId,
                text: `Completed in-site quiz (${scored.correctCount}/${scored.totalQuestions} correct, ${scored.score}/${scored.maxQuizPoints} pts).`,
                versionNo: 1,
              },
            ],
          };
          this.submissions.push(existingSub);
        }

        await this.recalculateTotalsAndRanks();
        subDetail = await this.getById(existingSub.id, {
          id: "system",
          name: "System",
          role: "super_admin",
          email: "system@cap",
        });
      } else {
        // Hybrid ("both"): preserve Drive proof submission without creating a fake approved row.
        const existingSub = this.submissions.find(
          (s) => s.taskId === params.taskId && s.participantId === params.participantId
        );
        if (existingSub) {
          await this.recalculateTotalsAndRanks();
          subDetail = await this.getById(existingSub.id, {
            id: "system",
            name: "System",
            role: "super_admin",
            email: "system@cap",
          });
        } else {
          await this.recalculateTotalsAndRanks();
        }
      }

      return {
        score: scored.score,
        maxPoints: scored.maxQuizPoints,
        correctCount: scored.correctCount,
        totalQuestions: scored.totalQuestions,
        submission: subDetail,
      };
    });
  }

  // ──────────────────────────────────────────────────────────────────────────
  // No-Code Content Management (CMS) (PRD §6.2 H)
  // ──────────────────────────────────────────────────────────────────────────

  public async getPublicContent(): Promise<PublicContent> {
    return this.lock(() => {
      const publishedFaqs = this.faqs.filter((f) => f.status === "published");
      const publishedBenefits = this.benefits.filter((b) => b.status === "published");
      const programInfo: Record<string, { value: string; status: string }> = {};
      for (const [k, v] of Object.entries(this.programInfo)) {
        programInfo[k] = { value: v.value, status: v.status };
      }
      const publishedMilestones = this.milestones.filter((m) => m.status === "published");
      const publishedTestimonials = this.testimonials.filter((t) => t.status === "published" && t.consentStatus === "granted");
      const now = Date.now();
      const activeAnnouncements = this.announcements.filter(
        (a) =>
          a.status === "published" &&
          (!a.publishFrom || new Date(a.publishFrom).getTime() <= now) &&
          (!a.publishTo || new Date(a.publishTo).getTime() >= now)
      );

      return {
        faqs: publishedFaqs,
        benefits: publishedBenefits,
        programInfo,
        milestones: publishedMilestones,
        testimonials: publishedTestimonials,
        announcements: activeAnnouncements,
      };
    });
  }

  public async listFaqs(status?: string): Promise<FaqItem[]> {
    return this.lock(() => {
      if (status) return this.faqs.filter((f) => f.status === status);
      return this.faqs;
    });
  }

  public async saveFaq(item: Partial<FaqItem> & { id?: string }, actor: AdminUser): Promise<FaqItem> {
    return this.lock(() => {
      const id = item.id || `faq-${Date.now()}`;
      const existing = this.faqs.find((f) => f.id === id);

      const nextStatus = item.status ?? existing?.status ?? "draft";
      const nextRequires = item.requiresConfirmation ?? existing?.requiresConfirmation ?? false;
      const confirmed = { ...item };

      // Super Admin publishing guard (PRD 6.2 H).
      if (nextStatus === "published" && nextRequires) {
        if (actor.role !== "super_admin") {
          throw new ApiError(
            403,
            "CONFIRMATION_REQUIRED",
            "This content requires Super Admin confirmation before it can be published."
          );
        }
        if (!existing?.confirmedAt) {
          confirmed.confirmedBy = actor.id;
          confirmed.confirmedAt = new Date().toISOString();
        }
      }

      if (existing) {
        Object.assign(existing, confirmed, { updatedAt: new Date().toISOString() });
        return existing;
      }
      const newFaq: FaqItem = {
        id,
        group: item.group || "about",
        question: item.question || "",
        answer: item.answer || "",
        displayOrder: item.displayOrder ?? 0,
        status: item.status || "draft",
        requiresConfirmation: item.requiresConfirmation ?? false,
        confirmedBy: confirmed.confirmedBy ?? null,
        confirmedAt: confirmed.confirmedAt ?? null,
        updatedBy: actor.id,
        updatedAt: new Date().toISOString(),
      };
      this.faqs.push(newFaq);
      return newFaq;
    });
  }

  public async deleteFaq(id: string): Promise<void> {
    return this.lock(() => {
      this.faqs = this.faqs.filter((f) => f.id !== id);
    });
  }

  public async listBenefits(status?: string): Promise<BenefitItem[]> {
    return this.lock(() => {
      if (status) return this.benefits.filter((b) => b.status === status);
      return this.benefits;
    });
  }

  public async saveBenefit(
    item: Partial<BenefitItem> & { id?: string },
    actor: AdminUser
  ): Promise<BenefitItem> {
    return this.lock(() => {
      const id = item.id || `benefit-${Date.now()}`;
      const existing = this.benefits.find((b) => b.id === id);

      const nextStatus = item.status ?? existing?.status ?? "draft";
      const nextRequires = item.requiresConfirmation ?? existing?.requiresConfirmation ?? false;
      const confirmed = { ...item };

      if (nextStatus === "published" && nextRequires) {
        if (actor.role !== "super_admin") {
          throw new ApiError(
            403,
            "CONFIRMATION_REQUIRED",
            "This content requires Super Admin confirmation before it can be published."
          );
        }
        if (!existing?.confirmedAt) {
          confirmed.confirmedBy = actor.id;
          confirmed.confirmedAt = new Date().toISOString();
        }
      }

      if (existing) {
        Object.assign(existing, confirmed);
        return existing;
      }
      const newBenefit: BenefitItem = {
        id,
        title: item.title || "",
        description: item.description || "",
        icon: item.icon || "star",
        tier: item.tier || "experience",
        displayOrder: item.displayOrder ?? 0,
        status: item.status || "draft",
        requiresConfirmation: item.requiresConfirmation ?? false,
        confirmedBy: confirmed.confirmedBy ?? null,
        confirmedAt: confirmed.confirmedAt ?? null,
      };
      this.benefits.push(newBenefit);
      return newBenefit;
    });
  }

  public async deleteBenefit(id: string): Promise<void> {
    return this.lock(() => {
      this.benefits = this.benefits.filter((b) => b.id !== id);
    });
  }

  public async getProgramInfo(): Promise<Record<string, ProgramInfoItem>> {
    return this.lock(() => {
      return this.programInfo;
    });
  }

  public async updateProgramInfo(key: string, value: string, status: "confirmed" | "placeholder"): Promise<ProgramInfoItem> {
    return this.lock(() => {
      const item: ProgramInfoItem = {
        key,
        value,
        status,
        updatedAt: new Date().toISOString(),
      };
      this.programInfo[key] = item;
      return item;
    });
  }

  public async listMilestones(): Promise<MilestoneItem[]> {
    return this.lock(() => {
      return this.milestones;
    });
  }

  public async saveMilestone(item: Partial<MilestoneItem> & { id?: string }): Promise<MilestoneItem> {
    return this.lock(() => {
      const id = item.id || `milestone-${Date.now()}`;
      const existing = this.milestones.find((m) => m.id === id);
      if (existing) {
        Object.assign(existing, item);
        return existing;
      }
      const newM: MilestoneItem = {
        id,
        label: item.label || "",
        phase: item.phase || "",
        isPeak: item.isPeak ?? false,
        displayOrder: item.displayOrder ?? 0,
        status: item.status || "draft",
      };
      this.milestones.push(newM);
      return newM;
    });
  }

  public async deleteMilestone(id: string): Promise<void> {
    return this.lock(() => {
      this.milestones = this.milestones.filter((m) => m.id !== id);
    });
  }

  public async listTestimonials(status?: string): Promise<TestimonialItem[]> {
    return this.lock(() => {
      if (status) return this.testimonials.filter((t) => t.status === status);
      return this.testimonials;
    });
  }

  public async saveTestimonial(item: Partial<TestimonialItem> & { id?: string }): Promise<TestimonialItem> {
    return this.lock(() => {
      const id = item.id || `testimonial-${Date.now()}`;
      const existing = this.testimonials.find((t) => t.id === id);

      const nextConsent = (item.consentStatus ?? existing?.consentStatus ?? "granted") as
        | "granted"
        | "withdrawn";
      let nextStatus = item.status ?? existing?.status ?? "draft";

      const isWithdrawingConsent =
        existing?.consentStatus === "granted" && nextConsent === "withdrawn";
      if (nextConsent === "withdrawn") {
        if (!isWithdrawingConsent && item.status === "published") {
          throw new ApiError(
            422,
            "CONSENT_REQUIRED",
            "Cannot publish a testimonial without granted consent."
          );
        }
        nextStatus = "hidden";
      } else if (nextStatus === "published" && nextConsent !== "granted") {
        throw new ApiError(
          422,
          "CONSENT_REQUIRED",
          "Cannot publish a testimonial unless consentStatus is 'granted'."
        );
      }

      const consentRecordedAt =
        item.consentRecordedAt ??
        (existing && existing.consentStatus === nextConsent
          ? existing.consentRecordedAt
          : new Date().toISOString());

      if (existing) {
        Object.assign(existing, item, {
          consentStatus: nextConsent,
          consentRecordedAt,
          status: nextStatus,
          updatedAt: new Date().toISOString(),
        });
        return existing;
      }
      const newT: TestimonialItem = {
        id,
        participantName: item.participantName || "",
        photoUrl: item.photoUrl,
        photoAlt: item.photoAlt,
        college: item.college,
        year: item.year,
        roleOrCohort: item.roleOrCohort,
        sourceLabel: item.sourceLabel || "pilot",
        quote: item.quote || "",
        verifiedAchievement: item.verifiedAchievement,
        consentStatus: nextConsent,
        consentRecordedAt,
        status: nextStatus,
        displayOrder: item.displayOrder ?? 0,
        updatedAt: new Date().toISOString(),
      };
      this.testimonials.push(newT);
      return newT;
    });
  }

  public async deleteTestimonial(id: string): Promise<void> {
    return this.lock(() => {
      this.testimonials = this.testimonials.filter((t) => t.id !== id);
    });
  }

  public async listAnnouncements(): Promise<AnnouncementItem[]> {
    return this.lock(() => {
      return this.announcements;
    });
  }

  public async saveAnnouncement(
    item: Partial<AnnouncementItem> & { id?: string },
    actor: AdminUser
  ): Promise<AnnouncementItem> {
    return this.lock(() => {
      const id = item.id || `announcement-${Date.now()}`;
      const existing = this.announcements.find((a) => a.id === id);
      if (existing) {
        Object.assign(existing, item, { updatedBy: actor.id });
        return existing;
      }
      const newA: AnnouncementItem = {
        id,
        title: item.title || "",
        body: item.body || "",
        status: item.status || "draft",
        publishFrom: item.publishFrom ?? null,
        publishTo: item.publishTo ?? null,
        updatedBy: actor.id,
        createdAt: new Date().toISOString(),
      };
      this.announcements.push(newA);
      return newA;
    });
  }

  public async deleteAnnouncement(id: string): Promise<void> {
    return this.lock(() => {
      this.announcements = this.announcements.filter((a) => a.id !== id);
    });
  }
}
