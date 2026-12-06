"""Sharing on the home network only (the network lock).

"Let other devices on my network open it" listens on every network the computer joins. A
laptop taken to a library would then offer its sign-in page there. Once a person sets
their home network (Settings), sharing follows it: on that network other devices can open
MoneyThistle; anywhere else it listens on this computer only (and Tailscale, which is
encrypted and signed in), and comes back by itself at home.

Home is the ROUTER, not the network name: its hardware (MAC) address, which a router with
a default name on another street can't share. The network name is only a label to show.
When the router itself changes, sharing pauses and asks (fail closed). A copy with no home
set shares as it always did (stationary desktops and servers).

Honest limit: a hardware address can be copied by someone who knows it and sets out to;
this protects against sharing by accident on networks you don't trust.
"""

import ipaddress
import json
import os
import re
import shutil
import socket
import subprocess
import sys
import threading
import time

LOOPBACK = ("127.0.0.1", "::1")
ANY = ("0.0.0.0", "::")
TAILNET = ipaddress.ip_network("100.64.0.0/10")
TAILNET6 = ipaddress.ip_network("fd7a:115c:a1e0::/48")

AWAY = "Sharing paused, you're not on your home network"
NEW_ROUTER = ("Sharing paused, your home network's router has changed. If you replaced your router, "
              "confirm this one as home")


def norm_mac(text):
    """aa:bb:cc:dd:ee:ff from any common spelling (Windows dashes, macOS short octets)."""
    parts = re.split(r"[-:]", str(text or "").strip())
    if len(parts) != 6:
        return None
    try:
        octets = [int(p, 16) for p in parts]
    except ValueError:
        return None
    if any(o > 255 for o in octets) or all(o == 0 for o in octets) or all(o == 255 for o in octets):
        return None
    return ":".join("%02x" % o for o in octets)


# ----- reading the router (default gateway) ------------------------------------------
def parse_route_print(text):
    """Windows `route print -4 0.0.0.0`: the default route's gateway with the lowest metric."""
    best = None
    for line in text.splitlines():
        f = line.split()
        if len(f) == 5 and f[0] == "0.0.0.0" and f[1] == "0.0.0.0" and _ipv4(f[2]) and f[4].isdigit():
            if best is None or int(f[4]) < best[0]:
                best = (int(f[4]), f[2])
    return best[1] if best else None


def parse_proc_route(text):
    """Linux /proc/net/route: the default route (destination 0, gateway flag) with the lowest metric."""
    best = None
    for line in text.splitlines()[1:]:
        f = line.split()
        if len(f) < 7 or f[1] != "00000000":
            continue
        try:
            flags, gw, metric = int(f[3], 16), int(f[2], 16), int(f[6])
        except ValueError:
            continue
        if flags & 2 and gw:
            ip = socket.inet_ntoa(gw.to_bytes(4, "little"))
            if best is None or metric < best[0]:
                best = (metric, ip)
    return best[1] if best else None


def parse_bsd_route(text):
    """macOS `route -n get default`: the line "gateway: 192.168.1.1"."""
    m = re.search(r"gateway:\s*(\d+\.\d+\.\d+\.\d+)", text)
    return m.group(1) if m else None


def parse_neighbours(text, ip):
    """The hardware address next to `ip` in a neighbour table (Windows `arp -a`, macOS
    `arp -n`, Linux /proc/net/arp)."""
    for line in text.splitlines():
        if not re.search(r"(^|[\s(])" + re.escape(ip) + r"([\s)]|$)", line):
            continue
        for tok in re.findall(r"[0-9A-Fa-f]{1,2}(?:[-:][0-9A-Fa-f]{1,2}){5}", line):
            mac = norm_mac(tok)
            if mac:
                return mac
    return None


def _ipv4(s):
    try:
        return isinstance(ipaddress.ip_address(s), ipaddress.IPv4Address)
    except ValueError:
        return False


def _run(cmd, timeout=4):
    kw = {"capture_output": True, "text": True, "timeout": timeout, "errors": "replace"}
    if os.name == "nt":
        kw["creationflags"] = 0x08000000   # CREATE_NO_WINDOW: no console flashing up
    try:
        return subprocess.run(cmd, **kw).stdout or ""
    except (OSError, subprocess.SubprocessError):
        return ""


def _read(path):
    try:
        with open(path, encoding="utf-8", errors="replace") as f:
            return f.read()
    except OSError:
        return ""


def _gateway_ip():
    if os.name == "nt":
        return parse_route_print(_run(["route", "print", "-4", "0.0.0.0"]))
    if sys.platform.startswith("linux"):
        return parse_proc_route(_read("/proc/net/route"))
    return parse_bsd_route(_run(["route", "-n", "get", "default"]))


