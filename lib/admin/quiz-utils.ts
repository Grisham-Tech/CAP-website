import type { QuizQuestion, QuizSummary, QuizSummaryAnswer } from "@/lib/repositories/types";

/** Small network buffer (ms) added to quiz durationMinutes when checking expiry server-side. */
export const QUIZ_TIMER_BUFFER_MS = 30_000;

/** Returns sorted unique non-negative integer indices. */
export function sortUniqueIndices(indices: number[]): number[] {
  return Array.from(
    new Set(indices.filter((n) => Number.isInteger(n) && n >= 0))
  ).sort((a, b) => a - b);
}

/**
 * Extracts normalized correct option indices from a question,
 * falling back to legacy single `correctOptionIndex` when needed.
 */
export function normalizeCorrectOptionIndices(
  question: Pick<QuizQuestion, "correctOptionIndices" | "correctOptionIndex">
): number[] {
  if (Array.isArray(question.correctOptionIndices) && question.correctOptionIndices.length > 0) {
    return sortUniqueIndices(question.correctOptionIndices);
  }
  if (typeof question.correctOptionIndex === "number" && Number.isInteger(question.correctOptionIndex) && question.correctOptionIndex >= 0) {
    return [question.correctOptionIndex];
  }
  return [];
}

/** Normalizes a participant answer entry (array or legacy single index) into sorted unique indices. */
export function normalizeSelectedIndices(raw: number[] | number | undefined | null): number[] {
  if (Array.isArray(raw)) {
    return sortUniqueIndices(raw);
  }
  if (typeof raw === "number" && Number.isInteger(raw) && raw >= 0) {
    return [raw];
  }
  return [];
}

/** Exact-set equality between selected and correct option indices (both sorted unique). */
export function isExactSetMatch(selected: number[], correct: number[]): boolean {
  if (correct.length === 0 || selected.length !== correct.length) {
    return false;
  }
  for (let i = 0; i < correct.length; i += 1) {
    if (selected[i] !== correct[i]) {
      return false;
    }
  }
  return true;
}

/** Removes both modern and legacy answer-key fields from a question before sending to students. */
export function sanitizeQuizQuestion(question: QuizQuestion): QuizQuestion {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { correctOptionIndices, correctOptionIndex, ...rest } = question;
  return {
    ...rest,
    options: [...rest.options],
  };
}

/** Returns total possible points for a quiz question list. */
export function getQuizMaxPoints(questions: Pick<QuizQuestion, "points">[]): number {
  return questions.reduce((sum, q) => sum + (q.points || 0), 0);
}

/** Scores a participant's quiz answers using exact-set matching per question. */
export function scoreQuizAttempt(
  questions: QuizQuestion[],
  rawAnswers: Record<string, number[] | number>
): {
  score: number;
  maxQuizPoints: number;
  correctCount: number;
  totalQuestions: number;
  answers: QuizSummaryAnswer[];
} {
  let score = 0;
  let maxQuizPoints = 0;
  let correctCount = 0;

  const answers: QuizSummaryAnswer[] = questions.map((q) => {
    const correctIndices = normalizeCorrectOptionIndices(q);
    const selectedIndices = normalizeSelectedIndices(rawAnswers[q.id]);
    const isCorrect = isExactSetMatch(selectedIndices, correctIndices);
    const pointsEarned = isCorrect ? q.points : 0;

    maxQuizPoints += q.points;
    score += pointsEarned;
    if (isCorrect) correctCount += 1;

    return {
      questionId: q.id,
      question: q.question,
      options: [...q.options],
      selectedIndices,
      correctIndices,
      pointsEarned,
      maxPoints: q.points,
      isCorrect,
    };
  });

  return {
    score,
    maxQuizPoints,
    correctCount,
    totalQuestions: questions.length,
    answers,
  };
}

/** Builds the admin QuizSummary object from stored quiz questions and response answers. */
export function buildQuizSummary(
  quizTitle: string,
  questions: QuizQuestion[],
  rawAnswers: Record<string, number[] | number>,
  submittedAt: string
): QuizSummary {
  const scored = scoreQuizAttempt(questions, rawAnswers);
  return {
    quizTitle,
    score: scored.score,
    maxQuizPoints: scored.maxQuizPoints,
    correctCount: scored.correctCount,
    totalQuestions: scored.totalQuestions,
    submittedAt,
    answers: scored.answers,
  };
}

/**
 * Checks whether a participant matches a task's `assignedTo` targeting string.
 * Supported formats:
 * - empty / "all" -> everyone
 * - "college:College A,College B" -> case-insensitive college match
 * - "users:CAP-0001,CAP-0002" -> exact participant id match
 */
export function matchesAssignedTo(
  assignedTo: string | null | undefined,
  participant: { id: string; college: string }
): boolean {
  const raw = (assignedTo ?? "all").trim();
  if (!raw || raw.toLowerCase() === "all") {
    return true;
  }

  const lower = raw.toLowerCase();
  if (lower.startsWith("college:")) {
    const targets = raw
      .slice("college:".length)
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
    if (targets.length === 0) return true;
    return targets.includes(participant.college.trim().toLowerCase());
  }

  if (lower.startsWith("users:")) {
    const targets = raw
      .slice("users:".length)
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    if (targets.length === 0) return true;
    return targets.includes(participant.id.trim());
  }

  // Fallback for legacy untyped values: match college (case-insensitive) or participant ID.
  const entries = raw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const participantCollege = participant.college.trim().toLowerCase();
  const participantId = participant.id.trim();
  return entries.some(
    (entry) => entry === participantId || entry.toLowerCase() === participantCollege
  );
}
