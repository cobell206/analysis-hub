// Sign in, in the place of an action that needs the server while no one is signed in to the hosted page (Save, Run,
// the optimization, the CFD check, Projects): it goes to the sign-in page and comes back to this one. Disabled where
// the server offers the page no sign-in.
import { Button } from '../ui/Button.jsx';
import { signIn } from '../../lib/auth.js';
import { useAuth } from '../../state/auth.js';

export function SignIn({ size, className }) {
  const offered = useAuth((s) => s.canSignIn);
  return <Button className={className} size={size} variant="primary" icon="user" disabled={!offered} onClick={() => signIn()}>Sign in</Button>;
}
