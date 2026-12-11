package jobs

import (
	"testing"
	"time"
)

func TestBackoffDoublesUpToItsCap(t *testing.T) {
	tests := []struct {
		attempt int
		want    time.Duration
	}{
		{0, 30 * time.Second},
		{1, 30 * time.Second},
		{2, time.Minute},
		{3, 2 * time.Minute},
		{7, 32 * time.Minute},
		{8, time.Hour},
		{1000, time.Hour},
	}
	for _, tt := range tests {
		if got := DefaultBackoff.Delay(tt.attempt); got != tt.want {
			t.Errorf("Delay(%d) = %s, want %s", tt.attempt, got, tt.want)
		}
	}
}

func TestBackoffNeverOverflowsAtTheLargestCap(t *testing.T) {
	b := Backoff{Base: time.Nanosecond, Max: maxBackoff}

	if got := b.Delay(1 << 30); got != maxBackoff {
		t.Errorf("Delay(huge) = %s, want the cap %s", got, maxBackoff)
	}
}
