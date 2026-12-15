"""The common-password list's lifecycle (finding 87). The installed app never uses the network for
it; this tool runs where there is network: on the release machines and in the monthly refresh.

    python tools/blocklist.py verify      # offline: the bundled file's header matches its entries
    python tools/blocklist.py check       # release time: the bundled list against the source's latest
    python tools/blocklist.py refresh     # rewrite the bundled list from the source's latest
                                          # (only when its entries changed)

The source is pinned: a file in a git repository, at a commit (`source-version` in the header), so
any build can be checked against exactly what it shipped. `check` and `refresh` look up the newest
commit that changed that file and compare its entries, normalised (trimmed, lower case, no
duplicates or blanks, sorted), with the bundled ones.

`check` passes silently when they're identical. When they differ it stops (exit 1) with the size of
the change, unless the list is refreshed (run `refresh`, commit, check again) or an override is
recorded in tools/blocklist_override.json for exactly this difference:

    {"upstream_sha256": "<the source's normalised entries hash, printed by check>",
     "reason": "why this release ships the older list"}

An override names the source's list it was written for, so it can't quietly cover a later change.
--upstream-file compares with a local copy of the source's file instead of downloading (tests).
"""
import argparse
import datetime as dt
import hashlib
import json
import os
import sys
import urllib.request

HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, HERE)
from moneyapp import passwords  # noqa: E402

OVERRIDE = os.path.join(HERE, "tools", "blocklist_override.json")
SOURCE = {
    "source-name": "NCSC top 100,000 passwords from Have I Been Pwned (UK National Cyber Security Centre), as kept in SecLists",
    "source-repo": "danielmiessler/SecLists",
    "source-path": "Passwords/Common-Credentials/100k-most-used-passwords-NCSC.txt",
}
AGENT = {"User-Agent": "MoneyThistle-release-tools"}


def _get(url):
    with urllib.request.urlopen(urllib.request.Request(url, headers=AGENT), timeout=120) as r:
        return r.read()


def latest_commit(repo, path):
    """The newest commit on the default branch that changed the source file."""
    url = f"https://api.github.com/repos/{repo}/commits?path={urllib.request.quote(path)}&per_page=1"
    return json.loads(_get(url))[0]["sha"]


def fetch_source(repo, path, commit):
    """The source file's bytes at a commit."""
    return _get(f"https://raw.githubusercontent.com/{repo}/{commit}/{path}")


def parse_source(raw):
    return passwords.normalise(raw.decode("utf-8", errors="replace").splitlines())


def verify(path=passwords.LIST_FILE):
    """Problems with a list file's header (an empty list when there are none)."""
    header, entries = passwords.read_list(path)
    out = []
    for key in ("source-name", "source-url", "source-version", "retrieved", "entries", "sha256"):
        if not header.get(key):
            out.append(f"the header has no {key}")
    if header.get("entries") and header["entries"] != str(len(entries)):
        out.append(f"the header says {header['entries']} entries; the file has {len(entries)}")
    if header.get("sha256") and header["sha256"] != passwords.entries_hash(entries):
        out.append("the header's sha256 doesn't match the entries")
    if entries != passwords.normalise(entries):
        out.append("the entries aren't normalised (trimmed, lower case, no duplicates, sorted)")
    return out


def difference(bundled, upstream):
    """What changed from the bundled entries to the source's: a summary for people."""
    b, u = set(bundled), set(upstream)
    added, removed = sorted(u - b), sorted(b - u)
    lines = [f"Bundled list: {len(bundled)} entries. Source's latest: {len(upstream)} entries.",
             f"In the source but not bundled: {len(added)}. Bundled but no longer in the source: {len(removed)}."]
    if added:
        lines.append("First added: " + ", ".join(added[:15]))
    if removed:
        lines.append("First removed: " + ", ".join(removed[:15]))
    return lines


def _summary(text):
    """Also into the GitHub Actions job summary, when there is one."""
    s = os.environ.get("GITHUB_STEP_SUMMARY")
    if s:
        with open(s, "a", encoding="utf-8") as f:
            f.write(text + "\n")


NOTE = os.path.join(HERE, "blocklist-note.md")   # (read by the release step that writes the notes)


