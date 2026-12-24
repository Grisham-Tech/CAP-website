import { describe, it, before } from "node:test";
import assert from "node:assert/strict";
import { POST as extensionsPost } from "../../app/api/admin/extensions/route";
import { POST as faqsPost } from "../../app/api/admin/content/faqs/route";
import { PATCH as faqPatch } from "../../app/api/admin/content/faqs/[id]/route";
import { createSignedSessionToken } from "../../lib/admin/session";
import { getRepository, setRepository } from "../../lib/repositories";
import { createTestDrizzleRepository } from "../contract/setup-pglite";

describe("Audit matrix runtime verification", () => {
  const superAdmin = {
    id: "admin-s",
    name: "Super Admin",
    email: "admin@cap.example",
    role: "super_admin" as const,
  };
  const reviewer = {
    id: "admin-r",
    name: "R. Verma",
    email: "r.verma@cap.example",
    role: "reviewer" as const,
  };

  before(async () => {
    process.env.DATA_LAYER = "memory";
    setRepository(null);
    const repo = getRepository();
    await repo.seed?.();
  });

  it("blocks reviewer from publishing CMS content (403) while allowing drafts (201)", async () => {
    const token = createSignedSessionToken(reviewer);

    const publishRes = await faqsPost(
      new Request("http://localhost:3000/api/admin/content/faqs", {
        method: "POST",
        headers: {
          host: "localhost:3000",
          origin: "http://localhost:3000",
          "content-type": "application/json",
          authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          group: "about",
          question: "Can reviewer publish this?",
          answer: "No, only Super Admin may publish.",
          status: "published",
        }),
      })
    );
    assert.equal(publishRes.status, 403);

    const draftRes = await faqsPost(
      new Request("http://localhost:3000/api/admin/content/faqs", {
        method: "POST",
        headers: {
          host: "localhost:3000",
          origin: "http://localhost:3000",
          "content-type": "application/json",
          authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          group: "about",
          question: "Reviewer draft FAQ?",
          answer: "Saved as draft for Super Admin review.",
          status: "draft",
        }),
      })
    );
    assert.equal(draftRes.status, 201);
    const created = (await draftRes.json()) as { faq: { id: string; status: string } };
    assert.equal(created.faq.status, "draft");

    const patchPublishRes = await faqPatch(
      new Request(`http://localhost:3000/api/admin/content/faqs/${created.faq.id}`, {
        method: "PATCH",
        headers: {
          host: "localhost:3000",
          origin: "http://localhost:3000",
          "content-type": "application/json",
          authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ status: "published" }),
      }),
      { params: Promise.resolve({ id: created.faq.id }) }
    );
    assert.equal(patchPublishRes.status, 403);
  });

  it("grants group extensions to every member via participantIds and college", async () => {
    const repo = getRepository();
    const task = await repo.createTask(
      {
        title: "Group Extension Task",
        type: "proof_link",
        maxPoints: 50,
        deadline: new Date(Date.now() + 24 * 60 * 60 * 1000),
        state: "Live",
      },
      superAdmin
    );
    const newDeadline = new Date(Date.now() + 5 * 24 * 60 * 60 * 1000).toISOString();
    const token = createSignedSessionToken(superAdmin);

    // 1. Explicit participantIds group
    const usersRes = await extensionsPost(
      new Request("http://localhost:3000/api/admin/extensions", {
        method: "POST",
        headers: {
          host: "localhost:3000",
          origin: "http://localhost:3000",
          "content-type": "application/json",
          authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          taskId: task.id,
          participantIds: ["CAP-0001", "CAP-0002"],
          newDeadline,
          reason: "Cohort extension for pilot group",
          groupLabel: "Pilot Cohort",
        }),
      })
    );
    assert.equal(usersRes.status, 201);
    const usersBody = (await usersRes.json()) as { group: boolean; grantedCount: number };
    assert.equal(usersBody.group, true);
    assert.equal(usersBody.grantedCount, 2);

    // 2. College group expansion
    const collegeName = (await repo.listParticipants({ pageSize: 1 })).participants[0].college;
    const collegeMembers = (
      await repo.listParticipants({ college: collegeName, status: "Active", pageSize: 200 })
    ).participants;
    const task2 = await repo.createTask(
      {
        title: "College Extension Task",
        type: "proof_link",
        maxPoints: 50,
        deadline: new Date(Date.now() + 24 * 60 * 60 * 1000),
        state: "Live",
      },
      superAdmin
    );
    const collegeRes = await extensionsPost(
      new Request("http://localhost:3000/api/admin/extensions", {
        method: "POST",
        headers: {
          host: "localhost:3000",
          origin: "http://localhost:3000",
          "content-type": "application/json",
          authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          taskId: task2.id,
          college: collegeName,
          newDeadline,
          reason: "University exam schedule extension",
        }),
      })
    );
    assert.equal(collegeRes.status, 201);
    const collegeBody = (await collegeRes.json()) as { grantedCount: number };
    assert.equal(collegeBody.grantedCount, collegeMembers.length);

    if (repo.listExtensions) {
      const grantedRows = await repo.listExtensions(task2.id);
      const grantedIds = new Set(grantedRows.map((e) => e.participantId));
      for (const member of collegeMembers) {
        assert.ok(grantedIds.has(member.id), `expected extension for ${member.id}`);
      }
    }
  });

  it("blocks cross-college proof submission and keeps hybrid leaderboard idempotent across double recalculate (PGlite)", async () => {
    const { repo, pglite } = await createTestDrizzleRepository();
    try {
      const p1 = await repo.getParticipantById("CAP-0001");
      const allParts = (await repo.listParticipants({ pageSize: 200 })).participants;
      const otherCollegePart = allParts.find(
        (p) => p.college.trim().toLowerCase() !== (p1?.college ?? "").trim().toLowerCase()
      );
      assert.ok(p1 && otherCollegePart);

      const collegeTask = await repo.createTask(
        {
          title: "Single College Task",
          type: "proof_link",
          maxPoints: 30,
          deadline: new Date(Date.now() + 24 * 60 * 60 * 1000),
          state: "Live",
          assignedTo: `college:${p1.college}`,
        },
        superAdmin
      );
      await assert.rejects(
        () =>
          repo.submit({
            taskId: collegeTask.id,
            participantId: otherCollegePart.id,
            driveLink: "https://drive.google.com/file/d/crossCollegeProof12345/view",
          }),
        /not assigned/i
      );

      const hybrid = await repo.createTask(
        {
          title: "Idempotent Hybrid",
          type: "both",
          maxPoints: 100,
          deadline: new Date(Date.now() + 24 * 60 * 60 * 1000),
          state: "Live",
        },
        superAdmin
      );
      await repo.saveQuiz(
        {
          taskId: hybrid.id,
          title: "Idempotent Quiz",
          durationMinutes: 15,
          questions: [
            { id: "iq1", question: "Pick A", options: ["A", "B"], points: 40, correctOptionIndices: [0] },
          ],
        },
        superAdmin
      );

      const beforePts = (await repo.getParticipantById(p1.id))?.totalPoints ?? 0;
      await repo.startQuiz(hybrid.id, p1.id);
      await repo.submitQuiz({ taskId: hybrid.id, participantId: p1.id, answers: { iq1: [0] } });
      const proof = await repo.submit({
        taskId: hybrid.id,
        participantId: p1.id,
        driveLink: "https://drive.google.com/file/d/idempotentProof12345/view",
      });
      await repo.decide(
        {
          id: proof.id!,
          decision: "approved",
          pointsAwarded: 50,
          versionNo: proof.versionNo!,
          expectedRev: proof.rev!,
          requestId: "req-idemp-approve",
        },
        superAdmin
      );

      const afterFirst = (await repo.getParticipantById(p1.id))?.totalPoints ?? 0;
      assert.equal(afterFirst - beforePts, 90, "expected 40 quiz + 50 proof = 90 added");

      await repo.recalculateTotalsAndRanks();
      await repo.recalculateTotalsAndRanks();
      const afterDouble = (await repo.getParticipantById(p1.id))?.totalPoints ?? 0;
      assert.equal(afterDouble, afterFirst, "recalculating leaderboard twice must not duplicate hybrid points");
    } finally {
      await pglite.close();
    }
  });
});
