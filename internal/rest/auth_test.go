package rest

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/getkin/kin-openapi/openapi3"

	"github.com/axeldegouyon/escale/api"
	"github.com/axeldegouyon/escale/internal/domain"
	"github.com/axeldegouyon/escale/internal/logging"
)

// newStaffRouter returns a router on fake identity services and the buffer
// of its logs.
func newStaffRouter(t *testing.T, identity *fakeIdentity) (*Router, *bytes.Buffer) {
	t.Helper()
	var logs bytes.Buffer
	router, err := NewRouter(Dependencies{
		Logger:        logging.New(&logs, slog.LevelDebug),
		Database:      fakeDatabase{},
		StaffSessions: identity,
		StaffAccounts: identity,
	})
	if err != nil {
		t.Fatalf("NewRouter() error = %v", err)
	}
	return router, &logs
}

// call sends one request with an optional bearer token and JSON body.
func call(handler http.Handler, method, target, token, body string) *httptest.ResponseRecorder {
	req := httptest.NewRequestWithContext(context.Background(), method, target, strings.NewReader(body))
	if body == "" {
		req = httptest.NewRequestWithContext(context.Background(), method, target, nil)
	} else {
		req.Header.Set("Content-Type", "application/json")
	}
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	return rec
}

// staffOperations are the operations that need a staff access token, with
// a valid request of each.
var staffOperations = []struct{ method, target, body string }{
	{http.MethodGet, "/v1/staff/me", ""},
	{http.MethodPut, "/v1/staff/me/password", `{"current_password":"old password","new_password":"a brand new passphrase"}`},
	{http.MethodGet, "/v1/staff", ""},
	{http.MethodPost, "/v1/staff", `{"email":"noa@example.com","name":"Noa","role":"agent"}`},
	{http.MethodPatch, "/v1/staff/0193c0de-0000-7000-8000-00000000000b", `{"active":false}`},
	{http.MethodPost, "/v1/staff/0193c0de-0000-7000-8000-00000000000b/invitation", ""},
}

// US-08: every staff operation refuses a request without a valid token,
// before it validates the request.
func TestStaffOperationsNeedAToken(t *testing.T) {
	router, _ := newStaffRouter(t, &fakeIdentity{})
	for _, op := range staffOperations {
		for name, header := range map[string]string{"no token": "", "unknown token": "forged", "bad characters": "a b"} {
			rec := call(router, op.method, op.target, header, op.body)
			decodeProblem(t, rec, http.StatusUnauthorized)
			if rec.Header().Get("WWW-Authenticate") != "Bearer" {
				t.Errorf("%s %s with %s: WWW-Authenticate = %q, want Bearer", op.method, op.target, name, rec.Header().Get("WWW-Authenticate"))
			}
		}
		// An invalid request without a token still gets the 401: the caller
		// learns nothing about the request.
		decodeProblem(t, call(router, op.method, op.target+"?unknown=1", "", op.body), http.StatusUnauthorized)
	}
}

// US-08: an agent who calls an admin-only operation gets 403.
func TestAgentsGetForbiddenOnAdminOperations(t *testing.T) {
	router, _ := newStaffRouter(t, &fakeIdentity{})
	for _, op := range staffOperations[2:] {
		decodeProblem(t, call(router, op.method, op.target, agentToken, op.body), http.StatusForbidden)
	}
	for _, op := range staffOperations[:2] {
		if rec := call(router, op.method, op.target, agentToken, op.body); rec.Code != http.StatusOK {
			t.Errorf("%s %s by an agent: status = %d, want 200 (body %s)", op.method, op.target, rec.Code, rec.Body)
		}
	}
}

func TestAdminsManageStaff(t *testing.T) {
	identity := &fakeIdentity{}
	router, _ := newStaffRouter(t, identity)
	want := map[string]int{"GET /v1/staff": 200, "POST /v1/staff": 201, "PATCH /v1/staff/{id}": 200, "POST /v1/staff/{id}/invitation": 201}
	for i, op := range staffOperations[2:] {
		rec := call(router, op.method, op.target, adminToken, op.body)
		key := []string{"GET /v1/staff", "POST /v1/staff", "PATCH /v1/staff/{id}", "POST /v1/staff/{id}/invitation"}[i]
		if rec.Code != want[key] {
			t.Errorf("%s: status = %d, want %d (body %s)", key, rec.Code, want[key], rec.Body)
		}
	}
	if identity.updated.Active == nil || *identity.updated.Active || identity.updated.Name != nil {
		t.Errorf("Update() changes = %+v, want active=false only", identity.updated)
	}

	rec := call(router, http.MethodGet, "/v1/staff?limit=5", adminToken, "")
	var page StaffPage
	if err := json.Unmarshal(rec.Body.Bytes(), &page); err != nil || len(page.Items) != 1 || page.NextCursor == nil || *page.NextCursor != "next" {
		t.Errorf("page = %s, %v, want one member and a next cursor", rec.Body, err)
	}
	if identity.listed.Limit != 5 {
		t.Errorf("listed limit = %d, want 5", identity.listed.Limit)
	}
}

