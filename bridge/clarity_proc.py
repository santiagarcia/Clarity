"""Process tree helpers shared by clarity_bridge.py and clarity_hook.py. Standard library only, no subprocess.

The bridge and the hook script must agree on which Claude Code session they belong to (review B1). Both run as
children of the same ``claude`` process: the bridge as its MCP server, the hook through Claude Code's hook
runner. The bridge records that process as its owner; the hook posts only to the bridge whose owner is one of
its own ancestors, and the bridge accepts a hook only when the posting process descends from its owner.

On Windows the process table comes from CreateToolhelp32Snapshot through ctypes, with each process's creation
time from GetProcessTimes. On Linux it comes from /proc. Elsewhere it is unavailable, and then no hook is
delivered (never a guess).

review R3. A parent id is not an identity: Windows keeps th32ParentProcessID after the parent exits and may give
that id to a new process. The walk therefore stops at a parent whose creation time is unknown or later than its
child's. review R6. An editor host such as code.exe is never accepted as owner, because every session in that
window would then share it.
"""

from __future__ import annotations

import os
from pathlib import Path

# Launchers and shells that may sit between Claude Code and the bridge. They are skipped when the owner is chosen.
SHIMS = {"python.exe", "pythonw.exe", "py.exe", "pyw.exe", "uv.exe", "uvx.exe", "cmd.exe", "conhost.exe", "bash.exe", "sh.exe",
         "powershell.exe", "pwsh.exe", "python", "python3", "uv", "uvx", "sh", "bash", "dash", "zsh"}
# Editor and desktop hosts that run many sessions at once. They are never an owner (review R6).
HOSTS = {"code.exe", "code - insiders.exe", "codium.exe", "vscodium.exe", "cursor.exe", "windsurf.exe", "devenv.exe",
         "explorer.exe", "code", "code-insiders", "codium", "cursor", "windsurf", "services.exe", "svchost.exe",
         "wininit.exe", "winlogon.exe", "system", "systemd", "init", "launchd"}
MAX_LEVELS = 64
Table = dict[int, tuple[int, str, int | None]]


def process_table() -> Table | None:
    """Map pid -> (parent pid, lower case executable name, creation time or None), or None when it cannot be read.
    Creation times are comparable only with each other (Windows FILETIME, or Linux clock ticks since boot)."""
    if os.name == "nt":
        return _table_windows()
    proc = Path("/proc")
    if not proc.is_dir():
        return None
    out: Table = {}
    for d in proc.iterdir():
        if not d.name.isdigit():
            continue
        try:
            stat = (d / "stat").read_text(encoding="utf-8", errors="replace")
        except OSError:
            continue
        head, _, tail = stat.rpartition(")")
        name = head.partition("(")[2]
        fields = tail.split()
        if len(fields) > 19 and fields[1].isdigit():
            start = int(fields[19]) if fields[19].isdigit() else None  # field 22 of stat: start time in clock ticks
            out[int(d.name)] = (int(fields[1]), name.lower(), start)
    return out or None


