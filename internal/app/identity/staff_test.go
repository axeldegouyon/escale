package identity

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/axeldegouyon/escale/internal/domain"
)

// US-08: given a first start with no admin, a one-time setup link creates
// the first admin.
func TestSetupLinkCreatesTheFirstAdmin(t *testing.T) {
	f := newFixture(t)
	ctx := context.Background()

	if needed, err := f.staff.NeedsSetup(ctx); err != nil || !needed {
		t.Fatalf("NeedsSetup() = %v, %v, want true", needed, err)
	}
	pending, link, err := f.staff.CreateSetupLink(ctx, "Ana@Example.com", "Ana Martin", "fr")
	if err != nil {
		t.Fatalf("CreateSetupLink() error = %v", err)
	}
	if pending.Email != "ana@example.com" || pending.Role != domain.RoleAdmin || pending.CanSignIn() {
		t.Errorf("account = %+v, want a pending admin with the normalized email", pending)
	}
	if link.Purpose != domain.PurposeSetup || link.ExpiresAt != f.clock.Now().Add(SetupLinkTTL) {
		t.Errorf("link = %+v, want a setup link valid %v", link, SetupLinkTTL)
	}
	// The account exists but cannot sign in before the link is used.
	if _, err := f.auth.LogIn(ctx, "ana@example.com", ""); !errors.Is(err, domain.ErrUnauthenticated) {
		t.Errorf("LogIn() before the link is used = %v, want ErrUnauthenticated", err)
	}

	admin, err := f.staff.AcceptInvitation(ctx, link.Token, password)
	if err != nil {
		t.Fatalf("AcceptInvitation() error = %v", err)
	}
	if admin.Email != "ana@example.com" || admin.Role != domain.RoleAdmin || admin.Language != "fr" || !admin.CanSignIn() {
		t.Errorf("admin = %+v, want an active admin who can sign in", admin)
	}
	if _, principal := f.signIn(t, "ana@example.com"); principal.Role != domain.RoleAdmin {
		t.Errorf("principal = %+v, want an admin", principal)
	}

	// The link works once, and no second setup is possible.
	if _, err := f.staff.AcceptInvitation(ctx, link.Token, "another password!"); !errors.Is(err, domain.ErrUnauthenticated) {
		t.Errorf("AcceptInvitation(used link) error = %v, want ErrUnauthenticated", err)
	}
	if needed, _ := f.staff.NeedsSetup(ctx); needed {
		t.Error("NeedsSetup() = true after the setup")
	}
	if _, _, err := f.staff.CreateSetupLink(ctx, "bob@example.com", "Bob", "en"); !errors.Is(err, ErrAdminExists) {
		t.Errorf("CreateSetupLink() after the setup = %v, want ErrAdminExists", err)
	}
}

// A lost setup link is replaced by a new one, which alone works.
func TestSetupLinkCanBeReplaced(t *testing.T) {
	f := newFixture(t)
	ctx := context.Background()
	_, first, _ := f.staff.CreateSetupLink(ctx, "ana@example.com", "Ana", "en")
	_, second, err := f.staff.CreateSetupLink(ctx, "ana@example.com", "Ana", "en")
	if err != nil {
		t.Fatalf("CreateSetupLink(again) error = %v", err)
	}

	if _, err := f.staff.AcceptInvitation(ctx, first.Token, password); !errors.Is(err, domain.ErrUnauthenticated) {
		t.Errorf("AcceptInvitation(replaced link) error = %v, want ErrUnauthenticated", err)
	}
	if _, err := f.staff.AcceptInvitation(ctx, second.Token, password); err != nil {
		t.Errorf("AcceptInvitation(new link) error = %v", err)
	}
	if len(f.store.staff) != 1 {
		t.Errorf("%d accounts, want 1", len(f.store.staff))
	}
}

