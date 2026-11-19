// Accept CAD drops anywhere on the CFD page, including over the Settings drawer.
import { useEffect, useState } from 'react';
import { openFile } from '../../state/part.js';

export function DropZone() {
  const [dragging, setDragging] = useState(false);
  useEffect(() => {
    let depth = 0;
    const files = (e) => e.dataTransfer?.types.includes('Files');
    const end = () => { depth = 0; setDragging(false); };
    const enter = (e) => {
      if (!files(e)) return;
      e.preventDefault();
      if (++depth === 1) setDragging(true);
    };
    const over = (e) => {
      if (!files(e)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
    };
    const leave = (e) => {
      if (depth && (--depth === 0 || (e.target === document.documentElement && !e.relatedTarget))) end();
    };
    const drop = (e) => {
      if (!files(e)) return;
      e.preventDefault();
      end();
      const file = e.dataTransfer.files[0];
      if (file) openFile(file);
    };
    const events = { dragenter: enter, dragover: over, dragleave: leave, dragend: end, drop, blur: end };
    for (const [type, handler] of Object.entries(events)) window.addEventListener(type, handler);
    return () => { for (const [type, handler] of Object.entries(events)) window.removeEventListener(type, handler); };
  }, []);
  return dragging ? <div className="cfd-drop" aria-hidden="true" /> : null;
}