def _neighbour_table(ip):
    if os.name == "nt":
        return _run(["arp", "-a", ip])
    if sys.platform.startswith("linux"):
        return _read("/proc/net/arp")
    return _run(["arp", "-n", ip])


def gateway():
    """This computer's router right now: {"ip", "mac"}, or None when there's no network or
    the router can't be read. Nothing leaves the computer except, when the router isn't in
    the neighbour table yet, one empty packet to the router itself so it answers."""
    ip = _gateway_ip()
    if not ip:
        return None
    mac = parse_neighbours(_neighbour_table(ip), ip)
    if not mac:
        try:
            s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
            s.sendto(b"", (ip, 9))
            s.close()
        except OSError:
            pass
        time.sleep(0.3)
        mac = parse_neighbours(_neighbour_table(ip), ip)
    return {"ip": ip, "mac": mac} if mac else None


def network_name():
    """The Wi-Fi name, only as a label people recognise (never to decide anything)."""
    if os.name == "nt":
        m = re.search(r"^\s*SSID\s*:\s*(.+)$", _run(["netsh", "wlan", "show", "interfaces"]), re.M)
    elif sys.platform.startswith("linux") and shutil.which("iwgetid"):
        out = _run(["iwgetid", "-r"]).strip()
        return out[:64] or None
    else:
        return None
    return m.group(1).strip()[:64] if m else None


def is_tailnet(ip):
    try:
        a = ipaddress.ip_address(str(ip).split("%")[0])
    except ValueError:
        return False
    if getattr(a, "ipv4_mapped", None):
        a = a.ipv4_mapped
    return a in TAILNET or a in TAILNET6


def is_loopback(ip):
    try:
        a = ipaddress.ip_address(str(ip).split("%")[0])
    except ValueError:
        return False
    if getattr(a, "ipv4_mapped", None):
        a = a.ipv4_mapped
    return a.is_loopback


_ts_cache = {"at": 0.0, "ips": []}


def tailscale_addresses():
    """This computer's own Tailscale addresses (IPv4), so Tailscale keeps working while
    sharing on the local network is paused."""
    ips = []
    try:
        for info in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET):
            if is_tailnet(info[4][0]) and info[4][0] not in ips:
                ips.append(info[4][0])
    except OSError:
        pass
    if ips:
        return ips
    if time.time() - _ts_cache["at"] < 60:
        return list(_ts_cache["ips"])
    exe = shutil.which("tailscale") or next((p for p in (r"C:\Program Files\Tailscale\tailscale.exe",
                                                          "/Applications/Tailscale.app/Contents/MacOS/Tailscale")
                                             if os.path.exists(p)), None)
    found = []
    if exe:
        for line in _run([exe, "ip", "-4"], timeout=3).split():
            if is_tailnet(line.strip()):
                found.append(line.strip())
    _ts_cache.update(at=time.time(), ips=found)
    return found


# ----- the decision ------------------------------------------------------------------
def decide(saved, gw):
    """Where sharing stands, from the saved choice (network.json) and the router seen now.

    off         sharing is off: this computer only (as always)
    open        sharing on, no home set: every network (as before the lock)
    home        sharing on, this is the home router: shared
    away        sharing on, another router (or none): paused, this computer and Tailscale
    new_router  sharing on, the home router's address answers with another box: paused,
                asks to confirm the new router as home (never opens by itself)
    """
    if not saved.get("listen_lan"):
        return "off"
    home = saved.get("home") if isinstance(saved.get("home"), dict) else {}
    mac = norm_mac(home.get("mac"))
    if not mac:
        return "open"
    if gw and norm_mac(gw.get("mac")) == mac:
        return "home"
    if gw and gw.get("ip") and gw.get("ip") == home.get("ip"):
        return "new_router"
    return "away"


def shared(state):
    return state in ("open", "home")


def hosts_for(state, tailscale=()):
    """The addresses to listen on for a state: every address when shared, otherwise this
    computer (and, while paused, its Tailscale addresses)."""
    if shared(state):
        return list(ANY)
    hosts = list(LOOPBACK)
    if state in ("away", "new_router"):
        hosts += [ip for ip in tailscale if is_tailnet(ip) and ip not in hosts]
    return hosts


