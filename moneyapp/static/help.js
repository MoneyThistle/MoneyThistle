// MoneyThistle's in-app help: guides, frequently asked questions and definitions.
// Shown by the Help page (app.js renderHelp); plain data so it's easy to keep current.
// Bodies are trusted HTML written here (never anything a person typed).
"use strict";
const HELP = {
  guides: [
    { id: "about", title: "About MoneyThistle", body: `
      <p><b>Why it exists.</b> For years, Microsoft Money Plus Sunset was the last of a good thing: a free, offline
      money program that kept everything on your own computer. Microsoft stopped making Money long ago, and the Sunset
      edition only grows older. MoneyThistle began as one household's wish to keep that way of doing things, made simpler:
      the same accounts, registers, bills, budget and reports, running at home (on a computer, a home server or in Docker),
      opened in any web browser on the family's computers and phones, with no bank connections, and with automatic backups
      to Nextcloud or similar places. It's meant to be something anyone in the family can use, not only the person who set it up.</p>
      <p>It was built after studying how Money Plus Sunset behaves (its categories, account types, bill schedules and backup
      rules) and then written anew; it contains none of Microsoft's code.</p>
      <p><b>How it was made: "vibe coded".</b> To be clear and upfront: MoneyThistle was written by an AI. Nearly all of its code,
      its screens, this Help and its automated tests were produced by Anthropic's Claude, from plain-language requests. Its
      human maintainer decided what it should do and how it should feel, used and tested every feature, reported what was
      wrong, and asked again until it worked. The maintainer has not reviewed the code line by line.</p>
      <p><b>What that means for you.</b> MoneyThistle has a suite of automated tests and real everyday use behind it, but it has
      had no professional code review or security audit. So:</p>
      <ul>
        <li>Keep backups (MoneyThistle makes them by itself; check now and then that they verify).</li>
        <li>Keep it on your home network or Tailscale, never open to the public internet.</li>
        <li>Check important numbers against your bank and card statements, as you would with any money program.</li>
        <li>If you can read code: reviews, bug reports and fixes are very welcome.</li>
      </ul>
      <p><b>Free software.</b> MoneyThistle is free and open source under the GNU AGPL-3.0, and comes with no warranty. You may use,
      change and share it; a changed version you offer to others, also as a website, must share its changes too. The link at
      the bottom of every page downloads the source code of exactly this copy. It takes no data from you and sends nothing
      anywhere except where you tell it to (your backups and notifications).</p>` },
    { id: "start", title: "Getting started", tab: "home", body: `
      <p>MoneyThistle keeps your household's money in one place: accounts and their registers, bills and
      deposits on a schedule, a monthly budget, reports and automatic backups. There's no bank connection:
      you type entries in, or bring them in from a file your bank lets you download.</p>
      <ol>
        <li><b>Add your accounts</b> (Accounts → New): checking, savings, credit cards, loans, investments.
          Enter each one's balance as of a date, and for cards and loans, what you owe.</li>
        <li><b>Put regular bills and paychecks on the schedule</b> (Bills &amp; Deposits) so Home can show
          what's coming and the budget knows what to expect.</li>
        <li><b>Enter what happens</b> in each account's register, or with <a href="#/help/quick">Quick add</a>
          on your phone.</li>
        <li><b>Turn on backups</b> (Backups): a folder, and ideally Nextcloud or another WebDAV server too.</li>
      </ol>
      <p>Customize Home with <b>Customize</b> on the Home page. Replay the tour any time from this Help page.</p>
      <p><b>Language:</b> the tour's first card has the language, already the one your browser asks for; choose another and the tour (and MoneyThistle) switch to it. Settings → Look changes it any time.</p>` },
    { id: "register", title: "Accounts and the register", tab: "accounts", body: `
      <p>Each account has a <b>register</b>: every entry with its date, payee, category, amount and the
      running balance. Type a new one into the line at the bottom: choose <b>Withdrawal</b> or
      <b>Deposit</b>, then fill in the payee; MoneyThistle remembers each payee's usual category and amount.</p>
      <ul>
        <li><b>Names:</b> two accounts in one environment can't share a name (capitals and spaces aside), closed ones included; a deleted account's name is free again. For two cards or accounts at the same bank, add the last 4 digits: <i>State Bank Checking - 1234</i>.</li>
        <li><b>Change an entry:</b> click it in the register. It shows in the line at the bottom, locked; choose
          <b>Edit transaction</b>, change it, then <b>Save changes</b> (or <b>Cancel</b>). The trash can deletes it.</li>
        <li><b>Paystubs and split payments</b> show as one line; <i>▸ parts</i> on it shows each part (taxes,
          deductions, principal and interest), and clicking the line opens it. Close any window with ✕, Escape or a click
          beside it: when something was changed, it asks whether to save first.</li>
        <li><b>Transfers:</b> choose <b>Transfer</b> in the line under the register, then the account it comes from and the one it
          goes to. One of the two is always the account you're in. The matching entry is added to the other account by itself. Between
          two currencies, also type the amount that arrives. The accounts offered are those in the view chosen at the top of the page.</li>
        <li><b>An entry you haven't finished</b> stays open when you change the view at the top, as long as the view still has its account.
          An account you'd picked that isn't in the new view is cleared, and the form says so. Going anywhere else asks first, then clears it.</li>
        <li><b>Split entries</b> (a loan payment, a paystub) show as one line with their parts beneath.</li>
        <li><b>Amount and colors:</b> one Amount column: <b>+</b> is money into this account, <b>-</b> money out of it
          (a transfer is + in the account it arrives in and - in the one it leaves). The sign and the bars on both
          edges of each line use the colors Bills &amp; Deposits uses for money in and money out. Every other entry
          is shaded a little, to follow a line across.</li>
        <li><b>Dated after today:</b> entries for days still to come have yellow bars on both edges and a soft
          shade, so the past and the future are easy to tell apart.</li>
        <li><b>Several entries at once:</b> press and hold an entry (or hold the mouse button on it) to start
          selecting: checkboxes appear on the left. Click or tap entries to add or remove them, Shift-click to take
          everything from the first one (on a phone, press and hold a second entry), or tick the box at the top for all.
          The line at the bottom then changes all of them: Category, Num, Memo, and Status (Cleared or Reconciled).
          Amount, date and payee are changed one entry at a time, and nothing is deleted in bulk. Before applying it
          says how many change, which are left out and why (cleared or reconciled ones are locked; transfers, split
          payments and paychecks keep their categories; a category goes only to entries of its kind), and their total.
          <b>Clear Selection</b>, Esc, another page or a filter ends it.</li>
        <li><b>Right-click an entry</b> (on a computer) for a menu: Edit, Mark Cleared, Reconciled or Uncleared, Filter
          to this Payee or Category, Select, Duplicate (a copy dated today; for a split payment or paystub, its form filled in from that one),
          Make Recurring (the Bills &amp; Deposits card,
          filled in from the entry, its next date one period later), Move to Another Account (not for transfers, nor for a
          cleared or reconciled entry; one from a scheduled item stays entered) and Delete. A transfer also offers Go to
          the other account; an entry from a scheduled item, Open in Bills &amp; Deposits. With several selected,
          right-click one of them for what applies to all. Everything in the menu can also be done without it.</li>
        <li><b>Undo:</b> the button at the top undoes this page's last action (up to five, newest first), after
          asking: an edit, a deletion, a move, a change to several entries, a scheduled item made. Hold the pointer on
          it to see the rest. A deletion undone comes back whole (still entered for its scheduled item, a paystub
          still a paystub). If something it would undo was changed since, or is now cleared or reconciled, it waits
          and says why. Undo lasts until you sign out or switch environments; for anything older, there are backups.</li>
        <li><b>Coming back:</b> while the browser stays open, Accounts, Reports, Bills &amp; Deposits and Settings
          open where you left them (the last account, report or section). A new browser session starts from the
          first page of each.</li>
        <li><b>Order:</b> "Newest first" switches the order. Entries on the same day can be put in another order: open the 🔒 at the head of the handles' column (left of C), then drag an entry by its handle (on a phone, ▲ ▼).</li>
        <li><b>Filters:</b> the small funnel in a column's heading opens a little panel under it. Payee, Category and
          Memo list their values from the last 90 days: tick the ones to show (any of them). Typing in <b>Find</b> searches
          every value of the account and only narrows the list; <b>Enter</b> ticks everything it shows and closes the panel (in Date and Amount too, Enter applies and closes), and ticked values
          stay on top. Status ticks Cleared, Reconciled or Uncleared. Date takes one choice: Any date, Last 7 Days,
          Last 30 Days, This Month, Last Month, a month, or From and To (one day: the same day in both). Amount takes
          Equals or From and To, either direction, with In or Out for one direction only. In Date and Amount, the
          choice you touch last is the filter. Columns and the search all apply together. While anything filters the
          list, a funnel with a small x shows left of the search box: it clears them all at once (so does Esc in the
          search box). On a phone, use <b>Filters</b> there.</li>
        <li><b>Cleared and reconciled:</b> click the status column to mark an entry cleared (C) or reconciled (R).
          <b>Balance account</b> walks you through matching a statement.
          A cleared or reconciled entry is locked: only its status can change (between C and R). To change
          anything else, or delete it, mark it Uncleared first (one entry at a time, after a confirmation).</li>
        <li><b>Account details</b> keep the bank, account number, website, phone and interest rate, and for
          cards the limit and statement days.</li>
        <li><b>Favorites and order:</b> click the ☆ beside an account in the list to make it a favorite (★); favorites come first in their group.
          To change the order, open the 🔒 at the top of the list (the same lock is used wherever things can be reordered), drag an account (on a phone, use ▲ ▼), then lock it again; leaving Accounts locks it too.
          Favorites and order are yours alone: everyone using the same accounts keeps their own.</li>
        <li><b>A paycheck with its paystub:</b> clicking it shows it in the line at the bottom like any entry, with <b>Receipts</b> (keep a PDF of the pay slip there)
          and <b>Paystub</b>, which opens the paystub. The green <b>Paystub</b> tag on the line opens it directly.</li>
              <li><b>New:</b> one button for any new account: choose a banking account, a credit card, a loan, an investment or retirement account, or property.</li>
        <li><b>Reordering is a mode:</b> while a 🔒 is open, the items themselves rest (no entry opens, stars and the C/R mark don't change); only the handles (▲ ▼ on a phone) move things. Lock it again, press Escape or leave the page to end it.</li>
        <li><b>A split payment</b> (a loan payment's principal and interest, a split) shows in the line at the bottom like any entry; <b>Open payment</b> shows its parts and date.</li>
        <li><b>Split entry</b> (on an entry's line at the bottom), or clicking <b>Split</b> on a split payment in the register,
          opens the split editor. Split a bill, deposit or card statement by category after the fact, or change a split's
          parts: add, remove, change a category or an amount. The total stays the same (change it by editing the entry);
          what you don't place stays in the first line, or, for a split typed part by part, the difference must be zero.
          <b>Remove the split</b> makes it one plain entry again. A plain deposit can be given a <b>paystub</b> the same way
          (choose Paycheck): from then on it's a paycheck, and <b>Remove the paystub</b> in the paystub makes it a plain
          deposit again. Until you save, you can switch between the two; after that, the kind stays. A scheduled item
          isn't changed by editing one of its entries. Not for cleared or reconciled entries, transfers or loan payments
          (a loan payment's parts are its principal and interest).</li>
      </ul>` },
    { id: "balances", title: "Balance and Cleared", tab: "accounts", body: `
      <p>An account has three figures.</p>
      <ul>
        <li><b>Cleared</b>: the entries marked cleared (C) or reconciled (R), dated today or earlier: what the bank has already counted. It's the one to compare with the bank's own balance. It's shown in the register and on the Accounts page.</li>
        <li><b>Current Balance</b>: everything dated today or earlier, cleared or not. Every list of accounts shows it (Home, the Accounts page, the list beside each register), and net worth and Looking ahead start from it. That's why Home says <i>As of today</i>.</li>
        <li><b>Register Balance</b>: every entry in the register, including those dated after today (a bill entered ahead, say). It's shown at the top of the register (as <i>Balance</i>) and on the Accounts page.</li>
        <li><b>Why they differ:</b> checks not cashed yet, card charges still pending and deposits not posted yet count in the Current Balance but not in Cleared; entries dated after today count only in the Register Balance.</li>
        <li><b>When to look closer:</b> a gap that comes and goes is normal. A gap that keeps growing, or entries weeks old still not cleared, usually means something that never reached the bank or was entered twice.
          <b>Balance account</b> walks through a statement and marks what matches. An account that has never been balanced shows a big gap simply because nothing is marked yet.</li>
      </ul>
      <p><b>Balance checkpoints</b> (checking, savings and cash accounts): a balance checkpoint records the balance your
      bank shows. Choose <b>Balance checkpoint</b> in the line under the register and enter the date (today or earlier,
      never before the account opened) and the balance, with a minus sign when the account is overdrawn. A memo is optional
      and can be changed at any time.</p>
      <ul>
        <li><b>From there on, the balance starts from it.</b> Every balance (the register's, Cleared, the Current Balance, Home, Accounts, Reports, Looking ahead) adds only what comes after it. Entries before it still show in the register and still count in reports; they just don't reach the balance past it. Adding, changing or deleting an entry before it changes the balance just before it, never its figure or anything after it.</li>
        <li><b>It isn't money in or out.</b> It has no amount and no category: no report, budget or scheduled-item average counts it, and no difference is ever worked out from it or shown.</li>
        <li><b>Its place:</b> one dated today goes after that day's entries so far, and entries added to the day later come after it; one dated earlier goes last on its day. It moves up or down only within its own day (open the 🔒 above the register), never to another date.</li>
        <li><b>Always cleared, never locked:</b> it counts the same in Cleared and in the Current Balance, marks no other entry cleared, and its date, balance and memo can still be changed. Deleting it first shows what the balance would be without it.</li>
        <li><b>An entry the bank counts later:</b> a check written before a checkpoint but cashed after it is fine. The bank's balance on the checkpoint didn't include it, and it stays before the checkpoint, so the balance after the checkpoint doesn't count it until a later checkpoint (recorded once the bank has it) does. Nothing warns you about it or marks it cleared.</li>
        <li><b>Balance account</b> starts from the latest checkpoint on or before the statement date: entries at or before it aren't part of that statement, and a checkpoint is never one to tick.</li>
        <li><b>Exporting:</b> MoneyThistle's own CSV export marks each checkpoint (its date, place in its day, balance and memo), and moving that file into MoneyThistle builds them again. Other programs have no balance checkpoints: a file opened in another program loses them.</li>
      </ul>` },
    { id: "cards", title: "Credit cards", tab: "accounts", body: `
      <p>Each card is kept one of two ways (Account details → <i>How do you keep this card?</i>):</p>
      <ul>
        <li><b>Statement balance:</b> once a month you enter the balance from the statement; one entry brings the
          card to what it owes. With the closing day filled in, Home reminds you when a statement has closed.
          A statement states what the card owed that day; it isn't a charge. One dated before the card's starting
          balance is kept as the last statement and changes nothing (the starting balance already covers that day).
          <b>Split by category</b> on the statement card breaks the month's charges down: the whole amount starts in the
          card's own category (<i>What is this card used for?</i>, or no category); each category you add (groceries,
          travel, the interest...) takes its amount out of it, and the rest stays there. The parts always add up to the
          statement entry. A month where payments and refunds outweigh the charges isn't split, and a statement entered
          again for its date comes back with its split to check.</li>
        <li><b>Each purchase:</b> you enter every charge. The scheduled-items budget shows this month's charges
          as pending, paid later through the card payment, so nothing counts twice.</li>
      </ul>
      <p><b>Paying a card:</b> a transfer from checking to the card. A button offers the last statement's balance
      (less what's been paid since). Tick <i>Keep the card payment on my schedule</i> to have the payment on
      Bills &amp; Deposits every month on the due day. Recording a scheduled payment into a card kept by statement
      balance (its own, a transfer into it, or one paid from another of your environments) can take the statement with it.</p>
      <p><b>Which month card spending counts in:</b> the month it's first recorded. On a card where you enter each purchase, a
      charge counts when it's charged. On a card kept by statement balance, the statement counts when it closes. A payment to a
      details-only card counts when it's paid, because the payment is the first record of that spending.</p>
      <p><b>A card for one kind of spending</b> (HSA-eligible care, giving, a business): choose it under
      <i>What is this card used for?</i>. Its charges and statements then go to that category by themselves.</p>
      <p><b>Last day of the month:</b> enter 31 for the closing or due day. Shorter months use their last day;
      29 and 30 work the same way in February.</p>` },
    { id: "receipts", title: "Receipts and other files", tab: "files", body: `
      <p>Keep a photo of the receipt, or a PDF (an invoice, a warranty, a medical bill for your HSA), with the entry it belongs to.</p>
      <ul>
        <li><b>On a phone:</b> under a new entry, <b>📷 Take a photo</b> opens the camera; the photo is attached when you
          press Enter. <b>Choose a photo or file</b> picks one you already have.</li>
        <li><b>Later:</b> pick the entry in the register and choose <b>Receipts</b> to add more, open, download or remove them.
          Entries with something attached show a paper clip.</li>
        <li><b>Papers kept with an account:</b> on a card you only enter statements and payments for, there's no entry for
          the TV you bought. Choose <b>Papers</b> on the account's page to keep the receipt, warranty or contract with the
          account itself, with the date it's from.</li>
        <li><b>Notes and keywords:</b> give any file a short note ("TV, warranty 2 years, serial 12345") when adding it,
          or later under it. Everything you type is saved when you leave the box.</li>
        <li><b>Files</b> (in the menu) lists every receipt and paper in this environment, newest first. Search by any words
          in the note, file name, payee or account; narrow it to one account or a time period; click a column to sort.</li>
        <li>Photos are made smaller before they're sent (about 400 KB instead of several MB); a PDF can be up to 20 MB.</li>
        <li>The files are kept in the data folder and go into every backup, including Nextcloud.</li>
        <li>Deleting an entry sets its files aside for 60 days, so undoing the delete (History) brings them back.</li>
              <li><b>Environment:</b> Files shows the files of the environments in view at the top of the page; untick some to narrow it, or <i>All</i> for every one in view. One always stays ticked.</li>
      </ul>` },
    { id: "paystubs", title: "Paychecks and paystubs", tab: "accounts", body: `
      <p>Record a paycheck with as much as you know. <b>Take-home pay</b> (what reached your bank) is enough; gross pay and
      deductions from the pay slip can come now or later. In the account the pay goes into, choose <b>Paycheck…</b> above the
      entry line. Only take-home pay is required.</p>
      <ul>
        <li><b>Other deductions:</b> once you add the gross pay, whatever isn't itemized (gross pay minus take-home pay minus
          the deductions you typed) is shown and saved as <b>Other deductions</b>. Itemize as much or as little as you like; at $0
          everything is itemized. If the deductions come to more than gross minus take-home, the paystub can't be saved until the
          amounts add up.</li>
        <li><b>Added after taxes:</b> money in the take-home pay that isn't pay (an expense reimbursement, a refund). Add it under
          <b>+ Something added after taxes</b> so it doesn't hide a deduction.</li>
        <li><b>Scheduled paychecks:</b> in Bills &amp; Deposits, tick <b>This is a paycheck</b> on the deposit (its amount is the
          take-home pay, or its average). When it's due, <b>Enter</b> offers <b>Record take-home only</b> or <b>Fill in the paystub</b>.</li>
        <li><b>Adding details later:</b> a paycheck recorded with only its take-home pay is marked <b>Paycheck</b> in the register;
          open it and choose <b>Add paystub details</b>. What the paystub puts in that account must be the amount already recorded.</li>
        <li><b>What's missing is flagged:</b> MoneyThistle learns what's usual for each employer (take-home only, gross and take-home,
          or every tax and deduction) from its latest paychecks. A paycheck with less than usual shows <b>⚑</b> in the register
          (<i>missing gross pay</i>, <i>missing: Medicare</i>, or <i>$220.00 not itemized</i> when that employer's paychecks are
          usually fully itemized), and the year-end tax report lists them under <b>Paychecks to check</b>.
          If gross and take-home is your usual, Other deductions are never flagged; if take-home only is your usual, nothing is.
          <b>Complete as is</b> stops the flag for one that won't get more detail.</li>
        <li>Each tax or deduction goes to a category (Federal Income Tax, Insurance : Health…) or to one of your
          accounts (a 401(k), an HSA), where it shows up as money in. Don't keep that account in MoneyThistle? Use <b>Savings &amp; Investments</b>
          (Retirement Plan, HSA/FSA) instead. Each new paystub starts as a copy of the last one;
          to match your paystub's order, open the 🔒 above the lines and drag a line by its handle (on a phone, ▲ ▼; Alt+↑ ↓ works any time).</li>
        <li><b>Paid into more than one account</b> ($250 into savings, $3,210.14 into checking): under <i>Deposited into</i>,
          choose <i>+ Add an account</i> and enter what reached each one. The take-home pay is their total. Works with
          take-home pay only too. A scheduled paycheck's amount can be the total or what reaches its own account. A scheduled deposit can list more than one account too (Bills &amp; Deposits, <i>+ Add an account</i>), each with a
          set amount or the average of what it got before; they're recorded together.</li>
        <li>In the budget a paycheck counts as its take-home pay. Reports show every line, and the year-end
          tax report shows gross vs take-home pay for each employer.</li>
      </ul>` },
    { id: "bills", title: "Bills & Deposits (the schedule)", tab: "bills", body: `
      <p>Everything that repeats: bills, paychecks, transfers to savings, loan and card payments. Each item has
      an account, an amount and how often it happens, from daily to yearly (or only once). A monthly item can
      fall on the <b>last day of the month</b>. To add one, choose <b>New ▾</b> and the kind: a bill, a deposit or a transfer
      (the kind can still be changed in the dialog). When you enter an occurrence you can choose another account
      for it this once (a paycheck deposited to Savings one month): it still counts as that item's, and the item
      keeps its own account, which is what Looking ahead uses.</p>
      <ul>
        <li><b>Enter</b> records the next one in the register (you can change the amount and date first);
          to pass over one that didn't happen, choose <b>Skip this occurrence</b> in that same window (offered for the next one due, at the far left of its buttons, away from Record). A receipt, statement or paystub can go with it:
          choose <b>Add a receipt or file</b> (or <b>Take a photo</b> on a phone) before recording.</li>
        <li><b>Split by category</b> (bills and deposits): when one payment covers several kinds of spending this time
          (a store run that's groceries and household), open <i>Split by category</i> on the Enter card. The item's own
          category starts with the whole amount; each category you add takes its part out of it, and the rest stays
          there (a part above the amount can't be saved). It's recorded as a split payment; the item stays one category,
          and next time the same categories are offered again, with blank amounts. Transfers (card payments included:
          the card's own register has the categories), loan payments and paychecks aren't split this way.</li>
        <li><b>Loan payments</b>, from the loan's Pay button or from here, count as entered like any item: they're in
          its history, and deleting one makes that payment due again.</li>
        <li><b>Amount varies:</b> the schedule expects the average of the last ones entered.</li>
        <li><b>Automatic ⟳:</b> mark items that happen by themselves (autopay, direct deposit). Choose
          <i>record it for me</i> and MoneyThistle enters each one on its date, marked ⟳ in the register.</li>
        <li>Home lists what's due soon; Reports → Looking ahead uses the schedule to forecast balances.</li>
        <li><b>Coming up</b> shows every time an item happens in the days chosen. Only the earliest can be entered or skipped; the later ones show what's coming.
          The busiest account comes first. On a wide screen the cards fill two columns of even height; on a narrower one, a single column.
          Under each item: what it is, then how often it happens.</li>
        <li><b>Show automatic</b> (ticked) lists automatic items too; untick it to see only what needs you. Your choice is remembered on every device.</li>
        <li><b>Pay this bill ↗</b> opens the website a bill is paid on: type it under <i>More options</i> (<i>Website to pay it</i>). Card and loan payments use the website in the card's or loan's details.
          Deposits and transfers get <b>View account ↗</b>, to the account's website. Both are in the window <b>Enter</b> opens (on Home, Bills &amp; Deposits and Quick add alike; the rows show Enter only):
          the website opens in a new tab and the window stays open as it was, so you can pay, come back and choose <b>Record</b>.</li>
        <li><b>An average:</b> click the averaged amount in a scheduled item to see the amounts it comes from, with their dates.</li>
              <li><b>Card payments</b> are transfers and bills at once: they show both tags, in the bill's color, and <b>Pay this bill ↗</b> opens the card's website, however the payment was scheduled (by the card's details or as a transfer, from another environment too).</li>
              <li><b>A transfer with another environment</b> can be scheduled from the register too: open the entry and choose <b>Schedule…</b>.</li>
      </ul>
      <p>Colors and symbols: money in is green <b>+</b>, money out is orange <b>−</b>, moves between your own
      accounts are blue <b>⇄</b>.</p>` },
    { id: "budget", title: "The budget", tab: "budget", body: `
      <p>Two styles; switch with the buttons at the top of the Budget page:</p>
      <ul>
        <li><b>By category:</b> each category in the budget gets a monthly amount. Leave one at 0 and it expects
          what your schedule holds for it that month. Spending shows against each line as you go.</li>
        <li><b>By scheduled items:</b> for people who don't track categories. Each bill, deposit and transfer on
          the schedule is a line: what's expected this month and what's been entered.</li>
              <li><b>The bars:</b> the line in each bar is today's place in the month. A bar ahead of it says <i>ahead of pace</i>
          (spending faster than the month is going); over budget, the bar is striped and Remaining turns negative.</li>
        <li><b>Not in the budget:</b> spending this month in categories that have no budget line shows as one amount under the totals. Open it to see those categories and the accounts the money left; an account opens its register for that month. Nothing is added to the budget for you.</li>
      </ul>
      <p>Loan payments count whole (principal, interest and escrow together). Paystubs count at their take-home
      pay. Something entered early with next month's date counts in next month; the budget points it out.</p>` },
    { id: "reports", title: "Reports", tab: "reports", body: `
      <ul>
        <li><b>Where the money goes / comes from:</b> totals by category for a period. Click one to see its entries.</li>
        <li><b>Income vs. spending:</b> month by month for the last year.</li>
        <li><b>Net worth over time:</b> everything you have less everything you owe, month by month.</li>
        <li><b>Looking ahead:</b> each account's balance day by day from today's, with entries already in the register for later dates and your schedule, each on its date. Tick
          accounts to draw them; click a scheduled item to mark its day.</li>
        <li><b>Taxes:</b> see <a href="#/help/taxes">the year-end tax report</a>.</li>
              <li><b>Telling lines and slices apart without color:</b> each forecast line has its own dash pattern and a
          number at its end, which the list under the chart names (Total last); the slices of a round chart carry the numbers of the list beside it.</li>
      </ul>
      <p>Accounts shared into this environment are included.</p>` },
    { id: "taxes", title: "The year-end tax report", tab: "reports", body: `
      <p>Reports → <b>Taxes</b> gathers everything in categories marked <b>Tax related</b> (set that under
      Categories) for one calendar year, each entry listed: income, then deductions and expenses. Download it as
      a spreadsheet or print it (or save it as a PDF) for your tax preparer.</p>
      <ul>
        <li><b>Pay:</b> with paystubs entered, gross vs take-home pay for each employer and every tax and deduction.
          There's no W-2 to type in: compare these totals with the W-2 your employer sends.</li>
        <li><b>Health Savings Accounts:</b> mark an account as an HSA in its details and say who puts money in.
          The report adds up your own after-tax contributions (deductible) and pre-tax ones (employer or
          payroll, on your W-2) across <i>all</i> your HSAs, compares them with the yearly limit you enter, and
          lists withdrawals. Your own contributions made January 1 – April 15 can count for the year before.</li>
      </ul>
      <p>It's a summary to check against your tax forms, not tax advice.</p>` },
    { id: "promos", title: "Tools: the Promotional Balances Tracker", tab: "tools", body: `
      <p><b>Tools</b> holds standalone tools you pick up now and then, apart from the daily Accounts, Bills &amp; Deposits,
      Budget and Reports. Each answers one question with figures already in MoneyThistle. The first is the
      <b>Promotional Balances Tracker</b>: what to pay each month so every promotional balance on your cards (a purchase at
      0% until a date, say) is cleared before its promotion ends.</p>
      <p>This tool is meant to be checked regularly, each time you schedule a payment. Update each balance as it changes, and pay the amount it shows then. It is built for the usual short 0% card promotions, measured in months. For a long payoff at a fixed amount, a loan account at 0% will serve you better, because its payment stays the same every month.</p>
      <p>Each tool has its own tab. In Tools, Reports and Settings, the <b>☆</b> beside a tab makes it that page's default:
      a new browser tab opens the page there (on its first tab when nothing is starred). In a tab you're using, it reopens
      where you left it. Click the star again to clear it.</p>
      <ul>
        <li><b>What you type:</b> each promotion's name, its current balance and its end date, under the account it's on: a
          card in MoneyThistle, or just a name you type. Keep each balance current by hand, like an asset's value; the date
          beside it says when you last updated it, so an old figure shows as old. Saving the balance moves that date to
          today, even when the amount is the same as before; changing anything else doesn't. Balances are values, without a sign.</li>
        <li><b>The end date:</b> it can't be a date that has passed. One more than 12 months away is saved once you confirm it (the form names the date and the months left).</li>
        <li><b>How the payment is worked out:</b> the months left are the days left until the end date divided by 30, rounded
          down; the monthly payment is the current balance divided by those months (rounded up to the cent). Rounding down
          means the balance is paid off about a month early: a 12-month promotion is paid over 11 months. The payment is
          worked out again from the current balance every time it's shown, so falling behind raises it: the same balance a
          month later is divided by fewer months.</li>
        <li><b>Under a month left</b> (or the end date already past): the payment is the whole remaining balance, and the
          promotion says so plainly: pay it now, before interest charges kick in. A promotion never sits at zero: saving
          a balance of zero removes it, once you confirm.</li>
        <li><b>The totals:</b> each account's promo total (what its promotions need each month), and at the top the total of
          every account's: the month's whole promotional payment in one figure. Accounts in other currencies count at their
          rough rate (marked ≈), as everywhere else.</li>
        <li><b>The likely non-promo amount:</b> for a card in MoneyThistle with a statement entered, the tracker reads that
          card's last statement balance and takes away the card's promo balances. What's left is likely the part that will
          start charging interest right away unless it's paid in full: likely, because it's worked out from figures you
          typed. The card's <b>suggested payment</b> is the promo total plus that likely non-promo amount. With no statement
          entered, neither shows.</li>
      </ul>
      <p><b>The payment is a minimum.</b> Each promotion's payment is the least to consider paying toward it. What you pay the
      card is the promo total plus any non-promo balance due this month. Paying only the non-promo part in a month avoids
      interest on it, but skips a month of progress on the promotions, and their payments then grow in later months to still
      make the deadline.</p>
      <p><b>An example.</b> Some card providers give larger purchases a fixed payoff window automatically, while smaller
      purchases on the same card must be paid off in the same month to avoid interest. So the month's real payment is the
      promotions' calculated total plus the full amount of that month's smaller purchases.</p>
      <p>The tracker keeps its own notes only. It doesn't look anything up, models no interest (interest terms are yours to
      check), and never changes an account, an entry or a scheduled item, even when a card's statement is read or a promotion
      is removed. Its notes are kept with the environment and its backups.</p>` },
    { id: "loancalc", title: "Tools: the Loan Calculator", tab: "tools", body: `
      <p>The <b>Loan Calculator</b> in Tools works out a loan you don't have yet, before you apply: try a longer or shorter
      loan, or another interest rate, and see what it does to the payment. Nothing is saved.</p>
      <ul>
        <li><b>I know the price:</b> type the price or loan amount (and any down payment or trade-in) to see each payment.</li>
        <li><b>I know the payment I can afford:</b> type the payment to see the price it can buy.</li>
        <li>With the interest rate, the years and how often you'd pay, it shows each payment, how many there are, the loan
          amount, the price, the interest over the loan, the total of the payments and the <b>payoff date</b>. Open
          <b>Payment schedule</b> for every payment: its date, principal, interest and the balance left.</li>
        <li>The last payment takes what rounding to the cent left over, so the loan ends on time. When it differs,
          <b>Breakdown</b> says so: so many payments of one amount and 1 payment of another. If the payment doesn't cover the
          interest, it says the loan would never be paid off. It works out up to 1200 payments.</li>
        <li><b>First payment date</b> (optional): the schedule and the payoff date start there. Left blank, the first
          payment is today; the payment amount is the same either way.</li>
        <li>Type the interest rate with a point or a comma (5.5 or 5,5); enter 0 for a loan without interest. A blank
          rate isn't taken as 0%. When the down payment covers the whole price, it says so: there's no loan to work out.</li>
        <li>It's an estimate: sales tax, fees and insurance aren't included, and lenders round a little differently.</li>
        <li>Took the loan? <b>Set up this loan…</b> starts the new loan account with these terms filled in.</li>
      </ul>
      <p><b>Loan calculator</b> under the account list on the Accounts page opens it too.</p>` },
    { id: "extrapay", title: "Tools: the Extra Payment Explorer", tab: "tools", body: `
      <p>The <b>Extra Payment Explorer</b> in Tools shows what paying more would do to a loan you have: when it would be paid
      off and how much interest it would cost, next to how it is now. Nothing is saved, and nothing on the loan changes.</p>
      <ul>
        <li><b>Getting there:</b> open it from Tools and pick the loan, or choose <b>What if…</b> on the loan's page.
          <b>Return to Loan</b> takes you back to the loan you came from; opened from Tools, <b>Go to Loan</b> opens the one picked.</li>
        <li><b>Extra toward principal, once:</b> goes with the first payment on or after its date.</li>
        <li><b>Extra toward principal with every payment:</b> the same amount added each time you pay.</li>
        <li><b>Extra toward principal, repeating:</b> an amount that comes back monthly, quarterly, every 6 months or yearly
          from the date you give, such as a yearly bonus. Each one goes with the first payment on or after its date.
          A start date already past counts from the next payment on, since the earlier ones were never paid.</li>
        <li>Fill in more than one and they all count together.</li>
        <li><b>How often you pay</b> and <b>Each payment:</b> try twice a month, every other week, or another amount. A monthly payment is split in halves
          so that each due date is still paid in full: one half goes before the due date, the other on it. If there's no time left for the first half,
          your next payment stays the full one and the halves start after it. Paying at least as much as now, the loan never ends later than it would today.</li>
        <li>The answer shows the payoff date, the payments left and the interest, now and with your changes, and how many
          months sooner that is. Open <b>Payment schedule</b> for every payment.</li>
      </ul>
      <p>It counts principal and interest only, not escrow. Lenders differ: ask yours before you change how you pay.</p>` },
    { id: "refinance", title: "Tools: Refinance Break-Even", tab: "tools", body: `
      <p><b>Refinance Break-Even</b> in Tools helps you decide whether to refinance a loan you have. Nothing is saved, and the
      loan isn't changed.</p>
      <ul>
        <li>Pick the loan, then type the new interest rate, the number of payments (it starts at the payments you have left) and
          the closing costs.</li>
        <li>It puts your loan as it stands and the refinance side by side: the payment, the payments left, the payoff date, the
          final payment, the interest and the total still to pay, and what you'd save. In each row ✓ marks the best and ✗ the worst.</li>
        <li><b>Closing costs:</b> once you type some, two more columns appear. One rolls the costs into the new loan, so you pay nothing in cash and
          repay them with interest. The other puts the same money toward the principal of the loan you have, as an extra payment. Under the figures,
          it says whether your principal or the refinance paid in cash comes out ahead, and by how much.</li>
        <li><b>Break-even:</b> the first payment by which the lower payments add up to the closing costs, paid in cash. If the new payment isn't lower,
          the new loan ends first, or the refinance costs you more in total, it says the refinance doesn't break even.</li>
        <li><b>Total and saved:</b> the total of the refinance paid in cash includes the closing costs, and what it saves is the interest saved minus those costs.
          Savings are always measured against keeping your current loan as it is and making no extra payment.</li>
        <li><b>A different number of payments:</b> a longer loan can lower the payment and still cost more in all, so it shows what each loan costs over its whole life.</li>
        <li><b>Go to Loan</b> opens the loan picked.</li>
        <li>What you type here, in the Loan Calculator and in the Extra Payment Explorer stays while this browser tab is open, so you can look at an
          account and come back to it. Closing the tab or signing out clears it.</li>
      </ul>
      <p>It counts principal and interest only, not escrow, and lenders round a little differently.</p>` },
    { id: "import", title: "Importing from your bank", tab: "accounts", body: `
      <p>In an account's register, choose <b>Import file</b> and pick a file downloaded from your bank's website:
      <b>OFX, QFX or QBO</b> (best: they carry the bank's own ids), <b>CSV</b> (a spreadsheet with Date and Amount
      columns, or Debit/Credit) or <b>QIF</b>.</p>
      <p>Before anything is added you see a review: entries that match one you already have (same amount within
      a few days) are matched rather than added twice; a line exactly like an entry already in the register is skipped, one
      for each such entry; you decide the rest. Two identical lines in the file are both added, marked for a look. Importing the
      same file twice adds nothing.</p>
      <p>CSV headings in English, French, Spanish and Portuguese are recognized. When they don't say which column is which, you
      choose the columns yourself (one column per field), and MoneyThistle can remember your choice for files with the same
      headings. A QIF entry split between categories comes in as one split entry.</p>
      <p>For any CSV, the review has <b>Check the columns…</b>: the same column screen, filled in with the columns in use (matched from the headings or remembered). Change a column and <b>Continue</b> to see the review again with it; <b>Cancel</b> goes back to the review as it was.</p>
      <p>Dates like 05/12/2026 are read the same way for the whole file: day first when any date in it can only be day first
      (13/12/2026), otherwise from the language of its headings (French, Spanish or Portuguese headings mean day first), then your
      Date style setting, then the app's language. The review says how they were read, with one of its dates as an example. Change it
      on <b>Check the columns…</b> (remembered with the columns), or right in the review for a QIF file.</p>
      <p>Lines of a CSV that aren't entries, like the headings again partway through or a Total line at the end, are left out and
      listed under <b>rows skipped</b> in the review, each with its line number, why, and its text. A minus after the number (59.99-)
      or brackets mean money out. A CSV exported from MoneyThistle comes back with its cleared and reconciled marks, and with its
      split entries as split entries.</p>
      <p>If the register changes between the review and <b>Import these</b> (an entry it would match is deleted, say), nothing is
      imported and the review opens again as things are now.</p>` },
    { id: "move-in", title: "Moving in from another program", tab: "settings", body: `
      <p>Settings → <b>Bring in everything from another program…</b> brings in every account and its history at once.</p>
      <ul>
        <li><b>Microsoft Money:</b> File → Export, once for each account (Loose QIF is fine). Choose all the files together;
          each account takes its real name from its opening balance, and transfers between them pair up.</li>
        <li><b>Quicken, Moneydance, KMyMoney, HomeBank, Money Manager Ex, Banktivity:</b> export everything to one QIF file.</li>
        <li><b>YNAB, GnuCash, Actual Budget, Mint, Firefly III:</b> their CSV export of all transactions. Any other CSV works
          when it has Account, Date, Payee, Category and Amount columns.</li>
      </ul>
      <p>You see what's in the file first: each account with its entries, dates and balance, and the categories it would add. For each
      account choose a new account, one you already have, or leave it out. Nothing changes until <b>Bring it in</b>.</p>
      <p>Comes across: accounts, opening balances, categories, payees and every transaction with its splits, transfers and cleared marks.
      Doesn't: scheduled bills, budgets and investment holdings. Entries already in an account you choose aren't added twice.
      Make a backup first; a single account's bank download still goes through <a href="#/help/import">Import file</a>.</p>
      <p>Files saved as UTF-16 (Excel's "Unicode text") are read too. A split entry whose split amount can't be read comes in whole,
      without its splits, and the preview and the result say how many.</p>
      <p>To set up your schedule again, open a register and click a bill, paycheck or transfer that repeats, then <b>Schedule…</b>.
      It fills in a new scheduled item from that entry: the payee, account, category and amount, and how often and the next
      date from the same payee's other entries in that account (an amount that changes is set to vary, at its average).
      Check it and save.</p>
      <p>A loan or mortgage comes across as a plain loan account, without its rate and payment. Open it and choose
      <b>Set up loan details…</b>: they're filled in from its payments (check them against a statement), and then it has its
      payment schedule, payoff date and <b>What if…</b>. Its register and balance stay as they are.</p>` },
    { id: "history", title: "Change history and undo", tab: "history", body: `
      <p>MoneyThistle records every entry, scheduled item, account, category and budget amount that's added, changed or
      deleted: who did it, when, in which environment, and how it looked before and after. It's kept for a year and is
      part of every backup.</p>
      <ul>
        <li><b>Everything:</b> People → <b>Change history</b> (or Settings → Your data). Filter by environment or person, or search.</li>
        <li><b>One entry:</b> click it in the register, then <b>History</b>.</li>
        <li><b>Undo:</b> changes to entries and scheduled items can be undone by anyone who may change that environment:
          an added entry goes, a changed one goes back to how it was, a deleted one comes back (a transfer with both its sides).
          If it was changed again afterwards, undo the later change first. For anything else, restore a backup.</li>
      </ul>` },
    { id: "allenvs", title: "Seeing several environments together", tab: "home", body: `
      <p>The button at the top of the page chooses what's in view: one environment (all its accounts), one account shared
      with you, or a <b>view</b>, several of them together. Home, Accounts, Bills &amp; Deposits, Budget, Reports, Files and the
      tracker show what's in view, and searching covers only that.</p>
      <ul>
        <li><b>All</b> is every environment and shared account you have, including ones added later. It can't be changed.</li>
        <li><b>+ New view:</b> type a name and press Enter. It starts with what's in view now and is chosen. While a view is
          chosen, ticks beside the environments and shared accounts change it straight away. A view always keeps at least one.</li>
        <li><b>Rename, delete or reorder</b> a view: right-click it, or press and hold on a phone. Reorder shows ▲ ▼ and handles
          to drag; <b>Done</b> keeps the new order.</li>
        <li><b>Your own order:</b> right-click an environment or a shared account (or press and hold) to reorder them the same way.
          Each moves only within its group: your own environments stay before ones shared with you.</li>
        <li><b>★ Favorite:</b> star a view, an environment or a shared account; a new browser tab opens on it (with nothing
          starred, on what you chose last). One at a time; the starred one comes first in its group. Each browser tab keeps
          its own choice: changing it in one doesn't change another.</li>
        <li>Everything adds up across what's in view; each item shows which environment it's in, and totals in different
          currencies show each currency's own. An account shared between two environments in view counts once.</li>
        <li>Opening something from another environment doesn't change what's in view. A new account asks which environment
          it goes in when several are in view, with none chosen for you. A bill, deposit or transfer goes where its account is:
          the one it's paid from, or for a deposit the one receiving it.</li>
        <li>A transfer between two environments shows both of its accounts in either one. To change or delete it, have both in view
          (All has everything) and be allowed to change both.</li>
        <li>The combined budget is for looking: lines with the same category add up. Budget amounts are set in each environment.</li>
      </ul>` },
    { id: "signin", title: "Signing in and forgotten passwords", tab: "settings/people", body: `
      <p>Everyone has their own sign-in. Change your name, email or password under <b>People → Your sign-in</b>.</p>
      <ul>
        <li><b>Choosing a password:</b> at least 12 characters, and not one of the very common passwords MoneyThistle carries a list of (it checks on this computer; nothing is sent anywhere). No symbols or digits are required unless an administrator asks for them: a few unrelated words make a good one. A password set before these rules keeps working; they apply the next time it's changed.</li>
        <li><b>What a password can't have:</b> 4 or more keys in a row on a keyboard (like qwer, asdf or 7890, either way round, on the usual keyboard layouts), the same character 3 or more times in a row (like aaa), or 4 or more letters or numbers in order (like abcd or 9876). These always apply. An administrator can also set the shortest length allowed (never below 8) and require a symbol, a number, a capital letter or a lowercase letter, under <b>Settings → People &amp; access → Password rules</b>; those are off to start with. When a password is refused, the message says which rule it broke.</li>
        <li><b>Keep me signed in on this device:</b> ticked when signing in, you stay signed in for 30 days, also after the computer
          restarts. Left off (best on shared devices), you're signed out when the browser closes, or after an hour without use.
          <b>Sign out</b> ends it at once.</li>
        <li><b>Forgot your password?</b> On the sign-in page choose <i>Forgot your password?</i>. If your sign-in has an email address
          and an administrator set up email (Settings → Notifications), MoneyThistle emails you a link to choose a new one. The link
          works once, for 30 minutes, from your home network or Tailscale.</li>
        <li><b>No email?</b> Any administrator can set a new password for you under People.</li>
        <li><b>The only administrator, locked out:</b> on the computer or server MoneyThistle runs on, run
          <code>python main.py --reset-password YOUR-USER-NAME</code> in its folder (with Docker:
          <code>docker exec -it moneythistle python main.py --reset-password YOUR-USER-NAME</code>).
          <code>--list-users</code> shows the user names.</li>
      </ul>
      <p>Whenever a password changes, every device using it is signed out, and the person gets an email about it (when they have an address).</p>` },
    { id: "quick", title: "Quick add on your phone", tab: "quick", body: `
      <p>On a phone, the round <b>+</b> button (or the address <code>#/quick</code>) opens a screen made for one
      thumb: choose money out, money in or a move, type the amount, the payee and the account, and save.
      What's due today can be entered from there too.</p>
      <p>Add MoneyThistle to your phone's home screen (in the browser's share or menu: <i>Add to Home Screen</i>)
      and it opens like an app. The phone needs to reach MoneyThistle: on your home network, or through Tailscale.</p>` },
    { id: "people", title: "People, environments and sharing", tab: "settings/people", body: `
      <ul>
        <li><b>People:</b> everyone signs in with their own user name and password. Administrators add sign-ins
          and reset passwords.</li>
        <li><b>Welcome email:</b> with email set up (Settings › Notifications), adding someone can email them a welcome:
          who added them, their user name, the addresses to open MoneyThistle at, what they can see, and a link to choose their
          own password (it works once, for 3 days), so you don't have to make one up. <b>Email a welcome</b> in the list sends it again.</li>
        <li><b>A card paid from another environment:</b> in a card's details, <b>Pay from</b> also lists accounts in other
          environments you own. The payment is kept where the money leaves (say Household's checking), connected by itself,
          and shows on the card's Bills &amp; Deposits and Home too, to record or change from either side.</li>
        <li><b>Environments</b> are separate sets of accounts (Personal, Business, In-laws…). Only members see one.
          Owners add members as owner, editor (can change things) or viewer (can only look). Switch at the top right:
          yours come first, and one someone else owns shows whose it is, like "Personal (Mike's)".</li>
        <li><b>Shared accounts:</b> show one account in another environment too (your checking in your spouse's
          environment): one register, one balance, seen in both, optionally with its bills and deposits.</li>
        <li><b>Connections</b> let you move money between environments: a transfer to the connected account fills in the other
          side. Between two environments you own, no connection is needed: have both in view.</li>
        <li><b>Moving accounts:</b> to give accounts a new home (say, from your Personal environment to a Household one you
          both own), open the account, choose <b>Account details → Move to another environment…</b>, tick every account to
          move together, and check what will happen before it does. Everything comes along: transactions, scheduled items,
          categories and payees. Transfers to accounts that stay behind become transfers between environments. A loan and its
          escrow account move together; to move one without the other, tick <b>Drop the escrow link</b> (the loan then has no
          escrow account until you choose one). A backup is made first.</li>
      </ul>` },
    { id: "backups", title: "Backups", tab: "settings/backups", body: `
      <p>MoneyThistle backs up by itself: after changes, and on a schedule. Each backup holds everything: all
      environments and sign-ins.</p>
      <ul>
        <li><b>Where:</b> a folder, and Nextcloud or any WebDAV server (use a Nextcloud <i>app password</i>). The
          backup folder there is created if it doesn't exist.</li>
        <li><b>Checked:</b> after each upload the copy is downloaded again and compared; a bad copy is deleted.
          <b>Verify</b> checks any backup on demand.</li>
        <li><b>Encryption:</b> with a backup password, backups can't be read without it. Keep that password safe:
          <b>a lost password can't be recovered</b>, and neither can its backups.</li>
        <li><b>How far back:</b> the newest few after-change backups, plus the last backup of each of the latest 7 days,
          4 weeks and 12 months. A busy day of changes can't push out yesterday's backup, so a mistake found later can
          still be undone. <b>Back up now</b> copies are kept until you delete them. The list says why each one is kept.</li>
        <li><b>Restore</b> any backup from the Backups page. It puts back everything as it was then (a safety copy of
          now is made first). Before anything is replaced, every file in the backup is opened and checked: a damaged backup is refused and changes nothing. For one entry or scheduled item changed by mistake, <b>Change history → Undo</b> is quicker
          and leaves everything else as it is.</li>
      </ul>` },
    { id: "startover", title: "Starting over from a backup (new computer or server)", tab: "settings/backups", body: `
      <p>The computer died, was stolen, or you're moving MoneyThistle to a server. All you need is a backup: one on Nextcloud,
      or a backup file (<code>money-…zip</code>, or <code>.zip.enc</code> when encrypted) and, if it's encrypted, <b>its backup password</b>.</p>
      <ol>
        <li><b>Install MoneyThistle</b> on the new computer or server, the same way as the first time: on a computer, put the
          MoneyThistle folder somewhere and double-click <b>Start MoneyThistle</b> (Python 3.10 or newer is needed); on a server,
          Docker Compose or the Unraid install script. Don't create a sign-in yet.</li>
        <li><b>Open it in the browser.</b> A new install shows <i>Set up MoneyThistle</i>. Under it, open
          <b>Moving here from another computer or server? Start from a backup instead</b>.</li>
        <li><b>Choose the backup:</b> either pick the backup file and type its password, or enter your Nextcloud backup folder's
          address, user name and app password, choose <b>Show its backups</b>, pick one (the newest is first) and restore it.</li>
        <li><b>Sign in</b> with your usual user name and password. Everything is back: every environment, account, entry,
          receipt, change history and sign-in.</li>
        <li><b>Check Settings and Backups.</b> These belong to the computer, not the backup, so set them again: the Nextcloud
          connection if you restored from a file (from Nextcloud it's set up for you), notifications, "Other devices", and how
          MoneyThistle starts. The backup password you typed is kept for new backups.</li>
      </ol>
      <ul>
        <li><b>On a server without a browser at hand:</b> stop MoneyThistle, then run
          <code>python main.py --restore money-….zip.enc</code> in its folder (it asks for the backup password), and start it again. This works even when MoneyThistle can't open its own files any more: they're moved into a folder named damaged-… beside them (kept, not deleted) and the backup is put in their place.</li>
        <li><b>Already running and set up?</b> An administrator uses <b>Backups → Restore from a file…</b> (or <b>Restore</b> next to a
          backup in the list). A safety copy of everything as it is now is saved first.</li>
        <li><b>Practise once:</b> restoring onto a spare computer or a test container is the only sure proof your backups work.
          <b>Verify</b> on the Backups page checks a backup opens without changing anything.</li>
      </ul>` },
    { id: "simple", title: "Simple or Everything", tab: "settings/look", body: `
      <p>Each person chooses how much MoneyThistle shows them, in <b>Settings → Look</b>. New sign-ins start <b>Simple</b>.</p>
      <ul>
        <li><b>Simple</b> shows the everyday things. Extras are folded under <b>More options</b> (or <b>More fields</b>), ready when
          you want them: an entry's number, memo and status; a paystub's separate taxes and deductions (Simple asks for gross pay and
          the total taken out); an account's bank details, rates and card days; a scheduled item's varying amount, automatic recording
          and last-day-of-month; backup timing and other places to keep backups. Moving accounts between environments is left out,
          and the environment list at the top only shows when there's more than one.</li>
        <li><b>Everything</b> opens all of it.</li>
        <li>Whatever you open or close is remembered for you, place by place: open a paystub's taxes once, and they stay open there.</li>
        <li>Nothing is ever hidden that affects whether your numbers are right, and a fold says <b>● filled in</b> when something inside it
          has a value.</li>
      </ul>` },
    { id: "notifications", title: "Notifications", tab: "settings/notifications", body: `
      <p>The daily summary reminds you of what needs you: items that aren't automatic, coming due or late, in every
      environment you're in and every account shared with you, each once. Automatic ones (autopay, direct deposit) aren't
      in it unless you tick <i>Automatic items coming due too</i>: they happen by themselves.</p>
      <p>Settings → Notifications sends a daily summary (what's due, what was recorded automatically, backup
      problems) by email, Pushover, ntfy or Gotify. Each person sets up their own; email can use the shared mail
      settings an administrator entered, or the person's own.</p>
      <p><b>Email: why an app password.</b> In the Email (SMTP) settings, the <i>App Password</i> box is best filled with an app password:
      a separate password your email provider makes for one program (Gmail, Outlook, iCloud and Yahoo all offer them under the account's
      security settings). It works only for sending mail, it can be withdrawn on its own without changing your real password, and it keeps
      working when your account uses two-step sign-in, where your usual password would be refused. Once saved it isn't shown again: leave the
      box empty to keep it.</p>
      <p><b>Pushover for the family:</b> an administrator can share their Pushover: every family phone is added as a device on the
      administrator's Pushover account, and everyone else chooses <i>Use the Pushover an administrator shared</i> and picks their
      own device (<b>Find devices</b> lists them). They need no Pushover account of their own; their own setup still works instead.
      News from a shared environment goes to its members who turned it on; from someone's own environment, only to them.</p>
      <p>Tick more than one device (a phone and a tablet, say) to get the summary on each. If <b>Find devices</b> can't get the list, it says why beside the button (often a mistyped token or key).</p>
      <p><b>Notification branding (optional).</b> Test messages and the daily summary carry the MoneyThistle logo as an attached picture on Pushover and ntfy
      (the picture itself travels with the message; no address is ever sent). The icon beside messages in Pushover and Gotify is an app picture you set once on their side: <a href="/brand/logo-128.png" download="moneythistle-logo.png">download the logo</a>, then on
      pushover.net open your application (Your Applications), edit it and upload the picture; on your Gotify server, open Apps and set
      the application's image. Nothing else is needed, and the first letter Pushover shows otherwise works just as well.</p>` },
    { id: "startstop", title: "Starting and stopping MoneyThistle", tab: "settings/computer", body: `
      <p>MoneyThistle is a small server; your browser only shows it. <b>Closing the browser tab doesn't stop it</b>, because phones
      and other computers may be using it. On a computer (not Docker), an administrator chooses in <b>Settings → This computer</b>:</p>
      <ul>
        <li><b>Start menu:</b> MoneyThistle puts itself there the first time it starts: <b>MoneyThistle</b> opens it in the browser,
          starting it first if it isn't running, and <b>Stop MoneyThistle</b> stops it. A desktop icon is offered when you set it up,
          and in Settings.</li>
        <li><b>When I sign in to this computer:</b> it starts by itself in the background each time you sign in.</li>
        <li><b>When the computer starts, even if nobody signs in:</b> Windows starts it every time the computer turns on, so a bookmark on
          your phone always works while the computer is on; you never start it yourself. Choosing it asks for Windows administrator
          permission once, so choose it in a browser on that computer. To stop that, pick one of the other choices (no permission
          needed then); MoneyThistle keeps running until you shut it down or restart the computer. On a Mac or Linux, paste the
          command shown into a terminal.</li>
        <li><b>⏻ Shut down</b> (top of the page, administrators): saves, makes its backup and stops. Nobody can open it until it's
          started again from its icon (or the computer restarts, if it starts with the computer).</li>
        <li><b>Docker:</b> the container starts with the server and keeps it running; stop it with <code>docker stop moneythistle</code>.</li>
      </ul>` },
    { id: "settings", title: "Settings and updates", tab: "settings", body: `
      <ul>
        <li><b>Look:</b> light or dark, accent color, date style, and your <b>language</b>: English, French (Canada), Spanish
          (Latin America) or Portuguese (Brazil). Dates and amounts then follow that language's style. The translations were
          made by AI and haven't been checked by a native speaker yet. Names you typed (accounts, payees, environments)
          always show exactly as you typed them. Categories can have a name in each language (in a category's details,
          under <i>Name in other languages</i>); the starting categories come with all of them, and a category without
          one shows its own name.</li>
        <li><b>Currencies:</b> each account has its own currency (in its details): the Americas' currencies and the euro.
          A transfer between two currencies asks for the amount that actually arrived; no exchange rates are looked up.
          Under Look, <b>Currencies</b> sets the main one (totals, the budget and the tax report are in it) and optional
          rough rates for the others: net worth and reports count other currencies at those rates, marked approximate, and
          leave out a currency with no rate. The tax report keeps to the main currency.</li>
        <li><b>Other devices:</b> a copy running on a computer listens to that computer only, unless you allow
          other devices on your home network. Addresses to open it are at the bottom of every page. On a laptop, choose
          <b>Use this network as home</b> while at home: MoneyThistle remembers your router (its hardware address, not
          the network's name) and shares only there. Anywhere else (a café, a library) it says <i>Sharing paused, you're
          not on your home network</i> and listens to the laptop only, then shares again by itself once you're back.
          Tailscale keeps working everywhere. If you replace your router, sharing pauses until you confirm the new one
          as home. With no home network set, sharing works on any network, as before. (Someone who knows your router's
          hardware address could imitate it on purpose; this guards against sharing by accident.)</li>
        <li><b>Updates:</b> MoneyThistle asks GitHub once a day whether a newer version is out (only its version
          number is sent; turn it off under Settings → This computer). On Windows, <b>Update now</b> installs it and
          starts again, or tick <i>Install new versions by itself</i>. On Unraid, the Docker tab's <i>update ready</i>
          updates the container; with Docker Compose, pull and start it again. Your data is kept.</li>
        <li><b>Where things are:</b> the app files, data folder, backups and log are listed under Settings.</li>
        <li><b>Saving:</b> a section with settings to change has <b>Save</b> and <b>Discard changes</b> at its top and bottom, greyed out until something changes
          (the section's name gets a dot meanwhile). Leaving with changes not saved asks first. Buttons that do something at once (Add person, Back up now, Send test) work on their own.</li>
              <li><b>Themes:</b> Light, Dark, Match this device, <b>High contrast</b> (black on white, borders around everything,
          strong focus outlines) and a <b>colorblind-safe</b> light and dark pair (blue and orange instead of red and green;
          symbols, words and patterns stay the same).</li>
      </ul>` },
    { id: "safety", title: "Keeping it safe", tab: "settings", body: `
      <p><b>Never expose MoneyThistle to the public internet</b> (no port forwarding, no public reverse proxy).
      Use it on your home network or through a private VPN such as Tailscale. It has sign-in, but it isn't built
      or tested to withstand attacks from the internet, and nobody can guarantee a publicly exposed copy is safe.</p>
      <p>Use a strong password for each sign-in, keep backups in more than one place, and encrypt the ones that
      leave your home.</p>` },
  ],
  faq: [
    { q: "Does MoneyThistle connect to my bank?", a: `No. You type entries in, or import a file you downloaded from your bank (OFX, QFX, QBO, CSV or QIF). Nothing goes to a bank or anyone else.` },
    { q: "Why isn't something showing in this month's budget?", a: `Check its date: something entered for a later month counts in that month (the budget lists items entered ahead). Also check its category is in the budget, and for transfers, that they're payments (to a card or loan) rather than moves between your own accounts.` },
    { q: "What's the difference between a bill and a transfer?", a: `A bill is money leaving to someone else (orange −). A transfer moves money between your own accounts (blue ⇄); a transfer that pays a credit card or loan counts as spending in the scheduled-items budget.` },
    { q: "Should I enter each card purchase or just the statement?", a: `Either works. Statement balance is quicker: one entry a month. Entering purchases gives you spending by category as it happens. Choose per card in its Account details; see <a href="#/help/cards">Credit cards</a>.` },
    { q: "A transaction recorded itself. Why?", a: `It's an automatic item on Bills &amp; Deposits with "record it for me" on. Those are marked ⟳ in the register. Turn it off on the item if you'd rather enter it yourself.` },
    { q: "How do I fix a mistake in the register?", a: `Click the entry, choose <b>Edit transaction</b>, change it and choose <b>Save changes</b>. To remove it, use the trash can while editing.` },
    { q: "Can my spouse and I share accounts?", a: `Yes. Give each person their own sign-in (People), then share an account into their environment, or make them a member of yours. See <a href="#/help/people">People, environments and sharing</a>.` },
    { q: "Can I use it on my phone?", a: `Yes, in the phone's browser, on your home network or over Tailscale. Quick add (the + button) is made for phones. See <a href="#/help/quick">Quick add</a>.` },
    { q: "Where is my data kept?", a: `In the data folder listed under Settings → This computer: on a computer, your own app-data folder; in Docker or on Unraid, the data folder you mapped. Backups go where you set them up in Settings → Backups.` },
    { q: "I forgot my backup encryption password.", a: `Encrypted backups can't be opened without it, by design. Your money file itself isn't affected: set a new password in Settings → Backups and make a fresh backup right away.` },
    { q: "How do I restore a backup?", a: `Settings → Backups → pick the backup → Restore. MoneyThistle makes a safety copy of what you have first.` },
    { q: "Does restoring a backup also put back the old version of MoneyThistle?", a: `No: a restore brings back your data (accounts, entries, receipts, people), never the program. The MoneyThistle you have keeps running and reads the older data. A backup made by a <i>newer</i> MoneyThistle than yours is refused until you update, so nothing gets lost or mixed up.` },
    { q: "Is it safe to open MoneyThistle from the internet?", a: `No: keep it on your home network or Tailscale. See <a href="#/help/safety">Keeping it safe</a>.` },
    { q: "I forgot my password.", a: `Use <i>Forgot your password?</i> on the sign-in page, ask an administrator, or see <a href="#/help/signin">Signing in and forgotten passwords</a> for the way back in that works without email.` },
    { q: "Can I bring my history over from Microsoft Money or Quicken?", a: `Yes: every account, category and transaction. See <a href="#/help/move-in">Moving in from another program</a>.` },
    { q: "How do I see the tour again?", a: `Choose <b>Take the tour</b> at the top of this Help page.` },
    { q: "How do I remove the sample data, or start over?", a: `While sample data is in use, a bar at the top of every page offers
      <b>Start fresh with my own money</b> (once you've added or changed something, it asks for the environment's name too). Any time later, an owner can start an environment fresh under Settings → Your data
      (its name typed to confirm): accounts, entries, the schedule, the budget and receipts go; people, sign-ins, backup settings
      and other environments stay, and a copy of what was there is kept in MoneyThistle's data folder.` },
    { q: "How do I keep an investment's value current?", a: `MoneyThistle doesn't look values up. Open the account and choose
      <b>Update value</b>, then type what it's worth on a date from its statement or website: that value itself is recorded for that
      date (a snapshot), left out of budgets and spending reports. Recording the same date again replaces it. The account is worth its
      latest dated value, whatever order you typed them in, so a forgotten value from last month can be added later without upsetting
      anything; the register shows how much each value changed things, worked out when it's shown. A value is for today or earlier. Investment and retirement accounts are reminded
      about monthly (beside the card statements); turn that off, or on for an asset such as a house, in the account's details.` },
    { q: "Why can't I type a minus sign in an amount?", a: `Amounts are values: type the figure only (a pasted figure has its
      signs and symbols taken out). The direction comes from what you choose: Withdrawal or Deposit, a bill or a deposit, which way a
      transfer goes. For a card statement that shows a credit (a return bigger than what you owe), tick <b>In my favor</b>: the card then
      stands at exactly that credit. Importing a bank file is different: the file's own signs are read as the bank wrote them.` },
    { q: "Which timezone are the times in?", a: `Times (backups, the change history, when something was added) are kept in UTC and shown
      in your own timezone, with the zone named. Choose yours under Settings → Language, money and dates; it starts as the one chosen for
      everyone here (an administrator can set it), else this MoneyThistle's own. Dates are not times: what's due today, the budget month
      and the automatic entries follow this MoneyThistle's own clock, the same for everyone.` },
    { q: "How do I show my house (or car) with its mortgage (or loan)?", a: `Make an account of type <b>Asset</b>: its form asks
      <i>What kind of asset?</i> (property, vehicle, another physical thing, financial or intangible) and its <i>Current value</i>.
      A physical one keeps a reference page (a listing, say) instead of a bank; values are typed in with <b>Update value</b>. Then link
      it: a new asset asks <i>Is there a loan associated with this asset?</i> (one you have, or make it right after), and a loan's or
      line of credit's form asks <i>Is there an asset attached?</i> (none, one you have, or a new one made with it). Several loans can
      be on one asset (a mortgage and a home equity line, a refinance); a loan is on one asset at most. The asset then shows what's
      owed on it and its <b>equity</b> (its value less that) in the account lists. Attach or detach later from either side's
      settings: detaching only removes the link. Links change no totals: net worth is the same. A loan and its asset are in the same
      environment, and equity shows only when they're in the same currency.` },
    { q: "I sold my car (or traded it in): how do I record it?", a: `Open its account and choose <b>Sell it…</b>. Enter the date and the price, then say
      where the money went: into an account, onto a loan or line of credit, or toward what you're buying. The amounts must add up to the price. The car's value
      moves to the price and then to zero, its account closes, and the difference isn't counted as spending. Tick <b>I'm buying something with it</b> to add the new
      one and its loan in the same step, with what you still owe on the old loan rolled in if you like. A loan that isn't paid off stays open. To see or fix the sale
      later, choose <b>Open the sale</b> on the car's account or on any entry the sale made. You can delete it there too:
      everything the sale did is taken back, unless an account it made has been used since.` },
    { q: "I'm buying something with a loan: can MoneyThistle work out the loan?", a: `Yes. On a new loan's form choose <b>Create a new asset now…</b>, and
      under <i>What it cost</i> choose <b>One total price</b> (the asset is worth all of it) or <b>The price, and each fee</b> (the asset is worth its
      price; each fee goes on the loan only and counts as spending in its category). Add a down payment, and what you still owe on an
      older loan or line of credit if the new loan takes it over: the old one closes at zero and the amount is its own line on the new one. The form shows what the
      new loan opens owing, line by line, before you save.` },
    { q: "When does a loan start counting?", a: `From the <b>Start date</b> on its form: the loan counts in balances, net worth and equity from that day, which can be the day you took it out, today, or a closing date still to come.` },
    { q: "Can I see what an extra payment would do to my loan?", a: `Yes. Open the loan's account and choose <b>What if…</b> on its Loan card, or open the
      <b>Extra Payment Explorer</b> in Tools. Try an extra payment toward principal once, extra with every payment, extra that repeats (such as yearly), or paying
      twice a month or every other week instead of monthly. It shows when the loan would be paid off and the interest it would
      cost, next to how it is now. Nothing is saved; ask your lender before you change how you pay. To work out a loan you
      don't have yet, such as how much car a monthly payment can buy, use the <b>Loan Calculator</b> in Tools (or <b>Loan
      calculator</b> under the account list on the Accounts page); <b>Set up this loan…</b> starts a new loan from it.` },
    { q: "What's the coffee cup?", a: `MoneyThistle is free. The small cup at the top and the line at the bottom of the page link to its maker's
      Buy Me a Coffee page, for anyone who'd like to chip in; nothing is ever expected, and nothing is sent there unless you
      click. To hide them for yourself, untick them in Settings → Look → Coffee cup; an administrator can hide them for
      everyone there too.` },
    { q: "Where do I change which account pays a credit card?", a: `In either place: the card's <b>Account details</b> (Pay from),
      or its payment in <b>Bills &amp; Deposits</b> (open it and change Pay from, the amount or the date). Each follows the
      other. A payment left behind when a card or account was moved between environments is taken back by the card the next
      time its details are saved, so there's never a second one.` },
  ],
  terms: [
    { term: "Account", def: "Somewhere money is kept or owed: checking, savings, a credit card, a loan, an investment." },
    { term: "Register", def: "An account's list of entries with a running balance, like a checkbook." },
    { term: "Transaction (entry)", def: "One line in a register: money in or out on a date." },
    { term: "Payee", def: "Who you paid or who paid you." },
    { term: "Category", def: "What money was for (Groceries, Rent) or where it came from (Wages). Main categories can have subcategories." },
    { term: "Tax related", def: "A category whose entries go into the year-end tax report. Set it under Categories." },
    { term: "Transfer (move)", def: "Money moving between two of your own accounts: one entry in each register, kept together." },
    { term: "Split", def: "One payment made of parts in different categories or accounts, such as a loan payment (principal, interest, escrow) or a paystub." },
    { term: "Cleared (C)", def: "Your bank has processed the entry." },
    { term: "Reconciled (R)", def: "The entry was matched against a statement with Balance account." },
    { term: "Scheduled item", def: "A bill, deposit, transfer or payment on Bills & Deposits that repeats." },
    { term: "Automatic ⟳", def: "A scheduled item that happens by itself; with 'record it for me', MoneyThistle enters it on its date." },
    { term: "Statement balance", def: "What a card's statement says you owe on its closing date." },
    { term: "Closing day / due day", def: "The day a card's statement closes, and the day its payment is due. 31 means the last day of the month." },
    { term: "Gross pay", def: "Pay before taxes and deductions." },
    { term: "Take-home (net) pay", def: "What reaches your account after taxes and deductions." },
    { term: "Pre-tax deduction", def: "Taken from pay before income tax, such as a 401(k), an HSA through payroll or health insurance. It lowers taxable wages (W-2 box 1)." },
    { term: "HSA", def: "Health Savings Account: money for medical costs with tax advantages, up to a yearly limit across all your HSAs." },
    { term: "Environment", def: "A separate set of accounts (Personal, Business…) that only its members see." },
    { term: "Shared account", def: "An account shown in another environment too: one register and balance seen in both." },
    { term: "Net worth", def: "Everything you have minus everything you owe." },
    { term: "Forecast", def: "Balances projected forward from today using your schedule (Reports → Looking ahead)." },
    { term: "WebDAV", def: "A standard way to store files on a server; Nextcloud speaks it. Used for backups." },
    { term: "Tailscale", def: "A private network between your own devices, so a phone away from home can reach MoneyThistle without exposing it to the internet." },
  ],
};