// A setup link asked for with another email, such as after a typo, voids
// the earlier one: only the newest setup link works.
func TestSetupLinkForAnotherEmailVoidsTheEarlierOne(t *testing.T) {
	f := newFixture(t)
	ctx := context.Background()
	_, typo, _ := f.staff.CreateSetupLink(ctx, "ana@exmaple.com", "Ana", "en")
	_, right, err := f.staff.CreateSetupLink(ctx, "ana@example.com", "Ana", "en")
	if err != nil {
		t.Fatalf("CreateSetupLink(other email) error = %v", err)
	}

	if _, err := f.staff.AcceptInvitation(ctx, typo.Token, password); !errors.Is(err, domain.ErrUnauthenticated) {
		t.Errorf("AcceptInvitation(earlier link) error = %v, want ErrUnauthenticated", err)
	}
	if _, err := f.staff.AcceptInvitation(ctx, right.Token, password); err != nil {
		t.Fatalf("AcceptInvitation(newest link) error = %v", err)
	}
	if admins, _ := (staffRepo{f.store}).CountLoginAdmins(ctx); admins != 1 {
		t.Errorf("%d administrators can sign in, want 1", admins)
	}
}

// A setup link left unused stops working once an administrator can sign in,
// so it cannot make a second one.
func TestSetupLinkStopsOnceAnAdminCanSignIn(t *testing.T) {
	f := newFixture(t)
	ctx := context.Background()
	pending, link, _ := f.staff.CreateSetupLink(ctx, "ana@example.com", "Ana", "en")
	f.addStaff(t, "bob@example.com", domain.RoleAdmin)

	if _, err := f.staff.AcceptInvitation(ctx, link.Token, password); !errors.Is(err, domain.ErrUnauthenticated) {
		t.Errorf("AcceptInvitation(setup link once an admin exists) error = %v, want ErrUnauthenticated", err)
	}
	if account, _ := (staffRepo{f.store}).ByID(ctx, pending.ID); account.CanSignIn() {
		t.Error("the setup link set a password once an admin existed")
	}
}

func TestSetupLinkRefusesAnotherAccountsEmail(t *testing.T) {
	f := newFixture(t)
	f.addStaff(t, "agent@example.com", domain.RoleAgent)

	if _, _, err := f.staff.CreateSetupLink(context.Background(), "agent@example.com", "Ana", "en"); !errors.Is(err, ErrEmailTaken) {
		t.Errorf("CreateSetupLink() error = %v, want ErrEmailTaken", err)
	}
	_, _, err := f.staff.CreateSetupLink(context.Background(), "not an email", "", "de")
	var validation *domain.ValidationError
	if !errors.As(err, &validation) || len(validation.Fields) != 3 {
		t.Errorf("CreateSetupLink(invalid) error = %v, want 3 invalid fields", err)
	}
}

func TestAcceptInvitationRefusesBadLinks(t *testing.T) {
	f := newFixture(t)
	ctx := context.Background()
	_, link, _ := f.staff.CreateSetupLink(ctx, "ana@example.com", "Ana", "en")
	unknown, _ := newSecret()

	for name, token := range map[string]string{"malformed": "abc", "unknown": unknown} {
		if _, err := f.staff.AcceptInvitation(ctx, token, password); !errors.Is(err, domain.ErrUnauthenticated) {
			t.Errorf("AcceptInvitation(%s) error = %v, want ErrUnauthenticated", name, err)
		}
	}
	var validation *domain.ValidationError
	if _, err := f.staff.AcceptInvitation(ctx, link.Token, "short"); !errors.As(err, &validation) || validation.Fields[0].Field != "password" {
		t.Errorf("AcceptInvitation(short password) error = %v, want a validation error on password", err)
	}
	f.clock.Advance(SetupLinkTTL)
	if _, err := f.staff.AcceptInvitation(ctx, link.Token, password); !errors.Is(err, domain.ErrUnauthenticated) {
		t.Errorf("AcceptInvitation(expired) error = %v, want ErrUnauthenticated", err)
	}
}

// adminAndAgent returns a fixture with a signed-in admin and agent.
func adminAndAgent(t *testing.T) (*fixture, domain.StaffPrincipal, domain.StaffPrincipal) {
	t.Helper()
	f := newFixture(t)
	f.addStaff(t, "admin@example.com", domain.RoleAdmin)
	f.addStaff(t, "agent@example.com", domain.RoleAgent)
	_, admin := f.signIn(t, "admin@example.com")
	_, agent := f.signIn(t, "agent@example.com")
	return f, admin, agent
}

