// The account page (/profile, on the hosted server only): the signed-in user's email (from the sign-in, lib/auth.js),
// the name they give themselves, Reset password and Sign out; then each organization they are in, with their role and
// its token balance, renamed here by its owners and admins, and, when the server has paid plans (server/billing.js),
// its plan, upgraded or managed here by its owners and admins on Stripe's own pages; last, Delete account. Signed
// out, Sign in in place of all of it.
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { Bento, Section, Tile } from '../../components/layout/Bento.jsx';
import { SignIn } from '../../components/calc/SignIn.jsx';
import { Button } from '../../components/ui/Button.jsx';
import { Ph, Status, StatusNote } from '../../components/ui/display.jsx';
import { Field, Select, TextInput } from '../../components/ui/fields.jsx';
import { Table } from '../../components/ui/Table.jsx';
import { resetPassword, signOut } from '../../lib/auth.js';
import { useAuth, useNeedsSignIn } from '../../state/auth.js';
import { deleteAccount, followCheckout, keepAccount, loadProfile, openBilling, rename, renameOrg, upgrade, useProfile } from '../../state/profile.js';

const NAME_MAX = 48;
const ROLES = { owner: 'Owner', admin: 'Admin', member: 'Member' };
const INTERVALS = [['month', 'Monthly'], ['year', 'Annual']];
// a subscription's status that wants its owners' attention, as a mark before the plan
const PLAN_MARKS = { past_due: ['warn', 'Past due'], unpaid: ['crit', 'Unpaid'] };
const day = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });
// a value that could not be read, as against one on its way (Ph)
const NOT_READ = '—';

// A name field's state: text (what is in it), shown (the name saved that it last took) and sent (the text last sent,
// trimmed). When the name saved changes (a save's answer, or a read), the field takes it only if the user has not
// typed since: the text is still the name shown, or, trimmed, the one sent. Typing is never overwritten.
export function nameFieldTakes(field, saved) {
  if (saved === field.shown) return field;
  const untouched = field.text === field.shown || field.text.trim() === field.sent;
  return { ...field, shown: saved, text: untouched ? saved : field.text };
}

// A name, saved as the Projects page saves one (trimmed, and nothing sent when it is unchanged), on Enter or when the
// field is left; Escape puts back the name saved. An emptied field clears the name (onSave(null)), or, if required,
// puts it back. onSave → whether it was saved: if not, what was typed stays, to be put right.
function NameField({ id, label, from, onSave, required, size, disabled }) {
  const saved = from ?? '';
  const [field, setField] = useState({ text: saved, shown: saved, sent: null }), sending = useRef(null);
  const next = nameFieldTakes(field, saved);
  if (next !== field) setField(next);
  const setText = (text) => setField((f) => ({ ...f, text }));
  const save = async (e) => {
    e?.preventDefault();
    const nm = next.text.trim();
    if (nm === saved || (!nm && required)) { setText(saved); return; }
    // (Enter, then leaving the field before the answer: one request)
    if (sending.current === nm) return;
    sending.current = nm;
    setField((f) => ({ ...f, sent: nm }));
    try { await onSave(nm || null); } finally { sending.current = null; }
  };
  return (
    <form className="name-field" onSubmit={save} onBlur={() => save()} onKeyDown={(e) => { if (e.key === 'Escape') setText(saved); }}>
      <TextInput id={id} value={next.text} onChange={setText} label={label} maxLength={NAME_MAX} size={size} disabled={disabled} />
    </form>
  );
}

// a tile's state: nothing read yet (on its way, or not), or the last read on screen while it is read again
const tileState = (value, loading) => (value ? (loading ? 'stale' : undefined) : loading ? 'loading' : 'empty');
const failed = (error) => error && <StatusNote state="crit" label="Error">{error}</StatusNote>;

function Account({ email, me, loading, error }) {
  const id = useId();
  return (
    <Section title="Account">
      <Bento>
        <Tile className="account" state={tileState(me, loading)} title={failed(error)} actions={<>
          <Button size="sm" onClick={() => resetPassword()}>Reset password</Button>
          <Button size="sm" onClick={() => signOut()}>Sign out</Button>
        </>}>
          <div className="account__fields">
            <Field label="Email"><span className="account__email">{email ?? <Ph n={18} />}</span></Field>
            <Field label="Name" htmlFor={id}><NameField id={id} from={me?.name} onSave={rename} disabled={!me} /></Field>
          </div>
        </Tile>
      </Bento>
    </Section>
  );
}

const planName = (org) => (org.plan !== 'paid' ? 'Free' : org.interval === 'year' ? 'Paid, annual' : org.interval === 'month' ? 'Paid, monthly' : 'Paid');
// a paid plan's period: the date it renews, or, cancelled, the date it ends instead
const periodText = (org) => (org.plan !== 'paid' ? null : org.ends ? `Ends ${day.format(new Date(org.ends))}`
  : org.renews ? `Renews ${day.format(new Date(org.renews))}` : null);

// An owner's or an admin's one action on the plan: on the free plan, Upgrade, with the interval picked beside it
// (Stripe Checkout); while subscribed, Billing (Stripe's portal: the card, the interval, cancelling, invoices).
function PlanAction({ org, busy }) {
  const [interval, pickInterval] = useState('month');
  if (org.subscribed) return <Button size="sm" onClick={() => openBilling(org.id)} disabled={busy}>Billing</Button>;
  return (
    <span className="orgs__upgrade">
      <Select size="sm" value={interval} onChange={pickInterval} options={INTERVALS} label={`${org.name}: billing interval`} />
      <Button size="sm" onClick={() => upgrade(org.id, interval)} disabled={busy}>Upgrade</Button>
    </span>
  );
}

