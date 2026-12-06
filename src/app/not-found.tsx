import Link from 'next/link';

export const metadata = { title: 'Not found' };

/** 404 for unknown routes and authz failures (H9); keeps a single <main> landmark. */
export default function NotFound() {
  return (
    <main id="main" className="page-narrow stack">
      <section className="panel panel-focal stack-sm">
        <h1>Not found</h1>
        <p className="muted">This page doesn&apos;t exist, or it isn&apos;t shared with you.</p>
        <Link prefetch={false} href="/tracking" className="btn btn-primary" style={{ alignSelf: 'flex-start' }}>Go to tracking</Link>
      </section>
    </main>
  );
}
