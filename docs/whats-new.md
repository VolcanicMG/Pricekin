## [0.32.0] - 2026-12-08

### New

- **Know when someone adds a gift.** When someone shares a gift to one of your groups, you get a notification (and a
  phone push if you turned those on) naming the gift, with a link straight to it.
- **New-gift count.** A red number next to **Groups** (and on **Gifts** in the sidebar) shows how many gifts were added
  since you last looked. The group picker shows the count for each group.
- **New gifts stand out.** The first time you open a group after something was added, new gifts have a gold edge and a
  **New** tag and sit at the top of that person's list. Next time they look like everything else.

### Improved

- **Notifications mark themselves read.** Opening Notifications marks what you see as read, so the bell clears on its
  own. New ones keep their dot until you leave the page; the "Mark all read" button is gone.

## [0.31.0] - 2026-12-08

### New

- **Add from your phone's share sheet.** On Android, with Pricekin installed as an app, share a product page to
  Pricekin and it opens your wishlist with the link filled in, ready for "Fill in details". A short how-to under
  **Add an item** on your phone shows the steps (and an **Install** button when your browser offers one). iPhones
  don't support sharing to web apps yet, so there it shows how to copy and paste the link instead.
- **Gift reminders.** 14 and 5 days before an occasion, its owner gets a nudge to check their wishlist, and the people
  who can see that list hear how many gifts on it are still open.
- **Find other stores.** On a product page, ask AI to look for the same product at other stores. Pricekin opens every
  link itself and shows only pages that are really this product, with their price. Tap **Track** on the ones you want.
  Only you see the results.

### Improved

- The background worker now restarts itself if it ever gets stuck, so price checks and reminders keep running.

### For admins

- **AI store search** in Admin → Integrations: off until you turn it on and add an Anthropic API key. Choose the model
  (Opus 5.5 by default), shoppers' country and daily limits (10 per member, 50 in all by default). Each look-up costs a
  few cents to about $0.30 on your Anthropic account. Only the product's title, brand, model, barcode and store names
  are sent. **Test** checks the key.
- The API key is stored encrypted and can't be read back. Changing it or the settings needs your password and is
  recorded in the audit log.

## [0.30.0] - 2026-12-07

### New

- **Fill in from a link.** Paste a product link when adding a wishlist item and Pricekin offers to fill in the details:
  it reads the page and fills in the title and store, with Undo. It never overwrites what you typed.
- **Add another store.** On a product's page, paste a link to the same product at another store to compare prices.
  Only you see stores you add, and you can remove them.
- **Find it at.** Quick links to search Amazon, Walmart, Best Buy, Target, eBay and Google Shopping for the product.
- **Holidays on the calendar.** Gift holidays (plus Black Friday and Cyber Monday) show as small icons in the corner of
  each day; hover or tap one for its name.
- **Birthdays.** Add your birthday (month and day, no year) on Account and choose whether your groups see it. Birthdays
  show on the Gifts calendar with a cake icon; hover it to see whose.

### Improved

- **Prices show up on their own.** After you add an item with a link, it says "Getting the price…" and the price
  appears when it's ready, without reloading.
- **Clearer loading.** Buttons show they're working and can't be pressed twice; pages show a spinner while they load.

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
