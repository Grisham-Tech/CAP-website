import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { MemoryRepository } from "../../lib/repositories/memory/memory-repository";
import { createTestDrizzleRepository } from "../contract/setup-pglite";
import {
  createParticipantSignupToken,
  verifyParticipantSignupToken,
} from "../../lib/admin/session";
import { getParticipantLandingPath } from "../../lib/portal/routes";
import { assertParticipantActive } from "../../lib/admin/participant-access";
import { ApiError } from "../../lib/admin/auth";

describe("Automatic Active Registration", () => {
  describe("Google signup verification token", () => {
    it("creates and verifies a signup token with normalized email", () => {
      const token = createParticipantSignupToken({
        email: "  New.Ambassador@Example.com ",
        name: "New Ambassador",
      });

      const verified = verifyParticipantSignupToken(token);
      assert.ok(verified);
      assert.equal(verified.purpose, "participant_signup");
      assert.equal(verified.email, "new.ambassador@example.com");
      assert.equal(verified.name, "New Ambassador");
    });

    it("rejects tampered signup tokens", () => {
      const token = createParticipantSignupToken({
        email: "student@example.com",
        name: "Student",
      });
      const [payloadB64, signature] = token.split(".");
      const payload = JSON.parse(Buffer.from(payloadB64, "base64url").toString("utf8"));
      payload.email = "attacker@example.com";
      const tampered = `${Buffer.from(JSON.stringify(payload)).toString("base64url")}.${signature}`;

      assert.equal(verifyParticipantSignupToken(tampered), null);
    });

    it("rejects expired signup tokens", () => {
      const token = createParticipantSignupToken(
        { email: "student@example.com", name: "Student" },
        -1000
      );
      assert.equal(verifyParticipantSignupToken(token), null);
    });
  });

  describe("Participant routing by status", () => {
    it("sends Active participants directly to the dashboard", () => {
      assert.equal(getParticipantLandingPath({ status: "Active" }), "/portal/dashboard");
    });

    it("sends admin-blocked Pending/Inactive participants to the access screen", () => {
      assert.equal(getParticipantLandingPath({ status: "Pending Approval" }), "/portal/status");
      assert.equal(getParticipantLandingPath({ status: "Inactive" }), "/portal/status");
    });
  });

  describe("Server-side participant access guard", () => {
    it("allows Active participants", () => {
      assert.doesNotThrow(() => assertParticipantActive({ status: "Active" }));
    });

    it("blocks Pending participants with ACCOUNT_PENDING", () => {
      assert.throws(
        () => assertParticipantActive({ status: "Pending Approval" }),
        (error: unknown) => error instanceof ApiError && error.status === 403 && error.code === "ACCOUNT_PENDING"
      );
    });

    it("blocks Inactive participants with ACCOUNT_INACTIVE", () => {
      assert.throws(
        () => assertParticipantActive({ status: "Inactive" }),
        (error: unknown) => error instanceof ApiError && error.status === 403 && error.code === "ACCOUNT_INACTIVE"
      );
    });
  });

  describe("Repository registration defaults", () => {
    it("creates new participants as Active in the memory repository", async () => {
      const repo = new MemoryRepository();
      const participant = await repo.registerParticipant({
        name: "Memory Registrant",
        email: "memory.registrant@example.com",
        college: "Test College",
        rollNumber: "MEM-REG-001",
      });

      assert.equal(participant.status, "Active");
    });

    it("creates new participants as Active in the Drizzle repository", async () => {
      const { repo, pglite } = await createTestDrizzleRepository();
      try {
        const participant = await repo.registerParticipant({
          name: "Drizzle Registrant",
          email: "drizzle.registrant@example.com",
          college: "Test College",
          rollNumber: "DRZ-REG-001",
        });

        assert.equal(participant.status, "Active");
        const stored = await repo.findParticipant(participant.id);
        assert.equal(stored?.status, "Active");
      } finally {
        await pglite.close();
      }
    });
  });
});
