class C {
    const string S = "// not a comment";

    /// <summary>
    /// Acquire the lock before touching the cache.
    /// Otherwise writers may race.
    /// </summary>
    void F() {}
}
