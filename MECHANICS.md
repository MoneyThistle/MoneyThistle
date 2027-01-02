# Mechanics sheet

What was read from the original (Money Plus Deluxe "Sunset" installer) and how this rebuild uses it.
The target file is an IExpress installer; the program files sit in its `CABINET` resource
(evidence ev_7b7054d3…). They were unpacked to a temporary folder and read there.

## Backups (mnyob99.dll)

| Rule | Value in the original | Where | This rebuild |
|---|---|---|---|
| Back up when the program closes | on by default | `FUN_242a8afc` 0x242a8afc (field 0 = 1) | "Back up after I make changes": runs once the app has been idle after a change (default 5 min, **estimated**, a server never "closes") and when the container stops (SIGTERM) |
| Copies kept of close-time backups | 3 | 0x242a8afc (field 4 = 3) | `keep_change` = 3 |
| Compress backup files | on | 0x242a8afc (fields 3 and 9 = 1) | gzip, on by default |
| Scheduled backup | on | 0x242a8afc (field 5 = 1 unless feature set 10 == 5) | `scheduled` = on |
| Days between scheduled backups | 14 | 0x242a8afc (field 6 = 0xE) | `interval_days` = 14 |
| Allowed range for days | 1..99 | `FUN_242a92b5` 0x242a92b5 (`GetBarneyInt(L"BackupFDInterval",…,1,99)`) and obres.dll message "Please enter a number between 1 and 99." | same, same wording |
| Copies kept of scheduled backups | 3 (range 1..99) | 0x242a8afc (field 10 = 3); obres.dll message for 1..99 | `keep_scheduled` = 3 |
| Last scheduled backup | "never" at start | 0x242a8afc (`SetState(…,2)`) | `last_scheduled` = null |
| Days since last scheduled backup | -1 when never, 0 when today, else today − last | `FUN_242a3f17` 0x242a3f17 | `days_since_scheduled()` |
| Order when it runs | close-time backup first, then scheduled if days == -1 or days ≥ interval; then stamp today | `BackupOnDemand` 0x242a83db | `BackupManager.due()` / `run()` |
| Older backups kept | none beyond the 3 + 3 above | — | **Added on request** (not in the original): also the last backup of each of the latest `keep_daily` = 7 days, `keep_weekly` = 4 weeks and `keep_monthly` = 12 months that have one (`keep_plan()`); 0 turns a tier off. Three busy-day backups can no longer push out yesterday's. Manual backups are never deleted. |

Destinations: the original wrote to a hard-drive path or floppy. This rebuild writes to a folder
(Docker volume `/backups`) and/or a WebDAV folder (Nextcloud, ownCloud, Synology, Box…), as asked.
Restore makes a safety copy of the current file first (the original warned that changes since the
backup are lost: obres.dll "If you restore this backup file, you'll lose any changes…").

## Categories (obres.dll category table, "Espresso Comment: Income and Expense Categories")

Flags in the table: `-` subcategory, `*` tax related, `+` added to the default budget,
`?n` tax form line, `&` short-list category. The US entries (international placeholders left out)
are in `moneyapp/defaults.py` with their tax and budget flags. "Not an Expense" is kept as a special
category that reports leave out.

## Account types (obres.dll 0x32a47188…)

Asset, Cash, Checking, Credit Card, Investment, Liability, Line of Credit, Loan, Other, Retirement,
Savings. Credit Card, Line of Credit, Liability and Loan count as debts (balance stored negative).
Investment accounts here hold a balance only; the original's security tracking and quotes are left
out (they needed the online services).

## Bill frequencies (obres.dll "End of Frequency listing")

Daily, Weekly, Every other week, Twice a month, Every four weeks, Monthly, Every other month,
Every three months, Twice a year, Yearly, Every other year, Only once.
"Twice a month" = two dates 15 days apart (anchor day and anchor ± 15) — **estimated**, the exact
rule was not decompiled. Monthly-type schedules keep their original day and clamp to the month end.

**Schedule… from a register entry** (MoneyThistle's own, for after moving in): the frequency is
guessed from the median gap between the same payee's entries in that account, same direction (last
12 gaps): ≤3 days Daily, ≤10 Weekly, ≤18 Every other week (or Twice a month when every gap isn't
14 and the recent days of the month repeat), 28 every time Every four weeks, ≤45 Monthly, ≤75 Every
other month, ≤120 Every three months, ≤250 Twice a year, ≤500 Yearly, longer Every other year.
"Last day of the month" when the last 6 all fell on a month end. The next date is the first after
today. Amounts differing among the last 6 make it vary, at their average. A split payment counts
once, at its total, in its biggest part's category; entries shaped like the one opened (single or
split) are used when there are at least two. Worked out by the server (`store.guess_frequency`,
`Store.schedule_from_entry`); the next dates use the same rule as every scheduled item.

## Loan what-if, refinance and calculator (MoneyThistle's own; nothing is saved)

