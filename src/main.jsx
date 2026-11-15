import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import Pages from './Pages.jsx';
import { startSolver } from './state/solver.js';
import { startLive } from './state/live.js';
import { restoreCfd } from './state/cfd.js';
import './styles/index.css';

startSolver();
startLive();
restoreCfd();
createRoot(document.getElementById('root')).render(
  <StrictMode>
    <Pages />
  </StrictMode>,
);
