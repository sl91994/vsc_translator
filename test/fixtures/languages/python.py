url = "# not a comment"


def f():
    """Acquire the lock before touching the cache.
    Otherwise writers may race.
    """
    return url