// US-08: an agent who calls an admin-only operation is refused.
func TestAgentsCannotManageStaff(t *testing.T) {
	f, _, agent := adminAndAgent(t)
	ctx := context.Background()
	someone := agent.StaffID
	active := false

	calls := map[string]func() error{
		"List": func() error {
			_, err := f.staff.List(ctx, agent, domain.PageRequest{Limit: 10})
			return err
		},
		"Create": func() error {
			_, _, err := f.staff.Create(ctx, agent, NewStaff{Email: "new@example.com", Name: "New", Role: "admin"})
			return err
		},
		"Update": func() error {
			_, err := f.staff.Update(ctx, agent, someone, StaffChanges{Active: &active})
			return err
		},
		"IssueInvitation": func() error {
			_, err := f.staff.IssueInvitation(ctx, agent, someone)
			return err
		},
	}
	for name, call := range calls {
		if err := call(); !errors.Is(err, domain.ErrForbidden) {
			t.Errorf("%s by an agent: error = %v, want ErrForbidden", name, err)
		}
	}
	if len(f.store.staff) != 2 || !f.store.staff[agent.StaffID].Active {
		t.Error("a refused operation changed the accounts")
	}
}

func TestAdminCreatesAnAgentWhoAcceptsTheInvitation(t *testing.T) {
	f, admin, _ := adminAndAgent(t)
	ctx := context.Background()

	staff, link, err := f.staff.Create(ctx, admin, NewStaff{Email: " New@Example.com ", Name: " Noa ", Role: "agent"})
	if err != nil {
		t.Fatalf("Create() error = %v", err)
	}
	if staff.Email != "new@example.com" || staff.Name != "Noa" || staff.Language != domain.DefaultLanguage || staff.CanSignIn() {
		t.Errorf("staff = %+v, want a pending agent with normalized fields", staff)
	}
	if link.Purpose != domain.PurposeInvitation || link.ExpiresAt != f.clock.Now().Add(InvitationTTL) {
		t.Errorf("link = %+v, want an invitation valid %v", link, InvitationTTL)
	}
	if _, err := f.staff.AcceptInvitation(ctx, link.Token, password); err != nil {
		t.Fatalf("AcceptInvitation() error = %v", err)
	}
	f.signIn(t, "new@example.com")

	_, _, err = f.staff.Create(ctx, admin, NewStaff{Email: "new@example.com", Name: "Twin", Role: "agent"})
	var validation *domain.ValidationError
	if !errors.As(err, &validation) || validation.Fields[0].Field != "email" {
		t.Errorf("Create(taken email) error = %v, want a validation error on email", err)
	}
}

func TestListPagesTheAccounts(t *testing.T) {
	f, admin, _ := adminAndAgent(t)

	page, err := f.staff.List(context.Background(), admin, domain.PageRequest{Limit: 1})
	if err != nil || len(page.Items) != 1 || page.Next == "" {
		t.Fatalf("List() = %+v, %v, want one account and a next page", page, err)
	}
	next, err := f.staff.List(context.Background(), admin, domain.PageRequest{Cursor: page.Next, Limit: 1})
	if err != nil || len(next.Items) != 1 || next.Next != "" || next.Items[0].ID == page.Items[0].ID {
		t.Errorf("List(next) = %+v, %v, want the other account and no next page", next, err)
	}
}

// Deactivating an account signs it out at once and voids its links.
func TestDeactivationSignsTheMemberOut(t *testing.T) {
	f, admin, agent := adminAndAgent(t)
	ctx := context.Background()
	tokens, _ := f.signIn(t, "agent@example.com")
	link, err := f.staff.IssueInvitation(ctx, admin, agent.StaffID)
	if err != nil {
		t.Fatalf("IssueInvitation() error = %v", err)
	}
	active := false

	staff, err := f.staff.Update(ctx, admin, agent.StaffID, StaffChanges{Active: &active})
	if err != nil || staff.Active {
		t.Fatalf("Update() = %+v, %v, want an inactive account", staff, err)
	}
	if _, err := f.auth.Authenticate(ctx, tokens.AccessToken); !errors.Is(err, domain.ErrUnauthenticated) {
		t.Errorf("Authenticate(deactivated) error = %v, want ErrUnauthenticated", err)
	}
	if _, err := f.auth.Refresh(ctx, tokens.RefreshToken); !errors.Is(err, domain.ErrUnauthenticated) {
		t.Errorf("Refresh(deactivated) error = %v, want ErrUnauthenticated", err)
	}
	if _, err := f.staff.AcceptInvitation(ctx, link.Token, password); !errors.Is(err, domain.ErrUnauthenticated) {
		t.Errorf("AcceptInvitation(deactivated) error = %v, want ErrUnauthenticated", err)
	}
	if _, err := f.staff.IssueInvitation(ctx, admin, agent.StaffID); !errors.Is(err, domain.ErrConflict) {
		t.Errorf("IssueInvitation(deactivated) error = %v, want ErrConflict", err)
	}
}

