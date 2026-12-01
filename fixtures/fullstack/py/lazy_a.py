# Deliberate loop with lazy_b.py, broken at load time by a function-level import in lazy_b.
from .lazy_b import ping


def pong():
    return "pong:" + ping()
