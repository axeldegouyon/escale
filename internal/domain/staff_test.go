package domain

import (
	"errors"
	"strings"
	"testing"
	"time"
)

// US-08: each person does only what their role allows.
func TestAuthorizeFollowsTheRole(t *testing.T) {
	admin := StaffPrincipal{StaffID: "a", Role: RoleAdmin}
	agent := StaffPrincipal{StaffID: "b", Role: RoleAgent}
	unknown := StaffPrincipal{StaffID: "c", Role: "owner"}

	if err := Authorize(admin, PermissionManageStaff); err != nil {
		t.Errorf("Authorize(admin) = %v, want nil", err)
	}
	for name, principal := range map[string]StaffPrincipal{"agent": agent, "unknown role": unknown} {
		if err := Authorize(principal, PermissionManageStaff); !errors.Is(err, ErrForbidden) {
			t.Errorf("Authorize(%s) = %v, want ErrForbidden", name, err)
		}
	}
}

func TestParseRole(t *testing.T) {
	for _, s := range []string{"admin", "agent"} {
		if role, err := ParseRole(s); err != nil || string(role) != s {
			t.Errorf("ParseRole(%q) = %q, %v", s, role, err)
		}
	}
	for _, s := range []string{"", "Admin", "owner"} {
		if _, err := ParseRole(s); err == nil {
			t.Errorf("ParseRole(%q) succeeded, want an error", s)
		}
	}
}

// US-08: from the fifth failure in a row, the account waits, longer each time.
func TestNextLoginAttemptWaitsFromTheFifthFailure(t *testing.T) {
	now := time.Date(2026, 12, 12, 10, 0, 0, 0, time.UTC)
	tests := []struct {
		failures int
		wait     time.Duration
	}{
		{0, 0},
		{3, 0},
		{4, time.Minute},
		{5, 2 * time.Minute},
		{6, 4 * time.Minute},
		{9, 32 * time.Minute},
		{10, time.Hour},
		{11, time.Hour},
		{1000, time.Hour},
	}
	for _, tt := range tests {
		count, lockedUntil := NextLoginAttempt(tt.failures, now)
		if count != tt.failures+1 {
			t.Errorf("NextLoginAttempt(%d) count = %d, want %d", tt.failures, count, tt.failures+1)
		}
		if tt.wait == 0 {
			if !lockedUntil.IsZero() {
				t.Errorf("NextLoginAttempt(%d) locks until %v, want no wait", tt.failures, lockedUntil)
			}
			continue
		}
		if got := lockedUntil.Sub(now); got != tt.wait {
			t.Errorf("NextLoginAttempt(%d) wait = %v, want %v", tt.failures, got, tt.wait)
		}
	}
}

func TestLoginWait(t *testing.T) {
	now := time.Date(2026, 12, 12, 10, 0, 0, 0, time.UTC)
	staff := StaffUser{LockedUntil: now.Add(90 * time.Second)}

	if got := staff.LoginWait(now); got != 90*time.Second {
		t.Errorf("LoginWait() = %v, want 1m30s", got)
	}
	if got := staff.LoginWait(now.Add(2 * time.Minute)); got != 0 {
		t.Errorf("LoginWait() after the wait = %v, want 0", got)
	}
	if got := (StaffUser{}).LoginWait(now); got != 0 {
		t.Errorf("LoginWait() without a wait = %v, want 0", got)
	}
}

func TestCanSignIn(t *testing.T) {
	tests := []struct {
		name  string
		staff StaffUser
		want  bool
	}{
		{"active with a password", StaffUser{Active: true, PasswordHash: "h"}, true},
		{"waiting for the invitation", StaffUser{Active: true}, false},
		{"deactivated", StaffUser{PasswordHash: "h"}, false},
	}
	for _, tt := range tests {
		if got := tt.staff.CanSignIn(); got != tt.want {
			t.Errorf("%s: CanSignIn() = %v, want %v", tt.name, got, tt.want)
		}
	}
}

func TestNormalizeEmail(t *testing.T) {
	if got, err := NormalizeEmail("  Ana.Martin@Example.COM "); err != nil || got != "ana.martin@example.com" {
		t.Errorf("NormalizeEmail() = %q, %v, want ana.martin@example.com", got, err)
	}
	long := strings.Repeat("a", MaxEmailLength-len("@example.com")+1) + "@example.com"
	for _, s := range []string{"", "ana", "Ana <ana@example.com>", "ana@example.com, bob@example.com", long} {
		if _, err := NormalizeEmail(s); err == nil {
			t.Errorf("NormalizeEmail(%q) succeeded, want an error", s)
		} else if s != "" && strings.Contains(err.Error(), s) {
			t.Errorf("NormalizeEmail() error quotes the input: %v", err)
		}
	}
}

func TestNormalizeStaffName(t *testing.T) {
	if got, err := NormalizeStaffName("  Ana Martín "); err != nil || got != "Ana Martín" {
		t.Errorf("NormalizeStaffName() = %q, %v", got, err)
	}
	if _, err := NormalizeStaffName(strings.Repeat("é", MaxStaffNameLength)); err != nil {
		t.Errorf("NormalizeStaffName(longest) = %v, want nil", err)
	}
	for _, s := range []string{"", "   ", strings.Repeat("a", MaxStaffNameLength+1), "Ana\nMartin"} {
		if _, err := NormalizeStaffName(s); err == nil {
			t.Errorf("NormalizeStaffName(%q) succeeded, want an error", s)
		}
	}
}

func TestCheckPassword(t *testing.T) {
	for _, s := range []string{strings.Repeat("é", MinPasswordLength), strings.Repeat("a", MaxPasswordLength)} {
		if err := CheckPassword(s); err != nil {
			t.Errorf("CheckPassword(%d characters) = %v, want nil", len([]rune(s)), err)
		}
	}
	for _, s := range []string{"", strings.Repeat("a", MinPasswordLength-1), strings.Repeat("a", MaxPasswordLength+1), strings.Repeat("\xff", MinPasswordLength)} {
		if err := CheckPassword(s); err == nil {
			t.Errorf("CheckPassword(%q) succeeded, want an error", s)
		}
	}
}

func TestParseLanguage(t *testing.T) {
	if got, err := ParseLanguage("fr"); err != nil || got != "fr" {
		t.Errorf("ParseLanguage(fr) = %q, %v", got, err)
	}
	for _, s := range []string{"", "FR", "de", "eng"} {
		if _, err := ParseLanguage(s); err == nil {
			t.Errorf("ParseLanguage(%q) succeeded, want an error", s)
		}
	}
}

func TestRetryAfterErrorIsTooManyRequests(t *testing.T) {
	var err error = &RetryAfterError{Wait: time.Minute}

	if !errors.Is(err, ErrTooManyRequests) {
		t.Error("errors.Is(RetryAfterError, ErrTooManyRequests) = false")
	}
	var retry *RetryAfterError
	if !errors.As(err, &retry) || retry.Wait != time.Minute {
		t.Errorf("errors.As() did not recover the wait: %v", err)
	}
}