def _table_windows() -> Table | None:
    import ctypes
    from ctypes import wintypes

    class Entry(ctypes.Structure):
        _fields_ = [("dwSize", wintypes.DWORD), ("cntUsage", wintypes.DWORD), ("th32ProcessID", wintypes.DWORD),
                    ("th32DefaultHeapID", ctypes.c_size_t), ("th32ModuleID", wintypes.DWORD), ("cntThreads", wintypes.DWORD),
                    ("th32ParentProcessID", wintypes.DWORD), ("pcPriClassBase", ctypes.c_long), ("dwFlags", wintypes.DWORD),
                    ("szExeFile", ctypes.c_wchar * 260)]

    k32 = ctypes.WinDLL("kernel32", use_last_error=True)
    k32.CreateToolhelp32Snapshot.restype = wintypes.HANDLE
    k32.CreateToolhelp32Snapshot.argtypes = [wintypes.DWORD, wintypes.DWORD]
    k32.Process32FirstW.argtypes = [wintypes.HANDLE, ctypes.POINTER(Entry)]
    k32.Process32FirstW.restype = wintypes.BOOL
    k32.Process32NextW.argtypes = [wintypes.HANDLE, ctypes.POINTER(Entry)]
    k32.Process32NextW.restype = wintypes.BOOL
    k32.CloseHandle.argtypes = [wintypes.HANDLE]
    k32.OpenProcess.restype = wintypes.HANDLE
    k32.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
    ft = wintypes.FILETIME
    k32.GetProcessTimes.argtypes = [wintypes.HANDLE, ctypes.POINTER(ft), ctypes.POINTER(ft), ctypes.POINTER(ft), ctypes.POINTER(ft)]
    k32.GetProcessTimes.restype = wintypes.BOOL

    def created(pid: int) -> int | None:
        h = k32.OpenProcess(0x1000, False, pid)  # PROCESS_QUERY_LIMITED_INFORMATION
        if not h:
            return None
        try:
            c, e, k, u = ft(), ft(), ft(), ft()
            if not k32.GetProcessTimes(h, ctypes.byref(c), ctypes.byref(e), ctypes.byref(k), ctypes.byref(u)):
                return None
            return (c.dwHighDateTime << 32) | c.dwLowDateTime
        finally:
            k32.CloseHandle(h)

    snap = k32.CreateToolhelp32Snapshot(0x2, 0)  # TH32CS_SNAPPROCESS
    if not snap or snap == ctypes.c_void_p(-1).value:
        return None
    try:
        e = Entry()
        e.dwSize = ctypes.sizeof(Entry)
        rows: list[tuple[int, int, str]] = []
        ok = k32.Process32FirstW(snap, ctypes.byref(e))
        while ok:
            rows.append((int(e.th32ProcessID), int(e.th32ParentProcessID), e.szExeFile.lower()))
            ok = k32.Process32NextW(snap, ctypes.byref(e))
    finally:
        k32.CloseHandle(snap)
    out: Table = {pid: (ppid, name, created(pid) if pid else None) for pid, ppid, name in rows}
    return out or None


def ancestors(pid: int, table: Table) -> list[int]:
    """Live parent, grandparent ... of ``pid`` (not ``pid`` itself). Stops at a loop, at 0, before a parent that is
    no longer running, and (review R3) before a parent whose creation time is unknown or later than its child's, which
    means its id was reused by an unrelated process."""
    out: list[int] = []
    seen = {pid}
    cur = pid
    for _ in range(MAX_LEVELS):
        entry = table.get(cur)
        if entry is None:
            break
        parent = entry[0]
        if parent <= 0 or parent in seen or parent not in table:
            break
        child_t, parent_t = entry[2] if len(entry) > 2 else None, table[parent][2] if len(table[parent]) > 2 else None
        if child_t is None or parent_t is None or parent_t > child_t:
            break
        out.append(parent)
        seen.add(parent)
        cur = parent
    return out


def owner_of(pid: int, table: Table) -> tuple[int | None, str]:
    """The nearest ancestor of ``pid`` that is not a launcher or shell: the Claude Code process.
    Returns (pid, name), or (None, reason) when none fits; an editor host is refused, never used (review R6)."""
    for p in ancestors(pid, table):
        name = table[p][1]
        if name in SHIMS:
            continue
        if name in HOSTS:
            return None, f"the nearest non-shell ancestor is {name}, an editor host shared by many sessions"
        return p, name
    return None, "no Claude Code process was found among this process's ancestors"


def default_owner(table: Table | None = None) -> int | None:
    """owner_of for this process, pid only."""
    table = table if table is not None else process_table()
    return owner_of(os.getpid(), table)[0] if table else None


def name_of(pid: int, table: Table | None = None) -> str | None:
    """Executable name of ``pid``, or None."""
    table = table if table is not None else process_table()
    return table[pid][1] if table and pid in table else None


def created_at(pid: int, table: Table | None = None) -> int | None:
    """Creation time of ``pid``, or None."""
    table = table if table is not None else process_table()
    return table[pid][2] if table and pid in table else None


def pid_alive(pid: int, table: Table | None = None, created: int | None = None) -> bool:
    """True when ``pid`` is running and, if ``created`` is given, is still the process created then."""
    table = table if table is not None else process_table()
    if not table or pid not in table:
        return False
    return created is None or table[pid][2] == created


def default_run_dir() -> Path:
    """Where bridge discovery files live: outside every project folder (review B6)."""
    base = os.environ.get("LOCALAPPDATA")
    if base:
        return Path(base) / "clarity" / "run"
    return Path.home() / ".clarity" / "run"
