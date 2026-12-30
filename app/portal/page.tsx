"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import styles from "./portal.module.css";
import { getParticipantLandingPath } from "@/lib/portal/routes";
import { ECellLogoMark } from "@/app/_components/ecell-logo";

export default function PortalIndex() {
  const router = useRouter();

  useEffect(() => {
    async function checkAuth() {
      try {
        const res = await fetch("/api/participant/me");
        const data = await res.json();
        if (data.authenticated && data.participant) {
          router.replace(getParticipantLandingPath(data.participant));
        } else {
          router.replace("/portal/login");
        }
      } catch {
        router.replace("/portal/login");
      }
    }
    void checkAuth();
  }, [router]);

  return (
    <div className={styles.authPage}>
      <ECellLogoMark variant="badge" loading priority />
      <p style={{ color: "#9ca3af", fontSize: 14 }}>Connecting to Campus Ambassador Portal...</p>
    </div>
  );
}

