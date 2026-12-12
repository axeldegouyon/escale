package identity

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/axeldegouyon/escale/internal/domain"
)

// errBadLink is the error of a link token that is unknown, used or expired,
// or whose account was deactivated.
var errBadLink = fmt.Errorf("the link is not valid: %w", domain.ErrUnauthenticated)

// ErrAdminExists reports a setup link asked for while an administrator can
// already sign in: the first administrator is set up once, and the next
// accounts are created by an administrator.
var ErrAdminExists = fmt.Errorf("an administrator can already sign in: %w", domain.ErrConflict)

// ErrEmailTaken reports a setup link asked for with the email of an account
// that is not a pending administrator.
var ErrEmailTaken = fmt.Errorf("the email belongs to another staff account: %w", domain.ErrConflict)

// reasonLastAdmin explains why a change that would leave no administrator
// who can sign in is refused.
const reasonLastAdmin = "would leave no active administrator who can sign in"

// Link is a single-use link to give a staff member, shown once: only its
// hash is stored.
type Link struct {
	// Token is what the link carries.
	Token string
	// Purpose says what the link does.
	Purpose domain.TokenPurpose
	// ExpiresAt is when the link stops working.
	ExpiresAt time.Time
}

// NewStaff is an account an administrator creates.
type NewStaff struct {
	Email    string
	Name     string
	Role     string
	Language string
}

// StaffChanges are the changes an administrator makes to an account; a nil
// field is left as it is.
type StaffChanges struct {
	Name     *string
	Role     *string
	Language *string
	Active   *bool
}

// StaffDependencies are the collaborators of a StaffService.
type StaffDependencies struct {
	Staff    domain.StaffRepository
	Sessions domain.SessionRepository
	Links    domain.OneTimeTokenRepository
	Hasher   domain.PasswordHasher
	Unit     domain.UnitOfWork
	Clock    domain.Clock
}

// StaffService manages the staff accounts: the first administrator's setup,
// invitations, and the accounts administrators list, create and change.
type StaffService struct {
	deps StaffDependencies
}

// NewStaffService returns the service.
//
// deps are its collaborators, all required. It returns the service.
func NewStaffService(deps StaffDependencies) *StaffService {
	return &StaffService{deps: deps}
}

// NeedsSetup reports whether no administrator can sign in, which is the
// case on a first start.
//
// It returns the error of the storage.
func (s *StaffService) NeedsSetup(ctx context.Context) (bool, error) {
	count, err := s.deps.Staff.CountLoginAdmins(ctx)
	if err != nil {
		return false, err
	}
	return count == 0, nil
}

// CreateSetupLink prepares the first administrator's account, which waits
// for its password, and returns the single-use link that sets it (US-08).
// It is for the operator, on the server: no administrator exists yet to do
// it through the API. A new link replaces every earlier setup link, even
// one made for another email, and a setup link stops working once an
// administrator can sign in.
//
// email, name and language describe the administrator. It returns the
// account and its link; a *domain.ValidationError when a field is invalid;
// ErrAdminExists when an administrator can already sign in; ErrEmailTaken
// when the email belongs to another account; or the error of the storage.
func (s *StaffService) CreateSetupLink(ctx context.Context, email, name, language string) (domain.StaffUser, Link, error) {
	admin, err := newStaffUser(NewStaff{Email: email, Name: name, Role: string(domain.RoleAdmin), Language: language})
	if err != nil {
		return domain.StaffUser{}, Link{}, err
	}
	var link Link
	err = s.deps.Unit.WithinTx(ctx, func(ctx context.Context) error {
		count, err := s.deps.Staff.CountLoginAdmins(ctx)
		if err != nil {
			return err
		}
		if count > 0 {
			return ErrAdminExists
		}
		existing, err := s.deps.Staff.ByEmail(ctx, admin.Email)
		switch {
		case errors.Is(err, domain.ErrNotFound):
			admin.CreatedAt = s.deps.Clock.Now()
			admin.UpdatedAt = admin.CreatedAt
			if err := s.deps.Staff.Create(ctx, admin); err != nil {
				return err
			}
		case err != nil:
			return err
		case existing.Role != domain.RoleAdmin || existing.PasswordHash != "" || !existing.Active:
			return ErrEmailTaken
		default:
			// A pending administrator asks for a new link: the earlier one
			// was lost or expired.
			admin = existing
		}
		// The operator may have asked for a link with a mistyped email
		// before: only the newest setup link works.
		if err := s.deps.Links.DeleteUnusedByPurpose(ctx, domain.PurposeSetup); err != nil {
			return err
		}
		link, err = s.issueLink(ctx, admin.ID, domain.PurposeSetup, SetupLinkTTL)
		return err
	})
	if err != nil {
		return domain.StaffUser{}, Link{}, fmt.Errorf("create the setup link: %w", err)
	}
	return admin, link, nil
}

