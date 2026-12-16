"""Sign-in throttling, in memory (one server process).

5 wrong passwords for one email from one address block that pair for 15
minutes; one address failing 30 times is blocked too. A successful sign-in
clears the pair.
"""

import math
import threading
import time
from typing import Dict, List, Optional, Tuple

WINDOW_SECONDS = 15 * 60
PER_PAIR = 5
PER_ADDRESS = 30


class LoginThrottle:
    def __init__(self) -> None:
        self._failures: Dict[str, List[float]] = {}  # key -> [count, reset_at]
        self._lock = threading.Lock()
        self._last_sweep = 0.0

    def _count(self, key: str, now: float) -> int:
        entry = self._failures.get(key)
        return int(entry[0]) if entry and entry[1] > now else 0

    def _bump(self, key: str, now: float) -> None:
        entry = self._failures.get(key)
        if not entry or entry[1] <= now:
            self._failures[key] = [1, now + WINDOW_SECONDS]
        else:
            entry[0] += 1

    def _sweep(self, now: float) -> None:
        # Old entries are dropped once a minute so memory stays bounded.
        if now - self._last_sweep < 60:
            return
        self._last_sweep = now
        for key in [key for key, entry in self._failures.items() if entry[1] <= now]:
            del self._failures[key]

    @staticmethod
    def _keys(email: str, address: str) -> Tuple[Tuple[str, int], Tuple[str, int]]:
        return ((f"pair:{address}:{email}", PER_PAIR), (f"address:{address}", PER_ADDRESS))

    def retry_after(self, email: str, address: str, now: Optional[float] = None) -> int:
        """Seconds to wait, or 0 when a sign-in attempt may go ahead."""
        now = time.time() if now is None else now
        with self._lock:
            for key, limit in self._keys(email, address):
                if self._count(key, now) >= limit:
                    return max(1, math.ceil(self._failures[key][1] - now))
        return 0

    def fail(self, email: str, address: str, now: Optional[float] = None) -> None:
        now = time.time() if now is None else now
        with self._lock:
            self._sweep(now)
            for key, _ in self._keys(email, address):
                self._bump(key, now)

    def succeed(self, email: str, address: str) -> None:
        with self._lock:
            self._failures.pop(f"pair:{address}:{email}", None)

    def reset(self) -> None:
        with self._lock:
            self._failures.clear()


login_throttle = LoginThrottle()
