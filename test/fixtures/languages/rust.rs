const S: &str = "// not a comment";

/// Acquire the lock before touching the cache.
/// Otherwise writers may race.
fn f() {}
