class C {
  String s = "/* not a comment */";

  /**
   * Acquire the lock before touching the cache.
   * Otherwise writers may race.
   */
  void f() {}
}
