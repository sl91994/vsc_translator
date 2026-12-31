package main

var s = "// not a comment"

// Acquire the lock before touching the cache.
// Otherwise writers may race.
func main() {}