# ----- listening ---------------------------------------------------------------------
class Listeners:
    """The servers MoneyThistle listens with, swapped when where it should listen changes.
    The first address is required (IPv4); the rest are best effort, like the IPv6
    companion before."""

    def __init__(self, make, app, port):
        self.make, self.app, self.port = make, app, port
        self.servers = {}
        self.lock = threading.Lock()
        self.on_change = None

    def hosts(self):
        return list(self.servers)

    def _open(self, host):
        s = self.make(self.app, host, self.port)
        threading.Thread(target=s.serve_forever, daemon=True).start()
        self.servers[host] = s

    def apply(self, hosts):
        """Listen on exactly these addresses. Raises OSError when the first can't be opened
        and nothing could be opened instead."""
        hosts = list(dict.fromkeys(hosts))
        with self.lock:
            if set(hosts) == set(self.servers):
                return False
            # All closed first: a wildcard and a specific address can't share a port.
            self._close()
            first_error = None
            for i, h in enumerate(hosts):
                try:
                    self._open(h)
                except OSError as e:
                    if i == 0:
                        first_error = e
            if not self.servers:
                # Never left without a way in from this computer.
                try:
                    self._open(LOOPBACK[0])
                except OSError:
                    raise first_error or OSError("can't listen")
        if self.on_change:
            self.on_change(self.hosts())
        return True

    def _close(self):
        for s in self.servers.values():
            try:
                s.shutdown()
                s.server_close()
            except Exception:
                pass
        self.servers = {}

    def close(self):
        with self.lock:
            self._close()


class NetLock:
    """Watches the network and keeps the listeners where the Settings choice says, without a
    restart. `lookup` reads the router (gateway()); tests pass their own."""

    INTERVAL = 5

    def __init__(self, data_dir, listeners=None, lookup=gateway, tailscale=tailscale_addresses, name=network_name):
        self.data_dir = data_dir
        self.listeners = listeners
        self.lookup = lookup
        self.tailscale = tailscale
        self.name = name
        self.state = None
        self.gw = None
        self.checked = 0.0
        self.lock = threading.Lock()
        self.wake = threading.Event()
        self.stopped = threading.Event()

    def path(self):
        return os.path.join(self.data_dir, "network.json")

    def saved(self):
        try:
            with open(self.path(), encoding="utf-8") as f:
                v = json.load(f)
            return v if isinstance(v, dict) else {}
        except (OSError, ValueError):
            return {}

    def evaluate(self, apply=True):
        """Decide again from the saved choice and the router seen now; swap the listeners
        when that changes where to listen. Returns the state."""
        saved = self.saved()
        home_set = bool(saved.get("listen_lan")) and bool(norm_mac((saved.get("home") or {}).get("mac")
                                                                   if isinstance(saved.get("home"), dict) else None))
        gw = self.lookup() if home_set else None
        state = decide(saved, gw)
        with self.lock:
            self.state, self.gw, self.checked = state, gw, time.monotonic()
        if apply and self.listeners is not None:
            ts = self.tailscale() if state in ("away", "new_router") else []
            self.listeners.apply(hosts_for(state, ts))
        return state

    def current(self, max_age=1.0):
        """The state, checked again when older than max_age seconds (so a request from the
        network right after a laptop wakes somewhere new is judged on the network it's on)."""
        with self.lock:
            fresh = self.state is not None and time.monotonic() - self.checked <= max_age
            state = self.state
        if fresh:
            return state
        state = self.evaluate(apply=False)
        self.wake.set()   # let the watcher swap the listeners if needed
        return state

    def remote_allowed(self, ip):
        """Whether a request from this address may be served: always from this computer and
        Tailscale; from the network only while shared."""
        if is_loopback(ip) or is_tailnet(ip):
            return True
        return shared(self.current())

    def designate(self):
        """Make the network this computer is on now its home: records the router's hardware
        address (the network name only as a label)."""
        gw = self.lookup()
        if not gw or not norm_mac(gw.get("mac")):
            return None
        label = None
        try:
            label = self.name() if self.name else None
        except Exception:
            label = None
        return {"mac": norm_mac(gw["mac"]), "ip": gw.get("ip"), "label": label or None,
                "set_at": time.strftime("%Y-%m-%d")}

    def status(self):
        saved = self.saved()
        state = self.current(max_age=2.0)
        home = saved.get("home") if isinstance(saved.get("home"), dict) else None
        return {"state": state, "shared": shared(state),
                "home_set": bool(home and norm_mac(home.get("mac"))),
                "home_label": (home or {}).get("label") or None,
                "message": NEW_ROUTER if state == "new_router" else AWAY if state == "away" else None,
                "hosts": self.listeners.hosts() if self.listeners is not None else None}

    def run(self):
        while not self.stopped.is_set():
            self.wake.wait(self.INTERVAL)
            self.wake.clear()
            if self.stopped.is_set():
                break
            try:
                self.evaluate()
            except Exception:
                pass

    def start(self):
        threading.Thread(target=self.run, daemon=True, name="network-lock").start()

    def stop(self):
        self.stopped.set()
        self.wake.set()
