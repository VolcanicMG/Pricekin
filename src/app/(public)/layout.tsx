import type { ReactNode } from 'react';

/** Front-door shell: brand mark over one centered focal panel. */
export default function PublicLayout({ children }: { children: ReactNode }) {
  return (
    <main id="main" className="page-narrow stack">
      <div className="pk-front-brand brand" aria-hidden>
        <span className="dot dot-live" />
        Pricekin
      </div>
      <section className="panel panel-focal pk-front">{children}</section>
    </main>
  );
}
