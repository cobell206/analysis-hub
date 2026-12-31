// Accept CAD drops anywhere on the page, including over the Setup drawer: the CFD page's part, or another page's
// through onFile (a stable function). Hosted and signed out a drop does
// nothing (an upload goes to the server), and the browser still does not open the file in place of the page.
import { useEffect, useState } from 'react';
import { needsSignIn, useAuth } from '../../state/auth.js';
import { openFile } from '../../state/part.js';

export function DropZone({ onFile = openFile }) {
  const [dragging, setDragging] = useState(false);
  useEffect(() => {
    let depth = 0;
    const files = (e) => e.dataTransfer?.types.includes('Files');
    const allowed = () => !needsSignIn(useAuth.getState());
    const end = () => { depth = 0; setDragging(false); };
    const enter = (e) => {
      if (!files(e)) return;
      e.preventDefault();
      if (++depth === 1 && allowed()) setDragging(true);
    };
    const over = (e) => {
      if (!files(e)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = allowed() ? 'copy' : 'none';
    };
    const leave = (e) => {
      if (depth && (--depth === 0 || (e.target === document.documentElement && !e.relatedTarget))) end();
    };
    const drop = (e) => {
      if (!files(e)) return;
      e.preventDefault();
      end();
      const file = e.dataTransfer.files[0];
      if (file && allowed()) onFile(file);
    };
    const events = { dragenter: enter, dragover: over, dragleave: leave, dragend: end, drop, blur: end };
    for (const [type, handler] of Object.entries(events)) window.addEventListener(type, handler);
    return () => { for (const [type, handler] of Object.entries(events)) window.removeEventListener(type, handler); };
  }, [onFile]);
  return dragging ? <div className="cfd-drop" aria-hidden="true" /> : null;
}
