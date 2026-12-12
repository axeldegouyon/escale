package rest

import (
	"context"

	"github.com/google/uuid"
	openapi_types "github.com/oapi-codegen/runtime/types"

	"github.com/axeldegouyon/escale/internal/app/identity"
	"github.com/axeldegouyon/escale/internal/domain"
)

// StaffSessions signs staff members in and out (US-08).
type StaffSessions interface {
	StaffAuthenticator
	// LogIn signs a member in with their email and password.
	LogIn(ctx context.Context, email, password string) (identity.Tokens, error)
	// Refresh exchanges a refresh token for new tokens.
	Refresh(ctx context.Context, refreshToken string) (identity.Tokens, error)
	// LogOut ends the sign-in of a refresh token.
	LogOut(ctx context.Context, refreshToken string) error
	// ChangePassword replaces the signed-in member's password.
	ChangePassword(ctx context.Context, principal domain.StaffPrincipal, current, next string) (identity.Tokens, error)
}

// StaffAccounts manages the staff accounts (US-08).
type StaffAccounts interface {
	// AcceptInvitation sets a password from a setup or invitation link.
	AcceptInvitation(ctx context.Context, token, password string) (domain.StaffUser, error)
	// Profile returns the signed-in member's account.
	Profile(ctx context.Context, principal domain.StaffPrincipal) (domain.StaffUser, error)
	// List returns a page of the accounts.
	List(ctx context.Context, principal domain.StaffPrincipal, page domain.PageRequest) (domain.Page[domain.StaffUser], error)
	// Create adds an account and returns its invitation link.
	Create(ctx context.Context, principal domain.StaffPrincipal, input identity.NewStaff) (domain.StaffUser, identity.Link, error)
	// Update changes an account.
	Update(ctx context.Context, principal domain.StaffPrincipal, id domain.StaffID, changes identity.StaffChanges) (domain.StaffUser, error)
	// IssueInvitation returns a new invitation link for an account.
	IssueInvitation(ctx context.Context, principal domain.StaffPrincipal, id domain.StaffID) (identity.Link, error)
}

// AuthHandler serves the staff sign-in operations: sign in, refresh, sign
// out, set a password from a link, read one's account, change one's
// password. Every rule lives in the services; the handler translates.
type AuthHandler struct {
	sessions StaffSessions
	accounts StaffAccounts
}

// NewAuthHandler returns the handler of the staff sign-in operations.
func NewAuthHandler(sessions StaffSessions, accounts StaffAccounts) *AuthHandler {
	return &AuthHandler{sessions: sessions, accounts: accounts}
}

// CreateStaffSession signs a staff member in.
//
// It returns 201 with the tokens, or the service's error, answered by the
// error responder: 401, 429 with Retry-After, or 503.
func (h *AuthHandler) CreateStaffSession(ctx context.Context, request CreateStaffSessionRequestObject) (CreateStaffSessionResponseObject, error) {
	tokens, err := h.sessions.LogIn(ctx, request.Body.Email, request.Body.Password)
	if err != nil {
		return nil, err
	}
	return CreateStaffSession201JSONResponse(staffTokens(tokens)), nil
}

// RefreshStaffSession exchanges a refresh token for new tokens.
//
// It returns 200 with the tokens, or the service's error (401).
func (h *AuthHandler) RefreshStaffSession(ctx context.Context, request RefreshStaffSessionRequestObject) (RefreshStaffSessionResponseObject, error) {
	tokens, err := h.sessions.Refresh(ctx, request.Body.RefreshToken)
	if err != nil {
		return nil, err
	}
	return RefreshStaffSession200JSONResponse(staffTokens(tokens)), nil
}

// RevokeStaffSession signs out the sign-in of a refresh token.
//
// It returns 204, or the error of the storage.
func (h *AuthHandler) RevokeStaffSession(ctx context.Context, request RevokeStaffSessionRequestObject) (RevokeStaffSessionResponseObject, error) {
	if err := h.sessions.LogOut(ctx, request.Body.RefreshToken); err != nil {
		return nil, err
	}
	return RevokeStaffSession204Response{}, nil
}

// AcceptStaffInvitation sets a password from a setup or invitation link.
//
// It returns 200 with the account, or the service's error: 401 for a bad
// link, 422 for a bad password.
func (h *AuthHandler) AcceptStaffInvitation(ctx context.Context, request AcceptStaffInvitationRequestObject) (AcceptStaffInvitationResponseObject, error) {
	staff, err := h.accounts.AcceptInvitation(ctx, request.Body.Token, request.Body.Password)
	if err != nil {
		return nil, err
	}
	return AcceptStaffInvitation200JSONResponse(staffMember(staff)), nil
}

// GetCurrentStaff returns the signed-in member's account.
//
// It returns 200 with the account, or the service's error.
func (h *AuthHandler) GetCurrentStaff(ctx context.Context, _ GetCurrentStaffRequestObject) (GetCurrentStaffResponseObject, error) {
	principal, err := staffPrincipal(ctx)
	if err != nil {
		return nil, err
	}
	staff, err := h.accounts.Profile(ctx, principal)
	if err != nil {
		return nil, err
	}
	return GetCurrentStaff200JSONResponse(staffMember(staff)), nil
}

// ChangeStaffPassword replaces the signed-in member's password.
//
// It returns 200 with new tokens, or the service's error: 422, 429 or 503.
func (h *AuthHandler) ChangeStaffPassword(ctx context.Context, request ChangeStaffPasswordRequestObject) (ChangeStaffPasswordResponseObject, error) {
	principal, err := staffPrincipal(ctx)
	if err != nil {
		return nil, err
	}
	tokens, err := h.sessions.ChangePassword(ctx, principal, request.Body.CurrentPassword, request.Body.NewPassword)
	if err != nil {
		return nil, err
	}
	return ChangeStaffPassword200JSONResponse(staffTokens(tokens)), nil
}

