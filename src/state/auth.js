// Who is using the page (lib/auth.js signs in and out). mode: 'local', the single-user server on this machine, which
// has no accounts and serves everything; or 'hosted', where saving, Projects, agents, optimization and CFD need the
// user signed in, and the calculators, which solve in the browser, do not. status: 'loading' until the page knows,
// then 'signed-out' or 'signed-in' (the local server's page is never signed in, and needs no one to be). email: the
// signed-in user's, for display. canSignIn: the server offers the page a sign-in (a hosted server without a page
// client does not). error: why the last sign-in failed, as a short status. billing: the server has paid plans
// (server/billing.js), so the profile shows each organization's plan.
import { create } from 'zustand';

export const useAuth = create(() => ({ mode: 'local', status: 'loading', email: null, canSignIn: false, error: null, billing: false }));

// The server's own features are out of reach: hosted, and no one signed in. Nothing calls /api then.
export const needsSignIn = (s) => s.mode === 'hosted' && s.status !== 'signed-in';
export const useNeedsSignIn = () => useAuth(needsSignIn);
