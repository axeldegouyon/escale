// Package fakeclock provides a domain.Clock that only moves when a test moves
// it, so tests check times exactly and never sleep.
package fakeclock

import (
	"sync"
	"time"
)

// Clock is a clock set by the test. It is safe for concurrent use.
type Clock struct {
	mu  sync.Mutex
	now time.Time
}

// New returns a clock that reads start until it is moved. start is rounded
// down to the microsecond, the precision of PostgreSQL's timestamptz, so
// times read back from the database compare equal.
func New(start time.Time) *Clock {
	return &Clock{now: start.UTC().Truncate(time.Microsecond)}
}

// Now returns the time the clock is set to.
func (c *Clock) Now() time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.now
}

// Advance moves the clock forward by d.
func (c *Clock) Advance(d time.Duration) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.now = c.now.Add(d)
}
