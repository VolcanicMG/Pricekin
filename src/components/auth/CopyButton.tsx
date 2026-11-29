'use client';
import { useState } from 'react';

/** Copies `text` to the clipboard; falls back to telling the user to select it (no clipboard on plain http). */
export function CopyButton({ text, label = 'Copy' }: { text: string; label?: string }) {
  const [state, setState] = useState<'idle' | 'done' | 'failed'>('idle');
  return (
    <button
      type="button"
      className="btn btn-sm"
      onClick={() => navigator.clipboard?.writeText(text).then(() => setState('done'), () => setState('failed')) ?? setState('failed')}
    >
      {state === 'done' ? 'Copied' : state === 'failed' ? 'Select and copy' : label}
    </button>
  );
}

/** A secret URL or token shown exactly once, with a copy button. */
export function ShownOnce({ value, what = 'link' }: { value: string; what?: string }) {
  return (
    <div className="note stack-sm" role="status">
      <span className="label">Copy this {what} now — it won&apos;t be shown again</span>
      <code className="mono small">{value}</code>
      <div><CopyButton text={value} /></div>
    </div>
  );
}

/** Recovery codes grid, shown once after TOTP enrollment or regeneration. */
export function RecoveryCodes({ codes }: { codes: string[] }) {
  return (
    <div className="stack-sm">
      <ul className="pk-codes mono" aria-label="Recovery codes" data-testid="recovery-codes">
        {codes.map((c) => <li key={c}>{c}</li>)}
      </ul>
      <div><CopyButton text={codes.join('\n')} label="Copy all" /></div>
    </div>
  );
}
