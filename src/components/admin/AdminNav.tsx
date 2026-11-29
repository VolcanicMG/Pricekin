import { NavLinks } from '../NavLinks';

const TABS = [
  ['users', 'Users'],
  ['invites', 'Invites'],
  ['settings', 'Settings'],
  ['integrations', 'Integrations'],
  ['ai', 'AI'],
  ['audit', 'Audit'],
].map(([slug, label]) => ({ href: `/admin/${slug}`, label: label! }));

export function AdminNav() {
  return <NavLinks links={TABS} label="Admin" className="pk-subnav" />;
}
