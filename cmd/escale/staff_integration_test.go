//go:build integration

package main

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"regexp"
	"strings"
	"sync"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/axeldegouyon/escale/internal/config"
	"github.com/axeldegouyon/escale/internal/testutil/pgtest"
)

// staffClient calls one running Escale.
type staffClient struct {
	t    *testing.T
	base string
}

// do sends a JSON request with an optional bearer token and returns the
// status, the Retry-After header and the decoded body.
func (c staffClient) do(method, path, token string, body any) (int, string, map[string]any) {
	c.t.Helper()
	var reader io.Reader
	if body != nil {
		raw, err := json.Marshal(body)
		if err != nil {
			c.t.Fatalf("encode the body: %v", err)
		}
		reader = bytes.NewReader(raw)
	}
	req, err := http.NewRequestWithContext(context.Background(), method, c.base+path, reader)
	if err != nil {
		c.t.Fatalf("build %s %s: %v", method, path, err)
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		c.t.Fatalf("%s %s: %v", method, path, err)
	}
	defer func() { _ = resp.Body.Close() }()
	var decoded map[string]any
	raw, _ := io.ReadAll(resp.Body)
	if len(raw) > 0 {
		if err := json.Unmarshal(raw, &decoded); err != nil {
			c.t.Fatalf("%s %s: the body is not JSON: %s", method, path, raw)
		}
	}
	return resp.StatusCode, resp.Header.Get("Retry-After"), decoded
}

// expect sends a request and fails t unless it gets status.
func (c staffClient) expect(status int, method, path, token string, body any) map[string]any {
	c.t.Helper()
	got, _, decoded := c.do(method, path, token, body)
	if got != status {
		c.t.Fatalf("%s %s: status = %d, want %d (body %v)", method, path, got, status, decoded)
	}
	return decoded
}

// signIn signs in and returns the access and refresh tokens.
func (c staffClient) signIn(email, password string) (string, string) {
	c.t.Helper()
	tokens := c.expect(http.StatusCreated, http.MethodPost, "/v1/staff/sessions", "", map[string]string{"email": email, "password": password})
	return tokens["access_token"].(string), tokens["refresh_token"].(string)
}

// tokenInLink is the token at the end of a setup or invitation link.
var tokenInLink = regexp.MustCompile(`/admin/invitation#token=([A-Za-z0-9_-]{43})\n`)

// setupLink runs the setup-link command and returns its output and error.
func setupLink(env map[string]string, args ...string) (string, error) {
	var out, logs bytes.Buffer
	err := runSetupLink(context.Background(), args, func(name string) string { return env[name] }, &out, &logs)
	return out.String(), err
}

