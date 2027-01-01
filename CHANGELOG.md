# Changelog

What changed in each release of MoneyThistle. Versions follow MAJOR.MINOR.PATCH: a new MAJOR
can need you to do something when updating, MINOR adds features, PATCH fixes things.

## 1.0.46 (2026-12-31)

- **More of a card's details on file.** Credit cards and lines of credit can now keep the security
  code, PIN, card network and billing address, all optional. A details-only card's page shows the
  code and PIN as `***`.
- These are stored the way the rest of your details are: in your money file, which isn't encrypted on
  disk. Backups hold them too, so if yours leave your computer, turn on "Encrypt backups with a
  password". Masking keeps the code and PIN off the screen, but it isn't a lock against the other
  people in the environment, view-only members included.
- **Copy buttons on a details-only card's page.** Each row has one, ready to paste into a payment
  form: the full account number, the code itself, the expiry as MM/YYYY. Only people who can edit the
  card get the buttons.
- **Record your home address once.** It goes in your profile, and a card can use it with "Same as home
  address". The card follows the address of the environment's owner, so when the owner moves, one
  change updates every card that uses it. Everyone in that environment can see it on those cards.
- **Details-only cards are in the Accounts list**, in a group of their own at the end, with no balance.
  The group starts folded.
- **Groups in the Accounts list fold.** Click a group's heading to fold or open it. It's remembered for
  you, and the group with the account you're looking at always shows open.
- Details-only cards are flagged "Expires this month" and then "Expired" in the Accounts list and on
  the Accounts page. A folded group shows the flag on its heading.
- Fixed: after a change in a register, the links beside it to accounts in your other environments keep
  working.

## 1.0.45 (2026-12-31)

- **A bill no longer disappears with the account that paid it.** Delete an account and the bills,
  transfers and loan payments paid from it stay as reminders, history kept. A reminder comes due like
  any other bill; you mark it paid, and it keeps the amount and date. Choose an account later and it's
  an ordinary bill again. A new bill can have no account too. Scheduled deposits into a deleted
  account go with it, and the question says how many of each before you delete.
- Most reminders add nothing to any account when marked paid, but two do. A loan's payment lowers what
  you owe on the loan and adds any escrow to its account, and a transfer that pays a credit card or
  line of credit adds the payment to that card. Nothing is taken from any account. Deleting the entry
  makes the payment due again.
- **Closing or deleting an account deals with what's connected to it.** Closing one says how many
  scheduled bills that pay it, and promotions in the tracker, will be dropped, then drops them;
  reopening the account doesn't bring them back. Deleting one asks whether to keep or drop them. What
  you paid stays on record.
- **Keep a credit card as details only.** The card is on file with its credit limit, due day and other
  details, but no register and no balance, and no total counts it. You can schedule a bill that pays
  it, or a reminder for a bill charged to it. You can switch a card either way later, and its entries
  are kept.
- **Card expiry reminders.** Give any card its expiry and Home and Bills & Deposits tell you when it
  expires this month, and when the details on file are out of date. Cards can also keep the name on
  the card.
- Snooze a statement, value or card expiry reminder for 1 week, 2 weeks or 1 month. It's put off only
  for you, not for the other people who use the environment.
- Recording a card's payment in Bills & Deposits now has "In my favor" for a statement that owes you
  money. Type the statement balance, then enter $0 or choose Skip, and the statement is recorded with
  no payment made.
- When another program is using port 8080 on your computer, MoneyThistle takes the next free one, up
  to 8089, and opens the right address. A port you chose yourself, and Docker, work as before.
- A saved account can no longer be turned into a physical asset, or a physical asset into another kind
  of account. If one was set up wrong, delete it and add it again.
- The remaining account pickers offer only accounts that fit what you're doing. Loans, paychecks and
  "Move to another account" stay within their own environment, and Add promotion offers the cards in
  view.
- If your settings were changed in another tab or window, saving an older Settings form no longer
  overwrites them. It says to reload first.
- The Accounts page has "Find an account by name", and its New menu offers a line of credit.

## 1.0.44 (2026-12-27)

- **Fixed: pages could fail to load on a busy Windows machine.** When several pages or devices loaded
  MoneyThistle at the same moment the computer was busy, some connections were refused before the app
  ever saw them, and the page showed "Can't reach MoneyThistle" or arrived partly in the wrong
  language. The server now lets far more connections wait their turn instead of turning them away.

## 1.0.43 (2026-12-27)

- **Fixed: restoring a backup works again when you have more than one environment.** Since 1.0.35,
  restoring failed with "That backup could not be read" on any install with a second environment.
  Your backups were complete all along, and this release restores backups made by the affected
  versions, encrypted ones included.
- A restore no longer leaves a removed environment's money where a new environment could open it, and
  environment numbers are never handed out twice, so a new environment never inherits another one's
  history.
- The safety copy made before a restore is now encrypted when backup encryption is on, like every
  other backup. If you use encryption and restored a backup with an earlier version, look in your
  backup folder (and anywhere it syncs to) for plain .zip safety copies from those restores and
  delete any you find.
- If the safety copy can't be saved in the backup folder, it is saved in the data folder's own
  backups folder instead; if neither can be written, nothing is restored and the message says why.

## 1.0.42 (2026-12-26)

- **Two new tools for a loan you already have**, under Tools: the Extra Payment Explorer and
  Refinance Break-Even.
- The Explorer tries extra payments on your loan: a one-time extra, an extra with every payment, a
  repeating extra (every payment, monthly, quarterly, every six months or yearly), paying more or
  less often, or a different payment amount. It shows the new payoff date and the interest saved,
  measured against the loan as it stands.
- Refinance Break-Even compares, side by side, your loan as it stands, a refinance with the closing
  costs paid in cash, the same refinance with the costs rolled into the new loan, and paying the
  closing costs into your current loan's principal instead. Totals cover each loan's whole life, and
  a break-even point is shown only when the refinance comes out ahead overall.
- "What if..." on a loan opens the Explorer with that loan loaded, and a button takes you back to
  the loan. The Loan calculator in the Accounts sidebar now opens the one in Tools, so there is one
  calculator, not two.
- The Tools forms keep what you typed while your tab stays open, like the rest of the app's in-tab
  memory.
- Fixed: on a phone, scrolling back up no longer jumps to the top of the page.
- A physical asset no longer shows a Balance button, is not offered where money accounts are picked
  for importing or connecting, and the server refuses a connection to one.

## 1.0.41 (2026-12-25)

- **Physical assets hold value only.** An asset that is a property, a vehicle or another physical
  thing no longer takes money entries or transfers: you record what it's worth with Update value.
  Money entries already in one stay until you delete them.
- **Sell a physical asset as one record.** Choose "Sell it…" on its page, enter the date and the
  price, and say where the money went: into one or more accounts, onto a loan or line of credit (a
  trade-in can pay down what you owe), or toward what you're buying. You can add the new asset and
  its loan in the same step, with what you still owe on the old loan rolled into the new one. The
  sold asset closes, and the difference in value isn't counted as spending or income.
- A sale can be opened, changed or deleted as one. Deleting it takes back everything it did, unless
  an account it made has been used since.
- **Create a loan with what it buys.** Enter one total price, or the price and each fee. Fees go on
  the loan and count as spending. Add a down payment or the balance of an older loan if you have
  one, and the form shows what the new loan opens owing, line by line, before you save.
- Fixed settings sometimes being lost when two changes were saved at the same moment.
- Entering an older card statement late no longer throws off the statements after it.
- Clicking another row, searching or filtering in a register now asks before dropping an entry you
  haven't finished.
- Cancelling a new account or loan no longer leaves you in another environment.
- Half cents show on the screen the same way they are saved.
- Copy split payment offers categories only, and a part that was a transfer stays one.
- A balance checkpoint below zero can be typed on an iPhone.
- In the read-only paycheck and split views, each label belongs to its box for screen readers.
- A date that can't be read is now refused with the name of its box on the screen.
- The register entry card no longer scrolls sideways when it's narrow.

## 1.0.40 (2026-12-24)

