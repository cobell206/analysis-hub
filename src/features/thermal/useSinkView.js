// The heat sink's three.js view (lib/sink3d/view.js) in an element: loaded when the field is first shown, taken down
// with it. status: 'loading', 'ready', or 'none' where it cannot draw (no WebGL, the context lost, the file not
// reached), when FieldView draws on its 2D canvas alone (lib/draw/sink3d.js).
import { useEffect, useRef, useState } from 'react';

export function useSinkView() {
  const host = useRef(null), view = useRef(null), [status, setStatus] = useState('loading');
  useEffect(() => {
    let gone = false;
    import('../../lib/sink3d/view.js').then(({ createSinkView }) => {
      if (gone) return;
      view.current = createSinkView(host.current, (ready) => setStatus(ready ? 'ready' : 'none'));
      setStatus('ready');
    }).catch(() => { if (!gone) setStatus('none'); });
    return () => { gone = true; view.current?.dispose(); view.current = null; };
  }, []);
  return { host, view, status };
}
