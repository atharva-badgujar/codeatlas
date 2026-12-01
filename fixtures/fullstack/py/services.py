# Planted: circular import with jobs.py (services imports jobs, jobs imports services).
from .jobs import start


def compute_total(values):
    return sum(values)


def restart_all():
    return start("all", 0)


# Planted: nothing calls or references this function.
def unused_py():
    return 1
