'use client';
import { useEffect, useState } from 'react';

const SEEN_KEY = 'pk_share_tip_seen';

type Kind = 'android-app' | 'android-web' | 'ios' | null;
type InstallPrompt = Event & { prompt: () => Promise<void> };

/** Which tip fits this device; null on desktop (pasting a link already works there). */
function detect(): Kind {
  const ua = navigator.userAgent;
  if (/iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return 'ios';
  if (!/Android/.test(ua)) return null;
  return matchMedia('(display-mode: standalone)').matches ? 'android-app' : 'android-web';
}

/**
 * v0.31 how-to for adding from a phone, under "Add an item". Android: the share sheet (installing first if needed,
 * with the browser's install prompt when it offers one). iPhone has no web share target, so it says copy and paste.
 * "Got it" hides it on this browser (localStorage, never sent anywhere).
 */
export function ShareTip() {
  const [kind, setKind] = useState<Kind>(null);
  const [install, setInstall] = useState<InstallPrompt | null>(null);

  useEffect(() => {
    let seen = false;
    try { seen = localStorage.getItem(SEEN_KEY) === '1'; } catch { /* storage blocked */ }
    // dismissed: leave the browser's own install banner alone and never come back
    if (seen) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- navigator/matchMedia exist only after hydration
    setKind(detect());
    // usually fired before this mounts; when it isn't, the browser's prompt becomes our Install button
    const onPrompt = (e: Event) => {
      e.preventDefault();
      setInstall(e as InstallPrompt);
    };
    const onInstalled = () => setKind((k) => (k ? 'android-app' : k));
    addEventListener('beforeinstallprompt', onPrompt);
    addEventListener('appinstalled', onInstalled);
    return () => {
      removeEventListener('beforeinstallprompt', onPrompt);
      removeEventListener('appinstalled', onInstalled);
    };
  }, []);

  if (!kind) return null;
  const dismiss = () => {
    try { localStorage.setItem(SEEN_KEY, '1'); } catch { /* storage blocked */ }
    setKind(null);
    setInstall(null);
  };

  return (
    <div className="row small muted pk-share-tip" role="note">
      <span className="grow">
        {kind === 'android-app' && <>From your phone: on any product page or store app, tap <strong>Share</strong> → <strong>Pricekin</strong> and it lands here.</>}
        {kind === 'android-web' && (
          <>
            Add from any app: install Pricekin
            {install ? (
              <> (<button type="button" className="btn-link" onClick={() => void install.prompt().then(() => setInstall(null))}>Install</button>)</>
            ) : (
              <> (browser menu <strong>⋮</strong> → <strong>Add to Home screen</strong>)</>
            )}
            , then tap <strong>Share</strong> → <strong>Pricekin</strong> on any product page.
          </>
        )}
        {kind === 'ios' && <>On iPhone: on the product page tap <strong>Share</strong> → <strong>Copy</strong>, then paste the link into <strong>Link</strong> below.</>}
      </span>
      <button type="button" className="btn btn-sm" onClick={dismiss}>Got it</button>
    </div>
  );
}
