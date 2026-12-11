package domain

import "time"

// Clock tells the current time. Services and adapters read the time through
// it rather than from time.Now, so tests control it.
type Clock interface {
	// Now returns the current time.
	Now() time.Time
}
