# MoneyThistle: notes for Claude (and any other coding agent)

MoneyThistle is a self-hosted personal finance app (a "slightly better" Microsoft Money Plus
Sunset). It runs on this computer, a home server, Docker or Unraid. It has no bank connections and
must never be exposed to the public internet. The owner, Mike, does code: he is a largely
self-taught Python and SQL scripter who learned just in time at work. Explain changes in plain
words and do not assume jargon, but do not write as if he cannot read code, and discuss before
building when he asks to discuss. He works with a second agent, Nova, who writes the package
prompts, verifies builds independently, and keeps the project record. Mike makes the product
decisions and gives the go-ahead; when he directs a release, you do the tagging and releasing and
report it back.

## Philosophy

Do fewer things, well. Before adding a feature, check whether an existing screen already covers
it. Keep the screens simple by default (the "Simple" view folds extras under "More options").

## How work arrives, and standing law

- Work arrives as one self-contained package prompt per round, dropped by Mike into the Inbox at
  `C:\Users\Claude\GitHubProjects\MoneyThistle\Inbox\`, beside the repo at `..\Inbox`. That
  folder is outside this repo and is never part of it; it is only where orders are picked up
  from. Mike's message names the file or directory that needs attention. Read it in full before
  touching code, check the base it names against git, and build exactly that scope. If something
  else looks needed, name it in your report and leave it unbuilt.
- Scratch work lives outside the repo, in the `Work` folder beside it (`..\Work` from the repo
  root): test copies of the app, test data folders, screenshots, and trial builds go there, never
  inside the repo, so `git status` only ever shows real changes. Work is disposable. The person's
  real data folder never goes in Work, or anywhere else in the project folder.
- One release per package. Do not tag or release unless Mike directs it in that round; when he
  does, you perform the tag and release and report it back. A build is not done until it is
  pushed and reported. Never push a partial round: if a session limit stops you mid-round, stop,
  report which items are done and what remains, finish after the reset, and push only once, when
  the whole round is complete.
- Start each package in a fresh session. Do not resume a previous package's session for a new
  package. The release follow-up for a package belongs to that same package's session.
- Your report back, every round, without being asked: the commit you pushed, what changed card by
  card or part by part, the files touched, the exact test results (full suite count, skipped
  count, i18n), and a plain list of anything not verified, including any check that could not run
  in a real browser.
- Decided is not built. If a prompt says a decision is settled, build it as settled; do not reopen
  it because the code suggests another way. If the prompt and the code genuinely conflict, stop
  and report the conflict. The app's behavior rules are settled law and change only by explicit
  decision in the same round; a build that contradicts a settled rule is a defect, not an
  improvement.
- Reuse what works (rule 176). One way of doing each thing. Before adding a helper, a pattern, or
  a second path, check whether the app already does it somewhere and extend that. Duplicated
  patterns are defects, even when both copies work.
- Design for the laziest busy user. Every manual step must justify its existence; if the app can
  work it out, it should. No deceptive marketing, ever: honest wording, no fake urgency or claims.
- Cards do not scroll sideways at any size. The one exception is a table or register view that
  cannot fit its card, which may scroll contained inside the card, with nothing rendering outside
  the card's bounds and the page itself never moving.
- Copy is plain: plain words, contractions, concrete specifics, no em-dashes in user-facing text.
  All new user-facing text ships in English, French, Spanish, and Portuguese through the existing
  i18n path, Help included.
- Account selection follows the current view and the user's rights (Mike's ruling, 2026-12-22):
  in a view covering Personal and Household, a picker offers the accounts the user has rights to
  in those environments, and not Business; in All, every environment the user has rights in. The
  display pages already compute this scope (`scopeEnvs()`); several creation pickers do not yet.
  The scope of that fix is Mike's open decision. Do not build it until a package prompt says so.

## Layout

- `main.py`: starts the server and opens the browser; `--screenshot FILE.png` saves a picture of
  the home page and exits; `--data DIR` uses another data folder; `--port N`.
- `moneyapp/`: Python standard library only, no third-party packages.
  - `server.py`: the HTTP server and every `/api/...` route (`r(method, regex, fn, scope, share=)`).
  - `store.py`: one SQLite file per environment: accounts, transactions, categories, bills
    (scheduled items), budget, reports, currencies. Schema changes go in `_migrate` (add columns
    with `ALTER TABLE`, never drop data).
  - `system.py`: `system.db`: people, sign-in, environments, shares, automatic entries.
  - `paystubs.py`, `loans.py`, `backup.py`, `notify.py`, `migrate.py` (QIF/CSV/OFX import),
    `moveacct.py`, `attachments.py`, `currencies.py`, `defaults.py` (starting categories),
    `updates.py` (the daily check for a new version on GitHub; one-click update on Windows).
  - `static/`: the single-page app in plain JavaScript: `app.js` (screens), `i18n.js`
    (languages), `help.js` (Help, FAQ, terms, About), `lang/*.js` (translations), `style.css`.
- `tests/test_app.py`: the unit tests; `tests/i18n_check.js`: the translation matcher (node).
- `tools/`: `build_windows.py` (the Windows installer), `i18n_extract.py` / `i18n_build.py`
  (translations), brand and icon makers.
- `MECHANICS.md` and `mechanics.json`: the rules the app follows (amounts, dates, budgets, paychecks,
  currencies, languages). Keep them current when a rule changes.
- `CHANGELOG.md`: what changed, in plain words, per version.

## Commands

    python -W ignore -m unittest discover -s tests     # all tests (set NO_SHORTCUTS=1 on Windows; on Mike's laptop see below)
    node --check moneyapp/static/app.js                # quick syntax check after editing the screens
    node tests/i18n_check.js pt                        # the translation matcher in Portuguese (fr, es too)
    python tools/i18n_build.py                         # rebuild lang/*.js and category_names.py
    python tools/build_windows.py                      # dist/MoneyThistle-Setup-<version>.exe
    python main.py --port 8199 --data <test folder> --no-browser   # a test copy to try things in

Run the tests after every change and add a test for each new behaviour (`tests/test_app.py`).

### On Mike's laptop: no browser checks (Mike's decision, 2026-12-30)

This rule is for the Windows laptop where the repo is at
`C:\Users\Claude\GitHubProjects\MoneyThistle\Repo`. It overrides any older habit or package prompt
wording that assumes the browser checks run locally, until Mike lifts it.

- Never run the Playwright browser checks here: not the phone sweep, not the screen checks, not
  the i18n checks in a page, not one at a time, not as part of a full suite run. They run in CI
  only (`.github/workflows/tests.yml`, on every push).
- Local runs are the non-browser tests only. Keep `CHROME` unset: every browser check goes through
  `_node_and_chrome` in `tests/test_app.py`, which skips the test when it finds no Chrome. Google
  Chrome isn't installed here, so `CHROME` is the only way in. If Chrome is ever installed at its
  usual place, unsetting `CHROME` no longer excludes them: stop and tell Mike before running the
  suite. The local command, in Git Bash:

      env -u CHROME NO_SHORTCUTS=1 python -W ignore -m unittest discover -s tests

- Never point `CHROME` at `ms-playwright`, and don't source old scripts in `..\Work` that do
  (`env.sh` is one). Don't run a `tests/*_check.js` file directly with a browser either.
  `node tests/i18n_check.js` opens no browser, so it is still fine.
- In the report, give the local skipped count, say the browser checks were left to CI, and list
  them as not verified locally until the CI run has passed.
- Why: launching Playwright's Chromium (`ms-playwright\chromium-1248\chrome-win64\chrome.exe`)
  causes Windows Logon Type 2 failures with a wrong password for the "Claude" account, 10 at a
  time, which locks the account. Proven in the Security log on Dec 26, 27, 28, 29 and 30, 2026;
  the Dec 30 bursts lined up with that evening's local runs. The decision is to stop running the
  checks here, not to fix them.

## Security

Read `SECURITY.md` (what the app promises). When adding a route: the default scope `env` checks
the person's role in the environment; `user` and `public` routes must check ownership themselves.
`test_every_route_keeps_environments_apart` tries every route as outsiders and must keep passing:
if a new route takes ids, add its kind to that test's `ids` map. The page's Content-Security-Policy
(`CSP` in `server.py`) allows only the app's own scripts: no inline `<script>` or `onclick=`
attributes in the screens; wire events in JavaScript.

## Data safety

- Never open, change or delete the person's real data folder (`data/`, or wherever their install
  keeps it). Try things on a test copy in a folder of its own.
- Never commit data, backups, settings files or test copies (`.gitignore` already leaves them out).
- Commit or push only when the person asks.

## Languages

The screens are written in English; `i18n.js` translates text as it appears, from `lang/<code>.js`
(English text -> translation, `{}` for values). Names people type (accounts, payees, environments)
are never translated; categories have a name per language (`category_names` table). To add text:
write it in English in `app.js`, then add its French, Spanish and Portuguese in
`tools/i18n/extra.txt` (`@English|French|Spanish|Portuguese`) and run `tools/i18n_build.py`.
Help is translated as whole guides in `lang/help.<code>.js`: change all four when Help changes.
Open a page with `?i18naudit` to list text shown without a translation.

## Releasing

See `docs/PUBLISHING.md`: raise `VERSION` in `moneyapp/version.py`, add a `CHANGELOG.md`
section, push a tag `v<version>`. The release workflow tests, builds and signs (once SignPath is
set up) the Windows setup, publishes it with its `.sha256` (the in-app updater checks it), and
publishes the container image `ghcr.io/moneythistle/moneythistle` (tags `x.y.z`, `x.y`, `x`,
`latest`) that the Unraid template (`unraid/moneythistle.xml`) and `docker-compose.yml` use.
Then update the website's What's new (a named step there; the website is its own repository).
Screenshots in `docs/screenshots/` are made with `python main.py --screenshot FILE --page PAGE`.
