import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { MemoryRepository } from "../../lib/repositories/memory/memory-repository";
import { createTestDrizzleRepository } from "./setup-pglite";
import type { SubmissionsRepository } from "../../lib/repositories/types";
import type { AdminUser } from "../../lib/admin/types";
import type { PGlite } from "@electric-sql/pglite";

const superAdmin: AdminUser = {
  id: "admin-s",
  name: "Super Admin",
  email: "admin@cap.example",
  role: "super_admin",
};

const reviewer: AdminUser = {
  id: "admin-r",
  name: "R. Verma",
  email: "r.verma@cap.example",
  role: "reviewer",
};

/**
 * Covers the participant import / soft-delete / sorting / public-content
 * surface added for the admin workspace. Runs against both repository
 * implementations so memory and Postgres stay in parity.
 */
function runExtensionTests(
  name: string,
  factory: () => Promise<{ repo: SubmissionsRepository; pglite?: PGlite; cleanup?: () => Promise<void> }>
) {
  describe(`Repository Extensions: ${name}`, () => {
    let repo: SubmissionsRepository;
    let pglite: PGlite | undefined;
    let cleanupFn: (() => Promise<void>) | undefined;

    it("setup", async () => {
      const init = await factory();
      repo = init.repo;
      pglite = init.pglite;
      cleanupFn = init.cleanup;
    });

    it("imports participants, skips duplicate emails and reports invalid rows", async () => {
      const before = await repo.listParticipants({ pageSize: 1 });

      const result = await repo.importParticipants(
        [
          {
            name: "Imported Participant",
            email: "imported.participant@example.com",
            college: "IIT BHU",
            rollNumber: "IMP-0001",
          },
          {
            // Same email, different casing — must be skipped, not created twice.
            name: "Duplicate Participant",
            email: "IMPORTED.PARTICIPANT@example.com",
            college: "IIT BHU",
            rollNumber: "IMP-0002",
          },
          {
            name: "",
            email: "missing.name@example.com",
            college: "IIT BHU",
            rollNumber: "IMP-0003",
          },
          {
            name: "Bad Email",
            email: "not-an-email",
            college: "IIT BHU",
            rollNumber: "IMP-0004",
          },
        ],
        superAdmin
      );

      assert.equal(result.created, 1, "only the first row should be created");
      assert.equal(result.skipped, 1, "the case-insensitive duplicate should be skipped");
      assert.deepEqual(
        result.errors.map((error) => error.row),
        [3, 4],
        "invalid rows should be reported by their 1-based position"
      );

      const after = await repo.listParticipants({ pageSize: 1 });
      assert.equal(after.total, before.total + 1, "exactly one participant should be added");
    });

    it("imported participants are searchable with a generated CAP id", async () => {
      const found = await repo.listParticipants({ search: "imported.participant@example.com", pageSize: 10 });

      assert.equal(found.total, 1);
      const participant = found.participants[0];
      assert.match(participant.id, /^CAP-\d{4,}$/);
      assert.equal(participant.email, "imported.participant@example.com");
      assert.equal(typeof participant.tasksCompleted, "number");
      assert.equal(typeof participant.lateCount, "number");
    });

    it("soft-deleted participants are hidden by default and visible with includeDeleted", async () => {
      const found = await repo.listParticipants({ search: "imported.participant@example.com", pageSize: 10 });
      assert.equal(found.total, 1);

      await repo.softDeleteParticipant(found.participants[0].id, superAdmin);

      const hidden = await repo.listParticipants({ search: "imported.participant@example.com", pageSize: 10 });
      assert.equal(hidden.total, 0, "deleted participants are excluded by default");

      const visible = await repo.listParticipants({
        search: "imported.participant@example.com",
        pageSize: 10,
        includeDeleted: true,
      });
      assert.equal(visible.total, 1, "includeDeleted surfaces soft-deleted participants");

      await repo.restoreParticipant(visible.participants[0].id, superAdmin);

      const restored = await repo.listParticipants({ search: "imported.participant@example.com", pageSize: 10 });
      assert.equal(restored.total, 1, "restore makes the participant visible again");
    });

    it("sorts participants by totalPoints descending", async () => {
      const result = await repo.listParticipants({ sortField: "totalPoints", sortOrder: "desc", pageSize: 25 });

      assert.ok(result.participants.length > 1, "seed data should provide several participants");
      for (let index = 1; index < result.participants.length; index += 1) {
        assert.ok(
          result.participants[index - 1].totalPoints >= result.participants[index].totalPoints,
          "totalPoints should be non-increasing"
        );
      }
    });

    it("supports derived sorting by tasksCompleted and lateCount", async () => {
      const baseline = await repo.listParticipants({ pageSize: 10 });
      const byTasks = await repo.listParticipants({ sortField: "tasksCompleted", sortOrder: "desc", pageSize: 10 });
      const byLate = await repo.listParticipants({ sortField: "lateCount", sortOrder: "asc", pageSize: 10 });

      assert.equal(byTasks.total, baseline.total);
      assert.equal(byLate.total, baseline.total);
      assert.equal(byTasks.participants.length, baseline.participants.length);
    });

    it("exposes only published CMS content through getPublicContent", async () => {
      const content = await repo.getPublicContent();

      assert.ok(content.faqs.length > 0, "seeded FAQs should be published");
      assert.ok(content.faqs.every((faq) => faq.status === "published"));
      assert.ok(content.benefits.length > 0, "seeded benefits should be published");
      assert.ok(content.benefits.every((benefit) => benefit.status === "published"));
      assert.ok(Object.keys(content.programInfo).length > 0, "program info should be seeded");
      assert.ok(content.announcements.length > 0, "an announcement should be seeded");
    });

    it("creates, updates and reads back an authored quiz", async () => {
      const questions = [
        {
          id: "q1",
          question: "What is the CAP programme?",
          options: ["A campus ambassador programme", "A city"],
          points: 10,
          correctOptionIndex: 0,
        },
      ];

      const created = await repo.saveQuiz(
        {
          taskId: "task-poster",
          title: "Authored Quiz",
          description: "Created by an admin",
          durationMinutes: 20,
          questions,
        },
        superAdmin
      );
      assert.equal(created.taskId, "task-poster");
      assert.equal(created.questions.length, 1);
      assert.equal(created.questions[0].correctOptionIndex, 0);

      const fetched = await repo.getQuizById(created.id);
      assert.ok(fetched, "getQuizById should return the authored quiz");
      assert.equal(fetched.title, "Authored Quiz");
      assert.equal(fetched.durationMinutes, 20);

      // Participant-facing lookups strip the answer key.
      const sanitized = await repo.getQuizByTaskId("task-poster");
      assert.ok(sanitized);
      assert.equal(sanitized.questions[0].correctOptionIndex, undefined);

      const withKey = await repo.getQuizByTaskId("task-poster", false);
      assert.equal(withKey?.questions[0].correctOptionIndex, 0);

      // Saving again for the same task replaces the existing quiz.
      const replaced = await repo.saveQuiz(
        { taskId: "task-poster", title: "Authored Quiz v2", questions },
        superAdmin
      );
      assert.equal(replaced.id, created.id, "one quiz per task: the same row is reused");
      assert.equal(replaced.title, "Authored Quiz v2");
      assert.equal(replaced.description, "Created by an admin", "description is preserved when omitted");
      assert.equal(replaced.durationMinutes, 20, "duration is preserved when omitted");

      const all = await repo.listQuizzes();
      assert.equal(
        all.filter((quiz) => quiz.taskId === "task-poster").length,
        1,
        "listing should not expose duplicate quizzes for a task"
      );

      const patched = await repo.saveQuiz(
        { id: created.id, taskId: "task-poster", title: "Authored Quiz v3", questions },
        superAdmin
      );
      assert.equal(patched.id, created.id);
      assert.equal(patched.title, "Authored Quiz v3");
    });

    it("rejects quiz authoring for unknown tasks and deletes authored quizzes", async () => {
      await assert.rejects(
        () =>
          repo.saveQuiz(
            {
              taskId: "task-missing",
              title: "Missing Task Quiz",
              questions: [
                {
                  id: "q1",
                  question: "Does this task exist?",
                  options: ["Yes", "No"],
                  points: 5,
                  correctOptionIndex: 1,
                },
              ],
            },
            superAdmin
          ),
        /not found/i
      );

      const created = await repo.saveQuiz(
        {
          taskId: "task-workshop",
          title: "Deletable Quiz",
          questions: [
            {
              id: "q1",
              question: "Will this quiz be deleted?",
              options: ["Yes", "No"],
              points: 5,
              correctOptionIndex: 0,
            },
          ],
        },
        superAdmin
      );

      await repo.deleteQuiz(created.id, superAdmin);
      assert.equal(await repo.getQuizById(created.id), null);

      await assert.rejects(() => repo.deleteQuiz("quiz-missing", superAdmin), /not found/i);
    });

    it("refuses to delete a quiz that already has participant responses", async () => {
      const task = await repo.createTask(
        {
          title: "Attempted Quiz Task",
          type: "quiz",
          maxPoints: 5,
          deadline: new Date(Date.now() + 60 * 60 * 1000),
          state: "Live",
        },
        superAdmin
      );
      const quiz = await repo.saveQuiz(
        {
          taskId: task.id,
          title: "Attempted Quiz",
          questions: [
            {
              id: "q1",
              question: "Can this quiz be deleted after an attempt?",
              options: ["Yes", "No"],
              points: 5,
              correctOptionIndices: [1],
            },
          ],
        },
        superAdmin
      );

      await repo.startQuiz(task.id, "CAP-0001");
      await repo.submitQuiz({
        taskId: task.id,
        participantId: "CAP-0001",
        answers: { q1: [1] },
      });

      await assert.rejects(() => repo.deleteQuiz(quiz.id, superAdmin), /cannot be deleted/i);
      assert.ok(await repo.getQuizById(quiz.id), "the quiz must remain after a rejected delete");
    });

    it("partially updates tasks without resetting omitted fields", async () => {
      const before = await repo.getTaskById("task-workshop");
      assert.ok(before, "seed task should exist");

      const updated = await repo.updateTask("task-workshop", { state: "Live" }, superAdmin);
      assert.equal(updated.state, "Live");
      assert.equal(updated.type, before.type, "type must not reset to the create default");
      assert.equal(updated.maxPoints, before.maxPoints);
      assert.equal(updated.graceMinutes, before.graceMinutes);
      assert.equal(updated.penaltyRate, before.penaltyRate);
      assert.equal(updated.cutoffDays, before.cutoffDays);

      const restored = await repo.updateTask(
        "task-workshop",
        { state: before.state ?? "Draft" },
        superAdmin
      );
      assert.equal(restored.state, before.state ?? "Draft");
    });

    it("filters participants by tasksCompleted and lateCount", async () => {
      const sample = (await repo.listParticipants({ pageSize: 1 })).participants[0];
      assert.ok(sample, "seed data should provide a participant");

      const filtered = await repo.listParticipants({
        tasksCompleted: sample.tasksCompleted,
        lateCount: sample.lateCount,
        pageSize: 200,
      });

      assert.ok(filtered.participants.length > 0, "the sample's own combination must match");
      assert.ok(
        filtered.participants.every(
          (participant) =>
            participant.tasksCompleted === sample.tasksCompleted &&
            participant.lateCount === sample.lateCount
        ),
        "both derived filters must be applied"
      );
    });

    it("lists assigned participant counts with each task", async () => {
      const totalParticipants = (await repo.listParticipants({ pageSize: 1 })).total;
      const created = await repo.createTask(
        {
          title: "Assigned Count Task",
          maxPoints: 10,
          deadline: new Date(Date.now() + 24 * 60 * 60 * 1000),
        },
        superAdmin
      );

      const tasks = await repo.listTasks();
      const createdTask = tasks.find((task) => task.id === created.id);
      assert.ok(createdTask, "the created task should be listed");
      assert.equal(
        createdTask.assignedCount,
        totalParticipants,
        "new tasks materialize an assignment for every participant"
      );

      const poster = tasks.find((task) => task.id === "task-poster");
      assert.ok(poster, "the seeded poster task should exist");
      assert.ok((poster.assignedCount ?? 0) > 0);
    });

    it("validates quiz start state, deadline and single attempt", async () => {
      const task = await repo.createTask(
        {
          title: "Quiz Start Validation",
          type: "quiz",
          maxPoints: 10,
          deadline: new Date(Date.now() + 60 * 60 * 1000),
          graceMinutes: 0,
          state: "Live",
        },
        superAdmin
      );
      await repo.saveQuiz(
        {
          taskId: task.id,
          title: "Start Validation Quiz",
          questions: [
            {
              id: "q1",
              question: "Can this quiz start?",
              options: ["Yes", "No"],
              points: 10,
              correctOptionIndex: 0,
            },
          ],
        },
        superAdmin
      );

      const started = await repo.startQuiz(task.id, "CAP-0002");
      assert.equal(started.questions[0].correctOptionIndex, undefined, "the legacy answer key must stay hidden");
      assert.equal(started.questions[0].correctOptionIndices, undefined, "the multi-correct answer key must stay hidden");
      assert.ok(started.startedAt, "startQuiz must persist and return startedAt");
      assert.ok(started.expiresAt, "startQuiz must return expiresAt");

      await repo.updateTask(task.id, { state: "Draft" }, superAdmin);
      await assert.rejects(() => repo.startQuiz(task.id, "CAP-0003"), /not open/i);

      await repo.updateTask(
        task.id,
        { state: "Live", deadline: new Date(Date.now() - 60 * 60 * 1000) },
        superAdmin
      );
      await assert.rejects(() => repo.startQuiz(task.id, "CAP-0003"), /deadline/i);

      await repo.updateTask(
        task.id,
        { deadline: new Date(Date.now() + 60 * 60 * 1000) },
        superAdmin
      );
      const restarted = await repo.startQuiz(task.id, "CAP-0002");
      assert.equal(restarted.startedAt, started.startedAt, "re-fetching startQuiz must preserve original startedAt");
      const result = await repo.submitQuiz({
        taskId: task.id,
        participantId: "CAP-0002",
        answers: { q1: [0] },
      });
      assert.equal(result.score, 10);
      assert.equal(result.maxPoints, 10);
      assert.equal(result.correctCount, 1);
      assert.equal(result.totalQuestions, 1);
      assert.ok(result.submission?.quizSummary, "admin SubmissionDetail must include quizSummary");
      assert.equal(result.submission?.quizSummary?.correctCount, 1);
      await assert.rejects(() => repo.startQuiz(task.id, "CAP-0002"), /already/i);
    });

    it("only exposes announcements inside their publish window", async () => {
      const hour = 60 * 60 * 1000;
      const future = await repo.saveAnnouncement(
        {
          id: "announcement-future-test",
          title: "Future announcement",
          body: "Not yet visible.",
          status: "published",
          publishFrom: new Date(Date.now() + hour).toISOString(),
        },
        superAdmin
      );
      const expired = await repo.saveAnnouncement(
        {
          id: "announcement-expired-test",
          title: "Expired announcement",
          body: "No longer visible.",
          status: "published",
          publishTo: new Date(Date.now() - hour).toISOString(),
        },
        superAdmin
      );
      const active = await repo.saveAnnouncement(
        {
          id: "announcement-active-test",
          title: "Active announcement",
          body: "Visible now.",
          status: "published",
          publishFrom: new Date(Date.now() - hour).toISOString(),
          publishTo: new Date(Date.now() + hour).toISOString(),
        },
        superAdmin
      );

      const content = await repo.getPublicContent();
      assert.ok(!content.announcements.some((announcement) => announcement.id === future.id));
      assert.ok(!content.announcements.some((announcement) => announcement.id === expired.id));
      assert.ok(content.announcements.some((announcement) => announcement.id === active.id));
    });

    it("requires Super Admin confirmation before publishing gated content", async () => {
      await assert.rejects(
        () =>
          repo.saveFaq(
            {
              id: "faq-confirmation-test",
              group: "benefits",
              question: "Gated question?",
              answer: "Gated answer.",
              status: "published",
              requiresConfirmation: true,
            },
            reviewer
          ),
        /Super Admin confirmation/i
      );

      const faq = await repo.saveFaq(
        {
          id: "faq-confirmation-test",
          group: "benefits",
          question: "Gated question?",
          answer: "Gated answer.",
          status: "published",
          requiresConfirmation: true,
        },
        superAdmin
      );
      assert.equal(faq.confirmedBy, superAdmin.id);
      assert.ok(faq.confirmedAt, "publishing records the confirmation timestamp");

      await assert.rejects(
        () =>
          repo.saveBenefit(
            {
              id: "benefit-confirmation-test",
              title: "Gated benefit",
              description: "Gated description.",
              tier: "experience",
              status: "published",
              requiresConfirmation: true,
            },
            reviewer
          ),
        /Super Admin confirmation/i
      );
    });

    it("filters the admin queue by participant across all tasks", async () => {
      const result = await repo.list({
        taskId: "all",
        participantId: "CAP-0002",
        pageSize: 200,
      });

      assert.ok(result.submissions.length > 0, "the participant should have assignments");
      assert.ok(
        result.submissions.every((submission) => submission.participant.id === "CAP-0002"),
        "no other participant's rows may leak into the result"
      );
    });

    it("deletes tasks without submissions but rejects tasks that already have submissions", async () => {
      const created = await repo.createTask(
        {
          title: "Deletable Task",
          maxPoints: 10,
          deadline: new Date(Date.now() + 24 * 60 * 60 * 1000),
          state: "Draft",
        },
        superAdmin
      );

      await repo.deleteTask(created.id, superAdmin);
      assert.equal(await repo.getTaskById(created.id), null, "the task should be removed");

      await assert.rejects(
        () => repo.deleteTask("task-poster", superAdmin),
        /cannot be deleted/i
      );
      assert.ok(await repo.getTaskById("task-poster"), "task with submissions must remain");
    });

    it("hides draft and scheduled tasks from participants", async () => {
      const deadline = new Date(Date.now() + 24 * 60 * 60 * 1000);
      const draft = await repo.createTask(
        { title: "Hidden Draft Task", maxPoints: 10, deadline, state: "Draft" },
        superAdmin
      );
      const scheduled = await repo.createTask(
        {
          title: "Hidden Scheduled Task",
          maxPoints: 10,
          deadline,
          scheduledAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
          state: "Scheduled",
        },
        superAdmin
      );

      const visible = await repo.getParticipantTasks("CAP-0001");
      const visibleIds = visible.map((view) => view.task.id);
      assert.ok(!visibleIds.includes(draft.id), "draft tasks must not be visible");
      assert.ok(!visibleIds.includes(scheduled.id), "unreleased scheduled tasks must not be visible");
      assert.ok(visibleIds.includes("task-poster"), "live tasks must remain visible");
    });

    it("scores multi-correct quizzes with exact-set matching and enforces timer expiry", async () => {
      const task = await repo.createTask(
        {
          title: "Multi-Correct Quiz",
          type: "quiz",
          maxPoints: 20,
          deadline: new Date(Date.now() + 2 * 60 * 60 * 1000),
          state: "Live",
        },
        superAdmin
      );
      await repo.saveQuiz(
        {
          taskId: task.id,
          title: "Exact-Set Quiz",
          durationMinutes: 5,
          questions: [
            {
              id: "mq1",
              question: "Select A and C",
              options: ["A", "B", "C"],
              points: 10,
              correctOptionIndices: [0, 2],
            },
            {
              id: "mq2",
              question: "Select B",
              options: ["A", "B", "C"],
              points: 10,
              correctOptionIndices: [1],
            },
          ],
        },
        superAdmin
      );

      // Unordered exact match earns full points on mq1; extra wrong option on mq2 earns 0.
      await repo.startQuiz(task.id, "CAP-0001");
      const scored = await repo.submitQuiz({
        taskId: task.id,
        participantId: "CAP-0001",
        answers: { mq1: [2, 0], mq2: [0, 1] },
      });
      assert.equal(scored.score, 10);
      assert.equal(scored.maxPoints, 20);
      assert.equal(scored.correctCount, 1);
      assert.equal(scored.totalQuestions, 2);

      // Partial match earns 0.
      await repo.startQuiz(task.id, "CAP-0002");
      const partial = await repo.submitQuiz({
        taskId: task.id,
        participantId: "CAP-0002",
        answers: { mq1: [0], mq2: [1] },
      });
      assert.equal(partial.score, 10);
      assert.equal(partial.correctCount, 1);

      // Submitting directly without calling startQuiz must be rejected (no client startedAt bypass).
      await assert.rejects(
        () =>
          repo.submitQuiz({
            taskId: task.id,
            participantId: "CAP-0003",
            answers: { mq1: [0, 2], mq2: [1] },
            startedAt: new Date(Date.now() + 60 * 60_000).toISOString(),
          }),
        /not started/i
      );

      // Server-side timer expiry enforced when the draft startedAt is past duration + buffer.
      await repo.startQuiz(task.id, "CAP-0003");
      if (pglite) {
        await pglite.query(
          `UPDATE cap.quiz_responses SET started_at = $1 WHERE task_id = $2 AND participant_id = $3`,
          [new Date(Date.now() - 10 * 60_000).toISOString(), task.id, "CAP-0003"]
        );
      } else {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const draft = (repo as any).quizResponses.find(
          (r: { taskId: string; participantId: string }) =>
            r.taskId === task.id && r.participantId === "CAP-0003"
        );
        if (draft) draft.startedAt = new Date(Date.now() - 10 * 60_000).toISOString();
      }
      await assert.rejects(
        () =>
          repo.submitQuiz({
            taskId: task.id,
            participantId: "CAP-0003",
            answers: { mq1: [0, 2], mq2: [1] },
          }),
        /expired/i
      );
    });

    it("supports hybrid both tasks without overwriting quiz or proof scores", async () => {
      const task = await repo.createTask(
        {
          title: "Hybrid Mission",
          description: "Complete quiz and upload Drive photo proof",
          type: "both",
          maxPoints: 100,
          deadline: new Date(Date.now() + 2 * 24 * 60 * 60 * 1000),
          state: "Live",
          isMandatory: true,
        },
        superAdmin
      );
      await repo.saveQuiz(
        {
          taskId: task.id,
          title: "Hybrid Quiz Part",
          durationMinutes: 15,
          questions: [
            {
              id: "hq1",
              question: "Pick A and B",
              options: ["A", "B", "C"],
              points: 40,
              correctOptionIndices: [0, 1],
            },
          ],
        },
        superAdmin
      );

      // Step 1: Quiz first — must NOT create a fake approved submission row.
      await repo.startQuiz(task.id, "CAP-0001");
      const quizRes = await repo.submitQuiz({
        taskId: task.id,
        participantId: "CAP-0001",
        answers: { hq1: [0, 1] },
      });
      assert.equal(quizRes.score, 40);
      assert.equal(quizRes.submission, null, "hybrid quiz submit must wait for Drive proof");

      // Participant dashboard sees both quizAttempt and canSubmit=true for Drive proof.
      const viewsBeforeProof = await repo.getParticipantTasks("CAP-0001");
      const hybridView = viewsBeforeProof.find((v) => v.task.id === task.id);
      assert.ok(hybridView);
      assert.equal(hybridView.task.description, "Complete quiz and upload Drive photo proof");
      assert.equal(hybridView.task.isMandatory, true);
      assert.equal(hybridView.quizAttempt?.completed, true);
      assert.equal(hybridView.quizAttempt?.score, 40);
      assert.equal(hybridView.canSubmit, true, "completing quiz must not lock out Drive proof");

      // Synthetic missing row in admin still surfaces quizSummary.
      const missingDetail = await repo.getById(`missing:${task.id}:CAP-0001`, superAdmin);
      assert.equal(missingDetail.quizSummary?.score, 40);
      assert.equal(missingDetail.quizSummary?.correctCount, 1);

      // Step 2: Drive proof submitted — proofMax must be 100 - 40 = 60.
      const proofSub = await repo.submit({
        taskId: task.id,
        participantId: "CAP-0001",
        driveLink: "https://drive.google.com/file/d/hybridProofFileId12345/view",
      });
      assert.equal(proofSub.rowStatus, "pending_review");
      assert.equal(proofSub.task.maxPoints, 60, "proofMax must equal task.maxPoints - quizMax");
      assert.equal(proofSub.quizSummary?.score, 40);

      // Pre-deadline update allowed on pending_review submission.
      const viewsPending = await repo.getParticipantTasks("CAP-0001");
      assert.equal(
        viewsPending.find((v) => v.task.id === task.id)?.canResubmit,
        true,
        "pre-deadline edit should be allowed on pending_review proof"
      );
      const editedSub = await repo.resubmit({
        submissionId: proofSub.id!,
        participantId: "CAP-0001",
        driveLink: "https://drive.google.com/file/d/hybridProofUpdated67890/view",
        expectedRev: proofSub.rev!,
      });
      assert.equal(editedSub.versionNo, 2);
      assert.equal(editedSub.rowStatus, "pending_review");

      // Rejecting proof points above proofMax (60).
      await assert.rejects(
        () =>
          repo.decide(
            {
              id: editedSub.id!,
              decision: "approved",
              pointsAwarded: 70,
              versionNo: editedSub.versionNo!,
              expectedRev: editedSub.rev!,
              requestId: `req-too-high-${Date.now()}`,
            },
            superAdmin
          ),
        /0 to 60/
      );

      // Approve proof for 50 pts -> finalPoints = 40 (quiz) + 50 (proof) = 90.
      const approved = await repo.decide(
        {
          id: editedSub.id!,
          decision: "approved",
          pointsAwarded: 50,
          versionNo: editedSub.versionNo!,
          expectedRev: editedSub.rev!,
          requestId: `req-hybrid-approve-${Date.now()}`,
        },
        superAdmin
      );
      assert.equal(approved.finalPoints, 90);
      assert.equal(approved.quizSummary?.score, 40);

      // Reverse order: proof first, quiz second.
      const p2Proof = await repo.submit({
        taskId: task.id,
        participantId: "CAP-0002",
        driveLink: "https://drive.google.com/file/d/hybridProofReverse12345/view",
      });
      const p2Approved = await repo.decide(
        {
          id: p2Proof.id!,
          decision: "approved",
          pointsAwarded: 45,
          versionNo: p2Proof.versionNo!,
          expectedRev: p2Proof.rev!,
          requestId: `req-hybrid-rev-${Date.now()}`,
        },
        superAdmin
      );
      assert.equal(p2Approved.finalPoints, 45);
      await repo.startQuiz(task.id, "CAP-0002");
      const p2Quiz = await repo.submitQuiz({
        taskId: task.id,
        participantId: "CAP-0002",
        answers: { hq1: [0, 1] },
      });
      assert.equal(p2Quiz.submission?.finalPoints, 85, "quiz submitted after approved proof must combine totals");
    });

    it("honors assignedTo targeting and keeps submitted Closed tasks visible", async () => {
      const deadline = new Date(Date.now() + 24 * 60 * 60 * 1000);
      const userTargeted = await repo.createTask(
        {
          title: "Targeted User Task",
          maxPoints: 10,
          deadline,
          state: "Live",
          assignedTo: "users:CAP-0001",
        },
        superAdmin
      );
      const closedUnsubmitted = await repo.createTask(
        { title: "Closed Unsubmitted Task", maxPoints: 10, deadline, state: "Closed" },
        superAdmin
      );
      const closedSubmitted = await repo.createTask(
        { title: "Closed Submitted Task", maxPoints: 10, deadline, state: "Live" },
        superAdmin
      );
      await repo.submit({
        taskId: closedSubmitted.id,
        participantId: "CAP-0001",
        driveLink: "https://drive.google.com/file/d/closedSubProof12345/view",
      });
      await repo.updateTask(closedSubmitted.id, { state: "Closed" }, superAdmin);

      const p1Ids = (await repo.getParticipantTasks("CAP-0001")).map((v) => v.task.id);
      const p2Ids = (await repo.getParticipantTasks("CAP-0002")).map((v) => v.task.id);

      assert.ok(p1Ids.includes(userTargeted.id), "targeted user must see task");
      assert.ok(!p2Ids.includes(userTargeted.id), "non-targeted user must not see task");
      assert.ok(!p1Ids.includes(closedUnsubmitted.id), "unsubmitted closed task must be hidden");
      assert.ok(p1Ids.includes(closedSubmitted.id), "submitted closed task must stay visible");
      assert.ok(!p2Ids.includes(closedSubmitted.id), "other user must not see closed task they did not submit");
    });

    it("enforces testimonial consent guard and auto-hides on withdrawal", async () => {
      await assert.rejects(
        () =>
          repo.saveTestimonial(
            {
              participantName: "Test User",
              sourceLabel: "pilot",
              quote: "Great program experience!",
              consentStatus: "withdrawn",
              status: "published",
            },
            superAdmin
          ),
        /consent/i
      );

      const created = await repo.saveTestimonial(
        {
          participantName: "Consent User",
          sourceLabel: "alumni",
          quote: "Loved the mentorship and missions.",
          consentStatus: "granted",
          status: "published",
        },
        superAdmin
      );
      assert.equal(created.status, "published");
      assert.ok(created.consentRecordedAt);

      const withdrawn = await repo.saveTestimonial(
        { id: created.id, consentStatus: "withdrawn", status: "published" },
        superAdmin
      );
      assert.equal(
        withdrawn.status,
        "hidden",
        "withdrawing consent must take precedence over stale published status and auto-hide"
      );
    });

    it("blocks proof submission for non-Live or unassigned tasks, rejects grace-window edits, and serializes concurrent quiz submits", async () => {
      const future = new Date(Date.now() + 2 * 60 * 60 * 1000);
      const draftTask = await repo.createTask(
        { title: "Draft Proof Task", type: "proof_link", maxPoints: 20, deadline: future, state: "Draft" },
        superAdmin
      );
      await assert.rejects(
        () =>
          repo.submit({
            taskId: draftTask.id,
            participantId: "CAP-0001",
            driveLink: "https://drive.google.com/file/d/draftTaskProof12345/view",
          }),
        /not open/i
      );

      const targeted = await repo.createTask(
        {
          title: "Assigned Proof Task",
          type: "proof_link",
          maxPoints: 20,
          deadline: future,
          state: "Live",
          assignedTo: "users:CAP-0001",
        },
        superAdmin
      );
      await assert.rejects(
        () =>
          repo.submit({
            taskId: targeted.id,
            participantId: "CAP-0002",
            driveLink: "https://drive.google.com/file/d/unassignedProof12345/view",
          }),
        /not assigned/i
      );

      // Submit while Live, then move deadline 10 min into the past (still inside 60m grace).
      const sub = await repo.submit({
        taskId: targeted.id,
        participantId: "CAP-0001",
        driveLink: "https://drive.google.com/file/d/inDeadlineProof12345/view",
      });
      await repo.updateTask(
        targeted.id,
        { deadline: new Date(Date.now() - 10 * 60 * 1000), graceMinutes: 60 },
        superAdmin
      );
      const viewInGrace = (await repo.getParticipantTasks("CAP-0001")).find(
        (v) => v.task.id === targeted.id
      );
      assert.equal(viewInGrace?.canResubmit, false, "pending edit must close at deadline, not grace");
      await assert.rejects(
        () =>
          repo.resubmit({
            submissionId: sub.id!,
            participantId: "CAP-0001",
            driveLink: "https://drive.google.com/file/d/graceEditProof67890/view",
            expectedRev: sub.rev!,
          }),
        /deadline has passed/i
      );

      // Concurrent submitQuiz calls must produce exactly one success and one ALREADY_SUBMITTED.
      const quizTask = await repo.createTask(
        { title: "Race Quiz", type: "quiz", maxPoints: 10, deadline: future, state: "Live" },
        superAdmin
      );
      await repo.saveQuiz(
        {
          taskId: quizTask.id,
          title: "Race Quiz",
          durationMinutes: 15,
          questions: [
            { id: "rq1", question: "Pick A", options: ["A", "B"], points: 10, correctOptionIndices: [0] },
          ],
        },
        superAdmin
      );
      await repo.startQuiz(quizTask.id, "CAP-0001");
      const raceResults = await Promise.allSettled([
        repo.submitQuiz({ taskId: quizTask.id, participantId: "CAP-0001", answers: { rq1: [0] } }),
        repo.submitQuiz({ taskId: quizTask.id, participantId: "CAP-0001", answers: { rq1: [0] } }),
      ]);
      const fulfilled = raceResults.filter((r) => r.status === "fulfilled").length;
      const rejected = raceResults.filter((r) => r.status === "rejected").length;
      assert.equal(fulfilled, 1, "exactly one concurrent quiz submission may succeed");
      assert.equal(rejected, 1, "second concurrent quiz submission must fail");
    });

    it("lists extensions, filters task reports, scopes audit logs, and runs retroactive preview/apply", async () => {
      const pastDeadline = new Date(Date.now() - 30 * 60 * 60 * 1000);
      const task = await repo.createTask(
        {
          title: "Retroactive Test Task",
          type: "proof_link",
          maxPoints: 100,
          deadline: new Date(Date.now() + 2 * 24 * 60 * 60 * 1000),
          penaltyRate: 10,
          penaltyCap: 50,
          graceMinutes: 60,
          cutoffDays: 5,
          state: "Live",
        },
        superAdmin
      );

      const sub = await repo.submit({
        taskId: task.id,
        participantId: "CAP-0001",
        driveLink: "https://drive.google.com/file/d/retroProofFile12345/view",
      });

      const ext = await repo.grantExtension(
        {
          taskId: task.id,
          participantId: "CAP-0002",
          newDeadline: new Date(Date.now() + 5 * 24 * 60 * 60 * 1000),
          reason: "Exam week extension",
        },
        superAdmin
      );
      if (repo.listExtensions) {
        const list = await repo.listExtensions(task.id);
        assert.ok(list.some((e) => e.id === ext.extensionId));
      }

      const lateReport = await repo.getTaskReport(task.id, { status: "pending_review" });
      assert.ok(lateReport.participants.some((r) => r.id === sub.id));

      if (repo.previewRetroactiveTaskUpdate && repo.applyRetroactiveTaskUpdate) {
        const preview = await repo.previewRetroactiveTaskUpdate(task.id, {
          deadline: pastDeadline.toISOString(),
        });
        assert.equal(preview.affectedCount, 1);

        const applied = await repo.applyRetroactiveTaskUpdate(
          task.id,
          { deadline: pastDeadline.toISOString() },
          "Adjusted deadline after schedule correction",
          superAdmin
        );
        assert.equal(applied.applied, true);
      }

      const listAuditLogs = repo.listAuditLogs?.bind(repo);
      if (listAuditLogs) {
        const superLogs = await listAuditLogs({}, superAdmin);
        assert.ok(Array.isArray(superLogs.logs));
        await assert.rejects(
          () => listAuditLogs({}, { id: "admin-v", name: "Viewer", role: "viewer", email: "v@cap" }),
          /cannot access audit logs/i
        );
      }
    });

    it("cleanup", async () => {
      if (cleanupFn) await cleanupFn();
    });
  });
}

runExtensionTests("MemoryRepository", async () => {
  const repo = new MemoryRepository();
  repo.seedSync();
  return { repo };
});

runExtensionTests("DrizzleRepository (PGlite)", async () => {
  const { repo, pglite } = await createTestDrizzleRepository();
  return {
    repo,
    pglite,
    cleanup: async () => {
      await pglite.close();
    },
  };
});
