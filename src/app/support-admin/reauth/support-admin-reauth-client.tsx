'use client';

import { useState } from "react";

export function SupportAdminReauthClient() {
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!/^\d{6,8}$/.test(code)) {
      setError("Enter the current 6–8 digit authenticator code.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/admin/support-admins/reauth", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        cache: "no-store",
        body: JSON.stringify({ code }),
      });
      const result = await response.json().catch(() => null);
      if (!response.ok || result?.success !== true) {
        setError(result?.error || "Reauthentication failed. No session was issued.");
        return;
      }
      window.location.replace("/adminnarayan/dashboard");
    } catch {
      setError("Reauthentication is temporarily unavailable. No session was issued.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="flex min-h-screen items-center justify-center bg-slate-950 p-4 text-slate-100">
      <section className="w-full max-w-md space-y-5 rounded-xl border border-slate-700 bg-slate-900 p-6 shadow-xl">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wider text-sky-300">Support Admin security</p>
          <h1 className="mt-2 text-xl font-semibold">Reauthenticate your session</h1>
          <p className="mt-2 text-sm leading-relaxed text-slate-300">
            Your signed security session has expired. Enter the current code from your enrolled authenticator to restore your Support workspace.
          </p>
        </div>
        <form onSubmit={submit} className="space-y-3">
          <label htmlFor="support-admin-reauth-code" className="block text-sm font-medium text-slate-200">
            Authenticator code
          </label>
          <input
            id="support-admin-reauth-code"
            name="code"
            type="text"
            inputMode="numeric"
            autoComplete="one-time-code"
            pattern="[0-9]{6,8}"
            maxLength={8}
            required
            value={code}
            onChange={(event) => setCode(event.target.value.replace(/\D/g, "").slice(0, 8))}
            className="min-h-12 w-full rounded-md border border-slate-600 bg-slate-950 px-3 py-2 text-center font-mono text-xl tracking-[0.3em] text-white"
            placeholder="000000"
          />
          {error && <p role="alert" className="rounded-md border border-red-800 bg-red-950/40 p-3 text-sm text-red-200">{error}</p>}
          <button
            type="submit"
            disabled={busy || !/^\d{6,8}$/.test(code)}
            className="inline-flex min-h-11 w-full items-center justify-center rounded-md bg-sky-600 px-4 py-2 text-sm font-semibold text-white hover:bg-sky-500 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {busy ? "Verifying…" : "Verify & restore signed session"}
          </button>
        </form>
        <div className="border-t border-slate-700 pt-4 text-xs leading-relaxed text-slate-400">
          This restores only your signed two-factor session. It does not activate emergency mode, extend an existing emergency grant, or consume an emergency use.
        </div>
        <a href="/adminnarayan/login" className="inline-flex min-h-10 items-center text-sm text-slate-300 underline underline-offset-4 hover:text-white">
          Sign out and return to admin login
        </a>
      </section>
    </main>
  );
}
