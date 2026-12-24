"use client";

import { useCallback, useEffect, useState } from "react";
import type { ListAuditLogsResult } from "@/lib/repositories/types";
import { request, formatDateTime } from "./api-client";
import styles from "./panels.module.css";

type Props = { isSuperAdmin: boolean };

export default function AuditLogPanel({ isSuperAdmin }: Props) {
  const [data, setData] = useState<ListAuditLogsResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [entity, setEntity] = useState("");
  const [action, setAction] = useState("");
  const [page, setPage] = useState(1);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams();
      if (entity) params.set("entity", entity);
      if (action) params.set("action", action);
      params.set("page", String(page));
      params.set("pageSize", "50");
      const res = await request<ListAuditLogsResult>(`/api/admin/audit-logs?${params.toString()}`);
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to load audit logs.");
    } finally {
      setLoading(false);
    }
  }, [entity, action, page]);

  useEffect(() => {
    const timer = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(timer);
  }, [load]);

  const totalPages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;

  return (
    <div className={styles.wrap}>
      <div className={styles.card}>
        <div className={styles.cardHead}>
          <div>
            <h2>Audit Log</h2>
            <p>
              {isSuperAdmin
                ? "Immutable trail of all admin actions across submissions, tasks, quizzes, extensions, and access."
                : "Your own recorded review and content actions."}
            </p>
          </div>
          <button type="button" className={styles.btn} onClick={() => void load()}>
            Refresh
          </button>
        </div>

        <div className={styles.filters}>
          <select
            className={styles.select}
            value={entity}
            onChange={(e) => {
              setEntity(e.target.value);
              setPage(1);
            }}
          >
            <option value="">All entities</option>
            <option value="submission">Submission</option>
            <option value="task">Task</option>
            <option value="quiz">Quiz</option>
            <option value="participant">Participant</option>
            <option value="extension">Extension</option>
            <option value="admin_user">Admin User</option>
            <option value="leaderboard">Leaderboard</option>
          </select>
          <input
            className={styles.input}
            placeholder="Filter by action (e.g. approved, recalc_penalty)…"
            value={action}
            onChange={(e) => {
              setAction(e.target.value);
              setPage(1);
            }}
          />
        </div>

        {error && <div className={styles.error}>{error}</div>}

        <div className={styles.tableWrap}>
          <table className={styles.table}>
            <thead>
              <tr>
                <th>Timestamp</th>
                <th>Actor</th>
                <th>Entity</th>
                <th>Action</th>
                <th>Reason / Notes</th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr><td className={styles.tableEmpty} colSpan={5}>Loading audit logs…</td></tr>
              ) : !data || data.logs.length === 0 ? (
                <tr><td className={styles.tableEmpty} colSpan={5}>No audit entries found.</td></tr>
              ) : (
                data.logs.map((log) => (
                  <tr key={log.id}>
                    <td>{formatDateTime(log.timestamp)}</td>
                    <td>{log.changedBy}</td>
                    <td>
                      <strong>{log.entity}</strong>
                      <small>{log.entityId}</small>
                    </td>
                    <td><span className={styles.badge}>{log.action}</span></td>
                    <td>{log.reason || "—"}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginTop: 10 }}>
          <span className={styles.hint}>
            {data ? `${data.total} total entries · Page ${data.page} of ${totalPages}` : ""}
          </span>
          <div style={{ display: "flex", gap: 6 }}>
            <button
              type="button"
              className={`${styles.btn} ${styles.btnSmall}`}
              disabled={page <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
            >
              Prev
            </button>
            <button
              type="button"
              className={`${styles.btn} ${styles.btnSmall}`}
              disabled={page >= totalPages}
              onClick={() => setPage((p) => p + 1)}
            >
              Next
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
