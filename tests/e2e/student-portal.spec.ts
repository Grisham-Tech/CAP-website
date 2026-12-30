import { expect, test } from "@playwright/test";

test.describe("PDF-assigned portal and public site requirements", () => {
  test("public homepage hides unconfirmed merit-based fallback benefits", async ({ page }) => {
    await page.route("**/api/content/public", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          faqs: [],
          benefits: [],
          programInfo: {},
          milestones: [],
          testimonials: [],
          announcements: [],
        }),
      });
    });
    await page.route("**/api/leaderboard", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          state: { status: "live", frozenAt: null },
          entries: [],
          totalParticipants: 0,
          updatedAt: new Date().toISOString(),
        }),
      });
    });
    await page.route("**/api/participant/me", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          authenticated: true,
          participant: { id: "participant-1", name: "Student", status: "Active" },
        }),
      });
    });
    await page.addInitScript(() => sessionStorage.setItem("cap_intro_seen", "true"));

    await page.goto("/#benefits");
    await expect(page.getByRole("heading", { name: "Free E-Summit 2026 passes" }).first()).toBeVisible();
    await expect(page.getByRole("heading", { name: "One-to-one mentorship" })).toHaveCount(0);
    await expect(page.getByRole("heading", { name: "Get featured" })).toHaveCount(0);

    await page.goto("/");
    await expect(page.locator(".cms-program-grid")).toHaveCount(0);
    await expect(page.locator(".cms-milestones")).toHaveCount(0);
    await expect(page.getByRole("link", { name: /DASHBOARD/ }).first()).toBeVisible();
  });

  test("homepage hides the outdated applications-opening announcement but keeps current notices", async ({ page }) => {
    await page.route("**/api/content/public", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          faqs: [],
          benefits: [],
          programInfo: {},
          milestones: [],
          testimonials: [],
          announcements: [
            {
              id: "old-applications-notice",
              title: "Applications opening soon",
              body: "The program is preparing to open applications.",
              status: "published",
            },
            {
              id: "current-notice",
              title: "Registration information",
              body: "Applications are now open.",
              status: "published",
            },
          ],
        }),
      });
    });
    await page.route("**/api/leaderboard", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          state: { status: "live", frozenAt: null },
          entries: [],
          totalParticipants: 0,
          updatedAt: new Date().toISOString(),
        }),
      });
    });

    await page.goto("/");

    await expect(page.locator(".cms-announcement")).toContainText("Registration information");
    await expect(page.locator(".cms-announcement")).not.toContainText("Applications opening soon");
  });

  test("registration collects city, social handles, and required consent", async ({ page }) => {
    let registrationPayload: Record<string, unknown> | null = null;
    await page.route("**/api/participant/register", async (route) => {
      registrationPayload = route.request().postDataJSON() as Record<string, unknown>;
      await route.fulfill({
        status: 201,
        contentType: "application/json",
        body: JSON.stringify({ ok: true, participant: { id: "participant-1" } }),
      });
    });

    await page.goto("/portal/register?email=student%40example.com&name=Student");
    await page.locator("#college").fill("IIT BHU");
    await page.locator("#city").fill("Varanasi");
    await page.locator("#rollNumber").fill("24EE1001");
    await page.locator("#branch").fill("Electrical Engineering");
    await page.locator("#year").selectOption("2nd Year");
    await page.locator("#phone").fill("+91 98765 43210");
    await page.locator("#instagram").fill("@student");
    await page.locator("#linkedin").fill("https://linkedin.com/in/student");

    const consent = page.locator('input[type="checkbox"]');
    await expect(consent).toHaveAttribute("required", "");
    await consent.check();
    await page.getByRole("button", { name: /Complete Registration/ }).click();

    await expect.poll(() => registrationPayload).not.toBeNull();
    expect(registrationPayload).toMatchObject({
      city: "Varanasi",
      socialHandles: {
        instagram: "@student",
        linkedin: "https://linkedin.com/in/student",
      },
      termsAccepted: true,
    });
  });

  test("hybrid quiz accepts multiple selections, submits once, and leaves proof available", async ({ page }) => {
    const deadline = new Date(Date.now() + 60 * 60_000).toISOString();
    let quizSubmitted = false;
    let proofSubmitted = false;
    let proofUpdateRequested = false;
    let proofLink = "";
    let quizPayload: Record<string, unknown> | null = null;
    const proofPayloads: Record<string, unknown>[] = [];

    await page.route("**/api/participant/me", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          authenticated: true,
          participant: {
            id: "participant-1",
            name: "Student",
            email: "student@example.com",
            rollNumber: "24EE1001",
            college: "IIT BHU",
            totalPoints: 0,
            rank: 1,
            status: "Active",
          },
        }),
      });
    });

    await page.route("**/api/participant/tasks", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          ok: true,
          missionsReleased: true,
          tasks: [{
            task: {
              id: "hybrid-task",
              title: "Hybrid Mission",
              type: "both",
              description: "Complete the quiz and submit proof.",
              maxPoints: 25,
              deadline,
              graceMinutes: 60,
              penaltyRate: 10,
              penaltyCap: 50,
              cutoffDays: 3,
              correctionWindowDays: 3,
              isMandatory: true,
              state: "Live",
            },
            submission: proofSubmitted
              ? {
                  id: "submission-1",
                  status: "pending_review",
                  driveLink: proofLink,
                  notes: "Proof notes",
                  submittedAt: new Date().toISOString(),
                  versionNo: 1,
                  rev: 1,
                  pointsAwarded: null,
                  penaltyApplied: null,
                  finalPoints: null,
                  correctionDeadline: null,
                  reviewerFeedback: null,
                  effectiveDeadline: deadline,
                  history: [],
                }
              : null,
            timing: {
              isLate: false,
              badge: "On time",
              label: "On time",
              penaltyPercent: 0,
              penaltyPoints: 0,
              isLocked: false,
            },
            canSubmit: !proofSubmitted,
            canResubmit: false,
            quizAttempt: quizSubmitted
              ? {
                  completed: true,
                  score: 5,
                  maxQuizPoints: 5,
                  correctCount: 1,
                  totalQuestions: 1,
                  submittedAt: new Date().toISOString(),
                }
              : null,
          }],
        }),
      });
    });

    await page.route(/\/api\/participant\/breakdown/, async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          participantId: "participant-1",
          displayName: "Student",
          totalPoints: 0,
          rank: 1,
          tier: "recruit",
          isLeaderboardFrozen: false,
          tasks: [],
        }),
      });
    });

    await page.route("**/api/leaderboard", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          state: { status: "live", frozenAt: null },
          entries: [],
          totalParticipants: 1,
          updatedAt: new Date().toISOString(),
        }),
      });
    });

    await page.route("**/api/participant/quizzes/hybrid-task", async (route) => {
      const startedAt = new Date().toISOString();
      const expiresAt = new Date(Date.now() + 10 * 60_000).toISOString();
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          startedAt,
          expiresAt,
          quiz: {
            id: "quiz-1",
            taskId: "hybrid-task",
            title: "CAP Quiz",
            durationMinutes: 10,
            questions: [{
              id: "question-1",
              question: "Select all correct choices.",
              options: ["Alpha", "Beta", "Gamma"],
              points: 5,
            }],
          },
        }),
      });
    });

    await page.route("**/api/participant/quizzes/hybrid-task/submit", async (route) => {
      quizPayload = route.request().postDataJSON() as Record<string, unknown>;
      quizSubmitted = true;
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          score: 5,
          maxPoints: 5,
          correctCount: 1,
          totalQuestions: 1,
          submission: { id: "submission-1", status: "pending_review", pointsAwarded: 5 },
        }),
      });
    });

    await page.route("**/api/submissions", async (route) => {
      const payload = route.request().postDataJSON() as Record<string, unknown>;
      proofPayloads.push(payload);
      proofLink = String(payload.driveLink);
      proofSubmitted = true;
      await route.fulfill({
        status: 201,
        contentType: "application/json",
        body: JSON.stringify({ id: "submission-1" }),
      });
    });
    await page.route("**/api/submissions/*/resubmit", async (route) => {
      proofUpdateRequested = true;
      const payload = route.request().postDataJSON() as Record<string, unknown>;
      proofPayloads.push(payload);
      proofLink = String(payload.driveLink);
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ versionNo: 2 }),
      });
    });

    page.on("dialog", (dialog) => void dialog.accept());
    await page.goto("/portal/dashboard");
    await expect(page.getByRole("link", { name: "Public Leaderboard" })).toHaveAttribute("href", "/#leaderboard");
    await expect(page.getByRole("link", { name: "Public Leaderboard" })).toHaveAttribute("target", "_blank");
    await page.getByRole("button", { name: "Start Quiz" }).click();
    await page.getByLabel("Alpha").check();
    await page.getByLabel("Gamma").check();
    await page.getByRole("button", { name: "Submit Quiz" }).click();

    await expect(page.getByText("Score: 5 / 5 pts")).toBeVisible();
    await expect(page.getByText("Correct: 1 / 1")).toBeVisible();
    await expect(page.getByText("Step 2: Submit Google Drive Proof")).toBeVisible();
    await expect(page.locator("#link-hybrid-task")).toBeVisible();
    expect(quizPayload).toMatchObject({
      participantId: "participant-1",
      answers: { "question-1": [0, 2] },
    });
    await expect(page.getByRole("button", { name: "Start Quiz" })).toHaveCount(0);

    await page.locator("#link-hybrid-task").fill("https://drive.google.com/file/d/original-proof/view");
    await page.locator("#notes-hybrid-task").fill("Proof notes");
    await page.getByRole("button", { name: /Submit Proof Link/ }).click();
    await page.getByRole("button", { name: "Edit proof before deadline" }).click();
    await expect(page.locator("#link-hybrid-task")).toHaveValue("https://drive.google.com/file/d/original-proof/view");
    await page.locator("#link-hybrid-task").fill("https://drive.google.com/file/d/updated-proof/view");
    await page.getByRole("button", { name: /Save Updated Proof/ }).click();

    await expect(page.getByText("Proof link updated successfully. Your submission remains under review.")).toBeVisible();
    expect(proofUpdateRequested).toBe(true);
    expect(proofPayloads).toHaveLength(2);
    expect(proofPayloads[1]).toMatchObject({
      participantId: "participant-1",
      driveLink: "https://drive.google.com/file/d/updated-proof/view",
      notes: "Proof notes",
      expectedRev: 1,
    });
  });
});