// AcceptInvitation sets the password of the account a setup or invitation
// link is for. The link then stops working, the account's other links too,
// and its earlier sign-ins are revoked, as after any password change. The
// member then signs in with their email and the new password.
//
// token is the link's token. It returns the account; a
// *domain.ValidationError when the password breaks the rules; an error
// wrapping domain.ErrUnauthenticated when the link is unknown, used or
// expired, the account was deactivated, or it is a setup link and an
// administrator can already sign in; or the error of the hasher or the
// storage.
func (s *StaffService) AcceptInvitation(ctx context.Context, token, password string) (domain.StaffUser, error) {
	if err := domain.CheckPassword(password); err != nil {
		return domain.StaffUser{}, &domain.ValidationError{Fields: []domain.FieldError{{Field: "password", Reason: err.Error()}}}
	}
	if !isSecretShaped(token) {
		return domain.StaffUser{}, errBadLink
	}
	hash := hashSecret(token)
	// The link is checked before the password is hashed, so that random
	// tokens cost no hashing; it is checked again, locked, below.
	checked, err := s.usableLink(ctx, hash)
	if err != nil {
		return domain.StaffUser{}, err
	}
	passwordHash, err := s.deps.Hasher.Hash(ctx, password)
	if err != nil {
		return domain.StaffUser{}, fmt.Errorf("hash a new staff password: %w", err)
	}

	var staff domain.StaffUser
	err = s.deps.Unit.WithinTx(ctx, func(ctx context.Context) error {
		// Locked in the order Update takes them, so the two never wait for
		// each other: the administrators, the account, then its link.
		if checked.Purpose == domain.PurposeSetup {
			if err := s.checkSetupOpen(ctx); err != nil {
				return err
			}
		}
		if _, err := s.deps.Staff.ByIDForUpdate(ctx, checked.StaffID); errors.Is(err, domain.ErrNotFound) {
			return errBadLink
		} else if err != nil {
			return err
		}
		link, err := s.usableLink(ctx, hash)
		if err != nil {
			return err
		}
		now := s.deps.Clock.Now()
		if err := s.deps.Staff.SetPassword(ctx, link.StaffID, passwordHash, now); err != nil {
			return err
		}
		if err := s.deps.Sessions.RevokeAllForStaff(ctx, link.StaffID, now); err != nil {
			return err
		}
		if err := s.deps.Links.MarkUsed(ctx, link.ID, now); err != nil {
			return err
		}
		if err := s.deps.Links.DeleteUnusedForStaff(ctx, link.StaffID); err != nil {
			return err
		}
		staff, err = s.deps.Staff.ByID(ctx, link.StaffID)
		return err
	})
	if err != nil {
		return domain.StaffUser{}, fmt.Errorf("accept an invitation: %w", err)
	}
	return staff, nil
}

