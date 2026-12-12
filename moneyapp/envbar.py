"""The environment bar as a visibility selector (Mike's rulings, 2026-12-10; Space idea 16).

The bar no longer holds "the one environment I am in": it selects what is visible. Its selection is
exactly one thing at a time:

- a single environment ("e:<id>"), with all of its accounts;
- a single account shared directly with the person ("s:<share id>");
- a saved view ("v:<id>"), a named set of environments and shared accounts, or the built-in "all",
  which always means every environment and shared account the person has (added later or not) and
  can't be changed or deleted.

Several entries are visible together only through a view. The state is per person (kept with their
settings, never with any money data): the selection, their views (in their order) and one favorite
(any level, never "all"), which a new session opens on ("all" when nothing is starred). At the
upgrade, a person's selection starts as the environment they were in, starred as their favorite, so
everything opens and adds up exactly as before.

Pure functions over a state dict; the server stores the result.
"""

import re

from .store import ApiError

ALL = "all"
NAME_MAX = 40


def empty():
    return {"init": False, "sess": "", "sel": ALL, "views": [], "fav": None, "eorder": [], "sorder": []}


def _ids(seq):
    """A list of whole-number ids, each once (the person's order for environments or shared accounts)."""
    out = []
    for x in seq if isinstance(seq, list) else []:
        if isinstance(x, (int, str)) and str(x).isdigit() and int(x) not in out:
            out.append(int(x))
    return out[:500]


def clean(state):
    """A state as stored, with anything malformed dropped (never raises)."""
    s = empty()
    if not isinstance(state, dict):
        return s
    s["init"] = bool(state.get("init"))
    s["eorder"], s["sorder"] = _ids(state.get("eorder")), _ids(state.get("sorder"))
    sess = state.get("sess")
    if isinstance(sess, str) and re.fullmatch(r"[0-9a-f]{1,32}", sess):
        s["sess"] = sess
    views, names = [], set()
    for v in state.get("views") or []:
        if not isinstance(v, dict) or not re.fullmatch(r"[a-z0-9]{1,12}", str(v.get("id") or "")):
            continue
        name = str(v.get("name") or "").strip()[:NAME_MAX]
        if not name or name.lower() in names:
            continue
        members = [m for m in (v.get("members") or []) if isinstance(m, str) and re.fullmatch(r"[es]:\d{1,9}", m)]
        views.append({"id": v["id"], "name": name, "members": list(dict.fromkeys(members))})
        names.add(name.lower())
    s["views"] = views
    sel = state.get("sel")
    s["sel"] = sel if isinstance(sel, str) and (sel == ALL or re.fullmatch(r"[esv]:[a-z0-9]{1,12}", sel)) else ALL
    fav = state.get("fav")
    s["fav"] = fav if isinstance(fav, str) and re.fullmatch(r"[esv]:[a-z0-9]{1,12}", fav) else None
    return s


def entries(env_ids, share_ids):
    """Every entry the person has right now: their environments, then the accounts shared directly
    with them."""
    return [f"e:{e}" for e in env_ids] + [f"s:{s}" for s in share_ids]


def view_of(state, key):
    vid = key[2:] if isinstance(key, str) and key.startswith("v:") else None
    return next((v for v in state["views"] if v["id"] == vid), None) if vid else None


def resolve(state, env_ids, share_ids, sel=None):
    """What the selection shows now. Entries that are gone (an environment deleted, a share revoked)
    are skipped without touching the stored view; a view left with nothing, or a selection that's gone,
    falls back to All. The favorite clears when its target is gone. Returns (state, resolved).
    `sel`: a browser tab's own selection (Mike's ruling, 2026-12-11: the defaults follow the tab), shown
    instead of the remembered one and never stored by this."""
    s = clean(state)
    have = entries(env_ids, share_ids)
    ok = set(have)
    if sel is not None:
        sel = str(sel)
        s = dict(s, sel=sel if sel == ALL or re.fullmatch(r"[esv]:[a-z0-9]{1,12}", sel) else ALL)
    sel = s["sel"]
    if sel == ALL:
        members = list(have)
    elif sel.startswith("v:"):
        v = view_of(s, sel)
        members = [m for m in v["members"] if m in ok] if v else []
    else:
        members = [sel] if sel in ok else []
    if not members:
        s["sel"], members = ALL, list(have)
    fav = s["fav"]
    if fav and not ((fav.startswith("v:") and view_of(s, fav)) or fav in ok):
        s["fav"] = None
    return s, {"sel": s["sel"], "members": members,
               "envs": [int(m[2:]) for m in members if m.startswith("e:")],
               "shares": [int(m[2:]) for m in members if m.startswith("s:")]}