- Bills & Deposits can now schedule a transfer between environments. The account you pick decides
  which environment the item belongs to, and each side sees the transfer in its own list and
  forecast.
- The register entry form has a Transfer kind beside Withdrawal and Deposit, with From and To
  account pickers. One side is always the account whose register is open.
- Account pickers offer the accounts in the current view, so switching the view to All reaches every
  environment you control.
- A transfer between environments shows in full from either side, but it can be changed or deleted
  only when both accounts are in view and yours to change.
- An entry you are typing survives switching the view while you stay on the same register. Leaving
  the page warns that the unfinished entry will not be saved.
- Quick add offers the accounts in the current view, and mass edit chooses from categories only.
- Fixed a slow page load sometimes drawing over a newer one, which could bring back an environment
  you had just taken out of the view.

## 1.0.39 (2026-12-23)

- Looking ahead now credits a transfer between two currencies at the amount that usually arrives,
  not the amount that left.
- The promotional balances tracker now keeps the latest-dated statement, even when an older one is
  entered afterward.
- The long-promotion confirmation is now asked only when the end date is entered or changed, not
  on every save.
- "Schedule this" from an entry dated on the 31st now suggests the last day of the next month
  instead of skipping into the month after.
- The Budget page's month buttons now move one month at a time in time zones ahead of UTC.
- Start fresh on sample data you have added to or changed now says everything it wipes and asks
  you to type the environment's name, like a real environment.
- Half cents now round up when an amount is saved, matching what the screen shows.
- Amount error messages now name the box by its label on the screen, and register form boxes now
  carry their labels as their names for screen readers.

## 1.0.38 (2026-12-23)

- The loan calculator's payment count, total and payoff date now come from its own schedule, and
  when the last payment differs it is shown as a breakdown, like "1039 payments of $1.92 and 1
  payment of $5.12".
- A loan's last scheduled payment now clears what is left, so the payment count and payoff date
  agree with the term.
- Typing a balance owed on an existing loan now makes the loan owe exactly that amount.
- Interest paid now shows on a loan that has no interest category.
- The loan calculator now says when a payment would never pay the loan off, instead of showing
  finished figures.
- A loan payment with a principal larger than what the loan owes is now refused, with the amount
  owed named.
- A split added to a paystub later now counts in the other account's schedule, and adding paystub
  details to a recorded paycheck can no longer change its amount silently.

## 1.0.37 (2026-12-23)

- Choosing a payee for a new register entry no longer puts the date back to today, or clears the
  memo and number you had typed.
- Adding a person with a welcome email no longer fails now and then.

## 1.0.36 (2026-12-22)

- **Dates in bank files** are read one way for the whole file: day first when any date can only be
  day first (13/12/2026), otherwise from the file's headings, your Date style setting, then the
  app's language. The import review says how they were read, with an example, and you can change it
  (remembered with the columns for a CSV).
- **Better matching:** a line exactly like an entry you have is matched to it first, before any
  near matches, so the order of lines in the file no longer matters. A split entry in a file is
  compared with your split entry's total, so importing the same split purchase twice adds it once.
- **Nothing changes behind your back:** if your register changes between the review and Import
  these, nothing is imported and the review opens again as things are now.
- **Amounts like 59.99-** (a minus after the number) are read as money out.
- **Rows that aren't entries** in a CSV (the headings again, a Total line, a date or amount that
  can't be read) are left out and listed in the review with their line numbers, instead of
  stopping the import.
- **MoneyThistle's own CSV export** comes back in with its cleared and reconciled marks, and its
  split entries as split entries (a new Split group column).
- **Moving accounts:** a loan and its escrow account move together, or you choose to drop the
  escrow link; the result says what happened.
- **Moving in from another program** reads UTF-16 files (Excel's Unicode text) and says plainly when
  a file's text encoding can't be read; an entry with a split amount that can't be read comes in
  whole, and the result says so.
- **OFX files** whose transactions have no closing tags are read.

## 1.0.35 (2026-12-22)

- **Passwords:** new and changed passwords need at least 12 characters, and can't be a very common
  password or have 4 or more keys in a row on a keyboard (like qwer), the same character 3 or more
  times in a row, or 4 or more letters or numbers in order (like 1234). An administrator can change
  the minimum length and require a symbol, number, capital or lowercase letter under Settings ›
  People & access › Password rules. Passwords already set keep working.
- **Entries before an account opened** are refused: its opening balance already covers them, so
  they would count twice. Imports show such rows as Not imported; bringing everything in from
  another program leaves them out and says how many.
- **Safer changes:** entering a statement balance, recording a scheduled bill or deposit, and
  saving a scheduled item now happen all at once: if anything is refused, nothing is half-saved.
- **Safer restores:** every money file in a backup is checked before anything is replaced, and a
  damaged backup is refused with your money left as it was. Uploading a backup to restore needs an
  administrator, is capped at 2 GB and leaves no temporary file behind. `--restore` also works when
  the data folder itself is damaged (the damaged files are moved aside first).
- **Sign-in and setup:** setting up MoneyThistle from two places at once makes one administrator;
  a sign-in with an unknown user name takes as long as any other.

## 1.0.34 (2026-12-21)

- **Looking ahead on phones:** on Home, the Balances view keeps its four columns where the card has
  room; on a phone (or wherever the card is narrow) each account stacks: its name, then Now, Lowest
  (with its date) and In N days on lines of their own, every amount in full. Nothing scrolls sideways.
- **Looking ahead's chart** (Home and Reports) numbers each line at its end, Total last, and the
  legend under it lists each number with its line and name, one per line. With no names on the plot
  it fills the whole width of its card at any size, and draws itself again when a phone is turned
  or a window resized.
- **Recording a bill:** due rows now show only Enter. **Pay this bill** and **View account** are in
  the window Enter opens (on Home, Bills & Deposits and Quick add); they open the website in a new
  tab and the window stays open, so you can Record right after paying. **Skip this occurrence** sits
  at the far left of that window's buttons, away from Record.
- **Where the money went** on Home: the donut is centered when its list drops below it.

## 1.0.33 (2026-12-21)

- **Balance checkpoints:** in a checking, savings or cash account, **Balance checkpoint** (beside
  Deposit, Withdrawal and Transfer) records the balance your bank shows on a day. From there on,
  the account's balance, its Cleared balance, the register's running balance, forecasts and
  Reconcile all count from that figure. It isn't money in or out: it has no amount or category and
  never shows in reports or budgets. It's always cleared, never locked, sits last on its day (it
  can be moved within that day), can't be dated after today or before the account opened, and is
  drawn with purple bars. Entries added before it later don't change it. Deleting one first shows
  what the balance would be without it. MoneyThistle's own export and move-in keep checkpoints;
  other programs don't know them, so a file opened there loses them. Help explains it all,
  including an entry the bank counts after the checkpoint's day.
- The picture the program takes with `--screenshot` now tries each installed Chrome or Edge in turn,
  so a browser that's halfway through an update no longer stops it.

## 1.0.32 (2026-12-15)

- **Stronger passwords:** a new password (a new sign-in, a change or a reset) needs at least 12
  characters and can't be one of the most common passwords. MoneyThistle carries that list with
  it and checks on your own computer, never online, so it works without internet too. No symbols
  or digits are required. Passwords you already have keep working; the rule applies the next time
  you change yours.
- **Account names are unique:** two accounts in one environment can't have the same name (closed
  accounts keep theirs). For two cards at one bank, add the last 4 digits: "State Bank Checking - 1234".
  Accounts that already share a name are left as they are.
- **Not in the budget:** under the budget's totals, spending this month in categories that have no
  budget line now shows as one amount. Open it to see those categories and accounts; an account
  opens its register for that month.
- **Due lists look the same everywhere:** Bills, Home's due card, shared accounts and Quick add show
  each due item the same way, and fit a phone's screen. **Skip** has moved into the window that
  **Enter** opens ("Skip this occurrence").
- **Importing bank files:** CSV files with French, Spanish or Portuguese headings are recognized;
  when the headings don't say which column is which, you choose, and MoneyThistle can remember it.
  Every CSV review now has **Check the columns…** to see or change them. QIF files keep their split
  entries, and identical lines in a file are both added (marked for a look) instead of one being skipped.