// usableLink returns the link with a token hash when it can still be used:
// unused, unexpired, for an active account, and, for a setup link, while
// no administrator can sign in.
//
// It returns errBadLink when it cannot, or the error of the storage.
func (s *StaffService) usableLink(ctx context.Context, hash []byte) (domain.OneTimeToken, error) {
	link, err := s.deps.Links.ByHash(ctx, hash)
	if errors.Is(err, domain.ErrNotFound) {
		return domain.OneTimeToken{}, errBadLink
	}
	if err != nil {
		return domain.OneTimeToken{}, err
	}
	if !link.UsedAt.IsZero() || !link.ExpiresAt.After(s.deps.Clock.Now()) ||
		(link.Purpose != domain.PurposeSetup && link.Purpose != domain.PurposeInvitation) {
		return domain.OneTimeToken{}, errBadLink
	}
	staff, err := s.deps.Staff.ByID(ctx, link.StaffID)
	if errors.Is(err, domain.ErrNotFound) || (err == nil && !staff.Active) {
		return domain.OneTimeToken{}, errBadLink
	}
	if err != nil {
		return domain.OneTimeToken{}, err
	}
	if link.Purpose == domain.PurposeSetup {
		if err := s.checkSetupOpen(ctx); err != nil {
			return domain.OneTimeToken{}, err
		}
	}
	return link, nil
}

// checkSetupOpen checks that no administrator can sign in yet, so that a
// setup link cannot create a second administrator. Within a transaction,
// it locks the administrators' accounts.
//
// It returns errBadLink when an administrator can sign in, or the error of
// the storage.
func (s *StaffService) checkSetupOpen(ctx context.Context) error {
	count, err := s.deps.Staff.CountLoginAdmins(ctx)
	if err != nil {
		return err
	}
	if count > 0 {
		return fmt.Errorf("a setup link used once an administrator can sign in: %w", errBadLink)
	}
	return nil
}

// Profile returns the account of the signed-in staff member.
//
// It returns an error wrapping domain.ErrNotFound when the account is gone,
// or the error of the storage.
func (s *StaffService) Profile(ctx context.Context, principal domain.StaffPrincipal) (domain.StaffUser, error) {
	return s.deps.Staff.ByID(ctx, principal.StaffID)
}

// List returns a page of the staff accounts, oldest first. Administrators only.
//
// It returns the page; an error wrapping domain.ErrForbidden for another
// role; a *domain.ValidationError when the page request is invalid; or the
// error of the storage.
func (s *StaffService) List(ctx context.Context, principal domain.StaffPrincipal, page domain.PageRequest) (domain.Page[domain.StaffUser], error) {
	if err := domain.Authorize(principal, domain.PermissionManageStaff); err != nil {
		return domain.Page[domain.StaffUser]{}, err
	}
	return s.deps.Staff.List(ctx, page)
}

// Create adds a staff account, which waits for its password, and returns
// the invitation link to give the new member. Administrators only.
//
// It returns the account and its link; an error wrapping
// domain.ErrForbidden for another role; a *domain.ValidationError when a
// field is invalid or the email is taken; or the error of the storage.
func (s *StaffService) Create(ctx context.Context, principal domain.StaffPrincipal, input NewStaff) (domain.StaffUser, Link, error) {
	if err := domain.Authorize(principal, domain.PermissionManageStaff); err != nil {
		return domain.StaffUser{}, Link{}, err
	}
	staff, err := newStaffUser(input)
	if err != nil {
		return domain.StaffUser{}, Link{}, err
	}
	staff.CreatedAt = s.deps.Clock.Now()
	staff.UpdatedAt = staff.CreatedAt

	var link Link
	err = s.deps.Unit.WithinTx(ctx, func(ctx context.Context) error {
		if err := s.deps.Staff.Create(ctx, staff); errors.Is(err, domain.ErrConflict) {
			return &domain.ValidationError{Fields: []domain.FieldError{{Field: "email", Reason: "is already used by another staff account"}}}
		} else if err != nil {
			return err
		}
		link, err = s.issueLink(ctx, staff.ID, domain.PurposeInvitation, InvitationTTL)
		return err
	})
	if err != nil {
		return domain.StaffUser{}, Link{}, fmt.Errorf("create a staff account: %w", err)
	}
	return staff, link, nil
}

