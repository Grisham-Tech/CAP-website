"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import styles from "../portal.module.css";
import { isParticipantAccepted } from "@/lib/admin/types";
import { ECellLogoMark } from "@/app/_components/ecell-logo";

type AccessState = "loading" | "pending" | "inactive" | "unauthenticated";

function resolveBlockedStatus(status: string | null | undefined): "pending" | "inactive" {
  const normalized = (status || "").toLowerCase().trim();
  return normalized === "inactive" || normalized === "rejected" ? "inactive" : "pending";
}

export default function ApplicationStatusPage() {
  const router = useRouter();
  const [accessState, setAccessState] = useState<AccessState>("loading");
  const [participantName, setParticipantName] = useState<string>("");

  useEffect(() => {
    let cancelled = false;

    async function load() {
      try {
        const res = await fetch("/api/participant/me", { cache: "no-store" });
        const data = await res.json() as {
          authenticated: boolean;
          participant?: { name?: string; status?: string | null };
        };

        if (!data.authenticated || !data.participant) {
          if (!cancelled) setAccessState("unauthenticated");
          return;
        }

        if (isParticipantAccepted(data.participant)) {
          router.replace("/portal/dashboard");
          return;
        }

        if (!cancelled) {
          setParticipantName(data.participant.name || "");
          setAccessState(resolveBlockedStatus(data.participant.status));
        }
      } catch {
        if (!cancelled) setAccessState("unauthenticated");
      }
    }

    void load();
    return () => {
      cancelled = true;
    };
  }, [router]);

  const handleSignOut = async () => {
    try {
      await fetch("/api/participant/logout", { method: "POST" });
    } finally {
      router.push("/portal/login?notice=signed_out");
    }
  };

  if (accessState === "loading") {
    return (
      <div className={styles.authPage}>
        <ECellLogoMark variant="badge" loading priority />
        <p style={{ color: "#9ca3af", fontSize: 14 }}>Checking your account access…</p>
      </div>
    );
  }

  if (accessState === "unauthenticated") {
    return (
      <div className={styles.authPage}>
        <Link href="/" className={styles.backHomeLink}>
          ← Back to Home
        </Link>
        <div className={styles.card} style={{ textAlign: "center" }}>
          <p style={{ color: "#9ca3af", marginBottom: 20 }}>Session expired. Please sign in again.</p>
          <Link href="/portal/login" className={styles.buttonPrimary} style={{ display: "inline-block", textDecoration: "none" }}>
            Sign In
          </Link>
        </div>
      </div>
    );
  }

  const config = {
    pending: {
      icon: "⏳",
      iconBg: "rgba(234,179,8,0.12)",
      iconBorder: "rgba(234,179,8,0.4)",
      iconColor: "#fde047",
      badge: "ACCESS PENDING",
      badgeBg: "rgba(234,179,8,0.12)",
      badgeBorder: "rgba(234,179,8,0.4)",
      badgeColor: "#fde047",
      headline: "Your portal access is pending",
      headlineColor: "#fde047",
      body: "Your account access is currently pending. Please contact the CAP team or an administrator for assistance.",
    },
    inactive: {
      icon: "✕",
      iconBg: "rgba(239,68,68,0.12)",
      iconBorder: "rgba(239,68,68,0.4)",
      iconColor: "#fca5a5",
      badge: "ACCOUNT INACTIVE",
      badgeBg: "rgba(239,68,68,0.12)",
      badgeBorder: "rgba(239,68,68,0.4)",
      badgeColor: "#fca5a5",
      headline: "Your account is inactive",
      headlineColor: "#fca5a5",
      body: "Your portal access has been set to inactive. Please contact the CAP team or an administrator for assistance.",
    },
  }[accessState];

  return (
    <div className={styles.authPage}>
      <Link href="/" className={styles.backHomeLink}>
        ← Back to Home
      </Link>
      <div
        className={styles.card}
        style={{
          maxWidth: 480,
          textAlign: "center",
          padding: "44px 36px 36px",
        }}
      >
        {/* Status icon */}
        <div
          style={{
            width: 72,
            height: 72,
            borderRadius: "50%",
            background: config.iconBg,
            border: `2px solid ${config.iconBorder}`,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            fontSize: 30,
            color: config.iconColor,
            margin: "0 auto 24px",
            boxShadow: `0 0 24px ${config.iconBg}`,
          }}
        >
          {config.icon}
        </div>

        {/* Status badge */}
        <div
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: 6,
            padding: "4px 14px",
            borderRadius: 8,
            background: config.badgeBg,
            border: `1px solid ${config.badgeBorder}`,
            color: config.badgeColor,
            fontSize: 11,
            fontWeight: 700,
            letterSpacing: "0.1em",
            marginBottom: 20,
          }}
        >
          {config.badge}
        </div>

        {/* Greeting */}
        {participantName && (
          <p style={{ fontSize: 13, color: "#9ca3af", marginBottom: 6 }}>
            Hi, <strong style={{ color: "#d1d5db" }}>{participantName}</strong>
          </p>
        )}

        {/* Headline */}
        <h1
          style={{
            fontSize: 22,
            fontWeight: 800,
            color: config.headlineColor,
            margin: "0 0 16px",
            lineHeight: 1.3,
          }}
        >
          {config.headline}
        </h1>

        {/* Body text */}
        <p
          style={{
            fontSize: 14,
            color: "#9ca3af",
            lineHeight: 1.7,
            margin: "0 0 28px",
          }}
        >
          {config.body}
        </p>

        <button
          onClick={handleSignOut}
          className={styles.buttonSecondary}
          style={{ width: "100%", justifyContent: "center" }}
        >
          Sign Out
        </button>
      </div>
    </div>
  );
}
