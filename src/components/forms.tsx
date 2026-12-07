'use client';
import Link from 'next/link';
import { useRef, useState, type ReactNode } from 'react';
import type { Me } from '@/lib/types';
import { api, ApiFailure, errorText, useApi } from './api';

/**
 * Inline error/success note with a live region so screen readers hear it. With `retry`, a
 * `step_up_required` error (e.g. an admin GET) offers the step-up dialog, then retries.
 */
export function Note({ error, ok, retry }: { error?: unknown; ok?: string | null; retry?: () => unknown }) {
  if (retry && error instanceof ApiFailure && error.code === 'step_up_required') return <StepUpPrompt retry={retry} />;
  if (error instanceof ApiFailure && error.code === 'track_limit') return <TrackLimitNote message={error.message} />;
  if (error) return <p role="alert" className="note note-error">{errorText(error)}</p>;
  if (ok) return <p role="status" className="note note-ok">{ok}</p>;
  return null;
}

/** v0.18: the tracking cap, wherever tracking is triggered; links to the tracked list so the user can untrack one. */
export function TrackLimitNote({ message }: { message: string }) {
  return (
    <p role="alert" className="note">
      {message} <Link prefetch={false} href="/tracking">See tracked items</Link>
    </p>
  );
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

// v0.30: the button that started an action gets aria-busy (spinner via CSS). Safari doesn't focus clicked buttons, so remember the last press.
let pressed: { el: Element; at: number } | null = null;
if (typeof document !== 'undefined') {
  document.addEventListener('pointerdown', (e) => {
    const b = (e.target as Element | null)?.closest?.('button');
    if (b) pressed = { el: b, at: Date.now() };
  }, true);
}
/** The button behind the current action: the focused or just-pressed one, else the submit button of the focused field's form. */
function actionButton(): HTMLElement | null {
  const a = document.activeElement;
  if (a instanceof HTMLButtonElement) return a;
  if (pressed && Date.now() - pressed.at < 1000 && pressed.el instanceof HTMLButtonElement && pressed.el.isConnected) return pressed.el;
  return a?.closest('form')?.querySelector<HTMLElement>('button[type=submit], button:not([type])') ?? null;
}

/**
 * Wraps an async action with busy/error/ok state. A `step_up_required` failure opens the
 * step-up dialog (H4d) and retries the action once confirmed. v0.30: a second `run` while one is in flight is
 * ignored (no double submit), and the button that started it shows a spinner (`aria-busy`) until it settles.
 */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const [ok, setOk] = useState<string | null>(null);
  const [stepUp, setStepUp] = useState<null | (() => Promise<void>)>(null);
  const inFlight = useRef(false);

  async function run(fn: () => Promise<unknown>, okText: string | null = null): Promise<boolean> {
    if (inFlight.current) return false;
    inFlight.current = true;
    const btn = actionButton();
    btn?.setAttribute('aria-busy', 'true');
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
      inFlight.current = false;
      btn?.removeAttribute('aria-busy');
      setBusy(false);
    }
  }

  const dialog = stepUp ? <StepUpDialog onDone={stepUp} onCancel={() => setStepUp(null)} /> : null;
  return { run, busy, error, ok, dialog, setError };
}

/** Password (+ TOTP only when enrolled, v0.27) confirmation (POST /api/auth/step-up), valid 5 minutes. */
function StepUpDialog({ onDone, onCancel }: { onDone: () => Promise<void>; onCancel: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const me = useApi<Me>('/api/me');
  const totp = !!me.data?.totpEnabled;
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
            const totp = String(f.get('totp') ?? '').trim();
            await api('/api/auth/step-up', { method: 'POST', body: { password: f.get('password'), ...(totp ? { totp } : {}) } });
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
        <p className="muted small">Sensitive changes need your password{totp ? ' and an authenticator code' : ''}. Valid for 5 minutes.</p>
        <Field label="Password" name="password" type="password" autoComplete="current-password" required autoFocus />
        {totp && <Field label="Authenticator code" name="totp" hint="Or one of your recovery codes." inputMode="numeric" autoComplete="one-time-code" required maxLength={32} className="input input-mono" />}
        <Note error={error ?? me.error} />
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button type="button" className="btn" onClick={() => { ref.current?.close(); onCancel(); }}>Cancel</button>
          <button className="btn btn-primary" disabled={busy || !me.data}>Confirm</button>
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

/** "Confirm it's you" for a page whose data needs a fresh step-up. */
function StepUpPrompt({ retry }: { retry: () => unknown }) {
  const [open, setOpen] = useState(false);
  return (
    <div role="alert" className="note stack-sm">
      <span>This page needs you to confirm your password.</span>
      <button type="button" className="btn btn-primary btn-sm" style={{ alignSelf: 'flex-start' }} onClick={() => setOpen(true)}>Confirm it&apos;s you</button>
      {open && <StepUpDialog onDone={async () => { setOpen(false); await retry(); }} onCancel={() => setOpen(false)} />}
    </div>
  );
}