def check(path=passwords.LIST_FILE, upstream_file=None, override_file=OVERRIDE, out=print, note_file=NOTE):
    """0 when the bundled list is current (or an override covers this exact difference), else 1."""
    problems = verify(path)
    if problems:
        out("The bundled common-password list is damaged: " + "; ".join(problems) + ".")
        return 1
    header, bundled = passwords.read_list(path)
    if upstream_file:
        with open(upstream_file, "rb") as f:
            raw, where = f.read(), upstream_file
    else:
        commit = latest_commit(header.get("source-repo", SOURCE["source-repo"]), header.get("source-path", SOURCE["source-path"]))
        raw, where = fetch_source(header.get("source-repo", SOURCE["source-repo"]), header.get("source-path", SOURCE["source-path"]), commit), f"commit {commit}"
    upstream = parse_source(raw)
    if upstream == bundled:
        return 0
    up_hash = passwords.entries_hash(upstream)
    diff = difference(bundled, upstream)
    report = ["The bundled common-password list is out of date with its source "
              f"({header.get('source-version')} bundled, retrieved {header.get('retrieved')}; source now: {where})."] + diff
    report.append(f"Source's normalised entries sha256: {up_hash}")
    for line in report:
        out(line)
    over = None
    if override_file and os.path.exists(override_file):
        with open(override_file, encoding="utf-8") as f:
            over = json.load(f)
    if over and over.get("upstream_sha256") == up_hash and (over.get("reason") or "").strip():
        note = f"Released with the older common-password list by recorded override: {over['reason'].strip()}"
        out(note)
        _summary("\n".join(["### Common-password list"] + report + [note]))
        with open(note_file, "w", encoding="utf-8") as f:
            f.write(note + "\n")
        return 0
    out("Refresh it (python tools/blocklist.py refresh, commit, check again), or record an override for this "
        "exact difference in tools/blocklist_override.json with the hash above and a reason.")
    _summary("\n".join(["### Common-password list: release stopped"] + report))
    return 1


def refresh(path=passwords.LIST_FILE, commit=None, upstream_file=None, today=None, out=print):
    """Rewrite the bundled list from the source (its newest commit, or the one given) when its
    entries changed. Returns True when the file was rewritten."""
    header, bundled = (passwords.read_list(path) if os.path.exists(path) else ({}, []))
    repo, spath = header.get("source-repo", SOURCE["source-repo"]), header.get("source-path", SOURCE["source-path"])
    if upstream_file:
        with open(upstream_file, "rb") as f:
            raw = f.read()
        commit = commit or "local file"
    else:
        commit = commit or latest_commit(repo, spath)
        raw = fetch_source(repo, spath, commit)
    entries = parse_source(raw)
    if entries == bundled and not verify(path):
        out(f"Already current ({len(entries)} entries).")
        return False
    for line in difference(bundled, entries):
        out(line)
    passwords.write_list(path, {
        "source-name": SOURCE["source-name"],
        "source-url": f"https://github.com/{repo}/blob/{commit}/{spath}",
        "source-repo": repo,
        "source-path": spath,
        "source-version": commit,
        "source-file-sha256": hashlib.sha256(raw).hexdigest(),
        "retrieved": today or dt.date.today().isoformat(),
        "normalised": "each entry trimmed and in lower case; blank lines and duplicates removed; sorted",
    }, entries)
    out(f"Written: {len(entries)} entries from {commit}.")
    return True


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("command", choices=("verify", "check", "refresh"))
    ap.add_argument("--file", default=passwords.LIST_FILE, help="the list file (default: the bundled one)")
    ap.add_argument("--upstream-file", help="compare with this local copy of the source's file")
    ap.add_argument("--commit", help="refresh: the source's commit to take (default: its newest)")
    ap.add_argument("--override-file", default=OVERRIDE)
    a = ap.parse_args(argv)
    if a.command == "verify":
        problems = verify(a.file)
        for p in problems:
            print(p)
        return 1 if problems else 0
    if a.command == "check":
        return check(a.file, a.upstream_file, a.override_file)
    refresh(a.file, a.commit, a.upstream_file)
    return 0


if __name__ == "__main__":
    sys.exit(main())
