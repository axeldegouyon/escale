// Package clock reads the time from the operating system, for the
// domain.Clock port. Tests use internal/testutil/fakeclock instead.
package clock

import (
	"time"

	"github.com/axeldegouyon/escale/internal/domain"
)

// System is the clock of the operating system.
type System struct{}

// The compiler checks that System implements the domain port.
var _ domain.Clock = System{}

// Now returns the current time of the operating system.
func (System) Now() time.Time {
	return time.Now()
}