// US-08, end to end on a real database: the first admin from the setup
// link, an agent refused an admin-only operation, and the wait after five
// failed sign-ins.
func TestStaffAccountsEndToEnd(t *testing.T) {
	database := pgtest.NewDatabase(t)
	addr := freeAddr(t)
	env := map[string]string{config.EnvDatabaseURL: database, config.EnvHTTPAddr: addr, config.EnvMasterKey: firstKeyHex}
	logs, stop := startEscale(t, env)
	t.Cleanup(func() { _ = stop() })
	c := staffClient{t: t, base: "http://" + addr}

	// Given a first start, when no admin exists, then a one-time setup link
	// creates the first admin.
	if !strings.Contains(logs.String(), "no administrator can sign in yet") {
		t.Errorf("logs do not tell the operator to run %s:\n%s", setupLinkCommand, logs.String())
	}
	// The operator first mistypes the email: the link of the next run voids
	// that one.
	typoOut, err := setupLink(env, "-email", "ana@exmaple.com", "-name", "Ana Martin")
	typoMatch := tokenInLink.FindStringSubmatch(typoOut)
	if err != nil || typoMatch == nil {
		t.Fatalf("setup-link (typo) = %q, %v, want a link", typoOut, err)
	}
	out, err := setupLink(env, "-email", "Ana@Example.com", "-name", "Ana Martin", "-url", "https://support.example.com/")
	if err != nil {
		t.Fatalf("setup-link error = %v", err)
	}
	match := tokenInLink.FindStringSubmatch(out)
	if match == nil || !strings.Contains(out, "https://support.example.com/admin/invitation#token=") {
		t.Fatalf("setup-link output has no link:\n%s", out)
	}
	if !strings.Contains(out, "sign in with ana@example.com.") {
		t.Errorf("setup-link output does not give the normalized email:\n%s", out)
	}
	c.expect(http.StatusUnauthorized, http.MethodPost, "/v1/staff/invitations/accept", "", map[string]string{"token": typoMatch[1], "password": "typo passphrase 1"})
	setupToken := match[1]
	c.expect(http.StatusOK, http.MethodPost, "/v1/staff/invitations/accept", "", map[string]string{"token": setupToken, "password": "admin passphrase 1"})
	c.expect(http.StatusUnauthorized, http.MethodPost, "/v1/staff/invitations/accept", "", map[string]string{"token": setupToken, "password": "admin passphrase 2"})
	if _, err := setupLink(env, "-email", "eve@example.com", "-name", "Eve"); err == nil || !strings.Contains(err.Error(), "already sign in") {
		t.Errorf("setup-link once an admin exists: error = %v, want a refusal", err)
	}
	adminAccess, _ := c.signIn("ana@example.com", "admin passphrase 1")
	me := c.expect(http.StatusOK, http.MethodGet, "/v1/staff/me", adminAccess, nil)
	if me["role"] != "admin" || me["email"] != "ana@example.com" || me["invitation_pending"] != false {
		t.Errorf("GET /v1/staff/me = %v, want the admin", me)
	}

	// The admin invites an agent, who sets a password and signs in.
	created := c.expect(http.StatusCreated, http.MethodPost, "/v1/staff", adminAccess,
		map[string]string{"email": "noa@example.com", "name": "Noa", "role": "agent", "language": "fr"})
	invitation := created["invitation"].(map[string]any)["token"].(string)
	agentID := created["staff"].(map[string]any)["id"].(string)
	c.expect(http.StatusOK, http.MethodPost, "/v1/staff/invitations/accept", "", map[string]string{"token": invitation, "password": "agent passphrase 1"})
	agentAccess, agentRefresh := c.signIn("noa@example.com", "agent passphrase 1")

	// Given an agent, when they call an admin-only endpoint, then they get 403.
	c.expect(http.StatusForbidden, http.MethodGet, "/v1/staff", agentAccess, nil)
	c.expect(http.StatusForbidden, http.MethodPatch, "/v1/staff/"+agentID, agentAccess, map[string]string{"role": "admin"})
	c.expect(http.StatusOK, http.MethodGet, "/v1/staff", adminAccess, nil)

	// A refresh replaces the token; using the replaced one again ends the
	// sign-in.
	refreshed := c.expect(http.StatusOK, http.MethodPost, "/v1/staff/sessions/refresh", "", map[string]string{"refresh_token": agentRefresh})
	c.expect(http.StatusUnauthorized, http.MethodPost, "/v1/staff/sessions/refresh", "", map[string]string{"refresh_token": agentRefresh})
	c.expect(http.StatusUnauthorized, http.MethodGet, "/v1/staff/me", refreshed["access_token"].(string), nil)
	c.expect(http.StatusUnauthorized, http.MethodGet, "/v1/staff/me", agentAccess, nil)

	// Given 5 failed logins, when a sixth is tried, then the account waits.
	for range 5 {
		c.expect(http.StatusUnauthorized, http.MethodPost, "/v1/staff/sessions", "", map[string]string{"email": "noa@example.com", "password": "wrong guess"})
	}
	status, retryAfter, _ := c.do(http.MethodPost, "/v1/staff/sessions", "", map[string]string{"email": "noa@example.com", "password": "agent passphrase 1"})
	if status != http.StatusTooManyRequests || retryAfter != "60" {
		t.Errorf("sixth sign-in: status %d, Retry-After %q; want 429 and 60", status, retryAfter)
	}

	// Sessions are revoked on password change; the caller keeps a new one.
	otherAccess, _ := c.signIn("ana@example.com", "admin passphrase 1")
	changed := c.expect(http.StatusOK, http.MethodPut, "/v1/staff/me/password", adminAccess,
		map[string]string{"current_password": "admin passphrase 1", "new_password": "admin passphrase 2"})
	c.expect(http.StatusUnauthorized, http.MethodGet, "/v1/staff/me", otherAccess, nil)
	c.expect(http.StatusUnauthorized, http.MethodGet, "/v1/staff/me", adminAccess, nil)
	newAccess := changed["access_token"].(string)
	c.expect(http.StatusOK, http.MethodGet, "/v1/staff/me", newAccess, nil)

	// The last administrator cannot step down.
	adminID := me["id"].(string)
	c.expect(http.StatusUnprocessableEntity, http.MethodPatch, "/v1/staff/"+adminID, newAccess, map[string]string{"role": "agent"})

	// Deactivating the agent signs them out at once.
	c.expect(http.StatusOK, http.MethodPatch, "/v1/staff/"+agentID, newAccess, map[string]bool{"active": false})

	assertOnlyHashesStored(t, database, setupToken, invitation, agentRefresh)
}