- **Loans:** the rate can be typed with a decimal comma ("5,5"), a blank rate is asked for instead
  of being taken as 0%, a first payment date can be chosen, and a down payment as big as the price
  is explained.
- Docker and server installs: MoneyThistle only switches away from the root user inside a container
  or when PUID is set.

## 1.0.31 (2026-12-14)

- **The promotions tracker reads statements more carefully:** a card statement more than a month
  old is shown with a note, and no payment is suggested from it. With a current statement, the
  suggested payment never drops below the promotions' own payments, and a note says when the
  promotions add up to more than the statement.
- **Promotion end dates:** a date that has already passed isn't accepted, and one more than 12
  months away is saved once you confirm it (the question names the date and the months left).
- **Help for the tracker** now says how it's meant to be used: check it each time you schedule a
  payment, for the usual short 0% card promotions.
- **Amounts are read exactly as typed:** an amount with letters or a currency symbol in it, or one
  whose separators don't add up ("1.2.3"), is refused with a message instead of being guessed. "0.125"
  is always read as a decimal (12 cents), never as 125. Bank files you import are read as before.
- **A sign that contradicts the field is refused:** a negative deposit, down payment, loan price,
  budget amount or promotion balance is refused with a message saying why, instead of quietly
  becoming positive. A minus that agrees (pasting -45.67 into a withdrawal) is fine, and an opening
  balance can still be negative.
- **A ceiling on amounts:** a single amount can be at most one trillion.
- Small fixes: the "About" information reports the port MoneyThistle really uses, and the
  translation check runs on newer versions of Node.

## 1.0.30 (2026-12-11)

- **A Loan Calculator in Tools:** work out a loan before you apply. Type the price (or the payment you
  can afford), the rate and the years to see each payment, the interest, the total and the payoff
  date, with the whole payment schedule a click away. Nothing is saved; **Set up this loan…** starts
  the new loan account from it once you've taken it. The calculator under the account list stays too.
- **Each tool has its own tab:** Tools shows one tool at a time, the Promotional Balances Tracker and
  the Loan Calculator side by side as tabs.
- **Star a tab to start there:** in Tools, Reports and Settings, the ☆ beside a tab makes it that
  page's default. A new browser tab opens the page there (on its first tab when nothing is starred);
  in a tab you're using, it reopens where you left it. On a phone the tabs become a drop-down, stars
  included.
- **Each browser tab keeps its own view:** the environment button's choice is now kept per browser
  tab, so changing it in one doesn't change another. A new tab starts on your starred favorite, or
  on what you chose last when nothing is starred. Signing in works exactly as before.
- Each report now has its own address, so a bookmark can open a particular report.

## 1.0.29 (2026-12-11)

- **Averages count each payment once, the last case:** an older version could save a record of a
  payment without connecting it to its entry, so a paycheck could be counted twice even after the
  earlier fixes. When MoneyThistle opens, it now removes such a record if the same payment is already
  recorded with its entry. A record like that standing alone (the only record of an old payment) is
  kept. Your schedule's next date stays where it is.

## 1.0.28 (2026-12-11)

- **Averages count each payment once, now in every case:** 1.0.27's tidy-up missed a leftover from
  an old deletion when the entry entered again had taken the deleted one's place. It now finds those
  too, so the "Average of the last N" counts each date once, at the figure the entry says (for a
  paystub, what reached the account). Your schedule's next date stays where it is.
- **Register dates stay on one line:** a date like "Nov 27, 2026" no longer breaks onto two lines in
  the register, on a wide screen or a phone.
- **The Average card is back as it was:** 1.0.27 resized it by mistake; it looks as it did in 1.0.26.

## 1.0.27 (2026-12-11)

- **Averages count each payment once:** a scheduled item could remember a payment twice when, in a
  version before 1.0.16, its entry had been deleted and entered again. MoneyThistle now tidies such
  leftovers when it opens, so the "Average of the last N" counts each date once. Your schedule's next
  date stays where it is unless that payment was the last one entered.
- **Removing a split part from a paystub:** when you edit a paystub and take out the part that went
  into another account, that account's schedule no longer counts it in its average.
- **The Average card's dates stay on one line:** the card widens to fit a full date and amount
  (never wider than the screen).

## 1.0.26 (2026-12-11)

- **The environment button at the top now chooses what's in view:** one environment, one account
  shared with you, or a view of several together. Home, Accounts, Bills & Deposits, Budget, Reports,
  Files and the tracker all show exactly that. When you update, it starts on the environment you
  were using, starred, so everything looks as before.
- **Views:** make your own (+ New view, type a name, Enter), and while one is chosen tick the
  environments and shared accounts it holds. "All" is always everything you have. Right-click a view
  (or press and hold on a phone) to rename, delete or reorder your views.
- **One favorite:** star a view, an environment or a shared account, and a new sign-in opens there
  (on All when nothing is starred).
- **Accounts shared with you directly** are listed on their own under "Shared with me" and count
  only while they're in view.
- **Something new asks where it goes** when several environments are in view (nothing chosen for
  you); with one in view it goes there as before.
- **Totals in different currencies stay apart:** with environments in dollars and euros in view, net
  worth shows each currency's own total instead of adding them up.
- The "Show together" picker on each page is gone: the button at the top does that job now.
- **A shared account in your view always counts:** an account shared with you that's in the chosen
  view now adds up on Home, Accounts, Bills & Deposits, Budget and Reports even when the environment
  you accepted it into isn't in the view (and still only once when it is).
- **The menu fits its contents:** on a phone it no longer stretches across the whole screen; it
  hangs from the button at the width its names need, with a comfortable minimum width so short
  names don't pinch it, moving left only as far as it must to stay on screen.
- **Enter in a dialog confirms it:** pressing Enter after typing a name (a new environment, a new
  name for one) now does what the highlighted button does, instead of closing the dialog and losing
  what was typed.
- **Put your environments in your own order:** right-click an environment in the menu (or press and
  hold on a phone) and move it with the arrows or by dragging, then Done. Accounts shared with you
  can be ordered the same way. Your own environments still come before ones shared with you, and a
  starred one still comes first.

## 1.0.25 (2026-12-10)

- **A split entry's row is tidier:** in the register, an entry split by category shows just its
  *Split* label; its parts are a click away (▸) and in the split editor.
