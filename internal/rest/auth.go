package rest

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"strings"

	"github.com/getkin/kin-openapi/openapi3"

	"github.com/axeldegouyon/escale/internal/domain"
)

// staffBearerScheme is the security scheme of the contract for staff
// access tokens.
const staffBearerScheme = "staffBearer"

// maxBearerTokenLength bounds the length of a bearer token, far above the
// few hundred characters of an access token.
const maxBearerTokenLength = 2048

// StaffAuthenticator finds the staff member an access token acts for.
type StaffAuthenticator interface {
	// Authenticate checks accessToken and the sign-in it belongs to.
	//
	// It returns the principal, an error wrapping domain.ErrUnauthenticated
	// when the token or its sign-in is not valid, or the error of the
	// storage.
	Authenticate(ctx context.Context, accessToken string) (domain.StaffPrincipal, error)
}

// staffPrincipalKey is the context key of the authenticated staff member.
type staffPrincipalKey struct{}

// withStaffPrincipal returns a copy of ctx that carries principal.
func withStaffPrincipal(ctx context.Context, principal domain.StaffPrincipal) context.Context {
	return context.WithValue(ctx, staffPrincipalKey{}, principal)
}

// staffPrincipal returns the staff member the request was authenticated
// for. Only the operations whose security is staffBearer have one.
//
// It returns an error wrapping domain.ErrUnauthenticated when ctx carries
// none, which means an operation lacks its security declaration.
func staffPrincipal(ctx context.Context) (domain.StaffPrincipal, error) {
	principal, ok := ctx.Value(staffPrincipalKey{}).(domain.StaffPrincipal)
	if !ok {
		return domain.StaffPrincipal{}, fmt.Errorf("no staff principal in the request: %w", domain.ErrUnauthenticated)
	}
	return principal, nil
}

// authenticator puts the authentication each operation declares in the
// contract in front of its route, so that the contract and the server
// cannot disagree on which operations are public. Authentication runs
// before validation: a caller without a valid token learns nothing about
// the request it sent.
type authenticator struct {
	staff StaffAuthenticator
	errs  errorResponder
}

// wrap returns next behind the authentication that security requires.
//
// pattern names the route in errors. security is the operation's security
// requirement from the contract: an empty list makes the operation public,
// staffBearer requires a staff access token. It returns the handler, or an
// error when the operation declares no security or a scheme the server does
// not know, so that the server refuses to start rather than serve it open.
func (a *authenticator) wrap(pattern string, security *openapi3.SecurityRequirements, next http.Handler) (http.Handler, error) {
	if security == nil {
		return nil, fmt.Errorf("route %q declares no security in the API contract: state security: [] for a public operation", pattern)
	}
	switch requirements := *security; {
	case len(requirements) == 0:
		return next, nil
	case len(requirements) == 1 && len(requirements[0]) == 1 && requirements[0][staffBearerScheme] != nil && len(requirements[0][staffBearerScheme]) == 0:
		return a.requireStaff(next), nil
	default:
		return nil, fmt.Errorf("route %q declares a security requirement the server does not support", pattern)
	}
}

// requireStaff returns next behind the check of a staff access token. The
// authenticated member is put in the request context for the handler.
func (a *authenticator) requireStaff(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		token, ok := bearerToken(r.Header.Get("Authorization"))
		if !ok {
			writeProblem(w, problemFromError(domain.ErrUnauthenticated))
			return
		}
		principal, err := a.staff.Authenticate(r.Context(), token)
		if err != nil {
			a.errs.handlerError(w, r, err)
			return
		}
		next.ServeHTTP(w, r.WithContext(withStaffPrincipal(r.Context(), principal)))
	})
}

// bearerToken reads the token of an Authorization header of the Bearer
// scheme (RFC 6750), whose name is case-insensitive.
//
// header is the header's value. It returns the token, and false when the
// header is missing, of another scheme, or holds a token that is too long
// or has characters outside the RFC's token alphabet.
func bearerToken(header string) (string, bool) {
	scheme, token, found := strings.Cut(header, " ")
	if !found || !strings.EqualFold(scheme, "Bearer") || token == "" || len(token) > maxBearerTokenLength {
		return "", false
	}
	for _, c := range token {
		switch {
		case c >= 'a' && c <= 'z', c >= 'A' && c <= 'Z', c >= '0' && c <= '9',
			c == '-', c == '.', c == '_', c == '~', c == '+', c == '/', c == '=':
		default:
			return "", false
		}
	}
	return token, true
}

// errMissingStaffServices reports a router built without the staff services.
var errMissingStaffServices = errors.New("the router needs the staff sessions and accounts services")
