// App navbar: the brand (back to the top), the page links, the page's section links, the Settings gear and the theme
// switch, in one sticky glass bar at the top of the window.
import { SettingsButton } from '../../features/settings/SettingsDrawer.jsx';
import { useThemePreference } from '../../hooks/useTheme.js';
import { Icon } from '../ui/Icon.jsx';
import { Segmented } from '../ui/Segmented.jsx';
import { PAGES, go } from '../../lib/route.js';

const THEMES = [
  { value: 'system', label: <Icon name="auto" />, ariaLabel: 'Match system theme', title: 'Match system theme' },
  { value: 'light', label: <Icon name="sun" />, ariaLabel: 'Light theme', title: 'Light theme' },
  { value: 'dark', label: <Icon name="moon" />, ariaLabel: 'Dark theme', title: 'Dark theme' },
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

// page: the one on screen (lib/route). children: its section links (a <nav className="navbar__links">). The gear is
// the one way to open Settings (a calculator's: the Projects page has none).
export function Navbar({ page, children }) {
  const [theme, setTheme] = useThemePreference();
  return (
    <div className="navbar-wrap">
      <header className="navbar glass">
        <a className="navbar__brand" href="#" aria-label="Heat sink designer: back to the top">
          <BrandMark />
          <span>Heat sink designer</span>
        </a>
        <nav className="navbar__pages" aria-label="Pages">
          {PAGES.map((p) => <a key={p.value} href={p.path} aria-current={p.value === page ? 'page' : undefined} onClick={(e) => go(e, p.path)}>{p.label}</a>)}
        </nav>
        {children}
        <div className="navbar__end">
          {page !== 'projects' && <SettingsButton />}
          <Segmented className="navbar__theme" label="Color theme" options={THEMES} value={theme} onChange={setTheme} />
        </div>
      </header>
    </div>
  );
}