// The account in an answer never carries its password hash.
func TestStaffAnswersHideThePasswordHash(t *testing.T) {
	router, _ := newStaffRouter(t, &fakeIdentity{})

	rec := call(router, http.MethodGet, "/v1/staff/me", adminToken, "")
	if rec.Code != http.StatusOK || strings.Contains(rec.Body.String(), testStaff.PasswordHash) {
		t.Fatalf("GET /v1/staff/me = %d %s, want the account without its hash", rec.Code, rec.Body)
	}
	var member StaffMember
	if err := json.Unmarshal(rec.Body.Bytes(), &member); err != nil || member.Email != "ana@example.com" || member.InvitationPending || member.LastLoginAt != nil {
		t.Errorf("member = %+v, %v", member, err)
	}
}

func TestSignInAnswersTheTokens(t *testing.T) {
	identity := &fakeIdentity{}
	router, _ := newStaffRouter(t, identity)

	rec := call(router, http.MethodPost, "/v1/staff/sessions", "", `{"email":"Ana@example.com","password":"pw"}`)
	if rec.Code != http.StatusCreated {
		t.Fatalf("status = %d, want 201 (body %s)", rec.Code, rec.Body)
	}
	var tokens StaffTokens
	if err := json.Unmarshal(rec.Body.Bytes(), &tokens); err != nil {
		t.Fatalf("decode: %v", err)
	}
	if tokens.TokenType != "Bearer" || tokens.ExpiresIn != 900 || tokens.RefreshExpiresIn != 2*3600 || tokens.RefreshToken != "refresh-token" {
		t.Errorf("tokens = %+v", tokens)
	}
	if identity.lastLogIn != [2]string{"Ana@example.com", "pw"} {
		t.Errorf("LogIn() got %v", identity.lastLogIn)
	}
	for target, body := range map[string]string{
		"/v1/staff/sessions/refresh":   `{"refresh_token":"x"}`,
		"/v1/staff/sessions/revoke":    `{"refresh_token":"x"}`,
		"/v1/staff/invitations/accept": `{"token":"x","password":"a brand new passphrase"}`,
	} {
		if rec := call(router, http.MethodPost, target, "", body); rec.Code >= 300 {
			t.Errorf("POST %s without a token: status = %d, want success (body %s)", target, rec.Code, rec.Body)
		}
	}
}

// US-08: an account that waits after failed sign-ins gets 429 and the wait.
func TestWaitingAccountsGetRetryAfter(t *testing.T) {
	router, _ := newStaffRouter(t, &fakeIdentity{err: &domain.RetryAfterError{Wait: 90*time.Second + time.Millisecond}})

	rec := call(router, http.MethodPost, "/v1/staff/sessions", "", `{"email":"ana@example.com","password":"pw"}`)
	decodeProblem(t, rec, http.StatusTooManyRequests)
	if got := rec.Header().Get("Retry-After"); got != "91" {
		t.Errorf("Retry-After = %q, want 91, rounded up", got)
	}
}

func TestRetryAfterSeconds(t *testing.T) {
	for wait, want := range map[time.Duration]int{0: 1, time.Millisecond: 1, time.Second: 1, 1500 * time.Millisecond: 2, time.Hour: 3600} {
		if got := retryAfterSeconds(wait); got != want {
			t.Errorf("retryAfterSeconds(%v) = %d, want %d", wait, got, want)
		}
	}
}

// A database outage during authentication is the server's fault: 503,
// logged, never a 401 that would sign the client out.
func TestAuthenticationOutageIsA503(t *testing.T) {
	router, logs := newStaffRouter(t, &fakeIdentity{authErr: errors.Join(domain.ErrUnavailable, errors.New("connection refused"))})

	decodeProblem(t, call(router, http.MethodGet, "/v1/staff/me", adminToken, ""), http.StatusServiceUnavailable)
	if !strings.Contains(logs.String(), "connection refused") {
		t.Errorf("logs = %s, want the outage logged", logs)
	}
}