- **Changing the amount of a split entry:** *Open payment* now takes a new amount. If it changed,
  the split editor opens with the parts as they were and a top line counting what's left to place
  (or what's over); it saves once that reads zero, the new amount and the split together. Cancel
  leaves the entry exactly as it was.
- The README's example of staying on one version no longer names a real version.
- **Promotions for cards in your other environments:** the tracker's Account list now offers the
  cards in every environment you can edit, each named with its environment, so a promotion goes
  straight to its card without switching. The confirmation says where it went; editing a promotion
  to a card elsewhere moves it there with everything intact.
- **Fewer copy buttons on the tracker:** only the figures you actually pay keep one: each card's
  monthly payment total and a statement's suggested payment.
- **A split entry's line is tidier:** selecting a split entry in the register no longer shows a
  crowded Parts box (its parts are in the row's ▸ and the split editor); loan payments keep it.
- **The tracker shows all your promotions, wherever you are:** Tools now gathers the promotions of
  every card you can pay (your environments you can edit, and cards shared with you to edit) into
  one tracker, each section named with where it lives; each promotion stays with its card and is
  changed there. A promotion under a typed name asks which environment it belongs to, and an edit can
  move it. When environments use different main currencies, the top shows a total for each.
- **The trash icon sits level with Edit** in the tracker's rows (and wherever that pair appears).

## 1.0.24 (2026-12-09)

- **Loans have a start date.** The loan form has a *Start date*, the day the loan starts counting in
  your balances, net worth and a linked asset's equity: filled in as today when you type the
  balance owed, or the day before the first payment for a new loan, and yours to change (the day you
  took it out, or a closing date still to come). Before, a loan already being paid could count as
  nothing until its next payment, so a house showed its full value as equity. Changing just the date
  on an existing loan fixes one made that way. The payment schedule is unchanged.
- **Backup times in UTC.** A new backup's file name and the record inside it now carry the time on
  the UTC clock (the record says so); older backups keep their names and list, check and restore as
  before.
- **The tracker on a phone:** each card's table now scrolls sideways inside its card, like the
  register, instead of running off the right edge; the page itself never scrolls sideways.
- **Copy buttons on the tracker's totals:** beside each card's two totals, the promo payments at
  the top and a card's suggested payment, a copy icon puts the amount on the clipboard as a plain
  number (2610.00), ready to paste into a bank or a spreadsheet.
- **Sign out and Shut down on a phone:** when the screen is narrow enough for the Menu button, they
  move into the Menu (below the tabs) instead of crowding the top bar; on wider screens they stay
  in the bar as before.

## 1.0.23 (2026-12-08)

The Tools tab and the Promotional Balances Tracker (Mike's design, Package F part 1):

- **A new Tools tab** for standalone tools you pick up now and then, apart from the daily pages.
- **The Promotional Balances Tracker**, its first tool: type each promotional balance on your cards
  (a purchase at 0% until a date), its end date and the card it's on, and it shows what to pay
  each month to clear it in time: the balance divided by the whole 30-day months left, so it's paid
  off about a month early, worked out again every time from the balance you typed (falling behind
  raises it). Under a month left, it says plainly to pay the rest now. Each card's promo total,
  and at the top the month's whole promotional payment in one figure.
- For a card in MoneyThistle with a statement entered, the tracker reads that statement (and only
  that) to show the **likely non-promo amount** and a **suggested payment** for the card: the promo
  total plus that likely amount. It never changes an account, an entry or a schedule.
- Help has a new guide for it (Tools: the Promotional Balances Tracker), in all four languages.
- **Balances update in place:** type each new balance right on the page and press Enter, or click
  its save icon; Escape puts the saved one back. A value you haven't saved stays in its box (the
  icon lit) until you save it, and nothing is recalculated until you do. Saving a balance that
  didn't change still marks it checked today. Each card's **Totals** row has its own save icon
  that saves every changed balance in that card at once.
- **Sections come and go with their promotions:** each card has its own *Add promotion* button
  (the card filled in); a card appears with its first promotion and disappears with its last. No
  separate Add account or Delete section any more.
- **A zero balance removes the promotion,** after you confirm (nothing is "paid off" any more).
- Each card ends with a **Totals** row (its promo balances and monthly payments, in bold), the
  statement figures below it when the card has a statement entered; promotions are listed by end
  date, soonest first, with alternate rows shaded like the register.
- Help (the tracker's guide, all four languages) now says that saving a balance dates it today even
  when the amount is the same as before.

## 1.0.22 (2026-12-08)

Fixes from Nova's audit of 1.0.21 (Package I):

- **Investment and asset values are snapshots now.** Update value records the value itself for its
  date (the same date again replaces it); the account is worth its latest dated value, whatever
  order you typed them in. Before, a value typed later for an earlier date left a balance nobody
  entered. Existing values were converted on upgrade so every balance and history reads exactly as
  before, to the cent. The register still shows how much each value changed things, worked out when
  shown.
- **Amounts are values, never signed.** Every amount box (the register, Bills & Deposits cards and
  overrides, transfers, the split and paystub editors, the statement dialog) takes digits and the
  decimal mark only; a minus sign doesn't register and pasted figures lose their signs and symbols.
  The direction comes from what you choose. The statement dialog gains **In my favor** for a card
  statement that shows a credit (a return bigger than what's owed): the card lands on exactly that
  credit. A typed minus can no longer flip a card's balance, and the API's payment and deposit
  fields can no longer add or remove money by a sign. Bank files are still read with their own signs.
- **Times in your own timezone.** Times are stored in UTC and shown in your timezone, with the zone
  named: backups, the backup log and status line, the restore picker and the change history. Choose
  yours in Settings (Language, money and dates); an administrator can set the default for everyone.
  Existing times were converted once on upgrade. Dates such as what's due today and the budget month
  still follow this MoneyThistle's own clock, the same for everyone.
- **An import correction changes only its own entry.** Correcting an automatic transfer from a bank
  file no longer rewrites the other side (a euro account's 92.00 EUR stays 92.00 EUR).
- **Settings, Email (SMTP):** the password box is labelled *App Password*, the Port box is narrower
  and the password box's full hint shows; why an app password is best is now in Help (Notifications).
- **Reports, Looking ahead:** the list of what's coming uses its card's full height, without a
  scroll window of its own.

## 1.0.21 (2026-12-07)

Splits and the loan receipt (Mike's design, Package E):

- **Split a bill or deposit by category when you enter it.** On the Enter card, open *Split by
  category*: the item's own category starts with the whole amount, each category you add takes its
  part out of it (live), and the rest stays there; a part above the amount can't be saved. The entry
  becomes a split payment, the item itself keeps its one category, and next time the same categories
  are offered again with blank amounts. Never for transfers (card payments included), loan payments
  or paychecks.
- **Split a card statement by category** (cards kept by statement balance): the same way, with the
  rest in the card's own category (*What is this card used for?*) or no category when none is set.
  The parts always add up to the statement entry, so the card still owes exactly the statement
  balance. Not offered when payments and refunds outweigh the charges; a statement entered again for
  its date comes back with its split to check; a scheduled card payment carrying the statement
  offers it too.
- **Loan payments are linked to their schedule** (from the loan's Pay button or from Bills &
  Deposits): they show in the item's history, Make Recurring is no longer offered on them, and
  deleting one makes that payment due again (undo links it again).

Linked assets and the environment dropdown (Mike's design, Package G):

- **Assets have their own form:** *Current value*, and *What kind of asset?* (property, vehicle,
  another physical thing, financial or intangible). A physical one keeps a reference page (a listing)
  instead of bank details; a financial one keeps them and adds an expiry or renewal date.
- **Link a loan or line of credit to its asset:** setting up a loan or line of credit asks *Is there an
  asset attached?* (none, one you have, or a new one made with it); a new asset asks *Is there a loan
  associated?* (one you have, or create it right after). Attach, detach or create the other side
  later from either one's settings. Several loans can be on one asset (a mortgage and a HELOC, a
  refinance); a loan is on one asset at most.
- **Equity:** the account lists show under an asset what's owed on it and its equity (value less
  that). Nothing about totals changes: net worth is the same.
- **The Environment dropdown says whose it is:** an environment you don't own shows its owner, like
  "Personal (Mike's)", and your own come first. Co-owned ones keep their plain name.

The split editor (Mike's design, Package H):

- **Split an entry, or change its split, any time:** *Split entry* on an entry's line at the bottom (or
  clicking *Split* on a split payment in the register, as *Paystub* opens a paystub) opens one editor.
  Split a bill, deposit or card statement by category after the fact, or add, remove and change a
  split's parts; the total stays the same, and *Remove the split* makes it one plain entry again.
- **A paystub on an existing deposit:** choose *Paycheck* in the same editor; from then on it's a
  paycheck (its take-home pay is the entry's amount). *Remove the paystub* makes it a plain deposit
  again. Until you save you can switch between a category split and a paystub; after that the kind
  stays.
- Not for cleared or reconciled entries, transfers or loan payments; a scheduled item isn't changed
  by editing one of its entries.

## 1.0.20 (2026-12-07)

Acting on register entries faster, safely (Mike's design, Package D):

- **Selection and mass edit.** Press and hold an entry (or hold the mouse button) to start selecting:
  checkboxes appear, Shift-click takes a range, the header box takes all. The entry line becomes a
  blank mass-edit form for Category, Num, Memo and Status (Cleared or Reconciled); Amount, Date and
  Payee stay one entry at a time, and nothing is deleted or marked Uncleared in bulk. Before applying
  it says how many entries change, which are skipped and why (cleared or reconciled ones are locked;
  transfers, split payments and paychecks keep their categories; a category only goes to entries of
  its kind), and their net total.
- **Undo, per tab.** A button at the top undoes this page's last action (up to five), after a
  confirmation that names it: an edit, a deletion, a move, a mass edit, a Make Recurring save. It
  lasts for the session (not past signing out or switching environments). If something it would
  undo was changed since or is now cleared or reconciled, it waits and says why, and becomes
  available again by itself once that's put right. Undo now puts back only the fields an action
  changed (in Change history too).
- **Right-click menus** on register rows: Edit, Mark Cleared, Reconciled or Uncleared, Filter to this
  Payee or Category, Select, Duplicate, Make Recurring, Move to Another Account, Delete, and Go to the
  other account or Open in Bills & Deposits where they apply; with several selected, a menu for all of
  them (count and net). Everything is also reachable without the menu.
- **Make Recurring** opens the Bills & Deposits card filled in from the entry, its next date one
  period after it. **Duplicate** makes a copy dated today. **Move to Another Account** fixes an entry
  put in the wrong account (not transfers or locked entries; one from a scheduled item stays entered).
- **Tabs remember where you were** for the browser session: Accounts reopens the last account,
  Reports the last report, Settings the last section.
- **Undoing a deletion brings the whole entry back** (Nova's audit): an entry from a scheduled item is
  entered again (the item isn't offered again or shown overdue, its next date as it was), and a
  paystub is a paystub again (its form opens, reports see it).
- **Duplicate works on split payments and paystubs:** it opens their form filled in from the one you
  picked (a paystub from that paystub, not the most recent), saved as a new Uncleared entry dated today.

## 1.0.19 (2026-12-06)

Network lock (security, Mike's ruling 2026-12-06):

- **Sharing follows your home network.** In Settings → Other devices, **Use this network as home**
  records your router's hardware address (not the network's name, which a router on another street
  can share). On any other network, a laptop stops sharing by itself and Settings says "Sharing
  paused, you're not on your home network"; it shares again by itself back home. Tailscale keeps
  working everywhere. A replaced router pauses sharing until you confirm it as home. With no home
  network set, sharing works as before (desktops and servers that never move are untouched).
- **No restart needed** to share or stop sharing: MoneyThistle watches the network while it runs
  (a laptop that wakes up somewhere else is caught within seconds, and a request from the new
  network is checked right away).

Register filters, reworked (Mike's design, "small and intuitive"):

- **A small panel under each column's funnel** replaces the filter window. Payee, Category and
  Memo are a checklist of their values: the last 90 days when it opens, every value of the account
  once you type in Find (typing only narrows the list), ticked values pinned on top, Enter ticks
  everything shown. No more "contains" filter. Status is a checklist of Cleared, Reconciled and
  Uncleared.
- **Date:** one choice at a time, the one you touch last: Any date, Last 7 Days, Last 30 Days, This
  Month, Last Month, a month, or From and To (one day is the same day in both).
- **Amount:** Equals or From and To, the one you touch last, either direction, with In or Out.
- **The word "Clear" is now a symbol** (a funnel with a small x) to the left of every search box that
  filters a list, shown only while something filters it. It and Esc still clear everything at once.

Register styling (Mike's design, Package C), always on, no setting:

- **One Amount column** instead of Payment and Deposit: **+** is money into the account you're
  looking at, **-** money out of it (a transfer is + where it arrives and - where it leaves; a split
  payment shows its net total). The sign is bold, in the direction's color; the digits stay plain.
  The freed width goes to Payee and Memo. The Amount filter and the balance are unchanged.
- **Bars on both edges of every line** name its direction in that account, in the colors Bills &
  Deposits uses for money in and money out (blue and orange in the colorblind themes). An entry dated
  after today gets yellow bars and a soft overlay instead, its sign keeping its direction color.
- **Every other entry is shaded a little** (a split payment's or paystub's lines share one shade),
  straight through the future entries too.
- **Enter closes a filter panel:** in Payee, Category and Memo, Enter still ticks everything Find
  shows, then closes the panel so the filtered register shows. Enter in the Date and Amount panels
  applies and closes the same way; clicking and tapping keep the panel open as before.

## 1.0.18 (2026-12-05)

Entry integrity (Mike's rulings, 2026-12-04):

- **Cleared and reconciled entries are locked.** Their only change is between Cleared and
  Reconciled; amount, date, payee, category, memo, number, account and deleting them are refused
  until the entry is marked Uncleared, which asks for a confirmation first ("This item has already
  been reconciled. Are you sure you want to mark it as Uncleared?") and is one entry at a time. The
  entry line shows a locked entry as locked, with its status still changeable. A split payment is
  locked as a whole when any line is; a transfer when its other side is. A card statement or a value
  whose entry is already cleared or reconciled isn't silently replaced.
- **Update value:** a value can only be recorded for today or earlier, and "last updated" is now the
  date of the value in effect today.
- **Entering a bill or deposit** (paychecks too) lets you choose the account it went into this time.
  It still counts as that item's (schedule, history, average and paystub), the item keeps its own
  account, and Looking ahead keeps projecting that account.
- **Moving an entered occurrence to another account keeps it entered** (its schedule doesn't roll
  back and its amount stays in the average); only deleting it makes it due again.

Register usability:

- **Column filters in the register:** a small funnel in each heading filters by that column. Payee,
  Category and Memo by the words they contain; Status (Cleared, Reconciled, Uncleared); Date by a
  range, one day, one month, or Last 7 Days, Last 30 Days, This Month, Last Month; Amount by a range
  or one amount in either direction, with In and Out for one direction only. A filtered column's
  heading shows it (a date filter in words, like "Last 30 Days"); filters and the search all apply
  together. On a phone, the filters are under **Filters** beside the search.
- **One-click Clear:** wherever a search box filters a list (a register, All scheduled items,
  Files, Change history, Help), a **Clear** button shows while anything filters it and clears it
  all at once; Esc in the search box does the same.
- **Phone register:** it hides Num and Memo again (it had been hiding Date and Category).
- **Deleting an account:** the entry form of a surviving transfer side now also says
  "Transfer to/from <name> (deleted)" (the registers already did).

## 1.0.17 (2026-12-03)

- **Account lists show balances as of today.** A bill entered ahead in a register (dated after
  today) no longer pulls the account's figure down in the lists before its date: Home, the
  Accounts page and the list beside each register show the **Current Balance** (entries dated today
  or earlier), so Home's accounts now add up to its net worth. Home says **As of today** once under
  its title, and the net worth line is plain **Net worth** again.
- **The Accounts table** shows Cleared, **Current Balance** and **Register Balance** (every entry,
  including those dated ahead; the old Balance), with a total for each. The Current Balance total
  is Home's net worth. Each register still shows its full balance at the top.
- **Help** (Balance and Cleared) explains the three figures and where each one appears.
- **A card's available credit** and an investment's **Balance now** (Update value) are as of today
  too: a payment, charge or value dated ahead counts once its date comes.
- **The entry line in Simple view** fits again: Pay to gets a wide field, Amount keeps its fixed
  width, and Enter sits at the right edge, spanning the whole register. More fields and phones are
  unchanged.

## 1.0.16 (2026-12-03)

From Nova's overnight audit of 1.0.15 and Mike's field report:

- **Scheduled items follow the register.** Deleting an entry recorded from Bills & Deposits, or
  moving it to another account, makes that occurrence due again and takes it out of the item's
  average and the budget (Mike's interest deposit on the wrong account). Changing its amount or
  date updates them; moving a paycheck with its paystub to another month moves it in the budget
  too. Entries deleted on earlier versions are cleaned up the same way when MoneyThistle starts.
- **A paid-off loan** no longer shows payments due, in Bills & Deposits or in the forecast.
- **Card statements:** a payment dated after today no longer counts as paid until its date, in
  what's left to pay and in the card's scheduled payment (pay the full balance) alike.
- **Looking ahead** counts every occurrence of a frequent item (a weekly bill over a year, a
  daily one over 90 days); it used to stop at 40.
- **Import:** two identical charges on the same day with their own bank ids (two coffees) both
  come in; and a row that looks like one already in the register can be added anyway.
- **Balance account** counts only entries dated on or before the statement date, so a later
  entry already marked reconciled no longer blocks it.
- **Cleared** and **Home's net worth** count entries up to today (Home now matches Reports). On
  Home it reads **Net worth (Today)**; the account list above it keeps the registers' balances.
- **Receipts:** a file that can't be attached (not a photo or PDF, or over 20 MB) is turned away
  with a message as soon as it's picked, instead of being promised and then lost.

## 1.0.15 (2026-11-29)

- **Fixed: Looking ahead started from the wrong balance.** Entries already in a register for
  later dates (card payments and transfers typed in ahead, say) were taken off before the forecast
  began, so it started too low and could show an account going below zero when it won't (Home's
  card and the below-zero warning too). It now starts from each account's balance at the end of
  today and counts those entries on their own dates, marked "in register" in the list, along with
  the scheduled items not entered yet. Nothing is counted twice.

## 1.0.14 (2026-11-29)

- **Fixed: a paycheck with its paystub (or any split entry) showed the wrong balance in an
  oldest-first register:** the balance after its first part (the gross pay) instead of after the
  whole paycheck. The money was always right; only that line's balance figure was off. It now
  shows the balance after the whole entry, in either order.

## 1.0.13 (2026-11-29)

From Mike's statement findings on 1.0.12 (verified by Nova):

- **Fixed: a card statement dated before the card's starting balance** (a card set up owing $500
  today, then last week's $450 statement entered) was added on top, so the card owed $950. A
  statement states what the card owed; it isn't a charge. One dated before the starting balance is
  now kept as the last statement and changes nothing. The same fix applies to **Update value** on
  investment and asset accounts.
- **Recording a card payment offers the statement whenever the money goes into a card kept by
  statement balance:** the card's own payment as before, a plain scheduled transfer into the card,
  and a payment kept in another environment (the paying account moved to Household, say). The
  statement goes in the card's own environment.

## 1.0.12 (2026-11-29)

From the interface round after 1.0.11 (Mike and Nova):

- **Bills & Deposits, Coming up:** the account cards fill at most two columns, each half the page
  up to 832 pixels, so wide screens no longer get narrow columns with empty ones beside them. Below
  520 pixels a column there is one column (832 pixels until the page is narrower). A lone card takes
  one standard column. Cards stay whole, in the same order, with the two columns kept even.
- **Each item's text** is two lines: what it is, then how often it happens, on a line of its own.
  Card payments no longer say "the card's details follow changes" on every row ("(full balance)"
  stays); the card payment window still explains it.
- **One New ▾ button** on Bills & Deposits (Bill, Deposit or Transfer), like Accounts, in place of
  three buttons.
- **Phones:** the "Showing … together" note starts below the page's buttons once they wrap, instead
  of sliding under them. The environments list and the New ▾ list open toward the side with room
  (on a phone they ran off the left edge).
- **The tour on a phone on its side:** steps about a page leave the menu closed and point at the
  Menu button; the tour's box sits in a corner away from what it points at, with its height capped,
  so the page it describes stays in view. Portrait phones and computers are unchanged.
- **Files:** tick any of your environments to see their files together (or All); one stays ticked.
- **Accounts** shows the "Showing … together" note too, when several environments are shown.
- **Register:** the entry bar's paystub button now reads **Paycheck…** (what you're entering); the
  paystub itself keeps its name.

From Mike's use of that build (narrow widths):

- **Coming up never cuts a card off at its edge:** each column is at least as wide as its cards
  need (measured from their content, never under 520 pixels). Equal halves when both fit; in a
  squeeze the column that needs more keeps its width and the other takes the rest; when no two
  columns fit, one column. Bank links, Enter and Skip stay in view.
- **Page heads on a phone:** controls that wrap to a row of their own stay on the right (Budget's
  Scheduled items / Categories switch sits under the environments button); Bills & Deposits'
  New ▾ does the same.
- **Coming up's buttons, the same on every row:** a row with a bank link shows the link on its own
  line and Enter and Skip together under it; a row without one shows Enter and Skip on one line.
  On a phone-narrow column the date's year may drop to a second line instead, to keep them in view.
- **Sample data:** City Power & Light's bill now has a **Pay this bill ↗** link, to a demonstration
  site made for that made-up utility (nothing typed there is sent anywhere). No other sample bill or
  account has a website.

## 1.0.11 (2026-11-29)

- **Reports:** its six reports are sub tabs, just like Settings' sections (the current one bold and
  underlined). When the tabs wouldn't fit on one line (measured, in whatever language), a list with
  the same reports takes their place, so the report starts right under the title on a phone.
- **Wide screens:** Home, Accounts and registers, Bills & Deposits and Reports use up to 1720 pixels
  (the Looking ahead chart reaches its full width; the footer follows); Help and Settings keep their
  1400-pixel reading width. Nothing changes on screens up to 1400 pixels.

## 1.0.10 (2026-11-29)

From the fourth team review (v1.0.9), with accessibility:

- **Tab icons** draw in one color in every theme (a chart rule was recoloring their straight lines).
  Chart gridlines and labels now take their colors from the theme on purpose (gridlines in the
  theme's track color, labels muted), instead of by accident.
- **Header:** the tabs stay on the header's row as long as they really fit (measured, in any
  language); the coffee cup goes first, and stays gone; then the tabs take a second row of their
  own; only when they can't fit that row either does the Menu button appear, and its tabs open
  as a card under it on the right, closing with a click outside, Escape or a choice.
- **Backup status:** the dot carries a sign as well as a color: ✓ backed up, ↻ changes waiting, !
  never backed up, ✕ the last backup failed.
- **Budget:** the column is called **Remaining** (French, Spanish and Portuguese had translated
  "Left" as the direction); a bar ahead of the month's pace says *ahead of pace*, and over budget
  the bar is striped, not only red.
- **Charts without relying on color:** each forecast line has its own dash pattern (eight of them:
  solid, long dash, dot, dash-dot, medium dash, dash-dot-dot, short dash, long dash-dot) and its
  account's name in full at its end, in a space of its own beside the chart; round charts number
  every slice (small ones outside, with a short line), with the same numbers in the list.
- **Selected tabs and segments** are bold with a bar under them, not only a different color.
- **Readable links in the dark theme:** text in the accent color (account names on Home, pills,
  links such as More fields) is now made light enough to read (4.5:1 or more) on every surface,
  for any accent color; buttons keep the accent itself.
- **New themes** in Settings → Look: **High contrast** (black on white, borders around cards and
  controls, strong focus outlines) and **Colorblind-safe light** and **dark** (blue and orange
  instead of red and green for money in and out, amounts and charts; alarm colors differ in
  lightness). A grayscale theme wasn't built: with the signs, words, patterns and numbers above,
  nothing in the app depends on color any more, so it would add a theme to keep up without
  telling anyone more.
- **Reordering:** ▲ ▼ show on desktop too while the lock is open, so the keyboard can reorder
  (Tab to them); dragging by the handle stays.
- **Notifications:** someone who hasn't set up their own Pushover starts on the shared one (when an
  administrator shares it); a failed test says why in plain words beside its button (refused,
  not found, timed out, wrong token), with the technical detail folded away. Test messages and the
  daily summary carry the logo as an attached picture on Pushover and ntfy (the picture itself, never
  an address: no message from MoneyThistle contains an image or app link), and set the facts in bold,
  with color only for trouble; Gotify keeps its own app picture. Help explains how to
  give Pushover and Gotify the logo as the app's picture (optional).
- A card's website saved without "https://" by an older version links in its register too.

## 1.0.9 (2026-11-28)

From the third team review (v1.0.8):

- **Leaving a dialog by clicking a tab** now always goes on to that tab: after Don't save, after
  Save (even when saving opens what was made, like a new account) and when nothing had changed.
- **Card payments from another environment** link to the card's website even when it was saved
  without "https://"; and a transfer with another environment can now be scheduled from its
  register entry (**Schedule…**), like any other entry.
- **Home, Recent transactions:** a loan payment (a split) is one line, without its principal leg.
- **Accounts, all environments:** each environment's accounts show your stars and your order there,
  not only the environment you're in; stars there can be changed too.
- **Environment picker:** a short list of its own (the one you're in ticked); the highlight is
  always on the row the pointer or arrow keys are on.
- **Tags on a row of their own:** in Bills & Deposits (Coming up and All scheduled items) and in
  registers, an item's tags sit on one line under its title, in the same order on every item.
- **The reorder lock heads its column:** in a register it sits at the head of the handles' column
  (left of C), a narrow column there only when two entries share a day; in the Accounts list at
  the top left, over the handles.
- **Pushover:** tick more than one device (phone and tablet); **Find devices** says what happened
  beside the button (asking, how many it found, or why it couldn't: wrong keys, no connection).
- **Language on the tour's first card:** already the browser's; choose another and the tour runs
  in it (it's also kept as your language). Settings → Look still changes it.
- **Icons beside the tab names** (home, bank, calendar, calculator, chart, folder, gear, question
  mark), in the tab's own color; the names stay. On screens narrower than about 1320 pixels the tabs
  fold under the Menu button, so nothing runs off the right edge.

## 1.0.8 (2026-11-28)

From the second team review (v1.0.7):

- **Card payments are bills too:** any scheduled payment into a credit card shows both tags (bill
  and transfer) in the bill's color, and **Pay this bill ↗** opens the card's own website, however it
  was scheduled: through the card's details or as a plain transfer, from another environment too.
  (Payments from another environment showed no link, or the paying bank's site.)
- **Reordering is a real mode:** while a 🔒 is open, the items rest: no entry opens, the C/R mark and
  the stars don't change, only the handles (▲ ▼ on a phone) move things. In a register the handles
  get a column of their own at the edge. Lock again, press Escape or leave the page to end it.
- **Accounts:** one **New** button with a short list: banking account, credit card, loan, investment
  or retirement account, property.
- **Register:** a split payment (a loan payment, a split) opens in the entry line like every other
  entry; **Open payment** shows its parts and date. The green Paystub tag no longer jumps to Home.
- **A dialog left by clicking a tab** now goes on to that tab after it's closed or saved (it stayed
  on the page before).
- **Pushover for the family:** an administrator can share their Pushover; everyone else picks only
  their own device (Find devices lists them from Pushover). Their own Pushover still works too. The
  administrators' summary covers the environments an administrator is in: someone's own environment
  stays theirs.
- **Files:** an Environment choice, including All my environments.
- **Home:** with all environments shown, accounts are grouped under each environment's name; Recent
  transactions shows one line per transaction (a paystub, a split or a transfer is one line).
- **Budget:** payments entered early for a later month are a one-line note that opens, not a block.
- **Settings → Look:** Back to defaults sits at the bottom of the left column, under what it resets.
- The sign-in page no longer logs an error in the browser's console.

## 1.0.7 (2026-11-27)

- **Looking ahead remembers your accounts everywhere:** which accounts it shows, and whether it
  shows their total, are kept with your sign-in (per environment), so another browser or your phone
  shows the same. A choice made earlier in a browser carries over the first time.
- Home's Looking ahead card now follows that choice too (it always showed the usual accounts).
- Scheduled items: the amount, the account(s) and "To the card" line up side by side again (a note
  under the amount pushed the other fields down). Fixed once for every form (bills, deposits,
  paychecks, transfers, loans, settings): fields now line up from the top everywhere.
- **Bills & Deposits, Coming up:**
  - **Show automatic (N)**, ticked by default: untick it to hide autopay and direct deposits and see
    only what needs you. N counts them for the days shown; the choice follows you to every browser.
  - **Pay this bill ↗** opens where a bill is paid (a new *Website to pay it* field under More
    options; card and loan payments use the card's or loan's website). Deposits and transfers get
    **View account ↗**, to the account's website.
  - The account cards fill balanced columns, busiest account first, instead of rows that left a
    big empty space beside a long card. One column on a phone.
  - Later occurrences of an item no longer say "later": only the earliest has Enter and Skip.
  - Enter and Skip stack instead of being cut off at the edge of a narrow card.
- **A dialog belongs to its page:** leaving a page (a tab, Back) with a dialog open closes it, or
  asks once to save it when something in it was changed. It used to stay on top of the next page
  and block it.
- **Settings:** each section that holds settings has one **Save** and **Discard changes** bar at its
  top and bottom, greyed out until something changes (the section's name gets a dot meanwhile).
  Leaving with unsaved changes names the section. Your data and This computer, which are actions,
  have none.
- **Accounts:** ☆ star an account to make it a favorite (first in its group). Unlock 🔒 the list to
  drag accounts into your own order (▲ ▼ on a phone). Favorites and order are each person's own.
  "New" is now "New account".
- **One way to reorder, everywhere:** the Accounts list, a register's entries on the same day and
  a paystub's lines all use the same 🔒: locked by default (no handles, nothing moves by accident),
  open it to drag by the handle, or use ▲ ▼ on a phone. Alt+↑ ↓ still moves paystub lines.
- **A paycheck with its paystub** opens in the entry line like any entry, with Receipts (keep the pay
  slip's PDF there); the paystub opens from its Paystub tag or the Paystub button.
- **Averages:** a scheduled item shows "Average of the last N: $X"; click the amount for the amounts
  and dates it comes from.
- **Balance and Cleared:** one ? beside them opens a new Help guide on what each means and when a
  gap between them is worth a look.
- **Move in** says which files it reads before you choose one, and calls an OFX bank download what
  it is (it said "This CSV has no Account column").
- **Home's Looking ahead** is a 30-day glance ("Looking ahead: next 30 days"); longer ranges are in
  Reports. The tour now opens each page it describes, from first sign-in and from Help alike.
- The sample data comes with a sample receipt and a sample statement, so Files has something to show.
- French, Spanish and Portuguese: "Cleared" in the register was translated as "erased"; fixed.

## 1.0.6 (2026-11-27)

- **A card's payment can be changed in either place:** open it in Bills & Deposits to change which
  account pays it, the amount or the date (across environments too), and the card's details follow;
  change the card's details and the payment follows. A payment left behind when a card or its paying
  account was moved between environments no longer stays stuck on the old account: the card takes
  it back the next time its details are saved, and stops any other copy.
- Renaming an account or an environment updates the names shown on transfers between environments.
- **Restart in Docker and Unraid:** Settings → This computer → Restart MoneyThistle stopped the
  container, which stayed stopped (the page showed 502) until it was started from the Docker tab.
  It now starts again by itself, in the same container.
- Reminders: a new choice, **Automatic items coming due too** (Settings → Notifications), for those
  who want autopay and direct deposits in the daily summary as well. Off unless ticked, as in 1.0.5.
- Narrow screens: rows of buttons wrap instead of running past the edge of their card (the people
  list, among others), long email addresses break, small tags stay whole, card headings put their
  buttons under the title when needed, and money columns can wrap on phones. The People page's
  introduction no longer slides under its Change history button.

## 1.0.5 (2026-11-26)

- **Welcome email** for new people (when email is set up): who added them, their user name, the
  addresses to open MoneyThistle at, what they can see, and a link to choose their own password
  (once, for 3 days), so no starting password is needed. Adding a person can also put them in one
  of your environments right away, and **Email a welcome** in the people list sends it again.
- **Settings ask before losing changes:** leaving a Settings page (another section, another page)
  with changes not yet saved asks to save, not save, or keep editing; reloading or closing the tab
  gets the browser's own warning.
- **Deleting an account works when it's connected or shared:** it used to refuse without showing
  why. Now it says so and offers to end the connection or sharing and delete it. Entries on the other
  side of its transfers stay and keep saying where the money went ("Transfer to Visa (deleted)",
  or "Transfer to Visa (Personal)" in another environment).
- **A card paid from another environment's account:** a card's **Pay from** also lists accounts in
  other environments you own. The payment is kept where the money leaves (say Household's checking),
  connected by itself, and shows on the card's side too: its Bills & Deposits and Home, to record or
  change from either. It counts in the budget of the environment the money leaves, once.
- **Reminders only for what needs you:** the daily summary leaves out automatic items (autopay,
  direct deposit) and includes the bills of accounts shared with you, each item once.
- **Clear ended connections:** connections and shared accounts that ended or were declined no
  longer pile up: **Clear them** (People & access) removes them from the lists. Entries made through
  them stay as they are.
- **Emails look like MoneyThistle:** the wordmark on the navy band, the message on a card, links you
  can click and a button for the password link (plain text still goes along for every email app).

## 1.0.4 (2026-11-26)

- A loan or mortgage brought in from another program (a plain loan account, without a rate or
  payment) now says so in its register and offers **Set up loan details…**, filled in from its own
  payments: rate, lender, payment, how often and the paying account. Then it has its Loan card,
  payment schedule, **Make a payment** and **What if…**; its register and balance stay as they are.
- Saving a loan's details no longer clears the account's notes, favorite or closed mark.
- In a register, entries dated after today have a bar on the left and a soft shade (amber in the
  light look, grey in the dark), so the past and the future are easy to tell apart.
- Behind the scenes: **Schedule…** (from a register entry) and the payment a loan's **What if…**
  suggests for another "how often" are now worked out only by the server, so each rule lives in one
  place. Nothing changes on screen.

## 1.0.3 (2026-11-25)

Security hardening (see the new SECURITY.md):

- Changes are refused unless the browser says they come from MoneyThistle's own page (on top of
  the header other websites can't send).
- The page carries a Content-Security-Policy: the browser runs only MoneyThistle's own scripts,
  loads only its own files and won't show it inside another site.
- The limit on wrong passwords (10 per address in 10 minutes) now lasts through a restart.
- A new automated test tries every one of the server's routes as someone signed out, someone
  outside the environment, someone with one shared account and a viewer, and checks nothing
  private is shown or changed.
- SECURITY.md: what MoneyThistle protects against, what it doesn't, and how to report a problem
  privately.

## 1.0.2 (2026-11-25)

- A small coffee cup in the top bar and one quiet line at the bottom of the page (a different one
  each day) link to the maker's Buy Me a Coffee page, for anyone who'd like to chip in. Nothing is
  sent there unless you click. Each person can hide them in Settings → Look; an administrator can
  hide them for everyone.
- Fewer antivirus warnings on Windows: MoneyThistle no longer starts hidden PowerShell when it
  starts. It asks Windows directly where the Start menu and desktop are and makes shortcuts with
  Windows' own shortcut maker, and a copy installed by the setup leaves its Start menu entries and
  desktop icon to the setup. (Code signing, the full fix, is still to come: see docs/PUBLISHING.md.)

## 1.0.1 (2026-11-25)

- Registers listed oldest first open at their end, where the newest entries are; after saving an
  entry the register stays where it was.
- **Schedule…** on an open register entry starts a new scheduled bill, deposit or transfer from it:
  payee, account, category and amount filled in, with how often and the next date guessed from the
  same payee's other entries. Handy for setting up the schedule again after moving in from another
  program.
- **What if…** on a loan: try a one-time extra payment toward principal, extra with every payment,
  or paying twice a month or every other week, and see when it would be paid off and the interest
  it would cost, next to how it is now. Nothing is saved.
- **Loan calculator** (under the account list): the payment for a price, or the price a payment
  you can afford can buy, with a down payment or trade-in; **Set up this loan…** starts a new loan
  from it.

## 1.0.0 (2026-11-24)

The first release: a simpler, self-hosted successor to Microsoft Money Plus Sunset, opened in a web
browser, with no bank connections.

### Money
- Accounts of every kind (checking, savings, cards, loans with amortization, investments as balances)
  with registers, running balances, reconciling ("Balance account") and card statements.
- Bills & Deposits: everything that repeats, including the last day of the month; automatic items
  MoneyThistle records for you; amounts that vary counted at their average.
- Budget by category or by your schedule; reports on spending, income, net worth, a forecast of
  your balances, and a year-end tax report with HSA limits and paystubs (gross pay, taxes and
  deductions).
- Several environments (Personal, Household, Business…) with their own members, shared accounts,
  transfers between them, moving accounts between them, and views of chosen environments together.
- Receipts and papers: photos (also from a phone's camera) and PDFs kept with entries or accounts,
  with notes and keywords, searchable in Files; also added while recording a bill, deposit, loan
  payment or paycheck, and kept when a paycheck's paystub details are added later.
- Change history with undo.
- Bringing data in: OFX/QFX/QBO, CSV and QIF files, and moving in from Microsoft Money, Quicken,
  YNAB, Mint, GnuCash, Actual and Firefly III exports.

### Safety
- Everyone signs in with their own user name and password; "Keep me signed in on this device" or
  sign-ins that end with the browser or after an hour unused; password reset by email or the
  command line.
- Automatic backups to a folder and to Nextcloud or any WebDAV server, optionally encrypted, each
  read back and checked; kept by day, week and month; restore from the Backups page, from a file,
  or onto a new computer or server from the first-run page.

### Running it
- Windows: a setup file with its own private Python (nothing else to install), Start menu entry,
  optional desktop icon, and start at sign-in or with the computer; Shut down from the page.
- Docker, Docker Compose and Unraid; macOS and Linux with Python 3.10+.
- Daily summaries by email, Pushover, ntfy or Gotify. Light and dark looks, in-app tour and Help.
- Paychecks with as much as you know: take-home pay only, or the full paystub, now or later; scheduled
  deposits can be paychecks; paychecks with less than usual for their employer are flagged.
  Whatever a paystub doesn't itemize is kept as "Other deductions" (flagged only for employers whose
  paystubs are usually fully itemized), and money added after taxes (reimbursements) has its own lines.
  Insurance has subcategories for what paystubs commonly take out: Accident, Dental, Disability, Legal
  Plan and Vision, and a new Savings & Investments category (Retirement Plan, HSA/FSA) for paycheck
  savings sent to an account you don't keep in MoneyThistle (added once to existing files).
  A paycheck's direct deposit can be split between accounts (a set amount into one, the rest into another).
  Paystub lines can be moved up and down to follow the paystub's own order.
  A scheduled deposit can go into more than one account, each with a set amount or its average.
- Start fresh: while sample data is in use, every page offers to start fresh with one click; an owner
  can start any environment fresh under Settings, Your data (its name typed to confirm; a copy is kept).
- Investment, retirement and asset accounts: Update value records what they're worth now as one
  "Change in value" entry (left out of budgets and spending reports); investments are reminded monthly.
- Paystubs and split payments show as one line in the register, their parts a click away (▸).
  Every window closes with ✕, Escape or a click beside it, asking to save when something changed.
- Updates: MoneyThistle checks GitHub once a day for a newer version (only its version number is
  sent). Windows installs it with one click, or by itself; Docker and Unraid update the container
  from the published image (ghcr.io/moneythistle/moneythistle), with `latest` or a pinned version.
- Unraid: a template that installs from the published image; nothing to copy to the server.
- Moving in from Moneydance: its "All accounts" QIF now brings in every account (it was read as one).
  Investment and retirement accounts (a Roth IRA, a 401(k)) come in with their transfers, dividends
  and interest (buys and sells aren't entries). Types follow the account's name, not the firm's: an HSA
  comes in as Savings (marked as an HSA for the tax report), a cash management account as Checking,
  a mortgage as a Loan.
- Languages: English, French (Canada), Spanish (Latin America) and Portuguese (Brazil), chosen by each
  person, with dates and amounts in that language's style: every screen, message, Help guide and the
  About page (AI translations, not yet checked by native speakers). Names you typed (environments,
  accounts, payees) are never translated; categories have a name per language (the starting ones come
  with all four, and any category can be given its own in its details). Amounts can be typed as 1,234.56 or 1.234,56.
- Currencies: each account in its own currency (the Americas and the euro); transfers between two
  currencies record the amount that arrived; totals per currency, and together at rough rates you set.
- Simple or Everything, chosen by each person (new sign-ins start Simple): extras fold under
  "More options", remembered place by place.
