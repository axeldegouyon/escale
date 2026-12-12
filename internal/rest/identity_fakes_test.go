package rest

import (
	"context"
	"fmt"
	"sync"
	"time"

	"github.com/axeldegouyon/escale/internal/app/identity"
	"github.com/axeldegouyon/escale/internal/domain"
)

// Access tokens the fake identity knows.
const (
	adminToken = "admin-token"
	agentToken = "agent-token"
)

// IDs of the fake identity's members.
const (
	adminID domain.StaffID = "0193c0de-0000-7000-8000-00000000000a"
	agentID domain.StaffID = "0193c0de-0000-7000-8000-00000000000b"
)

// fakeIdentity stands in for the staff services. It authenticates two
// tokens, and authorizes with the domain's rules, so the HTTP answers to
// the services' outcomes can be checked.
type fakeIdentity struct {
	mu sync.Mutex
	// err, when set, is returned by every operation but Authenticate.
	err error
	// authErr, when set, is returned by Authenticate.
	authErr error
	// lastLogIn is the email and password of the last LogIn call.
	lastLogIn [2]string
	// listed is the page request of the last List call.
	listed domain.PageRequest
	// updated is the changes of the last Update call.
	updated identity.StaffChanges
}

// testTokensIssuedAt is when the fake's tokens were issued.
var testTokensIssuedAt = time.Date(2026, 12, 12, 10, 0, 0, 0, time.UTC)

// testTokens are the tokens the fake gives: those of a sign-in two hours
// from the end of its lifetime, whose refresh token lives no longer.
var testTokens = identity.Tokens{
	IssuedAt:         testTokensIssuedAt,
	AccessToken:      adminToken,
	AccessExpiresAt:  testTokensIssuedAt.Add(15 * time.Minute),
	RefreshToken:     "refresh-token",
	RefreshExpiresAt: testTokensIssuedAt.Add(2 * time.Hour),
}

// testStaff is the account the fake returns.
var testStaff = domain.StaffUser{
	ID: adminID, Email: "ana@example.com", Name: "Ana", Role: domain.RoleAdmin, Language: "en", Active: true,
	PasswordHash: "secret-hash", CreatedAt: time.Date(2026, 12, 12, 10, 0, 0, 0, time.UTC),
}

// Authenticate stands in for the method of the same name of the port, on the fake's state.
func (f *fakeIdentity) Authenticate(_ context.Context, token string) (domain.StaffPrincipal, error) {
	if f.authErr != nil {
		return domain.StaffPrincipal{}, f.authErr
	}
	switch token {
	case adminToken:
		return domain.StaffPrincipal{StaffID: adminID, Role: domain.RoleAdmin, Family: "f1"}, nil
	case agentToken:
		return domain.StaffPrincipal{StaffID: agentID, Role: domain.RoleAgent, Family: "f2"}, nil
	}
	return domain.StaffPrincipal{}, fmt.Errorf("unknown token: %w", domain.ErrUnauthenticated)
}

// LogIn stands in for the method of the same name of the port, on the fake's state.
func (f *fakeIdentity) LogIn(_ context.Context, email, password string) (identity.Tokens, error) {
	f.mu.Lock()
	f.lastLogIn = [2]string{email, password}
	f.mu.Unlock()
	return testTokens, f.err
}

// Refresh stands in for the method of the same name of the port, on the fake's state.
func (f *fakeIdentity) Refresh(context.Context, string) (identity.Tokens, error) {
	return testTokens, f.err
}

// LogOut stands in for the method of the same name of the port, on the fake's state.
func (f *fakeIdentity) LogOut(context.Context, string) error {
	return f.err
}

// ChangePassword stands in for the method of the same name of the port, on the fake's state.
func (f *fakeIdentity) ChangePassword(context.Context, domain.StaffPrincipal, string, string) (identity.Tokens, error) {
	return testTokens, f.err
}

// AcceptInvitation stands in for the method of the same name of the port, on the fake's state.
func (f *fakeIdentity) AcceptInvitation(context.Context, string, string) (domain.StaffUser, error) {
	return testStaff, f.err
}

// Profile stands in for the method of the same name of the port, on the fake's state.
func (f *fakeIdentity) Profile(_ context.Context, principal domain.StaffPrincipal) (domain.StaffUser, error) {
	staff := testStaff
	staff.ID, staff.Role = principal.StaffID, principal.Role
	return staff, f.err
}

// List stands in for the method of the same name of the port, on the fake's state.
func (f *fakeIdentity) List(_ context.Context, principal domain.StaffPrincipal, page domain.PageRequest) (domain.Page[domain.StaffUser], error) {
	if err := domain.Authorize(principal, domain.PermissionManageStaff); err != nil {
		return domain.Page[domain.StaffUser]{}, err
	}
	f.mu.Lock()
	f.listed = page
	f.mu.Unlock()
	return domain.Page[domain.StaffUser]{Items: []domain.StaffUser{testStaff}, Next: "next"}, f.err
}

// Create stands in for the method of the same name of the port, on the fake's state.
func (f *fakeIdentity) Create(_ context.Context, principal domain.StaffPrincipal, _ identity.NewStaff) (domain.StaffUser, identity.Link, error) {
	if err := domain.Authorize(principal, domain.PermissionManageStaff); err != nil {
		return domain.StaffUser{}, identity.Link{}, err
	}
	return testStaff, identity.Link{Token: "link-token", ExpiresAt: testStaff.CreatedAt}, f.err
}

// Update stands in for the method of the same name of the port, on the fake's state.
func (f *fakeIdentity) Update(_ context.Context, principal domain.StaffPrincipal, _ domain.StaffID, changes identity.StaffChanges) (domain.StaffUser, error) {
	if err := domain.Authorize(principal, domain.PermissionManageStaff); err != nil {
		return domain.StaffUser{}, err
	}
	f.mu.Lock()
	f.updated = changes
	f.mu.Unlock()
	return testStaff, f.err
}

// IssueInvitation stands in for the method of the same name of the port, on the fake's state.
func (f *fakeIdentity) IssueInvitation(_ context.Context, principal domain.StaffPrincipal, _ domain.StaffID) (identity.Link, error) {
	if err := domain.Authorize(principal, domain.PermissionManageStaff); err != nil {
		return identity.Link{}, err
	}
	return identity.Link{Token: "link-token", ExpiresAt: testStaff.CreatedAt}, f.err
}