func TestInvalidStaffIDIsRefused(t *testing.T) {
	router, _ := newStaffRouter(t, &fakeIdentity{})

	rec := call(router, http.MethodPatch, "/v1/staff/me", adminToken, `{"active":false}`)
	p := decodeProblem(t, rec, http.StatusUnprocessableEntity)
	if p.Errors == nil || (*p.Errors)[0].Field != "staff_id" {
		t.Errorf("errors = %+v, want staff_id", p.Errors)
	}
	decodeProblem(t, call(router, http.MethodPatch, "/v1/staff/0193c0de-0000-7000-8000-00000000000b", adminToken, `{}`), http.StatusUnprocessableEntity)
}

func TestBearerToken(t *testing.T) {
	tests := map[string]string{
		"Bearer abc.DEF-ghi_~+/=": "abc.DEF-ghi_~+/=",
		"bearer abc":              "abc",
		"BEARER abc":              "abc",
		"Bearer ":                 "",
		"Bearer":                  "",
		"Basic abc":               "",
		"Bearer a b":              "",
		"Bearer a\nb":             "",
		"Bearer é":                "",
		"":                        "",
		"Bearer " + strings.Repeat("a", maxBearerTokenLength+1): "",
	}
	for header, want := range tests {
		got, ok := bearerToken(header)
		if got != want || ok != (want != "") {
			t.Errorf("bearerToken(%.20q) = %q, %v, want %q", header, got, ok, want)
		}
	}
}

// The server refuses to start rather than serve an operation open by
// mistake.
func TestAuthenticatorRefusesUndeclaredSecurity(t *testing.T) {
	a := &authenticator{staff: &fakeIdentity{}}
	next := http.NotFoundHandler()
	public := openapi3.SecurityRequirements{}
	staff := openapi3.SecurityRequirements{{staffBearerScheme: {}}}
	scoped := openapi3.SecurityRequirements{{staffBearerScheme: {"admin"}}}
	unknown := openapi3.SecurityRequirements{{"apiKey": {}}}
	either := openapi3.SecurityRequirements{{staffBearerScheme: {}}, {"apiKey": {}}}

	if _, err := a.wrap("GET /x", nil, next); err == nil {
		t.Error("wrap(no security) succeeded, want an error")
	}
	for name, security := range map[string]openapi3.SecurityRequirements{"scoped": scoped, "unknown": unknown, "either": either} {
		if _, err := a.wrap("GET /x", &security, next); err == nil {
			t.Errorf("wrap(%s) succeeded, want an error", name)
		}
	}
	for name, security := range map[string]openapi3.SecurityRequirements{"public": public, "staff": staff} {
		if _, err := a.wrap("GET /x", &security, next); err != nil {
			t.Errorf("wrap(%s) = %v", name, err)
		}
	}
}

// Every operation of the contract states its security, so that a public
// operation is a decision, not an omission.
func TestEveryOperationDeclaresItsSecurity(t *testing.T) {
	doc := mustLoadContract(t, api.OpenAPI)
	for path, item := range doc.Paths.Map() {
		for method, op := range item.Operations() {
			if op.Security == nil {
				t.Errorf("%s %s declares no security", method, path)
			}
		}
	}
}

// The staff bounds of the contract are the domain's.
func TestStaffBoundsMatchTheDomain(t *testing.T) {
	doc := mustLoadContract(t, api.OpenAPI)
	schemas := doc.Components.Schemas
	password := schemas["NewPassword"].Value
	name := schemas["NewStaffMember"].Value.Properties["name"].Value
	email := schemas["NewStaffMember"].Value.Properties["email"].Value
	signInPassword := schemas["StaffCredentials"].Value.Properties["password"].Value

	if password.MinLength != domain.MinPasswordLength || *password.MaxLength != domain.MaxPasswordLength || *signInPassword.MaxLength != domain.MaxPasswordLength {
		t.Errorf("password bounds = %d to %d, want %d to %d", password.MinLength, *password.MaxLength, domain.MinPasswordLength, domain.MaxPasswordLength)
	}
	if *name.MaxLength != domain.MaxStaffNameLength || *email.MaxLength != domain.MaxEmailLength {
		t.Errorf("name and email maxLength = %d and %d, want %d and %d", *name.MaxLength, *email.MaxLength, domain.MaxStaffNameLength, domain.MaxEmailLength)
	}
}