// One organization: its name, a field for its owners and admins; the user's role; with billing, its plan (a mark
// when past due or unpaid) and the date a paid one renews or ends; its tokens; with billing, the owners' and admins'
// action.
// busy: a Checkout or portal is being asked for.
function Org({ org, billing, busy }) {
  const renames = org.role === 'owner' || org.role === 'admin', mark = PLAN_MARKS[org.status];
  return (
    <tr>
      <th scope="row">{renames
        ? <NameField label={`${org.name}: name`} from={org.name} onSave={(name) => renameOrg(org.id, name)} required size="sm" />
        : org.name}</th>
      <td>{ROLES[org.role] ?? org.role}</td>
      {billing && <td>{mark && <Status state={mark[0]} label={mark[1]} size="sm" />}{planName(org)}</td>}
      {billing && <td className="num">{periodText(org)}</td>}
      {/* (null: the balance could not be read, which no wait will change) */}
      <td className="num">{org.tokens ?? NOT_READ}</td>
      {billing && <td className="orgs__billing">{renames && <PlanAction org={org} busy={busy} />}</td>}
    </tr>
  );
}

// billing: the server has paid plans, so each organization's plan has its columns. billingOrg: as Org's busy.
function Organizations({ orgs, loading, error, billing, billingOrg }) {
  return (
    <Section title="Organizations">
      <Bento>
        <Tile className="orgs" state={tileState(orgs, loading)} title={failed(error)}>
          <Table className="orgs__table" reservedRows={1}>
            <thead><tr><th scope="col">Name</th><th scope="col">Role</th>
              {billing && <><th scope="col">Plan</th><th scope="col" className="num">Period</th></>}
              <th scope="col" className="num">Tokens</th>{billing && <th />}</tr></thead>
            <tbody>
              {orgs ? orgs.map((o) => <Org key={o.id} org={o} billing={billing} busy={Boolean(billingOrg)} />)
                : <tr aria-hidden="true"><th scope="row"><Ph n={14} /></th><td><Ph n={6} /></td>
                  {billing && <><td><Ph n={6} /></td><td className="num"><Ph n={8} /></td></>}
                  <td className="num"><Ph n={4} /></td>{billing && <td />}</tr>}
            </tbody>
          </Table>
        </Tile>
      </Bento>
    </Section>
  );
}

// the account's email, typed to confirm its deletion (any case, spaces around it aside)
export const confirms = (typed, email) => !!email && typed.trim().toLowerCase() === email.toLowerCase();

// One button. Pressed, it gives way to the account's email, the final Delete account (on once the email is typed) and
// Keep, as a delete on the Projects page gives way to its choice and Keep. A refusal is said in the tile, and so is a
// sign-in the server could not remove, when the same final button, still on, tries again. open: start with the email
// asked for.
export function DeleteAccount({ email, deleting, error, open: opened = false }) {
  const [open, setOpen] = useState(opened), [typed, setTyped] = useState(''), id = useId();
  const keep = () => { setOpen(false); setTyped(''); keepAccount(); };
  const remove = (e) => { e.preventDefault(); if (!deleting && confirms(typed, email)) deleteAccount(); };
  return (
    <Section title="Delete account" hint="Ends your sign-in at once. Organizations no one else is in are deleted with the account; for 30 days, support can give them back to a new account. You leave the others. Type the account's email to delete it. If the sign-in is not removed, delete the account again.">
      <Bento>
        <Tile className="delete-account" title={failed(error)}>
          {open
            ? <form className="delete-account__confirm" onSubmit={remove}>
                <Field label="Email" htmlFor={id}><TextInput id={id} value={typed} onChange={setTyped} label="Email, to confirm" disabled={deleting} /></Field>
                <Button type="submit" icon="trash" disabled={deleting || !confirms(typed, email)}>Delete account</Button>
                <Button onClick={keep} disabled={deleting}>Keep</Button>
              </form>
            : <Button icon="trash" onClick={() => setOpen(true)}>Delete account</Button>}
        </Tile>
      </Bento>
    </Section>
  );
}

export function ProfilePage() {
  const state = useProfile(), { email, error, billing } = useAuth(), signedOut = useNeedsSignIn();
  // (before the first paint, so what an earlier visit read is already marked as being read again when seen)
  useLayoutEffect(() => { if (!signedOut) loadProfile(); }, [signedOut]);
  // back from Checkout: the plan is read again until Stripe has said
  useEffect(() => { if (!signedOut) followCheckout(); }, [signedOut]);
  return <ProfileFrame {...state} email={email} signIn={signedOut} signInError={error} billing={billing} />;
}

// signIn: no one is signed in, and Sign in takes the place of the sections, with why the last sign-in failed
// (signInError, lib/auth.js) beside it. billing: the server has paid plans.
export function ProfileFrame({ email, me, orgs, loading, accountError, orgsError, deleting, deleteError, signIn, signInError, billing = false, billingOrg = null }) {
  return (
    <div className="page profile-page">
      <main className="page__body">
        {/* the navbar marks the page */}
        <h1 className="visually-hidden">Account</h1>
        {signIn ? <div className="profile-page__sign-in"><SignIn />{failed(signInError)}</div> : <>
          <Account email={email} me={me} loading={loading} error={accountError} />
          <Organizations orgs={orgs} loading={loading} error={orgsError} billing={billing} billingOrg={billingOrg} />
          <DeleteAccount email={email} deleting={deleting} error={deleteError} />
        </>}
      </main>
    </div>
  );
}
