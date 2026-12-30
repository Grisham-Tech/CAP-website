import Image from "next/image";
import styles from "./ecell-logo.module.css";

type ECellLogoVariant = "badge" | "header" | "nav" | "admin-pill";

const VARIANT_DIMENSIONS: Record<ECellLogoVariant, { width: number; height: number; className: string }> = {
  badge: { width: 112, height: 45, className: styles.variantBadge },
  header: { width: 108, height: 44, className: styles.variantHeader },
  nav: { width: 78, height: 31, className: styles.variantNav },
  "admin-pill": { width: 76, height: 31, className: styles.variantAdminPill },
};

export function ECellLogoMark({
  variant = "header",
  loading = false,
  priority = false,
}: {
  variant?: ECellLogoVariant;
  loading?: boolean;
  priority?: boolean;
}) {
  const { width, height, className } = VARIANT_DIMENSIONS[variant];

  return (
    <span
      className={`${styles.wrap} ${className} ${loading ? styles.loading : ""}`}
      aria-label={loading ? "Loading E-Cell IIT (BHU)" : "E-Cell IIT (BHU)"}
    >
      <Image
        src="/images/ecell-logo-theme.png"
        alt="E-Cell IIT (BHU)"
        width={width}
        height={height}
        priority={priority}
        className={styles.img}
      />
    </span>
  );
}
