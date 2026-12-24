import { cookies } from "next/headers";
import { assertSameOrigin, ensureDynamicConnection, jsonError, readBody } from "@/lib/admin/http";
import { checkRateLimit, getClientIp } from "@/lib/admin/rate-limit";
import { parseStrict, participantRegisterSchema } from "@/lib/admin/schemas";
import { registerParticipant } from "@/lib/admin/store";
import {
  createParticipantSessionToken,
  PARTICIPANT_COOKIE_NAME,
  PARTICIPANT_SESSION_DURATION_MS,
  PARTICIPANT_SIGNUP_COOKIE_NAME,
  verifyParticipantSignupToken,
} from "@/lib/admin/session";
import { ApiError } from "@/lib/admin/auth";
import { NextResponse } from "next/server";

export async function POST(request: Request) {
  await ensureDynamicConnection();
  try {
    assertSameOrigin(request);

    const clientIp = getClientIp(request);
    const rl = checkRateLimit(`register:${clientIp}`, 10, 5 * 60 * 1000);
    if (!rl.success) {
      throw new ApiError(429, "RATE_LIMITED", "Too many registration attempts. Please wait.");
    }

    const rawBody = await readBody(request);
    const data = parseStrict(participantRegisterSchema, rawBody);

    // Registration grants immediate Active access, so require proof that this
    // email was verified through Google's OAuth flow moments ago.
    const cookieStore = await cookies();
    const signupToken = cookieStore.get(PARTICIPANT_SIGNUP_COOKIE_NAME)?.value;
    const verifiedSignup = signupToken ? verifyParticipantSignupToken(signupToken) : null;

    if (!verifiedSignup) {
      throw new ApiError(
        401,
        "GOOGLE_VERIFICATION_REQUIRED",
        "Please verify your email with Google before completing registration."
      );
    }

    const submittedEmail = data.email.trim().toLowerCase();
    if (verifiedSignup.email !== submittedEmail) {
      throw new ApiError(
        403,
        "EMAIL_MISMATCH",
        "Please register with the same Google account you used to verify your email."
      );
    }

    const participant = await registerParticipant({
      name: data.name,
      email: submittedEmail,
      college: data.college,
      rollNumber: data.rollNumber,
      branch: data.branch ?? undefined,
      year: data.year ?? undefined,
      phone: data.phone ?? undefined,
      city: data.city ?? undefined,
      socialHandles: data.socialHandles ?? undefined,
      termsAccepted: data.termsAccepted,
    });

    const token = createParticipantSessionToken({
      participantId: participant.id,
      email: participant.email,
      name: participant.name,
    });

    const response = NextResponse.json({
      ok: true,
      participant,
    }, { status: 201 });

    // New participants are Active immediately, so sign them in right away.
    response.cookies.set(PARTICIPANT_COOKIE_NAME, token, {
      path: "/",
      httpOnly: true,
      sameSite: "lax",
      maxAge: PARTICIPANT_SESSION_DURATION_MS / 1000,
      secure: process.env.NODE_ENV === "production",
    });

    // Verification token is single-use.
    response.cookies.set(PARTICIPANT_SIGNUP_COOKIE_NAME, "", {
      path: "/",
      httpOnly: true,
      sameSite: "lax",
      maxAge: 0,
    });

    return response;
  } catch (error) {
    return jsonError(error);
  }
}
