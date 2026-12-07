## [0.29.0] - 2026-12-07

### For admins

- **Delete a user and their data.** Suspend the account first (or reject a sign-up), then **Delete user** on its row.
  It removes their wishlist, tracked pages, alerts, manual entries, groups and notifications for good. Gifts they
  bought for others stay, shown as "Former member", so group totals still add up. Their email can't sign up again.

## [0.28.0] - 2026-12-07

### New

- **What's new.** The version number sits at the bottom of the sidebar. Click **What's new** to see what changed; a dot
  means there are notes you haven't read yet.
- **Invite people to your group.** On a group's page, **Invite** someone who already uses Pricekin by their email. They
  get a notification and join when they accept. For someone new, make an invite link right there.

### Improved

- **Tidier Groups page.** The group picker and **New group** sit on one line, and the group's name, members and
  buttons share one header. With no groups yet, you get a clear way to create your first one.
- **No more AI.** Item types come from your own choice, the linked product or the item's title. Nothing is sent to an
  AI service any more.

### For admins

- The **AI** admin page and its API key are gone. You can delete `AI_API_KEY` from your environment.

## [0.27.0] - 2026-12-07

### New

- **Invite passwords.** Each account invite has a password you choose. Send it separately from the link; people type it
  when they sign up. Ten wrong tries cancel the invite.

### Improved

- **Just your password.** If you haven't set up an authenticator app, confirming a sensitive change only asks for your
  password. Creating an invite doesn't ask at all; other admins get a notice when someone does.

### Security

- **The owner stays in charge.** The first admin can't be made a member, suspended, deleted or sent a password-reset
  link by another admin.

## [0.26.0] - 2026-12-06

### New

- **Track things by hand.** For a store Pricekin can't read, something you saw in a shop, or anything without a link:
  **Add manually** on Tracking, then enter the price whenever you see it. You get the same chart and deal check, based on
  your own prices. Only you can see these.
- **Track this manually instead.** A tracked page that can't be checked offers to switch to a hand-tracked entry.
- **Price estimates on wishlist items.** Put your own price and store on an item Pricekin doesn't track. People buying
  for you see it as your estimate, and it counts toward their budgets.

## [0.25.0] - 2026-12-06

### Improved

- **Works on your phone.** Every page fits small screens, with bigger buttons and no sideways scrolling.
- **Gifts tabs have icons**, so they're easier to tell apart at a glance.

### For admins

- Pricekin can run on Podstead as one container, next to the Docker Compose setup.

## [0.24.0] - 2026-12-06

### Improved

- **Simpler: track the pages you paste.** Product search, saved searches and store comparison are gone. Paste a product
  link on Tracking and Pricekin keeps its price history, deal check and alerts.
