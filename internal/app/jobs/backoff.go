package jobs

import "time"

// Backoff spaces the tries of a failing job: the wait doubles after each
// failed try, from Base up to Max, so a dependency that is down for a while
// is not flooded and a short outage costs little delay.
type Backoff struct {
	// Base is the wait after the first failed try.
	Base time.Duration
	// Max caps the wait.
	Max time.Duration
}

// DefaultBackoff waits 30 s after the first failed try, then 1 min, 2 min
// and so on up to 1 h. With domain.DefaultJobMaxAttempts tries, a job fails
// for good about an hour after its first try.
var DefaultBackoff = Backoff{Base: 30 * time.Second, Max: time.Hour}

// Delay returns the wait before the next try after the given failed one.
//
// attempt is the number of the try that failed, from 1. It returns
// Base × 2^(attempt-1), capped at Max; Base for an attempt below 1.
func (b Backoff) Delay(attempt int) time.Duration {
	delay := b.Base
	// Doubling step by step cannot overflow: it stops once the cap is reached.
	for i := 1; i < attempt && delay < b.Max; i++ {
		delay *= 2
	}
	return min(delay, b.Max)
}
