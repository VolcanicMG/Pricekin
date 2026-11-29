'use client';
import { useRef, useState, type ReactNode } from 'react';
import { api, ApiFailure, errorText } from './api';

/** Inline error/success note with a live region so screen readers hear it. */
export function Note({ error, ok }: { error?: unknown; ok?: string | null }) {
  if (error) return <p role="alert" className="note note-error">{errorText(error)}</p>;
  if (ok) return <p role="status" className="note note-ok">{ok}</p>;
  return null;
}

/** Labelled input. Extra props pass straight to <input>. */
export function Field({ label, hint, ...props }: { label: string; hint?: string } & React.InputHTMLAttributes<HTMLInputElement>) {
  const id = props.id ?? `f-${props.name ?? label.replace(/\W+/g, '-').toLowerCase()}`;
  return (
    <div className="field">
      <label className="label" htmlFor={id}>{label}</label>
      <input id={id} className="input" {...props} aria-describedby={hint ? `${id}-hint` : undefined} />
      {hint && <span id={`${id}-hint`} className="hint">{hint}</span>}
    </div>
  );
}

/**
 * Wraps an async action with busy/error/ok state. A `step_up_required` failure opens the
 * step-up dialog (H4d) and retries the action once confirmed.
 */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const [ok, setOk] = useState<string | null>(null);
  const [stepUp, setStepUp] = useState<null | (() => Promise<void>)>(null);

  async function run(fn: () => Promise<unknown>, okText: string | null = null): Promise<boolean> {
    setBusy(true);
    setError(undefined);
    setOk(null);
    try {
      await fn();
      setOk(okText);
      return true;
    } catch (e) {
      if (e instanceof ApiFailure && e.code === 'step_up_required') {
        setStepUp(() => async () => {
          setStepUp(null);
          await run(fn, okText);
        });
      } else setError(e);
      return false;
    } finally {
      setBusy(false);
    }
  }

  const dialog = stepUp ? <StepUpDialog onDone={stepUp} onCancel={() => setStepUp(null)} /> : null;
  return { run, busy, error, ok, dialog, setError };
}

/** Password + TOTP confirmation (POST /api/auth/step-up), valid 5 minutes. */
function StepUpDialog({ onDone, onCancel }: { onDone: () => Promise<void>; onCancel: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [error, setError] = useState<unknown>();
  const [busy, setBusy] = useState(false);
  return (
    <dialog
      ref={(el) => {
        ref.current = el;
        if (el && !el.open) el.showModal();
      }}
      aria-labelledby="stepup-title"
      onCancel={onCancel}
    >
      <form
        className="stack"
        onSubmit={async (e) => {
          e.preventDefault();
          const f = new FormData(e.currentTarget);
          setBusy(true);
          try {
            await api('/api/auth/step-up', { method: 'POST', body: { password: f.get('password'), code: f.get('code') } });
            ref.current?.close();
            await onDone();
          } catch (err) {
            setError(err);
          } finally {
            setBusy(false);
          }
        }}
      >
        <h2 id="stepup-title">Confirm it&apos;s you</h2>
        <p className="muted small">Sensitive changes need your password and an authenticator code. Valid for 5 minutes.</p>
        <Field label="Password" name="password" type="password" autoComplete="current-password" required autoFocus />
        <Field label="Authenticator code" name="code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} required className="input input-mono" />
        <Note error={error} />
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button type="button" className="btn" onClick={() => { ref.current?.close(); onCancel(); }}>Cancel</button>
          <button className="btn btn-primary" disabled={busy}>Confirm</button>
        </div>
      </form>
    </dialog>
  );
}

/** Two-step destructive confirmation button (no modal needed). */
export function ConfirmButton({ children, confirm, onConfirm, className = 'btn btn-danger btn-sm', disabled }: { children: ReactNode; confirm: string; onConfirm: () => void; className?: string; disabled?: boolean }) {
  const [armed, setArmed] = useState(false);
  return armed ? (
    <span className="row" style={{ gap: 6 }}>
      <button type="button" className={className} onClick={() => { setArmed(false); onConfirm(); }} disabled={disabled}>{confirm}</button>
      <button type="button" className="btn btn-sm" onClick={() => setArmed(false)}>Cancel</button>
    </span>
  ) : (
    <button type="button" className={className} onClick={() => setArmed(true)} disabled={disabled}>{children}</button>
  );
}
