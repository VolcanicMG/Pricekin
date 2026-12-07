import { NavLinks } from '../NavLinks';

const TABS = [
  ['users', 'Users'],
  ['invites', 'Invites'],
  ['settings', 'Settings'],
  ['integrations', 'Integrations'],
  ['audit', 'Audit'],
].map(([slug, label]) => ({ href: `/admin/${slug}`, label: label! }));

export function AdminNav() {
  return <NavLinks links={TABS} label="Admin" className="pk-subnav" />;
}