- **What if…** is one tool, the Extra Payment Explorer in Tools (Mike's rulings, 2026-12-07 and
  2026-12-25): the loan page's What if… opens it with that loan loaded. It starts from
  what is owed now and the next payment date, with the loan's own interest rule (balance × APR ÷
  payments a year, to the cent). A one-time extra goes to principal with the first payment on or
  after its date; "extra with every payment" goes with each one. A repeating extra (an amount, a start date, and monthly, quarterly, every 6 months or yearly) follows
  the one-time rule each time it comes due: several due before one payment all go with it, and those
  due after the loan is paid off never land. A repeating extra whose start date is already past (before today) counts only from the first
  payment worked out: what came due before it was never paid, so it's dropped, not added to that payment
  (Mike's ruling, 2026-12-25). The extras filled in apply together.
  Switching how often: the same amount a year (payment × old ÷ new payments a year), except
  monthly → every other week, which pays half the monthly payment 26 times a year (one extra
  monthly payment a year). The payment can be changed by hand. Escrow is left out. Paying at least
  as much as now (extra included) keeps to the loan's term; paying
  less has no term to keep to, so it shows how much longer the loan takes.
- **Paying at another frequency** (Mike's rulings, 2026-12-25). It ends on or before the payoff date of the
  loan as it is, whatever the frequency: if something is still owed on that date, a payment on that date
  clears it. A monthly payment split in halves (twice a month, every other week) is phased so each due date
  is met in full: the first half lands one split period before the next due date (twice a month: the other
  day of the loan's pair, 15 days apart; every other week: 14 days before), the other half on it. When that first
  half's day is already past today, the next payment is the regular full one on its due date, worked with the
  loan's own rate per payment, and the halves start one split period after it. Interest on every other
  row is the rate for the new payments a year. Extras go with the first payment of this new series on or after their date.
- **The final scheduled payment clears the balance** (audit card 31; one rule in the calculator, the
  loan's own schedule and What if…): the term's last payment is whatever is still owed plus its
  interest, so it takes what rounding to the cent left over, and the count, the payoff date and the
  term agree. There's no threshold: a loan whose payment is too small for its term shows the rest in
  that last payment. A loan's term runs from its first payment date, its number of payments long; the
  payments left are those from its next payment date on. Once the term is over with something still
  owed, the regular payments go on until it's paid. A loan paid ahead still ends early, and so can a
  small one over a very long term, when rounding its payment up to the cent adds up to more than a payment.
- "Month(s) sooner" = months between the two payoff dates; French, Spanish and Portuguese use the singular for exactly 1.
- **Refinance Break-Even** (`loans.refinance`): what's owed now at a new rate over a new number of
  payments (the payments left unless changed), paid as often as the loan is, from the same next payment
  date; payment by the amortization formula. Its closing costs are paid in cash: the verdict, the
  break-even and the whole-life sentence are about this refinance. Saving = this payment less
  the new one. Break-even = the first payment at which saving × payments reaches the closing costs,
  shown as a month (a payment, when the loan isn't paid monthly) and its date. No saving, or a
  break-even past the new loan's last payment: it doesn't break even, said in words, figures still
  shown. A refinance that costs more than doing nothing over the whole payment schedule (a total net below
  zero) never breaks even, at the same term or a longer one, whatever the monthly payments recover along
  the way (`even` is None). The verdict names the loss, unless one of the two reasons above already
  applies (Mike's rulings, 2026-12-25 and 26). A net of zero or more keeps its point. The interest still to pay on both loans is always shown. Escrow is left out.
  Savings have one baseline (Mike's rulings, 2026-12-25): this loan kept as it is with no extra payment. Total net =
  interest saved − closing costs, a gain or a loss; the payment's difference is never part of it. When the
  new number of payments isn't what this loan has left, both are compared over their whole life, and the
  difference (closing costs apart) is said beside the payment's.
- **The closing costs rolled in** (Mike's ruling, 2026-12-26): with closing costs above zero, a column beside
  that refinance borrows them instead. The new loan starts at what's owed + the closing costs, at the same
  rate, number of payments and next payment date, with nothing paid in cash. Its total is its payments
  alone; its saving = this loan's total − its total.
- **The closing costs on the principal instead**: with closing costs above zero (nothing to ask or open since
  2026-12-26), a column shows what the same cash does as a one-time extra with the next payment (What if…'s
  own math), before a rate is typed too. Its saving is the interest saved, with nothing subtracted (that money
  was owed anyway). Under the figures, which of it and the refinance paid in cash comes out ahead, with both
  figures: the refinance's is a saving when its total net is positive and a cost when negative (it "costs", it
  never "loses"), so the gap is their difference when both save and their sum when the refinance costs.
- **The refinance's figures are one matrix** (Mike's rulings, 2026-12-25 and 26): the loan as it stands and the
  refinance, then, with closing costs, the costs rolled in and the costs on the principal. Rows: monthly
  payment, payments left, payoff date, final payment, interest still to pay, total still to pay (the
  refinance's with its closing costs, the principal's with the amount it repays), saved vs the loan as it
  stands (the total net; the total's difference; the interest saved).
  Each row marks its best and its worst with a sign, its words and a weight, never colour alone: the lowest
  and the earliest win, for Saved the highest. The loan as it stands competes too, its saving a dash that
  counts as zero. A tie shares the mark; a row where all are the same has none. Where it can't fit the card
  it stays a table and scrolls inside the card; the page never scrolls sideways.
- **What's typed in the tools stays for the life of the browser tab** (Mike's ruling, 2026-12-25): the Loan
  Calculator, the Extra Payment Explorer and Refinance Break-Even keep their entries and the loan picked
  in that tab's session storage (`mt-tool-<person>-<tool>`), and
  reopen worked out. Only what differs from the form's defaults is kept, for the loan it was typed for;
  picking another loan starts its form fresh. A loan's What if… opens on that loan. Nothing goes to the
  server; closing the tab or signing out clears it.
- **The loans both tools offer**: every open loan with its terms, in the environment bar's selection,
  that the person may look at, view-only ones included (they change nothing); one shared as an account
  counts when its bills are shared with it. The first is loaded. Opened by a loan's What if…, that loan
  is loaded (offered even when it's out of view) and the button reads "Return to Loan", going back to it
  whichever loan is picked since; opened from the Tools tab it reads "Go to Loan" and goes to the loan
  picked; with no loan there's no button.
- **Loan details for an imported loan** (`loans.suggest`): rate from the account's details,
  lender from its bank or company, payment = the most common of the last 6 payments into it (a
  payment that was part of a split counts whole), how often from their dates (as Schedule… guesses),
  paying account = the most common source, first payment = the first one, loan amount = what was
  owed when its register starts, number of payments = the payment dates gone by since the first one +
  those left at that payment (dates, as the loan's term is counted; not only the payments found).
  The register's balance is kept as what's owed now.
- **Loan calculator**: payments = years × payments a year (rounded, 1–1200). Price → payment: the
  loan is the price less the down payment, payment by the amortization formula (at least a cent). Payment →
  price: loan = payment × (1 − (1 + r)^−n) ÷ r (payment × n at 0%), rounded down to the cent;
  price = loan + down payment. The schedule runs from today. The summary is the schedule's own (audit
  card 19): the number of payments is its rows, the total their sum, the interest their interest, the
  payoff date the last one's. When the final payment differs, it's shown as "59 payments of
  $386.66 and 1 payment of $386.30". A payment that doesn't cover the first interest (once rounded)
  never pays the loan off: that's said, with no count, interest, total or payoff date (card 23). Years
  that aren't a finite number are refused (card 30). The cap is 1200 payments: a loan that needs more
  (30 years of weekly payments) is refused naming the cap, not the years. "Set up this loan…" starts
  from the term asked for.
  RULES ADDED (Duet Package 3): the rate is read like the years, with a decimal comma or point ("5,5"
  is 5.5), in the calculator and when a loan is created or changed; a blank rate is refused with a
  message, never taken as 0% (a typed 0 is a genuine 0% loan; finding 67). An optional First payment
  date anchors the schedule: the first payment on that
  date, the rest following, the payoff date with them; blank is today, as before; the payment amount
  is the same either way (finding 70). A down payment that meets or exceeds the price is explained
  ("The down payment covers the whole price, so there's no loan to calculate."), not calculated and
  not refused; one cent below calculates as before (finding 77). The calculator has
  one home, in Tools (Mike's ruling, 2026-12-25): the link under the Accounts list opens it there.

## Other rules

- Enter in a dialog (finding 59, Mike's ruling 2026-12-11): it activates the dialog's primary
  (highlighted) button exactly as a click does, errors included (an invalid value shows the dialog's
  error and it stays open); with no primary button it does nothing. A dialog never closes from Enter
  alone. Only the form's own submit (a one-field dialog) is handled; forms with several fields, and
  fields that handle Enter themselves, keep their Enter as before. Escape, ✕ and clicking outside are
  unchanged, the unsaved-changes question included.
- A file holds at most 63 accounts in the original (obres.dll message). Not enforced here.
- Payee fill-in: the last category and amount used with a payee are offered again (the original's
  automatic fill-in idea; exact rules **estimated**). Only in a new entry, and only into an empty category
  and an empty amount; the kind follows the last amount's sign. The date, number and memo already entered
  stay as they are, as they do when the kind is changed by its buttons.
- Reconcile ("Balance account"): starting balance = opening balance + reconciled transactions;
  finishing requires the difference to be zero (**estimated** from the original's workflow text).
- Budget: follows the original's simple "Essential Budget", which leaves out transfers, loan
  payments, one-time expenses and savings goals (obres.dll 0x32a16388, evidence ev_edf8904d…).
  Monthly amount per category; a main category's actual includes subcategories that have no budget
  line of their own (that roll-up is **estimated**).
- Reports leave out transfers and "Not an Expense" (**estimated**).
- Reports count money that entered or left an account (RULES ADDED, Mike's rulings 2027-01-01). Where the
  money goes, Where the money comes from, Income vs. spending and Home's figure count a paystub once, at its
  whole take-home pay (parts split to other accounts included), in its stored net pay category, by the
  budget's own correction (`Store._paystub_shift`, with its edges: no net pay category, one deleted since,
  or a net of zero adds nothing back). Gross pay and what was withheld aren't in them. Behind a line, a
  paystub is one row at that amount, never its parts. The year-end tax report keeps every line.
- Uncategorized money in the reports (RULES ADDED, same rulings): money with no category shows as an
  "Uncategorized" line, its sign giving the side, and counts in the totals. It never merges with a category
  somebody named "Uncategorized" (`uncategorized` on the line, id "none"). Not counted as uncategorized
  (`Store._uncategorized`): a paystub's lines, and entries that read as transfers with no other half here
  (to another environment, to an account deleted since, an asset's sale or purchase, a payment marked paid
  with money from outside). An entry with no category still stores none; the pickers call it "Uncategorized".
- Card spending counts when it's first recorded (by design, Mike's ruling 2027-01-01): a charge when it's
  charged, a statement kept by statement balance when it closes, a payment to a details-only card when paid.
- Paychecks (the person's design, not the original's): take-home pay alone is enough. With gross
  pay, Other deductions = gross + added after taxes − take-home − itemized deductions; it can't be
  below $0. An employer's usual level comes from its latest 6 paychecks (take-home only / gross and
  take-home / itemized). Flags: usually itemized → "$X not itemized" and usual deductions missing;
  usually gross → only a missing gross pay; usually take-home only → never. "Complete as is" stops a flag.
- Currencies (the person's design): each account keeps its own currency (USD default; Americas + EUR).
  A transfer between two currencies stores what left and what arrived; no exchange rates are fetched.
  Totals across currencies use rough rates typed in (1 unit ≈ rate × main currency), rounded to the
  cent, marked approximate; a currency without a rate is left out of combined totals. The tax report
  covers main-currency accounts only.
- Category names per language (the person's design): a category is one category with an own name
  and an optional name in each of English, French, Spanish and Portuguese; screens show the name in the
  person's language, else the own name. The starting categories get all names once; entries are never
  rewritten (they point at the category).
- Paycheck savings (the person's point): a 401(k)/HSA deduction goes to that account when it's kept
  in MoneyThistle, else to the expense category Savings & Investments (Retirement Plan, HSA/FSA).
- Split direct deposit (the person's design): a paycheck lists each account it was deposited into with
  the amount that landed there; take-home pay is their total (paystub or take-home only). The budget
  counts the whole take-home pay, the schedule and its history what reached the scheduled account.
- Start fresh (the person's request): an environment's money file is set aside (renamed
  "<file>.before-reset-<date-time>", never deleted) and a new one with the starting categories takes its
  place; its links, shares and change history end; the main currency is kept. Sample data nobody added
  to or changed: one click; otherwise the environment's name typed. Owners only.
  RULE CHANGED (audit card 33, Mike's decision 2026-12-23): the first thing anyone adds or changes in a
  sample environment (even if it's deleted again) makes Start fresh there use the full wording and ask
  for the name, on the screen and on the server alike; the reset is the same. Counted as changed too: a
  sample loaded before this was kept track of, and one loaded where something was already set up.
- QIF accounts: entries right after an account header belong to that account, even when the file never
  clears AutoSwitch (Moneydance). Investment accounts (QIF Invst/Port) are always kept. Their
  investment-format entries become cash entries: dividends, interest and capital gains (also reinvested)
  as income (Investment Income categories), XIn/XOut/ContribX/BuyX/SellX as money in/out (transfers when
  another account is named), MiscExp/MargInt as spending; buys, sells and share moves are skipped. An
  account with none starts at the first transfer naming it. Types come from words in the name, never
  the firm (HSA -> Savings, cash management -> Checking, Roth/IRA/401(k) -> Retirement, mortgage -> Loan).
- Investment values hold snapshots (RULE CHANGED in Package I, Mike's ruling on finding 41; it replaces
  "Update value writes one Change in Value entry" of the delta model). No lookups. A value entry states
  what the account was worth on its date: Update value records the typed figure itself (value_cents;
  the entry's amount is 0) in the "Change in Value" category (kind none: no budget, no spending/income
  reports; net worth follows the current value). The same date again replaces that date's value. No
  difference is computed or stored: the account's value on a day is the latest snapshot dated then or
  earlier, whatever order they were typed in (two on that date: the one recorded last), plus money
  moved in or out after it in the register; with no snapshot yet, the opening balance and the entries.
  The register's change per value, the running balance, net worth over time and every other figure
  are worked out from the snapshots when shown. A register entry in Change in Value is refused in a
  value account (Update value records values); editing a value entry changes the value it states.
  Why: under the delta model a backdated value silently unbalanced the account (Dec 7 at $2,100, then
  Nov 28 at $1,900, left $2,000, a figure nobody entered), because later entries were never recomputed.
  Upgrade: each delta entry became the snapshot of the balance in effect at its place in the register
  (the running balance on its date), so balances and history read the same to the cent. Investment
  and retirement accounts are reminded when 30+ days old (opt out per account; assets opt in).
- Balance checkpoints (NEW, Mike's design, 2026-12-21). A register entry type beside Deposit and
  Withdrawal (and transfers), offered only on Checking, Savings and Cash accounts: "Balance checkpoint"
  ("Checkpoint" only where space is tight; never called a correction). It states the balance the bank
  shows (value_cents; signed, so an overdrawn account's is negative; its amount is 0 and shown blank)
  with an optional memo, editable at any time (shown in the Memo column). It is never money in or out:
  no category, payee or number, can't be split, categorized, scheduled, duplicated, moved to another
  account or changed in bulk; no income, spending, category report, budget or scheduled-item average
  counts it. Dated today or earlier (a later date is refused) and never before the account's opening
  date (refused, saying to edit the opening balance instead). Placement: a new one (or one moved to
  another date) goes last among its day's entries, so one dated today follows the day's entries so
  far and entries added to that day later come after it; it moves up or down only within its own day
  (drag or the arrows), never across a date. Balance math, one walk for every surface (Store.balance_walk:
  Home, Accounts, the register's Balance and Cleared, Reports and net worth, Looking ahead, balancing an
  account; the register's running column follows the same rule row by row): the balance at a point
  starts from the latest anchor (a balance checkpoint or a value snapshot) on or before it, by date and
  then order within the day, and adds only the entries after it. Entries before it still show and still
  count in category reports; adding, changing or deleting one changes the running balance just before
  the checkpoint, never its figure or anything after. It is permanently Cleared and anchors Cleared and
  the Current and Register balances the same way; no status change is offered, it marks no other entry
  cleared, no cleared date is shown, and the cleared-entry lock doesn't apply to it (it stays editable,
  deletable and movable within its day). No difference, missing amount or adjustment is ever worked
  out, stored or shown (register, entry line, Help, exports). An entry dated before a checkpoint that
  the bank counts after it is accepted as it is (Help explains; no warning, block or automatic
  clearing). Its register row has purple bars on both edges (--checkpoint, one per theme) and never the
  future overlay. Balance account starts from the latest checkpoint on or before the statement date
  (its balance plus what's reconciled after it); entries at or before it are out of scope and a
  checkpoint is never a reconciling item. MoneyThistle's CSV export marks each one (a "Balance
  checkpoint" column with its balance, Amount blank, rows in register order) and moving that file into
  MoneyThistle builds it again (date, place in its day, balance, memo); other programs lose them.
  Deleting one is confirmed with the account's balance without it, worked out before the delete.
- Direction is chosen, never signed (NEW RULE, Package I, Mike's ruling on findings 47/49). Every amount
  box a person types into takes a value only: digits and the decimal mark (a point, or the comma that
  is one in French, Spanish and Portuguese). A typed sign or symbol doesn't register; pasted text is
  stripped to the same. The register entry form (new and edit), Bills & Deposits cards and amount
  overrides, transfer amounts, the split and paystub editors and the statement dialog all behave so.
  The direction comes from the kind (Withdrawal or Deposit, bill or deposit, a transfer's way) or an
  explicit option: a statement's balance is owed, unless "In my favor" is ticked for a credit; either
  way the card lands on exactly the stated balance. The API's deposit/payment fields are magnitudes
  (a negative payment never adds money, a negative deposit never removes it), and a statement balance
  sent with a sign is a magnitude too. Boundary: importing a bank file is not an entry: the parser
  keeps reading the bank's own signs and parentheses. Two figures stated as the bank shows them keep
  their sign: an account's opening balance and a statement's ending balance when balancing. Display is
  unchanged (the signed Amount column).
  RULE REVISED (finding 76, Mike's ruling: contradiction only, Duet Package 2): where a sign does reach
  the reading (pasted, or sent to the API), a sign that AGREES with the field's direction is accepted
  (-45.67 pasted into a withdrawal is a 45.67 withdrawal), and one that CONTRADICTS it is refused with
  a message naming the conflict, never silently dropped (a deposit, a promotion's balance, a loan's
  price, down payment, amount, payment, extra payments, escrow or balance owed, a budget amount, a
  value, a credit limit, an HSA limit, take-home pay, earnings and additions on a paystub, a deposit's
  part into another account, a statement balance not marked In my favor: negative refused; a
  withdrawal, a bill's amount, a paystub deduction: a "+" refused). Parentheses count as a minus.
  Fields with no implied direction keep their reading: an opening balance and a statement's ending
  balance when balancing (either sign), Update value, the register filters, an amount received in
  another currency, a transfer's amount, a card's scheduled payment, and the parts of an entry split by
  category (they follow their entry). Imports are exempt: a file's sign sets the entry's kind.
- Times are stored in UTC and shown in the local timezone (rule 127, implemented in Package I). Every
  time stored with a record (an entry's creation, the change history, the backup log, a receipt added,
  a connection or share) is UTC. Each person has a Timezone setting (Settings, Language, money and
  dates) defaulting to the one an administrator chose for everyone, else the install's (TZ, the
  system's zone); every time shown converts to it with the zone named or abbreviated: the backups list,
  the backup log and status line, the restore picker and its confirmations, the change history, and
  anywhere else. Upgrade: a one-time migration read the stored stamps on the install's clock and wrote
  them as UTC, so history reads at the same instants (marked done per file, so it never runs twice).
  Dates are not times: what counts as today (bills due, the budget month, scheduled and automatic
  actions, the date boxes' "today") stays on the install's clock, the same for everyone whatever zone
  they view in. Machine-readable records keep their form: backup manifests, *_utc fields, backup ids
  and file names (their stamp is the install's clock) are never converted or relabelled.
- The Tools tab (NEW RULE, Package F part 1): standalone tools live under Tools, one home for
  instruments picked up now and then, separate from the daily Accounts, Bills & Deposits, Budget and
  Reports. Each tool answers one question with math or data already in the app (Tools is not a junk
  drawer; no placeholder or "coming soon" entries). The Promotional Balances Tracker is the first.
  The Loan Calculator is the second (Tools round 1, part 2; Mike's rulings 2026-12-11): a loan not yet
  taken, worked out in both directions, live, showing its lines plus
  the payoff date and the payment schedule (each payment's date, payment, principal, interest and
  balance; closed until opened). Hypothetical only: it never loads an existing loan, and saves nothing.
  "Set up this loan…" starts a new loan account from the worked-out terms (asking which environment
  when several are in view, as anything new does). The Accounts sidebar's calculator link
  opens this one (Mike's ruling 2026-12-25, superseding 2026-12-11's separate dialog). Third and fourth
  (Tools round 2): the Extra Payment Explorer and Refinance Break-Even, which start from a loan already
  there and save nothing.
  Each tool has its own tab (#/tools/<tool>, in the order they arrived); only the chosen one is drawn.
- Tab strips and their default star (NEW RULE, Mike's rulings 2026-12-11): Tools, Reports and Settings
  each have a strip of tabs (a drop-down where the row would crowd, by each area's existing
  breakpoint), every tab with a star beside it. Clicking a tab opens it; clicking its star sets or
  clears that area's default without changing what's shown. One default per area, per person, kept
  with their settings (so it follows them across devices); starring another moves it; starring the
  default again clears it. RULE REVISED (Mike's ruling, 2026-12-11: the defaults follow the browser
  tab; the sign-in stays as it is): a new browser tab opens each area on its starred tab, its first
  tab when none is; within a browser tab an area reopens on the last tab used there (kept in that
  tab's session storage, with the navigation memory, and cleared with it at sign-out), never yanked
  back to the default; two open tabs never move each other. Only the stars are kept per person. A
  link naming a tab always opens that tab. Each report has its own address (#/reports/<kind>).
- Promotional balance payoff rule (BUILT, Package F part 1; was a decided, not yet built row): months
  remaining = floor(days remaining / 30), days remaining = the promotion's end date minus today, based
  solely on the end date (promo length, start date and when it was typed don't matter); monthly payment
  = current balance / months remaining (rounded up to the cent, so it's never below the share). The
  floor pays the balance off about a month early (350 days: 11 months, a 12-month promotion over 11);
  there's no other buffer. Months remaining of 0 (under 30 days, or the end date past): the payment is
  the whole remaining balance, shown as urgent in words (pay it now, before interest charges kick in).
  Settled by the built design: the payment recalculates from the current typed balance whenever shown
  (never stored, never fixed from a first calculation), so a missed month raises it. AMENDED (Mike's
  ruling 2026-12-08, Package F part 1 refinement): a zero balance is no longer a stored state. A
  promotion never exists at zero; the "paid off" display is abolished. Saving a balance of zero, from
  any path (the inline box by Enter or its save icon, a section's Totals save, the Edit dialog), first
  asks, naming the promotion: confirming removes it (and its section with it when it was the last);
  declining saves nothing (the previous balance and its date stand). Creating a promotion at zero is
  refused (a promotion needs a non-zero balance). An empty box is not zero: it is never saved.
- The tracker's character (NEW RULES, Mike's rulings 2026-12-07/08): its values are typed (a promotion's
  name, current balance, end date, and the section it's under) and it links to nothing inside or outside
  the app, with one exception: a section pointing at a card in the same environment reads that card's
  latest-dated statement balance, read only, nothing written back; the statement balance less
  the card's typed promo balances is shown as the LIKELY non-promo amount, and the card's suggested
  payment is the promo total plus it (no statement: neither shows). The balance is a value (never
  signed); changing it moves its "updated" date to today, changing anything else doesn't. It models no
  interest of any kind (no APR, no deferred-interest flag) and writes nothing to any account, register
  or schedule; its own data is kept with the environment and backed up with it. Layout: one instance
  grouped by account (sections: a typed name or a card), each section's promo total, the suggested
  per-card payment where the statement figure exists, and the grand total of promo payments at the
  top (other currencies at their rough rates, marked approximate). Layout EXTENDED (Package F part 1
  refinement): each section is its own table and ends with a Totals row of exactly two values under a
  single "Totals" label, aligned under their columns: the sum of the section's promo balances under
  Balance and the sum of its monthly payments under Monthly payment (the section's save icon sits in
  that row too). Only when the account has an entered statement, a statement block sits below the
  Totals row: the likely non-promo amount (naming the statement read, by its date and amount) and the
  suggested payment (promo total plus that likely amount). No statement, no block. Within a section,
  promotions are ordered by end date, earliest first (ties keep the order they were added in).
  RULES ADDED (finding 62, Duet Package 1): a statement dated more than 30 days before today is stale
  (its due date has passed; a newer one exists or is imminent): its balance is shown with a note that
  it is over a month old, and no likely non-promo amount or suggested payment is worked out from it
  (exactly 30 days still counts as fresh). With a fresh statement the likely non-promo amount floors at
  zero, so the suggested payment is never less than the promotions' own payments; when the promo
  balances exceed the statement balance a note says so. Copy takes the floored figure.
- Promotion end dates (finding 80, Duet Package 1): an end date before today is refused on create and
  whenever an edit sets the end date. More than 12 months remaining (the settled count: days / 30,
  rounded down) saves only once confirmed: the screens ask, naming the end date and the months
  remaining (Confirm or Cancel; cancel saves nothing), and send a confirmed flag; the server refuses an
  unconfirmed save past 12 months. RULE CHANGED (audit card 29, Mike's decision 2026-12-23): only when
  the end date is entered or changed; a balance, a name or a section saved alone never asks. Exactly 12
  months needs no confirmation; there is no hard cap once confirmed. A promotion moved to another
  environment carries over as it is. The payoff formula is unchanged.
- /api/meta's port (finding 83): the port the server actually bound at startup (from --port, or the
  PORT default), not the PORT/PUBLIC_PORT setting; nothing in the screens reads it.
- A port that's taken (RULE ADDED, Mike's ruling 2026-12-29): on a desktop, with no port named (--port or PORT), a
  start whose 8080 belongs to another program takes the next free one up to 8089, says which, and opens that
  address; with all ten taken it says so and stops. A copy of MoneyThistle on a port is never stepped past: the
  same version is shown, an older one is replaced there. A named port and a container never step.
  A card that's deleted or moved away leaves its section under the card's last name, pointing at
  nothing.
- The tracker is environment neutral (Mike's ruling, 2026-12-09: "Tools like this should be environment
  neutral"). A promotion belongs to its card and is stored with the card in its home environment,
  whichever environment it was created from (a card shared with edit access included: the owner and
  the person it's shared with track its promotions together). The tracker view gathers the promotions
  of the cards the person can write to (environments they can edit, and cards shared with them with
  edit access into an environment where they're at least an editor) plus the typed-name promotions
  of environments they can edit; view access (a view-only environment, a view share) pulls nothing in.
  Inside a view-only environment, its own tracker shows as before, read only. A promotion is edited in
  its home environment (/api/tracker/..., each change checked against what the person may write). A
  new typed-name promotion asks which editable environment it lives in (the current one first); its
  edit can move it to the same-named section of another environment (made if needed; the old goes
  with its last promotion). Sections from elsewhere are named with where they live ("Rewards Card
  (Household)", "Ana Visa (shared by Ana)"). Per-section totals are in their own figures; the grand
  total sums what's shown, per environment main currency, never mixing currencies (one total each).
  RULE REVISED (Mike's rulings, 2026-12-10): the tracker shows only the promotions whose sections live
  in what the environment bar has in view (a view-only environment in view: read only; a card shared
  directly: while its share is in view); the grand total covers those. Statements are read as before.
  Where a new promotion may go is unchanged from 1.0.25 (every card the person can write to): see the
  environment bar's conflict note below.
- The environment bar selects what's visible (NEW RULES, Mike's rulings 2026-12-10; Space idea 16). Its
  selection is exactly one thing: one environment (all its accounts), one account shared directly with
  the person, or a view (several of them; no ad-hoc picking). The built-in view All is every
  environment and directly shared account the person has, including later ones; it can't be changed or
  deleted and shows no ticks. The menu lists Views (only when the person has more than one environment
  or shared account in total: the favorite view first if starred, then All, then their views in their
  order, then "+ New view"), a divider, their environments (their own first, others labeled with the
  owner, "Personal (Mike's)"), then "Shared with me" (each directly shared account, with who shared
  it). The current selection is underlined, only one. Clicking an entry selects it alone. While a view
  (not All) is selected, ticks beside the entries change its membership at once (no save or revert);
  a view is never empty (clearing its last tick explains and offers to delete it). Views are per
  person, named uniquely (any case; "All" taken; up to 40 characters); a new view starts with what's in
  view and is selected. Right-click or a long press on a view: Rename (in place), Delete (confirmed;
  deleting the selected one goes to All, a starred one clears the favorite), Reorder (only when two
  views can move: grips, Move up/Move down only where a move exists, never for the starred view or
  All; Done saves). One favorite at any level (never All): starring again clears it, the starred item
  comes first in its line, and it clears when its target is gone. RULE AMENDED (Mike's ruling,
  2026-12-11: the defaults follow the tab, the sign-in keeps its definition): a new browser tab
  starts on the favorite; with nothing starred, on the person's remembered selection (Nova's
  completion of the ruling). Each browser tab keeps its own selection (its session storage); a
  change in one saves as the remembered selection and never moves another open tab. A sign-out
  clears the tab's selection with its other memory, so the next sign-in there starts like a new
  tab. Sign-ins themselves (kept 30 days, or ending at browser close or after an idle hour) are
  unchanged. At the upgrade each person's selection is the environment they were in,
  starred. Missing entries in a view are skipped without rewriting it; a view left with nothing, or a
  selection that's gone, falls back to All. The only new stored state is this per-person bar state
  (kept with their settings, never with money data). Navigation never moves the selection.
- What follows the bar (Mike's rulings 2026-12-10): Home (figures, net worth), Accounts, Bills &
  Deposits, Budget, Reports, Files and the tracker show what's in view, each item labeled with its
  environment when several are in view; totals in environments with different main currencies are
  split per currency (the headline in the working environment's main currency, others at its rough
  rates or listed as not counted). Accounts shared into an environment follow that environment;
  accounts shared directly count only while selected or in the selected view. Searching (Files)
  covers only what's in view. A remembered account page reopens only inside the selection. The
  per-page "Show together" picker and its note are retired (old browser-kept choices are ignored).
  With one environment in view everything behaves as before. Only a shared account in view: Home and
  Accounts list it; pages that add up environments say how to choose one.
- Where something new goes (Mike's rulings 2026-12-10): with one environment in view it goes there,
  unasked; with several (or only shared accounts) in view, "New account" and "New loan"
  first ask which environment, nothing chosen in advance (only existing environments the
  person can edit; with only shared accounts in view, every one of theirs), and the form then says
  where it's going. The page only works there for good once the account or loan is saved: cancelled, by
  any way out, it works where it did before. A shared account is never where something new goes. While a view is being
  edited, unticking the environment or shared account of the account page being looked at returns
  to the accounts list.
- The view decides what a picker offers (Mike's ruling, 2026-12-23): an account picker for a scheduled
  item, a register transfer or Quick add offers the accounts of the environments in view that the person may change, under
  each environment's name when there are several. Between two environments an account is offered when
  the person owns both or the two accounts are connected. The server checks the same rights again.
  A register's transfers also offer, as before, connections to environments the person isn't in and
  accounts shared with them for entering: no view could cover those.
- The other account pickers (RULES ADDED, Mike's rulings 2026-12-29 and 12-30). A card's "Pay from" follows the
  rule above, whole; the account that pays it now always shows. A loan's "Pay from" and escrow account, a
  loan payment, a paystub's accounts, the account a scheduled item is recorded in this once and "Move to
  another account" offer only the accounts of the environment the loan, paystub, item or entry is in,
  whatever else is in view: none of those spans two environments. The tracker's Add promotion offers the
  cards in view. None of them offers a physical asset or a card kept as details only. The server can't know a
  tab's view, so what it refuses is an account beyond the person's rights, and one that holds no money.
- The register's entry form (NEW, Mike's design, 2026-12-23) has three kinds, Withdrawal, Deposit and
  Transfer. A transfer has Date, From, To, Memo, Amount and Status only; the category picker holds
  categories only. One side is always the register's own account: picking two others sets the side not
  just picked back to it. Amount is what leaves the From account; between two currencies "Amount that
  arrives" is what reaches the To account (between environments too). A number or payee an entry already
  has stays with it through a transfer's edit. Changing the kind keeps date, amount, memo and status.
- The newest load wins (NEW, 2026-12-24): answers can come back out of order, so a page, or the view and accounts
  it starts from, is only shown when nothing newer was asked for since. An older load that ends late draws nothing.
- An entry in progress (NEW, Mike's ruling, 2026-12-23), new or an edit: when the environment bar's selection
  changes and still covers the register's account, the form stays open with everything typed; its account
  pickers follow the new view, and a pick the view doesn't offer is cleared, said in one line in the form.
  An edit of a transfer between environments stays only while both its accounts are covered. Leaving any
  other way (another page, a selection without the account, signing out, closing the tab), and anything in the page that takes
  its place or draws the register again (another row, a search, a filter applied or cleared), warns first, and
  the entry is cleared when the person goes ahead: it's never kept out of sight. Choosing a kind alone, or
  opening an entry to edit and changing nothing, isn't warned about.
- A scheduled item's account picks its environment (Mike's ruling, 2026-12-23): a bill is kept where the
  account it's paid from is, a deposit where the receiving account is, a transfer where its "from"
  account is. It's never asked, and changing that account to one in another environment moves the item
  there (its past amounts with it; its category by name). A refused change moves nothing.
- A scheduled transfer between two environments is two halves (System.save_scheduled): "out" in the
  environment the money leaves, "in" in the one it reaches, with the same connection (x_link_id) and
  the same mark (x_pair). Changing, recording, skipping or deleting either does both. Each half shows in its own
  environment's Bills & Deposits and forecast at the amount that leaves or arrives there; Home and
  notifications covering both show the leaving half only. A card's own payment kept by its details, and an item kept with a
  shared account, stay one row; one made before halves becomes two the next time it's saved.
- Looking is not changing (Mike's ruling, 2026-12-23): a transfer between environments always shows both
  accounts. Changing or deleting it needs both in the current view and the right to change both
  (System.cross_block); otherwise it opens read-only, with one line saying which is missing. The server
  refuses the same. Recording or skipping what's due isn't changing it: that stays open in any view.
  Neither is adding a receipt, or marking one's own side cleared in the register's C column.
- Directly shared accounts in view (finding 58, idea 16 Item 2 as written): one that's the selection
  or in the selected view counts in Home figures and net worth, the Accounts list, Bills & Deposits,
  Budget and Reports wherever it was accepted into. When that environment isn't in view it counts with
  the environment being worked in (the screens send it, X-HomeLedger-Anchor, with what's in view,
  X-HomeLedger-View); when it is in view it counts there; never twice. Shares into an environment
  still follow that environment. Without those headers nothing is added.
- The bar menu's width and anchoring (Mike's rulings, 2026-12-10): as wide as its widest row needs
  (text and star unsqueezed), never narrower than the smaller of 260px and the screen's width less
  16px (the floor, amended the same day: short names no longer pinch it), capped at the smaller of
  380px and the screen's width less 16px. It
  hangs from the bar's button with their left edges lined up, at every screen width; when that would
  pass the screen's right edge it moves left until its right edge is 8px from it. Never off screen;
  no full-width sheet on phones (phones keep the taller rows).
- Personal ordering (Mike's ruling, 2026-12-10: anything orders within its logical group): views, the
  person's own environments, environments shared with them, and accounts shared directly with them
  each order only among themselves, per person (kept with the bar's state, eorder and sorder). One
  order for environments everywhere envOrder lists them (the bar's menu, the chooser of where
  something new goes); own environments still list before shared ones (finding 38); the starred
  item still leads its line; one not in the stored order (new, newly shared) lists after the ordered
  ones in its group, in creation order. Reorder mode is entered from a view's menu (Reorder, offered
  when any group has a move), or by right-click or a long press on an environment or a shared
  account (they get no other menu there: renaming and deleting environments stay in their settings).
  Grips and arrows show only where a move can happen; dragging stays inside a group; Done saves
  every group's order.
- Tracker sections are derived from their promotions (RULE CHANGED, Package F part 1 refinement): a
  section is just the promotions grouped under one card or typed name, not a thing of its own. It
  appears with its first promotion (added through Add promotion: the page's, or a section's own with
  its account filled in), is never added or deleted on its own (no Add account, no Delete section),
  is never shown empty, and vanishes with its last promotion (deleted, moved elsewhere, or removed by
  a zero balance), with no separate step or confirmation. A typed section's name can still be changed.
- Tracker balance entry (Package F part 1 refinement; the same update path, no rule change): each
  balance is edited in place; Enter or the row's save icon saves it (a save even when unchanged, which
  dates it today as checked), Escape puts the saved one back, and a typed value left unsaved stays in
  its box while every figure keeps running from the saved balance. A section's Totals row icon saves
  that section's changed rows only (an empty one goes back; a zero one asks).
- An import "correct" (an automatic entry recorded at an estimate taking the bank's amount) changes only
  the entry the bank file describes; the other leg of a transfer keeps its own amount in its own
  currency, never overwritten by a correction (Package I, finding 42; the cross-currency rule).
- HSA account type: any non-debt type with "This is an HSA" ticked. Savings for one kept as cash,
  Investment for one that's invested (value updates apply); one with both can be two accounts. Imports
  guess it from the name ("HSA", "Health Savings") and mark it.
- W-2 (the person's decision): not entered; the tax report's Pay section adds up the paystubs to be
  compared with it (box 1 vs gross less pre-tax deductions; boxes 2, 4, 6 vs the taxes).
- Scheduled split deposits: each other account is a linked scheduled deposit (own amount, set or
  average of its own history), on the main one's dates, entered and skipped with it, listed with it.
- Typed amounts: the last of "," and "." is the decimal mark when both appear; one alone is the decimal
  mark unless exactly three digits follow (then it groups thousands).
  RULES ADDED (Duet Package 2): a typed amount (any field, read identically by the screens' parseAmount
  and the server's strict_number) may hold only digits, "," and ".", one leading sign or parentheses
  around it, and spaces ("1 234,56"); letters and currency symbols ("12abc", "$45.00", "€100", "1e3")
  are refused as unreadable (finding 66), as are a sign inside the number ("12-3") and separators that
  don't make a well-formed reading ("1.2.3", "1,2.3.4", "12,34.5"). "0.xxx" and "0,xxx" are always
  decimals (0.125 is 12 cents); well-formed thousands readings are unchanged ("3.459" is 3459). Bank
  files (CSV, QIF, OFX) are read leniently as before (symbols and stray letters stripped). One amount
  may be at most one trillion currency units (10^14 cents; finding 84), typed or imported: over that is
  refused with "Amount is too large."
  RULES ADDED (audit cards 37 and 39, Mike's decisions 2026-12-23): half a cent rounds up, away from
  zero, in the one conversion typed fields and bank files share, and in the screens' own (amountCents in
  i18n.js, worked out on the digits typed), so a total or difference shown is the one saved (0.125 is 13 cents, 0.135 is 14, a
  file's -0.125 is -13). For that a file's "0.125" and ".125" are decimals, as typed ones already were
  (they used to be read as grouped thousands, 125.00). An amount that can't be read is refused naming
  the box by its label on the screen ("Withdrawal", "Deposit", "Statement balance"...), in the person's
  language; where no label fits, no name is given. A date that can't be read is refused the same way
  ("Next date", "Date paid", "Statement date", "Balance date", "Date").
- Imports (RULES ADDED, Duet Package 4):
  - QIF split lines (finding 68): an entry's S/E/$ lines are read by the same code as the move-in
    (fileio.qif_add and fileio.qif_splits, which migrate.parse_qif_all now calls); two or more parts
    that add up to the entry import as one split entry (each part in its category, or a transfer), and
    the review shows the parts. Parts that don't add up, or can't be read, leave the entry in its one
    category as before; nothing fails.
  - Duplicates are a pool (finding 71, Mike's model): register entries with the same date, amount and
    payee are spent one for one by the file's lines; a line is skipped as already in the register only
    while an unspent one is left. A twin earlier in the same file is never by itself a reason to skip:
    twins beyond the pool are added and flagged in the review ("Same as another line in this file").
    Lines with a bank id (OFX FITID) are known by their id as before; the review's per-line choices work
    as before. Importing the same file twice adds nothing.
  - CSV headings (finding 69): each field (date, amount, debit, credit, payee or description, memo,
    category, number) is recognized from English, French, Spanish and Portuguese headings, matched in
    that order, each column used by one field only; a heading word that is part of another field's
    heading only matches exactly ("valor" never takes "Fecha valor"). When the headings can't give a
    date and an amount (or debit/credit), the review asks instead: every field with its matched column,
    each changeable; one column can't serve two fields (flagged, and the import waits). The choice can
    be remembered for files with exactly the same headings (per environment), and is then applied by
    itself to such files and to no others. Without the screens (the API), an unmappable file is refused
    as before.
  - The columns are always viewable (RULE ADDED, the addendum to finding 69, Duet Package 5): the review
    of any CSV says which columns are in use (matched from the headings, remembered for these headings,
    or as chosen) and offers "Check the columns…", the same column screen filled in with them and the
    same rules (one column per field; a date and an amount, or debit/credit). Continue previews again
    under the chosen columns (nothing saved until Import these; "Remember" as on that screen); Cancel
    returns to the review as it was, its per-line choices kept. OFX, QFX, QBO and QIF have no columns
    and are unchanged.
- Imports (RULES ADDED, the imports package: 1.0.35 audit cards 1 to 11, Mike's decisions of 2026-12-22):
  - Date order, once per file (card 1): dates written as two small numbers and a year (05/12/2026) are
    read one way for the whole file. If any date's first number is over 12, the file is day first; if
    any date's second number is over 12, month first; dates written with dots are day first. Otherwise
    the headings' language decides (any French, Spanish or Portuguese heading: day first), then the
    Date style setting (US: month first; UK and Europe: day first; This device and ISO say nothing
    here), then the app's language (English: month first; French, Spanish, Portuguese: day first).
    CSV and QIF alike, and the move-in's QIF and CSV files. The review shows the order, why, and one of
    the file's dates as read; for a CSV it's changed on "Check the columns..." and remembered with that
    header set's columns, for a QIF in the review itself.
  - One list, exact first (card 4, Mike's design; supersedes the pool's line order): the register is
    one list of entries, a split entry once at its total (card 2). Pass one, in file order: lines imported
    before (bank id) are skipped, and each line exactly like an entry (date, amount, payee) spends that
    entry, which leaves the list. Then rows dated before the account opened become Not imported (card
    14, unchanged: never spend an entry, never written). Pass two: the lines left look for a near match
    (same amount within 4 days) or an estimate to correct among the entries still in the list. No entry
    answers two lines, whatever their order. Two identical split purchases in one file both land; the
    same file again is skipped one for one.
  - The plan carried out is the one reviewed (card 3): the commit plans again inside one transaction
    and compares, row by row, the action, the entry it changes and the entry it's like with what was
    reviewed. Any difference (an entry deleted, a different one matching) writes nothing and the review
    opens again with "Your register changed since you reviewed this file, so nothing was imported yet".
    An entry the plan changes that is gone never becomes an added one. A Not imported row is never
    written, whatever is chosen for it.
  - Signs around a bank file's number (card 5): characters before and after the digits are taken off
    and remembered first; a minus among them (59.99-, -$5, $-5) or brackets around it mean negative.
    Then the separators are read as before. CSV, QIF and every other file.
  - Rows that aren't entries (card 6): a CSV's headings again, a total or balance line, a row with no
    date, a date or an amount that can't be read are skipped, each with its line number, a plain reason
    and its text; the rest import. The review counts them apart from Not imported ("N rows of the file
    skipped") and folds them under "N rows skipped" (grouped by reason when there are more than six, in a
    scroll-capped area); the result says how many too. Blank lines aren't counted. A file with no
    readable row is refused: "Nothing in this file could be read as an entry...". An amount over the
    ceiling still refuses the whole file ("Amount is too large.", finding 84).
  - The app's own CSV (card 7): Status is an import field (headings Status, Cleared, Statut, Estado),
    read as R, C or nothing; a new Split group column gives a split entry's parts a shared number, and
    rows sharing one import as one split entry (a part's "Transfer to X" becomes a transfer). The Balance
    checkpoint column stays a move-in matter.
  - UTF-16 (card 9): the move-in reads UTF-16 files by their byte-order mark, or by their bytes without
    one; a file whose text encoding can't be read is refused saying so ("This file's text encoding
    couldn't be read. Save it again as UTF-8..."), never that a column is missing.
  - A split amount that can't be read in a move-in (card 10): the register import's fallback, shared
    (fileio.qif_entry_splits): the entry comes in whole, its splits dropped; the preview and the result
    say how many.
  - OFX without closing tags (card 11): a transaction block ends at its </STMTTRN>, or at the next
    <STMTTRN>, the end of the transaction list or the ledger balance. Files with closing tags read
    exactly as before.
- Balance and Cleared: Balance = opening balance + every entry (any status, any date); Cleared =
  opening balance + entries marked C or R.
- Figures for now count entries dated today or earlier: Cleared, Home's net worth (the same as
  Reports' current month), what's left to pay on a card statement (a payment dated ahead counts
  once its date comes). Balance is the register's: every entry, any date.
- Lists show now, registers show everything (Mike's ruling): every list of accounts (Home, the
  Accounts page, the list beside each register, shared and other-environment accounts) shows the
  Current Balance (entries dated today or earlier), so Home's rows add up to its net worth (Home
  says "As of today" once). The register's header and running balance, and the Accounts table's
  Register Balance column, keep every entry. The Accounts table's totals count open accounts in
  the main currency like net worth (≈ when rough rates were used).
- Reconciling a statement counts only entries dated on or before the statement's date.
- The entry lock (Mike's rule): a cleared (C) or reconciled (R) entry only moves between C and R.
  Amount, date, payee, category, memo, number, account and deleting it are refused (in the store, so
  every screen and the API inherit it) until it's marked Uncleared, which needs a confirmation and is
  one entry at a time. A split payment is one unit (one locked line locks it); a transfer's locked
  side can't be changed through its other side (another environment's too). Re-entering a statement
  or value whose entry is locked is refused. Reconciling itself is exempt.
- Values (Update value) are for today or earlier; one dated ahead is refused (older ones already
  dated ahead count when their date comes). "Last updated" is the latest value dated today or earlier.
  Both stand as written and now describe snapshots (Package I).
- An occurrence of a bill or deposit (paychecks too) can be entered into another account this once:
  it counts as the item's (its history and average; editing it there keeps it counted), the item's
  own account never changes at entry time, and Looking ahead projects the item's own account.
  Scheduled transfers keep their two accounts.
- Register column filters (Mike's design, 1.0.19 panels; matched by the server,
  Store.filter_register): a small panel under each column's funnel. Every column and the search
  must pass (AND); within a column, any ticked value (OR). Payee, Category, Memo: a checklist of
  the column's values, exact; no "contains" filter exists (a text instead of a list is refused).
  The list opens with the values of the account's last 90 days (today included); typing in the
  finder searches every value of the register (any case) and only narrows the list, never changing
  what's ticked; ticked values stay on top; Enter ticks everything the finder shows. Status: a
  checklist of Cleared, Reconciled, Uncleared. Date: one choice, the one touched last (Any date
  clears it): Last 7 Days and Last 30 Days end today (recomputed daily), This Month and Last Month
  are calendar months, a month (the whole month), or From/To (From alone on or after, To alone on or
  before, bounds included; one day is From = To; a reversed range matches nothing, never swapped).
  Amount: Equals or From/To, the one touched last, by absolute value; In only = money in, Out only
  = money out, neither or both = all. A split payment passes as one (its net total). A filtered
  register shows no running balance.
- Mass edit (Package D; Store.bulk_edit): a long press starts selection mode in a register (the
  entry pressed is the anchor; Shift-click or a second long press adds the range from it; the header
  box selects all in view); Clear Selection, Esc, another page or a filter or search ends it. The
  entry line becomes the mass-edit form, always blank: Category, Num, Memo and Status (leave
  unchanged, Cleared or Reconciled); Amount, Date and Payee are disabled. Uncleared is never set in
  bulk and nothing is deleted in bulk. A field change skips cleared or reconciled entries (a split
  payment with any locked line whole; a transfer's memo when its other side is locked); transfers,
  split payments and paychecks take no blanket category change; a category goes only to entries of
  its kind (income to money in, spending to money out). Status changes apply to locked entries too
  (C and R move freely). The confirmation gives how many change, how many are skipped and why, and
  the changed entries' net total. Applied as one action.
- Undo (per tab, Package D; history.state and history.undo): each tab keeps its last 5 actions for
  the browser session, recorded on the tab where they were taken; cleared by using them, switching
  environments or signing out. Each undo is confirmed and named. A step undoes only the fields it
  changed and needs only those to be as it left them; otherwise it's suspended with the reason
  ("changed in a register", "changed in Bills & Deposits", "changed by <name> ..."), and comes back
  when that change is undone. A step that would change or remove a cleared or reconciled entry is
  suspended ("entry is locked"), except putting a status back (C, R, or Uncleared, also for a whole
  bulk status step: a restoration). All or nothing per step. Steps touching a deleted account are
  dropped. The Change history page's undo follows the same rules.
- Right-click menus on register rows (desktop): single entry (Edit; Mark Cleared, Reconciled,
  Uncleared; Filter to this Payee or Category; Select; Duplicate; Make Recurring, absent when the
  entry came from a scheduled item; Move to Another Account, absent on transfers; Delete; Go to the
  other account for a transfer; Open in Bills & Deposits for a scheduled entry) and, on a selected row
  with 2 or more selected, the mass menu (count and net; Edit Selected; Mark Cleared or Reconciled
  for all; Select All Filtered; Clear Selection; never Delete, Mark Uncleared or the filters). In
  selection mode a right-click on an unselected row does nothing. Move and Delete are unavailable on
  a cleared or reconciled entry. Touch has no menu: everything is reachable without it.
- Duplicate: a new entry copied from one, dated today and Uncleared; the source is untouched, locked
  or not. A split payment opens its copy form filled in from that payment (every part: its category,
  memo and amount; a part that was a transfer stays that transfer and says so, with nothing to pick, since
  splits are by category; Store.copy_prefill, saved by Store.save_split); a paystub opens the paystub
  form filled in from that paystub (not the most recent).
- A deletion's change record keeps the whole entry (Store._side_of): its scheduled item's record of
  it (bill_history, with the occurrence and account) and the schedule's place, and a paystub's own
  record. Undoing the deletion puts all of it back (Store.restore_side): still entered (not offered
  again, never overdue), the schedule's next date as before (unless it was changed since), a
  paystub again.
- Make Recurring: the Bills & Deposits card filled in from the entry (Store.recurring_prefill): its
  kind (money out a bill, money in a deposit, a transfer a scheduled transfer from the account money
  leaves to the one it reaches), payee, amount (a split payment's total, under its biggest part's
  category), account (the new item's own account), category and memo. The entry is the latest
  occurrence: the next date is its date plus one period, recomputed when the frequency changes. The
  entry isn't linked to the new item.
- Move to Another Account (Store.move_entry): not transfers, not cleared or reconciled entries,
  same currency only, to an open account; a split payment or paycheck moves whole. An entry from a
  scheduled item keeps its link (still entered; the item's own account and schedule unchanged).
- Navigation memory (screen only, sessionStorage, per person and environment): the last account,
  report, Bills & Deposits view and Settings section viewed; tapping that tab from another one goes
  back there; a link naming a place goes there; a remembered account no longer visible falls back to
  the tab's first page. Never saved to settings; a new browser session starts from the defaults.
- Enter in a filter panel applies and closes it (text panels: Enter ticks everything the finder
  shows, which is the filter); a click or tap applies and leaves the panel open.
- Register styling (Mike's design, Package C; always on, no setting): one signed Amount column (+
  money into the account viewed, - money out; a split payment its net total), the sign bold in the
  direction hue, the digits plain. Every line has a bar on both edges: money in (Bills & Deposits'
  money-in hue, --in-line) or money out (its money-out hue, --out-line), judged in the account
  viewed, so a transfer is out on one side and in on the other; never pink (pink is Bills &
  Deposits' "transfer" kind). A line dated after today has yellow bars (--amber) and a translucent
  overlay instead, its sign keeping the direction hue. Under both, every other ENTRY is shaded a few
  percent (a split payment's lines share a shade), through the future lines too; hover and
  selection replace the shade, never the bars.
- The clear symbol (a funnel with a small x, left of the search box, wherever a search filters a
  list): shows only while something filters, and clears the search and every filter at once; Esc in
  the search box too. Files' clear leaves its environment choice alone.
- Sharing on the home network (the network lock, netlock.py): with "Let other devices open it" on
  and a home network set, MoneyThistle shares only while the computer's router (default gateway)
  has the hardware (MAC) address recorded when home was set; the network's name is only a label.
  Anywhere else it listens on this computer and its Tailscale addresses only ("Sharing paused,
  you're not on your home network") and serves no request from the local network. A router at the
  home router's address with another hardware address pauses and asks to confirm the new router
  (never opens); no router readable also pauses. The network is checked every 5 seconds and on
  any request from the network (at most a second old), and the listening addresses change without
  a restart. No home set: shares on any network, as before. --host, HOST and Docker: unaffected.
- Deleting an account: the other side of each of its transfers stays in the surviving account as an
  ordinary entry (same date, amount and direction), labelled "Transfer to/from <name> (deleted)".
- Closing drops, deleting asks (RULES ADDED, Mike's decision 2026-12-28, every account type). Connected
  to an account: the scheduled items that pay it (its card payment, its loan payment, a transfer into
  it) and its promotions in the tracker; not the bills only paid from it. Closing says how many go, once
  "Account is closed" is ticked and before saving (nothing connected, nothing said), then in one step
  stops those items (inactive, their history kept), removes the promotions and closes. Reopening
  restores nothing; a closed account's payment is never scheduled again by a save, and a card's own is
  scheduled again when its details are saved open with auto-pay on. Deleting asks, in the same dialog and only
  when something is connected: keep (each item stays as a plain bill pointing at no account; promotions
  stay under the account's name) or drop (as on closing). Either way no history of a connected item is
  erased. A paid-off loan's payment isn't counted or kept: it isn't scheduled. A balance rolled into a
  new loan closes its account the same way; deleting that sale brings back what closing it dropped.
  Not covered: a payment kept in another environment.
- Bills outlive their paying account (RULES ADDED, Mike's decision 2026-12-28). A scheduled item with no
  paying account only reminds, by that fact alone: there is no flag, and `Store.reminder_only` is the one
  place that decides it. It comes due like any other, but its Enter is Mark paid: the amount and date go
  into its history (its average reads them), the schedule moves on, and nothing is posted anywhere
  (except a loan's payment and a transfer into a card, below). Marking paid can be undone. It is never recorded by itself, and it isn't in Looking ahead or in
  either budget's scheduled amounts; nor is a payment marked paid once its bill has an account again.
  Deleting an account turns the active bills, transfers and loan payments paid from it into reminders (a transfer
  keeps where it goes; "automatic" is taken off, since that account paid it), and deletes the deposits
  into it; the question says how many of each. What was paid stays on record for every surviving item
  once entered in that account, with its amount and date. Choosing an account makes a reminder an
  ordinary item again from its next entry; clearing a bill's makes it a reminder. A new bill can have no
  account; a deposit and a new transfer need one. Still erased with the account that pays it: an item
  not scheduled any more (a stopped one, a paid-off loan's payment).
- A loan's payment outlives its paying account too (RULES ADDED, Mike's decisions 2026-12-28). The loan's
  "Pay from" and its scheduled payment's account always agree, and saving a loan never erases its schedule:
  with "Pay from" cleared, or its account deleted, the payment only reminds, keeping its history and next
  date; choosing an account makes it post again. (A loan that never had a paying account has no scheduled
  payment.) Marking it paid applies the payment, because the loan is an account here and only the money
  came from outside: principal, interest and escrow are worked out as for any loan payment and can be
  changed, the principal never more than what's owed. The principal is entered in the loan's register, and
  the escrow in its account when one is set; interest, and escrow with no account, are only in the total
  the history keeps. Nothing is taken from any account and no spending is recorded. So what's owed, and
  the loan's schedule with it, stay true. The history points at the principal's entry: deleting that entry
  takes the escrow entry back with it and makes the payment due again (refused while either is cleared or
  reconciled). Changing the entry's amount leaves the total as it was paid.
- A transfer that pays a card outlives its paying account too (RULE ADDED, Mike's ruling 2026-12-29). Marking it
  paid enters the payment in the card, because the card is an account here: a credit card or a line of
  credit with a register, closed or not (`Store.pays_card_here`). Nothing is taken from any account. The card gets
  the amount confirmed, or, when the transfer was between two currencies, what usually arrives; the history
  keeps the amount confirmed and points at the entry, so deleting the entry makes the payment due again. Like
  any reminder it stays out of Looking ahead and the budget by schedule, and the card's charges don't count
  the entry as a refund. Not ruled, and as it was: a transfer reminder into any other account, or into a card
  kept as details only, only keeps the history.
- Cards kept as details only (RULES ADDED, Mike's decisions 2026-12-28 and 2026-12-29). "How do you keep this
  card?" has a third answer, Details only, for a credit card alone (never a line of credit): the card is on file
  with no register and no balance. It's asked for no opening balance, statement day or automatic payment, only
  its details, credit limit, due day, expiry and name on card (those two on every card, however it's kept).
  It has a folded section of its own on the Accounts page, under the accounts, with no balance column ($0.00
  would read as paid off), and a page with its details; "Find an account by name" on the Accounts page finds it.
  It's also in the last group of the Accounts list, Details only, wherever that list shows (RULE CHANGED, Mike's
  ruling 2026-12-31: before, no list had it): its name and tags, never a value. Both show this environment's
  cards, closed ones too, and the open ones of the other environments in view, even of one with no other account;
  beside an account shared into this environment, the list has this environment's cards only.
  The fence is on the server, marked like a physical asset's (`no_money`, and `details_only`): no list, total,
  net worth, report account filter, forecast, recent entries, picker, connection, share, import or promotion has
  it, and money sent to or from it is refused whichever way it's asked. Two things may name it:
  - A bill can pay it ("Card this pays"): an ordinary bill (`card_account_id`, or `x_card` for a card in another
    environment). Entered, it's one entry in the paying account, with a category or split. It links to the card's
    website and details. A card with a register is still paid by a transfer into it, never this way.
  - A bill can be charged to it: it only reminds, by the same rule as a bill with no account
    (`Store.reminder_only`: no paying account, or one kept as details only). A deposit or a new transfer can't use it.
- Changing how a card is kept (same decisions) is a save of the same account: same entries, same scheduled
  items with their history and average. To Details only: what was scheduled into it (its own payment, transfers,
  and those from another environment, where they are) becomes plain bills that pay it; its promotions stay in the
  tracker under its name, no longer tied to the account; active scheduled deposits into it, and transfers out of it to another
  environment, refuse the change, by name, until moved or deleted. Its statement day, automatic payment and
  opening balance stay stored and do nothing (a deliberate exception: new ones are refused meanwhile). Its entries
  stay, out of sight, and still count in the spending reports of their months. Back to tracked: the bills that pay it
  become transfers into it again, and its details manage only the payment that was theirs (`bills.card_auto`),
  or, with none, one already named "<card> payment". A card never tracked starts like a new one.
- Net worth over time and details only: the card's details list the periods it was kept that way
  (`details_only_periods`: from, to). A month leaves the card out when it was details only at the month's end
  (today, for this month); the other months are as they were.
- Card expiry reminders (same decisions): a card works through the last day of its expiry month. From the 1st
  of that month Home and Bills & Deposits say it expires this month; from the 1st of the next, that the details
  on file are out of date, until a new expiry is saved or the card is closed or deleted. Every card with an
  expiry, however it's kept; none without one.
- Expiry flags (RULE ADDED, Mike's ruling 2026-12-31): in those two listings a details-only card is flagged
  "Expires this month" and then "Expired", from the same two dates as the reminders; a closed card never is. The
  two folded headings carry the most urgent flag inside. Snoozing doesn't clear a flag; a new expiry does.
- A card's other details (RULES ADDED, Mike's rulings 2026-12-31), on credit cards and lines of credit however
  they're kept, all optional: security code (3 or 4 digits), PIN (4 to 8), both kept as text so a leading zero
  stays; card network (Visa, Mastercard, American Express, Discover or Other); billing address (300 characters,
  line breaks kept). Any other type of account keeps none of them. A details-only card's page shows the security
  code and PIN as `***`; besides the edit form, no other page shows any of the four.
- Same as home address (same rulings): a person's home address is theirs (`users.home_address`, their profile),
  in no environment's file. A card that uses it keeps only the choice (`billing_same_as_home`) beside its own text.
  The address in force is the environment owner's (the first, when there are several), as it is now and never the
  viewer's; with none on file there is none in force. It's worked out for details-only cards only, in the accounts
  payload of the environment's members (`billing_address_in_force`), never through a share, and never saved.
- Copy buttons (same rulings): every row of a details-only card's page has one, for owners and editors only. It
  copies what a form wants: the full account number, the codes themselves, MM/YYYY, plain numbers, the address in force.
- The Accounts list's groups fold (RULE ADDED, Mike's ruling 2026-12-31): each by its heading, remembered per
  person (`acct_folds` in their settings, by "<environment id>:<group>": banking, cards-loans, investments,
  shared, details-only, or accounts for another environment's one group). They start open, Details only folded.
  The group holding the account being viewed is drawn open and what's remembered stays. These aren't the forms'
  "More options" folds: choosing Simple or Everything leaves them. "Shared with me" alone in view doesn't fold.
- Snooze (same decisions): every reminder of that list (statement to enter, value to update, card expiring) can be
  put off 1 week, 2 weeks or 1 month, and shows again on that day if it's still true. It's each person's own, kept
  in the environment's file, by the kind of reminder (an expiry's two stages are two), its account and what it's
  about (the statement's closing date, the last value's date, the expiry): the next statement, or the next stage,
  shows on its own date. A summary by email or phone leaves out what its person put off. Someone who can only look may snooze too.
- The Accounts page's New menu offers a line of credit too (2026-12-28).
- What a scheduled item remembers as entered (its history: Bills & Deposits, the budget, averages)
  follows the register: an entry deleted is no longer entered (and that occurrence is due again
  when nothing was entered for it since); one edited, moved to another day or moved to another
  account keeps its record with the entry's amount, date and account (a paystub keeps what reached
  the account). Moving an entered occurrence severs nothing (Mike, 2026-12-04).
  Enforcement for entries already gone (finding 60, no rule change): every time a money file opens,
  history rows whose entry is no longer in it (left by deletions before 1.0.16) are unrecorded as a
  deletion today would have it: the row goes, and its item steps back only when nothing was entered
  for it since (a later occurrence entered: the schedule doesn't move). Rows with no entry noted are
  left alone; the sweep is one idempotent pass and never stops a file opening. Strengthened (the
  same day): a leftover can point at a live entry when the deleted entry's id was handed out again.
  Two rows of one item on one entry: the row whose date is the entry's stays (the earliest when both
  are), brought in line with its entry as an edit would, and the others are unrecorded. A row whose
  date isn't its entry's date is unrecorded too when that entry is plainly not the item's (another
  payee); one with the item's payee is an entry whose date was edited before 1.0.16 (history didn't
  follow edits then) and stays. The amount is never a signal. The kept record takes its entry's
  figure: a plain entry's amount, or, when the entry is a paystub's, the paystub's deposit (what
  reached the item's account after parts split elsewhere), as the paystub's own save writes it.
  An unlinked record (an older build wrote one with no entry) is a leftover only when its occurrence
  is already recorded: a linked record of the same item and date whose entry exists, looked at after
  the clean-up above. Then it's unrecorded (the usual step-back rule). Otherwise, alone or beside
  another unlinked one, it may be the only record of an old occurrence and is never touched. A deletion's undo
  still brings its history back from the undo record. Editing a paystub so that a part deposited into
  another account is removed unrecords that part on the other account's schedule (its entry is
  gone); the main schedule's record is untouched. A part added by an edit is recorded on that
  account's schedule as it is when a new paystub has it (audit card 24).
- Paystub details added to an entry already here (a paycheck recorded with its take-home pay, or a
  plain deposit): what the paystub puts in that account (take-home pay less the parts sent to other
  accounts) must be the entry's amount, or it's refused and nothing changes (audit card 26).
- A balance owed typed on a loan already here is exactly what it owes afterwards (audit card 21): the
  opening balance becomes that figure less everything recorded in the account (payments, interest
  charges, fees, adjustments), and the entries stay as they are.
- A loan payment's principal can't be more than what's owed (audit card 25): a typed one that is gets
  refused with the amount owed, and nothing is written. The filled-in one is never more.
- Interest paid so far on a loan with no interest category (audit card 22): the uncategorized interest
  lines of its recorded payments (not the principal, and not escrow the lender holds). With a category,
  the lines in that category, as before.
- A loan that's paid off (owes nothing) has no more payments scheduled; deleting its last payment
  brings the schedule back.
- A loan's start date (audit finding 52, Mike's ruling: "The Loan should have a start date associated
  with it. That's the date that the loan needs to start showing up in calculations."): the loan's
  balance is dated at its start date, a user-chosen field on the loan form (the account's opening
  date), no longer derived from the payment schedule (it was the day before the next payment, up to a
  whole period ahead, during which the loan counted in nothing). The loan counts in balances as of
  today, net worth, equity and the forecast from that day; a future start date counts in nothing until
  it comes, then in full. The new-loan form fills it in, always visible and editable: today when a
  balance owed is typed, else the day before the first payment. Saving the form with a changed start
  date re-dates the opening balance even with the balance untouched. The schedule's own reading is
  unchanged: the balance owed stands just before the next payment, and that payment is split from it.
- The split editor (Package H; Store.split_info, resplit, remove_paystub): this EXTENDS splitting a
  bill or deposit and splitting a card statement at entry: the same remainder-model split can now be
  created and edited later from the register, under the same totals invariant and the same
  boundaries. One editor, two modes, opened from the entry line's "Split entry" button and from the
  "Split" label (as "Paystub" opens the paystub): a category split, or (a plain deposit) a paycheck
  (the paystub editor; its take-home pay must equal the entry's amount). Until the first save the mode
  can be switched (the other starts fresh); once saved it's fixed (no converting a split into a
  paystub or back). An entry has one sub-record: a split or a paystub. The total never changes in the
  editor. The remainder line: a scheduled item's own category, a statement's category (the card's
  "What is this card used for?" unless another was chosen), a plain entry's own category; a split
  whose lines were all typed has none, and its parts must add up exactly (a live difference; saving
  refused until it's zero). Lines can be added, removed and changed; "Remove the split" makes one
  plain entry at the same total in the remainder line's category (the biggest part's when there's
  none); "Remove the paystub" makes a plain deposit at what reached the account (a paystub sending part
  of the pay to another account is changed in the paystub instead). The entry's first line keeps its
  id (schedule link, receipts); a scheduled item is never changed (one category, its split memory);
  the latest statement's split is kept for its re-entry review. Refused, in the store: a cleared or
  reconciled entry (any locked line), a loan payment group, a transfer, a statement of a card tracked
  purchase by purchase, a negative statement. Recorded in the change history (Undo works).
- Linked assets (Package G): an Asset account's form says "Current value" (As of stays) and asks
  "What kind of asset?": property, vehicle, other physical, financial or intangible (details
  asset_kind). Physical kinds hide Bank or company, Account number, Interest rate and Phone (kept in
  the form, so a save never wipes them) and call the website "Reference page" (reference only; values
  are typed with Update value); a property's contact is its Address. The financial kind keeps those
  fields and adds an expiry or renewal date (details renewal_date). Investment and Retirement keep
  their own forms. A loan or line of credit may be linked to one asset (details asset_id; an Asset
  in the same environment); one asset may have several (a mortgage and a HELOC; a refinance is a new
  loan on the same asset). The offer is made at both creation flows: loan and line of credit setup
  ask "Is there an asset attached?" (none, an existing one, or a new one made with it, its kind
  guessed from the name), and a new asset asks "Is there a loan associated with this asset?" (an
  existing loan or line of credit, or one created right after in its own form). From settings, either
  side attaches or detaches (detaching only removes the link) or creates the counterpart. Two
  accounts made together are checked first, then written under one lock (never one without the
  other). The account lists show under the asset each linked loan's balance and its equity (its
  current value less what they owe, as of today): worked out for showing, never stored, and only when
  they share a currency. Loans stay in their own group in the person's order (the ordering rule wins
  over grouping). The link is informational: no total changes (net worth sums every account as
  before), paying off a loan never touches the asset, deleting either side leaves the other intact
  and the link goes with the deleted one; moving accounts keeps a link only when both move.
- A physical asset holds no money (Mike's ruling, 2026-12-24): an Asset whose kind is property,
  vehicle or other physical takes value entries only. No picker offers it for a money entry or as
  either side of a transfer (register, scheduled items, Quick add, paychecks, loan and card payments,
  Move to another account), as where a file's entries go when moving in, or as either end of a connection
  between environments. Its page has no Balance account button, and its own register's new-entry line has
  only the date and the value. The
  store refuses it too, whichever way the request comes, and so does the server a connection with one at
  either end, both when it's asked for and when it's approved (connections already active stay). A money entry already in one from before this
  rule can have its status changed (so it can be unlocked) and be deleted, nothing else. A financial
  asset, an asset whose kind was never chosen, and Investment and Retirement accounts are not
  physical: they take money and transfers as before.
- A loan made with what it buys (Mike's design, 2026-12-24): a new loan made with a new asset may say what
  the purchase cost: one total (the asset is worth all of it), or a price (what the asset is worth) and
  named fees, each in a category (spending; on the loan only, never in the asset's value). Less a down
  payment (a transfer from an account that holds money) and plus one existing loan's or line of credit's
  balance rolled in (same environment and currency, dated today or earlier), that's what the new loan
  opens owing, shown line by line before saving and kept with the loan (loans.purchase). In its
  register the opening balance is the price; the fees, the down payment and the balance rolled in are entries of
  that day (transactions.part), so its balance that day is the opening owed. Rolling a balance in is a
  transfer between the two debts: net worth doesn't change, the old one's final entry names the new
  loan, and it closes at zero with its scheduled payment stopped. Neither a balance rolled in nor a
  down payment is a loan payment in the budget. Only a loan being made takes a balance in, and only one.
- A saved account never becomes a physical asset, nor stops being one (RULE ADDED, Mike's rulings 2026-12-29 and
  12-30), by its type or by the kind of asset; an asset with no kind chosen counts as not physical. The form
  offers a saved account only the types and kinds on its own side, and the server refuses the rest, saying to
  delete it and add it again. While an account is being made, both can still be changed freely. How a credit
  card is kept (details only or not) is not such a change.
- Selling a physical asset (Mike's design, 2026-12-24; sales.py): one event and one record. On the sale
  date (today or earlier, with no value recorded after it) the asset's value is restated to the sale price
  by a value entry, then goes to zero by the sale's own; the difference is never categorized and never
  spending or income. The price, exactly, is split into legs: deposits in accounts that hold money,
  payments on loans and lines of credit (no more than each is owed that day; a part is fine), and an
  amount toward a replacement bought in the same event. No money entry goes into the asset: a leg is an
  entry in the account it goes to, labelled "Transfer from <asset>". The asset is closed, and the loans
  linked to it are detached: one still owing stays open and is paid as before.
- The replacement is a new asset and, when there's borrowing, its loan, worked out as a loan made with what
  it buys (the sale's legs toward it come off the cost). With no loan, what goes toward it and the down
  payment must equal its cost, and the down payment's account pays the fees.
- A sale is opened, and changed, as one: every entry of it (transactions.sale_id, part) is worked out again
  from the form and changed in place, all or nothing; a cleared or reconciled one that would change is
  refused. Its entries can't be changed, moved, split or deleted on their own; only their status can. An
  account the sale made, or a balance rolled in, can't be taken back out once that account has entries or
  scheduled items of its own. The change history shows a sale and doesn't undo it.
- Deleting a sale takes the whole event back as one act: its entries and the accounts it made are removed,
  a balance rolled in goes back to its loan (open again, its scheduled payment back), and the asset is
  open again at the value it had, with its loans linked. Refused, naming the account, when one the sale
  made has been used since: an entry, a scheduled item or a file of its own, a loan linked to it, or
  another environment connected to it. A cleared or reconciled entry refuses it too, as for any entry.
- Deleting the sold asset's account dissolves its sale: the entries elsewhere stay as they are, labelled
  "Transfer from <asset> (deleted)". When an account holding a part of a sale is deleted (or moved to
  another environment), the sale keeps its name and amount only.
- The Environment dropdown (finding 38, built in Package G): an environment the person doesn't own
  shows whose it is beside its name ("Personal (Mike's)"); one they own, alone or with others, shows
  its plain name; their own come first, then the shared ones. Ownership decides, not the role.
  Switching is unchanged (Undo still clears on a switch).
- A loan payment for its scheduled item (from the loan's Pay button, or entered from Bills &
  Deposits) is linked like any other kind (Mike, 2026-12-07; it wasn't before): a bill_history row
  for the whole payment, written before the schedule moves on. So it's in the item's history, Make
  Recurring isn't offered on it, deleting it makes the occurrence due again, and undoing the delete
  links it again. Budgets and Entered ahead still count loan payments from the loan's own entries
  (not twice).
- An established split's parts must equal the entry's amount (NEW RULE, Mike's ruling 2026-12-09):
  editing one rebalances the parts by hand, with the editor's top line counting only what is left to
  place or over, never holding a category itself ("Let the remainder do the counting and the
  categories track where money went"). Creating a first split keeps the carve (the entry's own
  category holds the rest); established splits aren't given a remainder category, and a depleted
  category leaves no zero line.
- Changing the amount of an entry that has a split requires rebalancing the split to the new amount
  before the entry can save; cancelling reverts the amount (NEW RULE, Mike's ruling 2026-12-09; Store
  .rebalance_split, POST /api/transactions/<id>/amount). For a register entry split by category (not
  a paystub, an entered bill or deposit, a card statement, a loan payment or a transfer), its
  "Open payment" form takes a new amount: an unchanged amount saves as before; a changed one opens
  the split editor with the old parts and the counting line (positive: still to place; negative:
  over), and saves only at zero, the new amount and the new split together in one transaction (a
  failure leaves both as they were; the server checks the parts add up). A cleared or reconciled
  entry stays locked. The rule that a split never changes an amount stands: splitting moves money
  between categories only; the entry's own edit changes the amount and the split answers for it.
  In the register, such an entry's row shows the Split pill alone; its parts show in the ▸ rows and
  the editor (loan payments, entered bills and deposits and card statements keep their list).
- Splitting by category (Package E, the remainder model; Store.carve): a default line holds the
  whole amount and isn't typed into; parts for other categories are carved out of it, live; what's
  left stays in the default. A default at 0 isn't entered; below 0 can't be saved; the lines always
  total the amount. (1) Entering a bill or deposit (a payment to a creditor that isn't an account
  here is a bill): the default is the item's category; the entry becomes a split payment; the item
  stays one category and remembers the parts' categories (split_cats), offered next time with blank
  amounts (none the first time). Never a transfer (a card payment is one), a loan payment, a
  paycheck or a transfer with another environment. (2) A card kept by statement balance: its
  statement entry (new charges and interest) can be split; the default is the category chosen on
  the card, the card's own "What is this card used for?" unless another is chosen, else no
  category. Not offered when payments and refunds outweigh the charges (a negative entry), nor for
  a card tracked purchase by purchase. A statement entered again for the same date replaces the
  entry and comes back with its split for review. A scheduled payment carrying the statement offers
  the same split. The entry lock applies as usual.
- Import: a row with the bank's own id (FITID) not seen before is a charge of its own, even when
  another has the same date, amount and payee; a row that only looks like a register entry can
  be added anyway in the review.
- Card statements (a card kept by statement balance): a statement states what the card owed on its
  date; one entry that day makes the card owe exactly that. A statement dated before the card's
  opening date is kept as the last statement and adds no entry (the opening balance already covers
  that day). "Update value" (investments, assets) follows the same rule. The latest-dated statement is
  the card's current one, whatever order they're entered in (audit card 28, Mike's decision 2026-12-23):
  the tracker, what's left to pay and the reminders read it. An earlier one entered after it records its
  own entry, and the entries of the statements dated after it are worked out again, in date order, so
  the card still owes on each of their dates what they state (a split one takes the difference on its
  remainder line; a locked one refuses the earlier statement). A later statement whose entry was
  deleted, or given another date, gives way.
- A scheduled payment into a card kept by statement balance can carry the statement, whatever kind it
  is: the card's own payment, a plain transfer into the card, or a payment from another environment
  (through a connection). It's decided by the card the money goes into, and the statement goes in
  that card's own environment, dated its closing day.
- "In my favor" and paying nothing there (RULES ADDED, Mike's rulings 2026-12-29). The dialog has the statement
  form's "In my favor" box, worked out the same way. With it ticked, an amount the person hasn't typed is $0,
  never the statement balance or the usual amount. $0 with a statement typed (in favor or owed) means no
  payment this time: the statement is recorded, the schedule moves on, and the history keeps $0 with no entry
  anywhere, on both halves when it's between environments. Skip with a statement balance typed does exactly
  the same; with none typed it only skips. Without a statement $0 is refused, as everywhere. The statement and
  the payment are one step: if either is refused, neither is kept.
- Coming up (the person's design): every occurrence in the chosen days is listed; only an item's earliest
  can be entered or skipped (skipping is in the record dialog, below). Account cards are ordered by how many items they show (then by name) and
  fill at most two columns, each half the content width up to 832px. A column's minimum is what its
  cards need without scrolling sideways (measured), and never under 520px; when the even split starves
  one, it keeps its minimum and the other takes the rest; when no split fits both, one column (832px
  wide until the page is narrower, then the page's width). A lone card takes one
  standard column. Cards stay whole and keep their order, split where the two columns come out most
  even. Under each item: what it is, then how often, on a line of its own. "Show automatic" (default on, kept per person) hides items marked automatic;
  its count is for the days shown.
- Links out (the person's design): a bill links to its own "website to pay it", else (card and loan
  payments) to the card's or loan's website; deposits and transfers link to their account's website.
  Only http(s) addresses are kept.
- Card payments (the person's design): a scheduled transfer into a credit card or line of credit
  (here, or through a connection to another environment) is shown as a bill and a transfer, in the
  bill's color, and links to the card's website.
- Notifications: each person's summary covers the environments they're members of; the
  administrators' covers those an administrator is a member of (all of them before anyone signs up).
  A shared Pushover lends the administrators' application token and user key; the person ticks one or more devices (sent as Pushover's comma-separated device list).
- Home's recent transactions: one line per transaction (a paystub or split: its total; a transfer:
  the side the money leaves; between environments, once).
- Color is never the only signal (the person's rule, from the accessibility audit): kinds carry
  + / − / ⇄ and words; the backup dot a sign; budget bars a stripe (over) or words (ahead of pace,
  more than 10 points ahead of the month); forecast lines a dash pattern (4 patterns, rotating
  with the 12 colors) and their names; round-chart slices numbers. Text in the accent color is
  mixed until it reaches 4.5:1 on the card, the page and a selected row (7:1 in High contrast).
  Colorblind-safe themes use the blue-orange axis; their alarm colors differ in lightness.
- Home's Looking ahead covers 30 days, always (the person's ruling); Reports → Looking ahead chooses.
- Forecast (Looking ahead, Home's card, the below-zero warning): each account starts from its balance
  at the end of today ("Now"), then entries already in its register for later dates count on their
  own dates, and scheduled items not entered yet count on theirs (overdue ones today). An occurrence
  already entered is counted once: entering it moves its schedule on, and one whose date is already
  in its history is left out. A scheduled transfer between two currencies credits the other account with
  what usually arrives, as entering it does (audit card 27).
- Accounts list (the person's design): favorites and order are each person's own, per environment,
  kept with their sign-in (never on the shared account). Favorites first in their type group, then the
  person's order, then by name. Until someone changes theirs, the account's own Favorite counts.
- Bank connectivity (OFX/online services) is left out on purpose. Files can be imported instead:
  CSV and QIF.
- Due lists (RULES ADDED, finding 61, Duet Package 5): Bills → Coming up, Home's due card (its own
  items and its Shared accounts block), a shared account's page and Quick add's Due today draw each
  occurrence with one row: the date (with Overdue or Today), the payee (clicking it opens the item's
  editor), the kind and Automatic tags, a line of what it is (with its account where the list mixes
  accounts, "shared" for a shared account's), how often (Bills only), the amount and Enter alone (or
  "view only" where the person can't change it), so every row is one height. Narrower than 518px (the
  list's own width, measured by the list, not the screen) the row's text wraps instead of widening the
  page. Rows carry no Skip and no link out (Mike's ruling 2026-12-15, combined package 2026-12-21): the
  record dialog Enter opens (bill, deposit, transfer, paycheck, loan payment), from any of these lists,
  has "Skip this occurrence" at the far left of its buttons, on its own (for an item's earliest
  occurrence only; it moves the item to its next date as Skip did), and at the right, with Cancel and
  Record, "Pay this bill" (money going out with a website to pay it: the item's own, a card's or a
  loan's) or "View account" (money in or between accounts whose account has a website), on the same
  conditions the rows used. Either opens the website in a new tab; the dialog stays open and unchanged,
  so Record follows the payment. Home shows 7 of its own and 5 shared; Quick add, what's due today or
  overdue.
- Home's Looking ahead, Balances view (RULES ADDED, combined package 2026-12-21): the four-column table
  (Account, Now, Lowest with its date, In N days) where the card has room; where the card is narrower
  than 400px, or the table would be wider than the card (it keys off the width the card is given, never
  the window's), each account stacks: its name, then Now, Lowest (with its date) and In N days as
  labelled lines, each figure whole. Nothing scrolls sideways, in the page or in the card. Same figures,
  same order. Reports' Looking ahead list is its own table (tick boxes and a total row) and keeps its form.
- Looking ahead's chart (Home and Reports, one drawing): each line is numbered at its end, the
  accounts in their order and then Total; the legend under it (Home) or the list of accounts (Reports)
  pairs each number with the line's key and the account's name, one entry per line (Home's legend
  included, at any width; Total its own last entry). The numbers take a 24px strip at the
  right; the amounts at the left take the room their longest label needs; the plot has the rest. The
  chart fills its card's width at any width (no cap however wide): it is drawn at the width its box is
  given, never a fixed width stretched or shrunk, and drawn again whenever that width changes (a phone
  turned, a window resized, the layout changed); its height stays as it was (210 on Home, 260 in
  Reports). The chart's description for screen readers names every numbered line.
- Home's "Where the money went": side by side (donut left, numbered legend right) where the card has
  room for both, unchanged; where the legend has to go under the donut, the donut is centered above it.
- Account names (RULES ADDED, finding 75, Mike's rulings, Duet Package 5): two accounts in one
  environment never share a name, compared with spaces trimmed at the ends and capitals ignored.
  Creating, renaming, or reopening a closed account onto a name another account holds is refused,
  suggesting the name with " - 1234" (its last 4 digits) added. A closed account keeps its name (the
  refusal says the holder is closed); a deleted one holds nothing. A loan or card with a new asset
  needs two names. Duplicates from before this rule are never renamed or merged: each can be saved
  under its unchanged name; reopening one while the other holds the name is refused. Other
  environments are other files: the same name there is fine. Deleting an account can't be undone, so
  there is no undo path to check. Moving an account in from another environment keeps its own rule
  (a name already taken gets " (2)"), now compared the same way.
- Not in the budget (RULES ADDED, finding 81, Duet Package 5): under the budget's totals, spending this
  month in expense categories with no budget line (and not loans or paystubs, which the budget counts
  its own way) shows as "Not in the budget: $X", with what was spent in all. It opens to each such
  category with the accounts the money left and their amounts; an account opens its register filtered
  to that month (in its own environment when the budget covers several). Nothing is put into the
  budget by it. A month with none shows no line (not $0). Spending with no category is a group of its own
  in it, "Uncategorized" (RULE CHANGED, Mike's ruling 2027-01-01); it still has no budget line.
- Starting as root (RULE REVISED, finding 64, Duet Package 5): MoneyThistle gives up root (to PUID/PGID,
  99:100 by default, handing its data folders over first) only in a container or when PUID is set.
  Started as root anywhere else it keeps running as root and leaves the data folders' owners alone.
- Passwords (RULES REVISED, finding 87, Mike's rulings, Duet Package 6): every new password (the first
  administrator, a person added, a password changed, set by an administrator, reset by link or from
  the command line, and APP_PASSWORD) goes through one check: at least 12 characters (was 8), then
  not on the bundled list of common passwords, compared trimmed and in any case ("That password is
  too common; choose another."), then the rules of audit card 18 below. A password already set is never checked
  again: sign-in is unchanged (10 wrong tries from one address in 10 minutes, then a wait). The list
  (moneyapp/common_passwords.txt) is the NCSC top 100,000 (from Have I Been Pwned) as kept in
  SecLists, pinned to a commit and normalised (trimmed, lower case, no duplicates or blanks, sorted:
  97,746 entries); its header gives the source, URL, version, date retrieved, entry count and SHA-256.
  It's read from disk once, into memory; the app never uses the network for it. Without the file, no
  password can be set (refused with a message) rather than set unchecked.
- The list's lifecycle (finding 87): a release first compares the bundled list with its source's
  newest version (tools/blocklist.py check). Identical: it goes on. Different: it stops with the size
  of the change, until the list is refreshed and checked again, or an override for exactly that
  difference is recorded with a reason (tools/blocklist_override.json; the reason goes into the
  release notes). Once a month a scheduled workflow refreshes the list and, when it changed, opens a
  pull request with it. The release's check signs its GitHub API request in with the workflow's own
  built-in token (item 9, Mike 2026-12-22), so it doesn't share the low limit GitHub gives anonymous
  requests from its build machines; only the request changed, not the check.
- Password rules (RULES ADDED, audit card 18, Mike's ruling 2026-12-21; moneyapp/passwords.py, the one
  check above). Always on, with no setting to turn them off, all ignoring case: no run of 4 or more
  neighbouring keys in one row of a keyboard, either direction, anywhere in the password (the letter
  rows and the number row of QWERTY, Dvorak, Colemak, AZERTY and QWERTZ together: qwer, trew, asdf,
  aoeu, arst, azer, tzui, 90-=...); no character 3 or more times in a row (aaa, AaA, 777); no 4 or more
  letters or digits stepping up or down by one (abcd, wxyz, dcba, 1234, 9876), with no wrapping round
  (yzab and 8901 pass). An administrator's options (Settings, People & access, Password rules; kept in
  system.db): a minimum length (12 to start with, never below 8, at most 128) and Require a symbol,
  a number, a capital letter, a lowercase letter (all off to start with). The rules apply when a
  password is set; passwords already set keep signing in. A refusal names the rule that was broken
  and never repeats the password or the part of it that broke the rule. Checked in this order: length,
  the common list, keyboard runs, repeats, sequences, then the options.
- Signing in with a user name nobody has (audit card 17): the password is still checked, against a
  hash of a random value made when MoneyThistle starts, and the answer thrown away, so a wrong name
  takes as long as a wrong password and gets the same "Wrong user name or password". It always fails.
- The first administrator (audit card 12): setting up checks that nobody can sign in yet and adds the
  person in one step under the system's lock, so two setups at once make exactly one administrator;
  the others get "MoneyThistle is already set up; sign in instead".
- Saving a person's settings (NEW, 2026-12-24; display choices, Home layout, favorites, folds, default tabs and the
  environment bar are one record): each change reads the record, changes its part and writes it back in one
  step under the system's lock (System.change_ui_settings), so two saves at once both stay.
- A stale Settings form is refused (RULE ADDED, Mike's ruling 2026-12-29). Each person's settings carry a version
  (none kept yet: 0) that every change moves on by one. The Settings form (Save settings and Back to defaults)
  sends the version it was loaded with; if another tab or window changed the settings since, nothing in it is
  saved and it says to reload. A save of one setting sends no version and always applies. The form's own tab
  doesn't make it stale: each answer says which version it made, and the form moves past those.
- A lost request (NEW, Mike's decision 2027-01-02). A read (GET) whose connection fails before any answer comes is
  asked once more, at once, and only once; if that fails too, it fails as it always has. A change (POST, PUT, DELETE)
  is never sent again: the first one may have arrived. Nor is a read that went 30 seconds without an answer, or one
  the server answered with an error.
- A settings reload that fails (NEW, Mike's decision 2027-01-02), or whose answer can't be read, keeps the settings
  the page already has, language and theme included, as long as they're those of the person signed in now. With none
  of theirs to keep, the page starts from the defaults.
- Restoring a backup (audit cards 15, 16 and 20, one path for the web, the Backups page, setting up
  from a backup and main.py --restore). An upload is first checked for who sent it (an administrator
  on the Backups page; before setup, only while nobody can sign in), before any of it is read; then
  it streams into a temporary file in the data folder, a piece at a time under the 2 GB cap (an
  upload declaring more, or sending more, is refused), and that file is removed whether the restore
  works, is refused or fails. An encrypted backup's scrypt settings are checked before scrypt runs:
  only N from 2^14 to 2^16 (a power of two), r from 1 to 8 and p 1 or 2 are tried (every version so
  far wrote N 2^15, r 8, p 1); anything else, and anything scrypt refuses, is "Wrong backup password,
  or the backup file was changed or damaged", never an error page or the library's own words. Then
  every database in the backup is written to a temporary file of its own and opened there, and must
  pass SQLite's integrity check, before any live file is closed or replaced; one that doesn't is
  "That backup is damaged (... failed its check), so nothing was restored" and the install is left
  exactly as it was. main.py --restore into a data folder whose own databases can't be opened
  restores first and opens after: the backup gets the same checks, the folder's damaged databases
  (and any journal beside them) are moved into damaged-<UTC time>/ beside them (kept, never deleted)
  as the safety copy, and the backup's files are put in their place; only then is the folder opened.
  A backup's databases can only be named system.db, money.db and envs/env-<number>.db; any other name
  is refused. "Verified" means it will restore (NEW, 2026-12-27): the check after each backup, Verify
  and every restore make the same checks (check_restorable()), and a restore makes them before the
  safety copy, so a refused one leaves no copy behind. The safety copy is encrypted with the backup
  password when encryption is on; it goes to the backup folder, or to the data folder's own backups
  folder when that one can't be written, and when neither can, nothing is restored.
- Environment numbers (NEW, 2026-12-27): a number is never used twice. A new environment's is one above
  every number in the environments, the change history, connections, shares and the files in envs/
  (System._next_env_id()). A restore sets aside the environment files its backup doesn't have, renamed
  "<file>.before-restore-<UTC time>", never deleted. Deleting an environment deletes its change history.
- Entries before an account opened (audit card 14): an account's opening balance covers everything up
  to its opening date, so an entry dated before it is refused, by the money file itself, whichever
  screen it comes from: a new entry, an entry's date moved back, and a transfer dated before either
  account opened ("<account> opened on <date>: its opening balance already covers everything up to
  that date, so an entry can't be dated before it."). Entries already there from before stay as they
  are, and can still be changed without moving their date before the opening date. An import shows
  such a row in its preview as Not imported, with that reason, and never adds it. Bringing everything
  in from another program leaves such rows out too (a transfer when either account opened later) and
  says how many: "{n} left out: dated before their account opened".
- A loan's escrow account when moving accounts (audit card 8): like its pay-from account. When a loan
  moves and its escrow account doesn't (or the other way round), the plan says so and the move waits
  for a choice: move them together, or tick "Drop the escrow link"; then the loan has no escrow account
  (its escrow amount stays) and the result says which links were dropped. Never a link left pointing at
  nothing; no link across environments is made.
- One change, all or nothing (audit card 13): entering a statement balance, recording a scheduled
  bill or deposit, and saving a scheduled item each run as one transaction. Everything typed is
  checked before anything is written; a refusal anywhere rolls the whole change back, including its
  change-history rows, so nothing is left behind for a later save to carry in. A split payment's new
  amount and split (Store.rebalance_split) work the same way. Single changes commit as before.