// StaffHandler serves the management of staff accounts, for administrators.
// The services check the role of the caller.
type StaffHandler struct {
	accounts StaffAccounts
}

// NewStaffHandler returns the handler of the staff accounts.
func NewStaffHandler(accounts StaffAccounts) *StaffHandler {
	return &StaffHandler{accounts: accounts}
}

// ListStaff returns a page of the staff accounts.
//
// It returns 200 with the page, or the service's error: 403 or 422.
func (h *StaffHandler) ListStaff(ctx context.Context, request ListStaffRequestObject) (ListStaffResponseObject, error) {
	principal, err := staffPrincipal(ctx)
	if err != nil {
		return nil, err
	}
	cursor := ""
	if request.Params.Cursor != nil {
		cursor = *request.Params.Cursor
	}
	page, err := domain.NewPageRequest(cursor, request.Params.Limit)
	if err != nil {
		return nil, err
	}
	staff, err := h.accounts.List(ctx, principal, page)
	if err != nil {
		return nil, err
	}
	body := ListStaff200JSONResponse{Items: make([]StaffMember, len(staff.Items))}
	for i, s := range staff.Items {
		body.Items[i] = staffMember(s)
	}
	if staff.Next != "" {
		next := string(staff.Next)
		body.NextCursor = &next
	}
	return body, nil
}

// CreateStaff creates a staff account and its invitation.
//
// It returns 201 with both, or the service's error: 403 or 422.
func (h *StaffHandler) CreateStaff(ctx context.Context, request CreateStaffRequestObject) (CreateStaffResponseObject, error) {
	principal, err := staffPrincipal(ctx)
	if err != nil {
		return nil, err
	}
	input := identity.NewStaff{
		Email: string(request.Body.Email),
		Name:  request.Body.Name,
		Role:  string(request.Body.Role),
	}
	if request.Body.Language != nil {
		input.Language = string(*request.Body.Language)
	}
	staff, link, err := h.accounts.Create(ctx, principal, input)
	if err != nil {
		return nil, err
	}
	return CreateStaff201JSONResponse{Staff: staffMember(staff), Invitation: invitation(link)}, nil
}

// UpdateStaff changes a staff account.
//
// It returns 200 with the account, or the service's error: 403, 404 or 422.
func (h *StaffHandler) UpdateStaff(ctx context.Context, request UpdateStaffRequestObject) (UpdateStaffResponseObject, error) {
	principal, err := staffPrincipal(ctx)
	if err != nil {
		return nil, err
	}
	changes := identity.StaffChanges{Name: request.Body.Name, Active: request.Body.Active}
	if request.Body.Role != nil {
		role := string(*request.Body.Role)
		changes.Role = &role
	}
	if request.Body.Language != nil {
		language := string(*request.Body.Language)
		changes.Language = &language
	}
	staff, err := h.accounts.Update(ctx, principal, domain.StaffID(request.StaffId.String()), changes)
	if err != nil {
		return nil, err
	}
	return UpdateStaff200JSONResponse(staffMember(staff)), nil
}

// CreateStaffInvitation issues a new invitation link for an account.
//
// It returns 201 with the invitation, or the service's error: 403, 404 or 409.
func (h *StaffHandler) CreateStaffInvitation(ctx context.Context, request CreateStaffInvitationRequestObject) (CreateStaffInvitationResponseObject, error) {
	principal, err := staffPrincipal(ctx)
	if err != nil {
		return nil, err
	}
	link, err := h.accounts.IssueInvitation(ctx, principal, domain.StaffID(request.StaffId.String()))
	if err != nil {
		return nil, err
	}
	return CreateStaffInvitation201JSONResponse(invitation(link)), nil
}

// staffTokens converts tokens to their API form. Tokens are issued at the
// time of the request, so their lifetimes are counted from their issue; a
// sign-in near the end of its lifetime gets shorter ones.
func staffTokens(tokens identity.Tokens) StaffTokens {
	return StaffTokens{
		AccessToken:      tokens.AccessToken,
		TokenType:        StaffTokensTokenTypeBearer,
		ExpiresIn:        int(tokens.AccessExpiresAt.Sub(tokens.IssuedAt).Seconds()),
		RefreshToken:     tokens.RefreshToken,
		RefreshExpiresIn: int(tokens.RefreshExpiresAt.Sub(tokens.IssuedAt).Seconds()),
	}
}

// staffMember converts an account to its API form, without its password
// hash or sign-in counters.
func staffMember(staff domain.StaffUser) StaffMember {
	// IDs come from the database, so they parse.
	id, _ := uuid.Parse(string(staff.ID))
	member := StaffMember{
		Id:                id,
		Email:             openapi_types.Email(staff.Email),
		Name:              staff.Name,
		Role:              StaffRole(staff.Role),
		Language:          StaffLanguage(staff.Language),
		Active:            staff.Active,
		InvitationPending: staff.PasswordHash == "",
		CreatedAt:         staff.CreatedAt,
	}
	if !staff.LastLoginAt.IsZero() {
		last := staff.LastLoginAt
		member.LastLoginAt = &last
	}
	return member
}

// invitation converts a link to its API form.
func invitation(link identity.Link) Invitation {
	return Invitation{Token: link.Token, ExpiresAt: link.ExpiresAt}
}
