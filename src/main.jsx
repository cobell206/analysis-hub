// The app's entry: who is using it first (lib/auth.js: the local server, or the hosted one signed in or out, and
// the return from its sign-in page), then the pages.
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import Pages from './Pages.jsx';
import { startAuth } from './lib/auth.js';
import './styles/index.css';

startAuth().then((ready) => {
  if (ready) createRoot(document.getElementById('root')).render(<StrictMode><Pages /></StrictMode>);
});