// Update changes the name, role, language or active flag of an account.
// Administrators only. A deactivated account is signed out at once and its
// links stop working. A change that would leave no active administrator
// who can sign in is refused, even when made at the same time as another.
//
// id is the account. It returns the account as changed; an error wrapping
// domain.ErrForbidden for another role; an error wrapping
// domain.ErrNotFound when the account does not exist; a
// *domain.ValidationError when a field is invalid or the change would
// remove the last administrator; or the error of the storage.
func (s *StaffService) Update(ctx context.Context, principal domain.StaffPrincipal, id domain.StaffID, changes StaffChanges) (domain.StaffUser, error) {
	if err := domain.Authorize(principal, domain.PermissionManageStaff); err != nil {
		return domain.StaffUser{}, err
	}
	if err := checkChanges(changes); err != nil {
		return domain.StaffUser{}, err
	}

	var staff domain.StaffUser
	err := s.deps.Unit.WithinTx(ctx, func(ctx context.Context) error {
		// The administrators are locked first, then the account: every
		// transaction locks accounts in this order, so two changes made at
		// the same time apply one after the other instead of waiting for
		// each other.
		admins, err := s.deps.Staff.CountLoginAdmins(ctx)
		if err != nil {
			return err
		}
		if staff, err = s.deps.Staff.ByIDForUpdate(ctx, id); err != nil {
			return err
		}
		wasLoginAdmin := staff.CanSignIn() && staff.Role == domain.RoleAdmin
		applyChanges(&staff, changes)
		if wasLoginAdmin && (!staff.CanSignIn() || staff.Role != domain.RoleAdmin) {
			if admins <= 1 {
				field := "role"
				if !staff.Active {
					field = "active"
				}
				return &domain.ValidationError{Fields: []domain.FieldError{{Field: field, Reason: reasonLastAdmin}}}
			}
		}
		now := s.deps.Clock.Now()
		staff.UpdatedAt = now
		if err := s.deps.Staff.Update(ctx, staff); err != nil {
			return err
		}
		if staff.Active {
			return nil
		}
		if err := s.deps.Sessions.RevokeAllForStaff(ctx, staff.ID, now); err != nil {
			return err
		}
		return s.deps.Links.DeleteUnusedForStaff(ctx, staff.ID)
	})
	if err != nil {
		return domain.StaffUser{}, fmt.Errorf("update staff %s: %w", id, err)
	}
	return staff, nil
}

// IssueInvitation returns a new invitation link for an active account,
// which replaces its earlier links. Administrators only. It serves a member
// whose invitation expired, and one who forgot their password: accepting
// the link sets a new password and signs the account out everywhere.
//
// id is the account. It returns the link; an error wrapping
// domain.ErrForbidden for another role; an error wrapping
// domain.ErrNotFound when the account does not exist; an error wrapping
// domain.ErrConflict when it is deactivated; or the error of the storage.
func (s *StaffService) IssueInvitation(ctx context.Context, principal domain.StaffPrincipal, id domain.StaffID) (Link, error) {
	if err := domain.Authorize(principal, domain.PermissionManageStaff); err != nil {
		return Link{}, err
	}
	var link Link
	err := s.deps.Unit.WithinTx(ctx, func(ctx context.Context) error {
		// Locked, so that a deactivation made at the same time, which deletes
		// the account's links, cannot leave this one behind.
		staff, err := s.deps.Staff.ByIDForUpdate(ctx, id)
		if err != nil {
			return err
		}
		if !staff.Active {
			return fmt.Errorf("staff %s is deactivated: %w", id, domain.ErrConflict)
		}
		link, err = s.issueLink(ctx, staff.ID, domain.PurposeInvitation, InvitationTTL)
		return err
	})
	if err != nil {
		return Link{}, fmt.Errorf("invite staff %s: %w", id, err)
	}
	return link, nil
}

