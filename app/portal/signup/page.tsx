"use client";

import { Suspense, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import styles from "../portal.module.css";
import { getParticipantLandingPath } from "@/lib/portal/routes";
import { ECellLogoMark } from "@/app/_components/ecell-logo";

function SignupContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const errParam = searchParams?.get("error");
  const [checking, setChecking] = useState(true);

  // If already logged in, skip to dashboard
  useEffect(() => {
    async function checkAuth() {
      try {
        const res = await fetch("/api/participant/me");
        const data = await res.json();
        if (data.authenticated && data.participant) {
          router.replace(getParticipantLandingPath(data.participant));
          return;
        }
      } catch {
        // not authenticated — show the page
      }
      setChecking(false);
    }
    void checkAuth();
  }, [router]);

  if (checking) {
    return (
      <div className={styles.authPage}>
        <ECellLogoMark variant="badge" loading priority />
        <p style={{ color: "#9ca3af", fontSize: 14 }}>Loading…</p>
      </div>
    );
  }

  return (
    <div className={styles.authPage}>
      <Link href="/" className={styles.backHomeLink}>
        ← Back to Home
      </Link>
      <div className={styles.card}>

        {/* Header */}
        <div className={styles.header}>
          <ECellLogoMark variant="header" priority />
          <h1 className={styles.title}>Campus Ambassador Program</h1>
        </div>

        <p style={{
          fontSize: 13,
          color: "#9ca3af",
          textAlign: "center",
          lineHeight: 1.6,
          marginBottom: 28,
          marginTop: -8,
        }}>
          Sign up with your Google account to begin your registration as a Campus Ambassador.
        </p>

        {errParam === "oauth_not_configured" && (
          <div className={styles.noticeWarning} style={{ marginBottom: 20 }}>
            <strong style={{ display: "block", marginBottom: 4, fontWeight: 700 }}>Google Sign-Up Unavailable</strong>
            {process.env.NODE_ENV === "development"
              ? "Add GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET to .env, then restart the dev server."
              : "Google sign-up is temporarily unavailable. Please try again later or contact the CAP team."}
          </div>
        )}

        {errParam === "rate_limited" && (
          <div className={styles.noticeWarning} style={{ marginBottom: 20 }}>
            Too many attempts. Please wait a few moments before trying again.
          </div>
        )}

        {/* Google Sign-up button */}
        <a href="/api/auth/google?portal=signup" className={styles.googleBtn}>
          <svg
            width="20"
            height="20"
            viewBox="0 0 24 24"
            style={{ width: 20, height: 20, minWidth: 20, minHeight: 20, display: "inline-block", verticalAlign: "middle", flexShrink: 0 }}
          >
            <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z" />
            <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" />
            <path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.06H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.94l2.85-2.22.81-.63z" />
            <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.06l3.66 2.84c.87-2.6 3.3-4.52 6.16-4.52z" />
          </svg>
          Sign up with Google
        </a>

        {/* Already registered link */}
        <p className={styles.switchText} style={{ marginTop: 20 }}>
          Already registered?{" "}
          <Link href="/portal/login" className={styles.link}>
            Sign in here ↗
          </Link>
        </p>

      </div>
    </div>
  );
}

export default function SignupPage() {
  return (
    <Suspense
      fallback={
        <div className={styles.authPage}>
          <ECellLogoMark variant="badge" loading priority />
          <p style={{ color: "#9ca3af", fontSize: 14 }}>Loading…</p>
        </div>
      }
    >
      <SignupContent />
    </Suspense>
  );
}