// assertOnlyHashesStored checks that the database holds Argon2id hashes of
// the passwords and no token in plain text.
func assertOnlyHashesStored(t *testing.T, database string, tokens ...string) {
	t.Helper()
	pool, err := pgxpool.New(context.Background(), database)
	if err != nil {
		t.Fatalf("open a pool: %v", err)
	}
	defer pool.Close()
	var dump string
	err = pool.QueryRow(context.Background(), `SELECT
		(SELECT string_agg(password_hash, ',') FROM staff_users) || ' ' ||
		(SELECT string_agg(encode(refresh_token_hash, 'escape'), ',') FROM sessions) || ' ' ||
		(SELECT string_agg(encode(token_hash, 'escape'), ',') FROM one_time_tokens)`).Scan(&dump)
	if err != nil {
		t.Fatalf("read the credentials: %v", err)
	}
	for _, token := range tokens {
		if strings.Contains(dump, token) {
			t.Error("a token is stored in plain text")
		}
	}
	for _, password := range []string{"admin passphrase", "agent passphrase"} {
		if strings.Contains(dump, password) {
			t.Error("a password is stored in plain text")
		}
	}
	if strings.Count(dump, "$argon2id$v=19$") != 2 {
		t.Errorf("want two Argon2id hashes in %q", dump)
	}
}

// US-08 abuse case: a burst of guesses sent at once gets no more tries than
// the threshold before the wait.
func TestABurstOfGuessesIsCountedOneByOne(t *testing.T) {
	database := pgtest.NewDatabase(t)
	addr := freeAddr(t)
	env := map[string]string{config.EnvDatabaseURL: database, config.EnvHTTPAddr: addr, config.EnvMasterKey: firstKeyHex}
	_, stop := startEscale(t, env)
	t.Cleanup(func() { _ = stop() })
	c := staffClient{t: t, base: "http://" + addr}
	out, err := setupLink(env, "-email", "ana@example.com", "-name", "Ana")
	if err != nil {
		t.Fatalf("setup-link error = %v", err)
	}
	c.expect(http.StatusOK, http.MethodPost, "/v1/staff/invitations/accept", "",
		map[string]string{"token": tokenInLink.FindStringSubmatch(out)[1], "password": "admin passphrase 1"})

	statuses := map[int]int{}
	var mu sync.Mutex
	var wg sync.WaitGroup
	for range 20 {
		wg.Go(func() {
			status, _, _ := c.do(http.MethodPost, "/v1/staff/sessions", "", map[string]string{"email": "ana@example.com", "password": "wrong guess"})
			mu.Lock()
			statuses[status]++
			mu.Unlock()
		})
	}
	wg.Wait()
	if statuses[http.StatusUnauthorized] > 5 || statuses[http.StatusUnauthorized]+statuses[http.StatusTooManyRequests] != 20 {
		t.Errorf("statuses = %v, want at most 5 checked guesses and the others told to wait", statuses)
	}
}

func TestSetupLinkChecksItsFlags(t *testing.T) {
	env := map[string]string{}
	for name, args := range map[string][]string{
		"no email":      {"-name", "Ana"},
		"no name":       {"-email", "ana@example.com"},
		"bad url":       {"-email", "ana@example.com", "-name", "Ana", "-url", "support.example.com"},
		"url with user": {"-email", "ana@example.com", "-name", "Ana", "-url", "https://u:p@support.example.com"},
		"extra":         {"-email", "ana@example.com", "-name", "Ana", "now"},
		"unknown flag":  {"-force"},
	} {
		if _, err := setupLink(env, args...); err == nil {
			t.Errorf("%s: setup-link succeeded, want an error", name)
		}
	}
	// Valid flags still need the configuration.
	if _, err := setupLink(env, "-email", "ana@example.com", "-name", "Ana"); err == nil || !strings.Contains(err.Error(), config.EnvDatabaseURL) {
		t.Errorf("setup-link without configuration: error = %v, want it to name %s", err, config.EnvDatabaseURL)
	}
}
