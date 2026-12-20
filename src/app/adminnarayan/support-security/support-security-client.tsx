'use client';

import { useState } from "react";
import { QRCodeSVG } from "qrcode.react";

export function SupportSecurityClient() {
  const [secret, setSecret] = useState("");
  const [otpauthUrl, setOtpauthUrl] = useState("");
  const [code, setCode] = useState("");
  const [recoveryPassword, setRecoveryPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [started, setStarted] = useState(false);

  const startEnrollment = async () => {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/admin/security/2fa/enroll", {
        method: "POST",
        cache: "no-store",
      });
      const result = await response.json().catch(() => null);
      if (!response.ok || result?.success !== true ||
          typeof result.secret !== "string" || typeof result.otpauthUrl !== "string") {
        throw new Error(result?.error || "Authenticator enrollment could not be started.");
      }
      setSecret(result.secret);
      setOtpauthUrl(result.otpauthUrl);
      setStarted(true);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Authenticator enrollment failed.");
    } finally {
      setBusy(false);
    }
  };

  const verifyAndEnable = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!/^\d{6,8}$/.test(code)) {
      setError("Enter the current 6–8 digit authenticator code.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/admin/security/2fa/verify-enable", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        cache: "no-store",
        body: JSON.stringify({ code }),
      });
      const result = await response.json().catch(() => null);
      if (!response.ok || result?.success !== true ||
          typeof result.recoveryPassword !== "string" || !result.recoveryPassword) {
        throw new Error(result?.error || "Authenticator verification failed.");
      }
      setRecoveryPassword(result.recoveryPassword);
      setCode("");
      setStarted(false);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Authenticator verification failed.");
    } finally {
      setBusy(false);
    }
  };

  if (recoveryPassword) {
    return (
      <section className="mx-auto max-w-xl rounded-xl border border-emerald-800 bg-slate-900 p-6 text-slate-100 space-y-4">
        <h1 className="text-xl font-semibold">Authenticator enabled</h1>
        <p className="text-sm text-slate-300">
          Store this one-time recovery password in a secure password manager or offline safe. It is shown only now. Do not send it to anyone.
        </p>
        <div className="rounded-lg border border-amber-700 bg-slate-950 p-4">
          <code className="block break-all text-center text-lg font-bold tracking-widest text-amber-200 select-all">
            {recoveryPassword}
          </code>
        </div>
        <p className="text-xs text-slate-400">
          Your signed two-factor session has been issued. Return to the Support workspace to continue.
        </p>
        <a href="/adminnarayan/dashboard" className="inline-flex min-h-11 items-center rounded-md bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-500">
          Return to Support workspace
        </a>
      </section>
    );
  }

  return (
    <section className="mx-auto max-w-xl rounded-xl border border-slate-700 bg-slate-900 p-6 text-slate-100 space-y-5">
      <div>
        <h1 className="text-xl font-semibold">Support Admin authenticator setup</h1>
        <p className="mt-2 text-sm leading-relaxed text-slate-300">
          An authenticator is required before any support action can be requested. Enrollment does not grant emergency access; a separate time-limited session and fresh code are required.
        </p>
      </div>

      {!started ? (
        <button type="button" onClick={startEnrollment} disabled={busy}
          className="inline-flex min-h-11 items-center rounded-md bg-sky-600 px-4 py-2 text-sm font-semibold text-white hover:bg-sky-500 disabled:opacity-50">
          {busy ? "Starting…" : "Start authenticator setup"}
        </button>
      ) : (
        <>
          <div className="rounded-lg border border-slate-700 bg-slate-950 p-4 space-y-3">
            <p className="text-sm text-slate-200">Scan this QR code with an authenticator app, or enter the secret manually.</p>
            <div className="flex justify-center rounded-lg bg-white p-4">
              <QRCodeSVG value={otpauthUrl} size={220} level="M" />
            </div>
            <div>
              <p className="text-xs text-slate-400">Manual setup key</p>
              <code className="mt-1 block break-all rounded-md bg-slate-900 p-3 text-sm text-amber-200 select-all">{secret}</code>
            </div>
          </div>
          <form onSubmit={verifyAndEnable} className="space-y-3">
            <label htmlFor="support-totp-code" className="block text-sm font-medium text-slate-200">
              Current authenticator code
            </label>
            <input
              id="support-totp-code"
              value={code}
              onChange={(event) => setCode(event.target.value.replace(/\D/g, "").slice(0, 8))}
              inputMode="numeric"
              autoComplete="one-time-code"
              pattern="[0-9]{6,8}"
              maxLength={8}
              required
              className="min-h-11 w-full rounded-md border border-slate-600 bg-slate-950 px-3 py-2 font-mono text-lg tracking-widest text-white"
              placeholder="000000"
            />
            <button type="submit" disabled={busy || !/^\d{6,8}$/.test(code)}
              className="inline-flex min-h-11 w-full items-center justify-center rounded-md bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-500 disabled:opacity-50">
              {busy ? "Verifying…" : "Verify and enable authenticator"}
            </button>
          </form>
        </>
      )}

      {error && <p role="alert" className="rounded-md border border-red-800 bg-red-950/40 p-3 text-sm text-red-200">{error}</p>}
      <a href="/adminnarayan/dashboard" className="inline-flex min-h-10 items-center text-sm text-slate-300 underline underline-offset-4 hover:text-white">
        Back to Support workspace
      </a>
    </section>
  );
}
