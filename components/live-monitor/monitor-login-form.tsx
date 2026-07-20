"use client";

import { FormEvent, useState } from "react";
import { ShieldCheck } from "lucide-react";

export function MonitorLoginForm({ nextPath }: { nextPath: string }) {
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setSubmitting(true);

    const form = new FormData(event.currentTarget);
    const token = String(form.get("token") ?? "");

    try {
      const response = await fetch("/api/monitor/session", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token }),
      });
      const payload = (await response.json().catch(() => null)) as {
        error?: { message?: string };
      } | null;

      if (!response.ok) {
        setError(payload?.error?.message ?? "Monitor access could not be verified.");
        return;
      }

      window.location.assign(nextPath);
    } catch {
      setError("Monitor access is temporarily unavailable.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <main className="monitor-shell">
      <section className="monitor-access" aria-labelledby="monitor-login-title">
        <ShieldCheck aria-hidden="true" size={28} />
        <div>
          <span className="eyebrow">Owner access</span>
          <h1 id="monitor-login-title">Live monitor</h1>
          <form onSubmit={handleSubmit}>
            <label htmlFor="monitor-token">Access token</label>
            <input
              autoComplete="current-password"
              id="monitor-token"
              name="token"
              required
              type="password"
            />
            <button disabled={submitting} type="submit">
              {submitting ? "Verifying…" : "Open monitor"}
            </button>
          </form>
          {error ? <p role="alert">{error}</p> : null}
        </div>
      </section>
    </main>
  );
}