// issueLink replaces the unused links of an account with a new one.
//
// ctx carries the caller's transaction. It returns the link, or the error
// of the storage.
func (s *StaffService) issueLink(ctx context.Context, staffID domain.StaffID, purpose domain.TokenPurpose, ttl time.Duration) (Link, error) {
	if err := s.deps.Links.DeleteUnusedForStaff(ctx, staffID); err != nil {
		return Link{}, err
	}
	id, err := newID()
	if err != nil {
		return Link{}, err
	}
	token, hash := newSecret()
	now := s.deps.Clock.Now()
	link := domain.OneTimeToken{
		ID:        domain.OneTimeTokenID(id),
		Purpose:   purpose,
		TokenHash: hash,
		StaffID:   staffID,
		ExpiresAt: now.Add(ttl),
		CreatedAt: now,
	}
	if err := s.deps.Links.Create(ctx, link); err != nil {
		return Link{}, err
	}
	return Link{Token: token, Purpose: purpose, ExpiresAt: link.ExpiresAt}, nil
}

// newStaffUser checks input and returns the active account it describes,
// waiting for its password, with a new ID and no dates.
//
// It returns a *domain.ValidationError naming every invalid field, or the
// error of the ID generator.
func newStaffUser(input NewStaff) (domain.StaffUser, error) {
	var fields []domain.FieldError
	email, err := domain.NormalizeEmail(input.Email)
	if err != nil {
		fields = append(fields, domain.FieldError{Field: "email", Reason: err.Error()})
	}
	name, err := domain.NormalizeStaffName(input.Name)
	if err != nil {
		fields = append(fields, domain.FieldError{Field: "name", Reason: err.Error()})
	}
	role, err := domain.ParseRole(input.Role)
	if err != nil {
		fields = append(fields, domain.FieldError{Field: "role", Reason: err.Error()})
	}
	language := domain.DefaultLanguage
	if input.Language != "" {
		if language, err = domain.ParseLanguage(input.Language); err != nil {
			fields = append(fields, domain.FieldError{Field: "language", Reason: err.Error()})
		}
	}
	if fields != nil {
		return domain.StaffUser{}, &domain.ValidationError{Fields: fields}
	}
	id, err := newID()
	if err != nil {
		return domain.StaffUser{}, err
	}
	return domain.StaffUser{ID: domain.StaffID(id), Email: email, Name: name, Role: role, Language: language, Active: true}, nil
}

// checkChanges checks every field changes sets.
//
// It returns a *domain.ValidationError naming every invalid field, or nil.
func checkChanges(changes StaffChanges) error {
	var fields []domain.FieldError
	if changes.Name != nil {
		if _, err := domain.NormalizeStaffName(*changes.Name); err != nil {
			fields = append(fields, domain.FieldError{Field: "name", Reason: err.Error()})
		}
	}
	if changes.Role != nil {
		if _, err := domain.ParseRole(*changes.Role); err != nil {
			fields = append(fields, domain.FieldError{Field: "role", Reason: err.Error()})
		}
	}
	if changes.Language != nil {
		if _, err := domain.ParseLanguage(*changes.Language); err != nil {
			fields = append(fields, domain.FieldError{Field: "language", Reason: err.Error()})
		}
	}
	if fields != nil {
		return &domain.ValidationError{Fields: fields}
	}
	return nil
}

// applyChanges sets on staff the fields changes sets, which checkChanges
// accepted.
func applyChanges(staff *domain.StaffUser, changes StaffChanges) {
	if changes.Name != nil {
		staff.Name, _ = domain.NormalizeStaffName(*changes.Name)
	}
	if changes.Role != nil {
		staff.Role = domain.Role(*changes.Role)
	}
	if changes.Language != nil {
		staff.Language = domain.Language(*changes.Language)
	}
	if changes.Active != nil {
		staff.Active = *changes.Active
	}
}
