const char *s = "/* not a comment */";

/* Acquire the lock before touching the cache.
   Otherwise writers may race. */
int main(void) { return 0; }
