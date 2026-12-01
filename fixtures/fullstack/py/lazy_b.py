def ping():
    from .lazy_a import pong  # lazy import: avoids a load-time cycle

    return pong.__name__
