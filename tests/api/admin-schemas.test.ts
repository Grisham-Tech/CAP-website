import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  grantExtensionSchema,
  participantRegisterSchema,
  quizQuestionSchema,
  retroactiveTaskUpdateSchema,
  saveQuizSchema,
  scoreAdjustmentSchema,
  submitQuizSchema,
  updateTaskSchema,
} from "../../lib/admin/schemas";

/**
 * Regression coverage for partial-update payloads.
 *
 * Zod 4 keeps field defaults when a schema is wrapped with `.partial()`, so
 * `createTaskSchema.partial()` made `PATCH /api/admin/tasks/[id]` reset
 * omitted task fields to their create-time defaults. The dedicated update
 * schemas must therefore never inject values that were not sent.
 */
describe("Admin partial-update schemas", () => {
  it("does not inject create-time defaults into a partial task update", () => {
    const parsed = updateTaskSchema.parse({ state: "Live" });

    assert.deepEqual(parsed, { state: "Live" });
  });

  it("still rejects unknown keys on a partial task update", () => {
    assert.throws(() => updateTaskSchema.parse({ state: "Live", unexpected: true }));
  });

  it("does not inject durationMinutes into a partial quiz update", () => {
    const parsed = saveQuizSchema.partial().parse({ title: "Updated title" });

    assert.deepEqual(parsed, { title: "Updated title" });
  });

  it("rejects a correctOptionIndex outside the options list", () => {
    assert.throws(() =>
      quizQuestionSchema.parse({
        id: "q1",
        question: "Pick one",
        options: ["A", "B"],
        points: 5,
        correctOptionIndex: 2,
      })
    );
  });

  it("normalizes legacy correctOptionIndex and multi-correct correctOptionIndices", () => {
    const legacy = quizQuestionSchema.parse({
      id: "q1",
      question: "Legacy question",
      options: ["A", "B", "C"],
      points: 5,
      correctOptionIndex: 1,
    });
    assert.deepEqual(legacy.correctOptionIndices, [1]);

    const multi = quizQuestionSchema.parse({
      id: "q2",
      question: "Multi-correct question",
      options: ["A", "B", "C"],
      points: 10,
      correctOptionIndices: [2, 0, 2],
    });
    assert.deepEqual(multi.correctOptionIndices, [0, 2]);

    assert.throws(() =>
      quizQuestionSchema.parse({
        id: "q3",
        question: "No answer key",
        options: ["A", "B"],
        points: 5,
      })
    );

    assert.throws(() =>
      quizQuestionSchema.parse({
        id: "q4",
        question: "Out of range multi",
        options: ["A", "B"],
        points: 5,
        correctOptionIndices: [0, 2],
      })
    );
  });

  it("accepts array answers in submitQuizSchema and optional startedAt", () => {
    const parsed = submitQuizSchema.parse({
      taskId: "task-quiz",
      participantId: "CAP-0001",
      answers: { q1: [0, 2], q2: [] },
    });
    assert.deepEqual(parsed.answers, { q1: [0, 2], q2: [] });

    assert.throws(() =>
      submitQuizSchema.parse({
        taskId: "task-quiz",
        participantId: "CAP-0001",
        answers: { q1: 1 },
      })
    );
  });

  it("accepts city, socialHandles, and termsAccepted in participantRegisterSchema", () => {
    const parsed = participantRegisterSchema.parse({
      name: "Asha Rao",
      email: "asha@example.com",
      college: "IIT Example",
      branch: "CSE",
      year: "2nd",
      phone: "9876543210",
      city: "Delhi",
      socialHandles: { instagram: "@asha" },
      termsAccepted: true,
    });
    assert.equal(parsed.city, "Delhi");
    assert.equal(parsed.termsAccepted, true);
  });

  it("requires a 10+ character reason on scoreAdjustmentSchema and retroactive apply", () => {
    assert.throws(() =>
      scoreAdjustmentSchema.parse({ participantId: "CAP-0001", pointsDelta: 10 })
    );
    assert.throws(() =>
      scoreAdjustmentSchema.parse({ participantId: "CAP-0001", pointsDelta: 10, reason: "short" })
    );
    const adj = scoreAdjustmentSchema.parse({
      participantId: "CAP-0001",
      pointsDelta: 10,
      reason: "Bonus for verified event lead",
    });
    assert.equal(adj.reason, "Bonus for verified event lead");

    assert.throws(() =>
      retroactiveTaskUpdateSchema.parse({ mode: "apply", penaltyRate: 5, reason: "too short" })
    );
    const retro = retroactiveTaskUpdateSchema.parse({
      mode: "apply",
      penaltyRate: 5,
      reason: "Extended grace due to server outage",
    });
    assert.equal(retro.mode, "apply");

    assert.throws(() =>
      grantExtensionSchema.parse({
        taskId: "task-poster",
        newDeadline: new Date().toISOString(),
        reason: "Missing target",
      })
    );
    const grp = grantExtensionSchema.parse({
      taskId: "task-poster",
      college: "IIT BHU",
      newDeadline: new Date().toISOString(),
      reason: "Exam week extension",
    });
    assert.equal(grp.college, "IIT BHU");
    const multi = grantExtensionSchema.parse({
      taskId: "task-poster",
      participantIds: ["CAP-0001", "CAP-0002"],
      newDeadline: new Date().toISOString(),
      reason: "Selected cohort extension",
    });
    assert.deepEqual(multi.participantIds, ["CAP-0001", "CAP-0002"]);
  });
});