def _name(state, name, skip=None):
    n = str(name or "").strip()
    if not n:
        raise ApiError("Give the view a name", field="name")
    if len(n) > NAME_MAX:
        raise ApiError(f"Keep the name to {NAME_MAX} characters", field="name")
    if n.lower() == ALL or any(v["name"].lower() == n.lower() and v["id"] != skip for v in state["views"]):
        raise ApiError("You already have a view with that name", field="name")
    return n


def apply(state, op, data, env_ids, share_ids, new_id):
    """One change to the state (`op`), checked. Returns the new state. data["sel"]: the browser tab's
    own selection (a new view starts with what that tab has in view)."""
    s, now = resolve(state, env_ids, share_ids)
    if data and data.get("sel") is not None:
        now = resolve(state, env_ids, share_ids, data.get("sel"))[1]
    ok = set(entries(env_ids, share_ids))
    data = data or {}
    if op == "init":   # (the upgrade: the environment they were in, selected and starred)
        if not s["init"]:
            e = data.get("env")
            key = f"e:{int(e)}" if str(e or "").isdigit() and f"e:{int(e)}" in ok else None
            s.update(init=True, sel=key or ALL, fav=key)
        return s
    if op == "session":   # (a new session opens on the favorite, else on All)
        s["sel"] = s["fav"] or ALL
        return resolve(s, env_ids, share_ids)[0]
    if op == "select":
        key = str(data.get("key") or "")
        if key != ALL and key not in ok and not view_of(s, key):
            raise ApiError("That isn't there any more", 404)
        s["sel"] = key
        return s
    if op == "create":
        name = _name(s, data.get("name"))
        vid = new_id
        s["views"].append({"id": vid, "name": name, "members": list(now["members"])})
        s["sel"] = f"v:{vid}"
        return s
    v = view_of(s, "v:" + str(data.get("view") or ""))   # (a view by its id)
    if op == "star":
        key = str(data.get("key") or "")
        if key == ALL:
            raise ApiError("All is where you start when nothing is starred: it isn't starred itself")
        if key not in ok and not view_of(s, key):
            raise ApiError("That isn't there any more", 404)
        s["fav"] = None if s["fav"] == key else key
        return s
    if op == "reorder":
        # Views, environments and shared accounts each in the person's own order (Mike's ruling,
        # 2026-12-10). Grouping (own environments before shared ones, the favorite first in its line)
        # is applied where they're listed, never stored here.
        if "order" in data:
            order = [str(x) for x in data.get("order") or []]
            by = {x["id"]: x for x in s["views"]}
            s["views"] = [by[i] for i in order if i in by] + [x for x in s["views"] if x["id"] not in order]
        if "envs" in data:
            s["eorder"] = _ids(data.get("envs"))
        if "shares" in data:
            s["sorder"] = _ids(data.get("shares"))
        return s
    if data.get("view") == ALL:
        raise ApiError("All always means everything you have: it can't be changed")
    if not v:
        raise ApiError("No such view", 404)
    if op == "members":
        key, on = str(data.get("key") or ""), bool(data.get("on"))
        if key not in ok:
            raise ApiError("That isn't there any more", 404)
        members = [m for m in v["members"] if m != key] + ([key] if on else [])
        if not [m for m in members if m in ok]:
            raise ApiError("A view can't be empty", 409)
        v["members"] = [m for m in (entries(env_ids, share_ids) + v["members"]) if m in members]
        v["members"] = list(dict.fromkeys(v["members"]))
        return s
    if op == "rename":
        v["name"] = _name(s, data.get("name"), skip=v["id"])
        return s
    if op == "delete":
        s["views"] = [x for x in s["views"] if x["id"] != v["id"]]
        if s["sel"] == f"v:{v['id']}":
            s["sel"] = ALL
        if s["fav"] == f"v:{v['id']}":
            s["fav"] = None
        return s
    raise ApiError("Unknown change")
