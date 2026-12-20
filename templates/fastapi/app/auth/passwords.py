"""Password hashing with PBKDF2-HMAC-SHA256 from Python's standard library.

Stored as "pbkdf2-sha256$<iterations>$<salt base64>$<hash base64>", exactly the
format the Node starter writes, so accounts move between the two stacks and the
cost can be raised later without breaking existing accounts. Do not change this
file to store or compare passwords any other way.
"""

import base64
import binascii
import hashlib
import hmac
import secrets
import unicodedata

ITERATIONS = 600_000  # OWASP's recommendation for PBKDF2-HMAC-SHA256
KEY_BYTES = 32
SCHEME = "pbkdf2-sha256"


def _derive(password: str, salt: bytes, iterations: int, length: int) -> bytes:
    data = unicodedata.normalize("NFKC", password).encode("utf-8")
    return hashlib.pbkdf2_hmac("sha256", data, salt, iterations, dklen=length)


def _b64(data: bytes) -> str:
    return base64.b64encode(data).decode("ascii")


def hash_password(password: str) -> str:
    salt = secrets.token_bytes(16)
    digest = _derive(password, salt, ITERATIONS, KEY_BYTES)
    return "$".join([SCHEME, str(ITERATIONS), _b64(salt), _b64(digest)])


def verify_password(password: str, stored: str) -> bool:
    parts = stored.split("$")
    if len(parts) != 4:
        return False
    scheme, iterations_text, salt_text, hash_text = parts

    # Bounded so a damaged row can never make one sign-in take unbounded time.
    if scheme != SCHEME or not iterations_text.isdigit() or not salt_text or not hash_text:
        return False
    iterations = int(iterations_text)
    if iterations < 100_000 or iterations > 5_000_000:
        return False

    try:
        salt = base64.b64decode(salt_text)
        expected = base64.b64decode(hash_text)
    except (binascii.Error, ValueError):
        return False
    if len(expected) < 16 or len(expected) > 64:
        return False

    actual = _derive(password, salt, iterations, len(expected))
    # Constant time: how long it takes does not reveal where two hashes differ.
    return hmac.compare_digest(actual, expected)


# A real hash to compare against when the email is unknown, so timing does not reveal which emails exist.
DUMMY_HASH = hash_password(secrets.token_urlsafe(16))