func TestUpdateChangesTheProfile(t *testing.T) {
	f, admin, agent := adminAndAgent(t)
	name, role, language := "  Noa Petit ", "admin", "fr"
	f.clock.Advance(time.Minute)

	staff, err := f.staff.Update(context.Background(), admin, agent.StaffID, StaffChanges{Name: &name, Role: &role, Language: &language})
	if err != nil {
		t.Fatalf("Update() error = %v", err)
	}
	if staff.Name != "Noa Petit" || staff.Role != domain.RoleAdmin || staff.Language != "fr" || !staff.UpdatedAt.Equal(f.clock.Now()) {
		t.Errorf("staff = %+v, want the changes applied", staff)
	}
	bad := "owner"
	var validation *domain.ValidationError
	if _, err := f.staff.Update(context.Background(), admin, agent.StaffID, StaffChanges{Role: &bad}); !errors.As(err, &validation) {
		t.Errorf("Update(unknown role) error = %v, want a validation error", err)
	}
	if _, err := f.staff.Update(context.Background(), admin, "missing", StaffChanges{Name: &name}); !errors.Is(err, domain.ErrNotFound) {
		t.Errorf("Update(unknown account) error = %v, want ErrNotFound", err)
	}
}

// The last administrator who can sign in can neither be demoted nor
// deactivated, by anyone, themselves included.
func TestUpdateKeepsAnAdministrator(t *testing.T) {
	f, admin, agent := adminAndAgent(t)
	ctx := context.Background()
	agentRole, inactive := "agent", false

	for name, changes := range map[string]StaffChanges{"demote": {Role: &agentRole}, "deactivate": {Active: &inactive}} {
		_, err := f.staff.Update(ctx, admin, admin.StaffID, changes)
		var validation *domain.ValidationError
		if !errors.As(err, &validation) || validation.Fields[0].Reason != reasonLastAdmin {
			t.Errorf("%s the last admin: error = %v, want a validation error", name, err)
		}
	}

	// With a second administrator, the first may step down.
	adminRole := "admin"
	if _, err := f.staff.Update(ctx, admin, agent.StaffID, StaffChanges{Role: &adminRole}); err != nil {
		t.Fatalf("promote: %v", err)
	}
	if _, err := f.staff.Update(ctx, admin, admin.StaffID, StaffChanges{Role: &agentRole}); err != nil {
		t.Errorf("demote with another admin: error = %v", err)
	}
}

// An invitation reissued for a member who forgot their password sets a new
// one and signs them out everywhere.
func TestReissuedInvitationResetsThePassword(t *testing.T) {
	f, admin, agent := adminAndAgent(t)
	ctx := context.Background()
	tokens, _ := f.signIn(t, "agent@example.com")

	link, err := f.staff.IssueInvitation(ctx, admin, agent.StaffID)
	if err != nil {
		t.Fatalf("IssueInvitation() error = %v", err)
	}
	if _, err := f.staff.AcceptInvitation(ctx, link.Token, "a brand new passphrase"); err != nil {
		t.Fatalf("AcceptInvitation() error = %v", err)
	}
	if _, err := f.auth.Authenticate(ctx, tokens.AccessToken); !errors.Is(err, domain.ErrUnauthenticated) {
		t.Errorf("Authenticate(old sign-in) error = %v, want ErrUnauthenticated", err)
	}
	if _, err := f.auth.LogIn(ctx, "agent@example.com", "a brand new passphrase"); err != nil {
		t.Errorf("LogIn(new password) error = %v", err)
	}
	if _, err := f.staff.IssueInvitation(ctx, admin, "missing"); !errors.Is(err, domain.ErrNotFound) {
		t.Errorf("IssueInvitation(unknown) error = %v, want ErrNotFound", err)
	}
}

func TestProfileReturnsTheSignedInMember(t *testing.T) {
	f, _, agent := adminAndAgent(t)

	staff, err := f.staff.Profile(context.Background(), agent)
	if err != nil || staff.ID != agent.StaffID || staff.Email != "agent@example.com" {
		t.Errorf("Profile() = %+v, %v, want the agent", staff, err)
	}
}
