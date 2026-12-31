let
  s = "# not a comment";
in
# Acquire the lock before touching the cache.
# Otherwise writers may race.
s
