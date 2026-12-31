// App navbar: the mark, a link to each page (an icon over its name) and, at its foot, the account (hosted only) and
// the colour theme, in one glass rail fixed to the window's left edge beside the workspace. On a phone the same parts
// run along the top of the page.
import { useThemePreference } from '../../hooks/useTheme.js';
import { Icon } from '../ui/Icon.jsx';
import { signIn } from '../../lib/auth.js';
import { pagesFor, PROFILE, go } from '../../lib/route.js';
import { BASE, DEMO } from '../../lib/demo.js';
import { useAuth } from '../../state/auth.js';

// The theme choices, in the order a click steps through them; icon: the one on the button while it is the choice.
const THEMES = [
  { value: 'system', icon: 'auto', name: 'match system' },
  { value: 'light', icon: 'sun', name: 'light' },
  { value: 'dark', icon: 'moon', name: 'dark' },
];

// A heat sink end on: the base and its fins.
function BrandMark() {
  return (
    <svg className="navbar__mark" viewBox="0 0 24 24" aria-hidden="true">
      <rect x="2.5" y="17" width="19" height="4.5" rx="1.2" fill="currentColor" />
      <path d="M5 16.5V4.5M9.7 16.5V2.8M14.3 16.5V2.8M19 16.5V4.5" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" />
    </svg>
  );
}

// The choice in force and the one a click takes: in THEMES order, round to the start; a stored value that is not a
// choice reads as the first.
export function themeStep(value) {
  const at = Math.max(0, THEMES.findIndex((t) => t.value === value));
  return { now: THEMES[at], next: THEMES[(at + 1) % THEMES.length] };
}

// One button for the three themes: it shows the choice in force and a click takes the next.
function ThemeButton() {
  const [theme, setTheme] = useThemePreference();
  const { now, next } = themeStep(theme);
  const label = `Color theme: ${now.name}. Change to ${next.name}`;
  return (
    <button type="button" className="navbar__item navbar__theme" aria-label={label} title={label} onClick={() => setTheme(next.value)}>
      <Icon name={now.icon} />
      <span>Theme</span>
    </button>
  );
}

// The hosted page's account, in the theme button's form: signed in, a link to the account page (marked while it is on
// screen), where Sign out is; signed out, Sign in. The local server has no accounts, and no button.
function AccountButton({ page }) {
  const { mode, status, canSignIn } = useAuth();
  if (mode !== 'hosted') return null;
  if (status === 'signed-in') {
    return (
      <a className="navbar__item navbar__account" href={PROFILE.path} aria-current={page === PROFILE.value ? 'page' : undefined} onClick={(e) => go(e, PROFILE.path)}>
        <Icon name="user" />
        <span>Account</span>
      </a>
    );
  }
  return (
    <button type="button" className="navbar__item navbar__account" disabled={!canSignIn} onClick={() => signIn()}>
      <Icon name="user" />
      <span>Sign in</span>
    </button>
  );
}

// page: the one on screen (lib/route).
export function Navbar({ page }) {
  const mode = useAuth((s) => s.mode);
  return (
    <header className="navbar glass">
      <BrandMark />
      <nav className="navbar__pages" aria-label="Pages">
        {pagesFor(mode).map((p) => (
          <a key={p.value} className="navbar__item" href={p.path} aria-current={p.value === page ? 'page' : undefined} onClick={(e) => go(e, p.path)}>
            <Icon name={p.icon} />
            <span>{p.label}</span>
          </a>
        ))}
      </nav>
      {DEMO ? (
        <a className="navbar__item navbar__account" href={BASE + '../'}>
          <Icon name="info" />
          <span>About</span>
        </a>
      ) : <AccountButton page={page} />}
      <ThemeButton />
    </header>
  );
}
