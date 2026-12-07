import { useEffect, useState } from 'react';
import type { InvokeResponse } from '@kentedesk/contracts';

export function App() {
  const [info, setInfo] = useState<InvokeResponse<'app:info'> | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    window.kentedesk
      .invoke('app:info')
      .then(setInfo)
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)));
  }, []);

  return (
    <main>
      <h1>Kentedesk</h1>
      {error && <p role="alert">{error}</p>}
      {info && (
        <p>
          {info.version} · {info.platform}/{info.arch} · window {window.kentedesk.windowId}
        </p>
      )}
    </main>
  );
}
