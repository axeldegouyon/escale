package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"net/url"
	"strings"
	"time"

	"github.com/axeldegouyon/escale/internal/app/identity"
	"github.com/axeldegouyon/escale/internal/config"
	"github.com/axeldegouyon/escale/internal/domain"
	"github.com/axeldegouyon/escale/internal/infra/postgres"
	"github.com/axeldegouyon/escale/internal/logging"
	"github.com/axeldegouyon/escale/migrations"
)

// setupLinkCommand is the command that prints the setup link of the first
// administrator.
const setupLinkCommand = "setup-link"

// defaultPublicURL is where staff open Escale when the operator gives no
// -url: the address Docker Compose publishes.
const defaultPublicURL = "http://localhost:8080"

// invitationPath is the page of the admin app that sets a password from a
// setup or invitation link. The token follows a '#', so browsers never send
// it to a server, whose logs would keep it.
const invitationPath = "/admin/invitation"

// runSetupLink prepares the first administrator's account and prints the
// single-use link that sets its password (US-08). It is for the operator,
// who runs it on the server, with the server's configuration: no
// administrator exists yet to do it through the API. Running it again gives
// a new link and voids the earlier ones, even those made for another email;
// once an administrator can sign in, it refuses, and the links it gave stop
// working.
//
// ctx bounds the run. args are the command's flags. getenv looks up the
// environment variables. out receives the link; logOutput the logs. It
// returns nil once the link is printed, or the error that prevented it.
func runSetupLink(ctx context.Context, args []string, getenv func(string) string, out, logOutput io.Writer) error {
	flags := flag.NewFlagSet("escale "+setupLinkCommand, flag.ContinueOnError)
	flags.SetOutput(logOutput)
	email := flags.String("email", "", "email `address` of the first administrator (required)")
	name := flags.String("name", "", "`name` of the first administrator (required)")
	language := flags.String("language", string(domain.DefaultLanguage), "`language` of the administrator: en or fr")
	publicURL := flags.String("url", defaultPublicURL, "`URL` where staff open Escale, which starts the link")
	flags.Usage = func() {
		_, _ = fmt.Fprintf(flags.Output(), "Usage: escale %s -email ADDRESS -name NAME [-language en|fr] [-url URL]\n\n"+
			"Prints the single-use link that sets up the first administrator. It works\n"+
			"while no administrator can sign in, and replaces any earlier link.\n\n", setupLinkCommand)
		flags.PrintDefaults()
	}
	if err := flags.Parse(args); err != nil {
		return err
	}
	if flags.NArg() > 0 {
		return fmt.Errorf("%s takes no arguments besides its flags, not %q", setupLinkCommand, flags.Arg(0))
	}
	if *email == "" || *name == "" {
		flags.Usage()
		return errors.New("-email and -name are required")
	}
	base, err := linkBase(*publicURL)
	if err != nil {
		return err
	}

	cfg, err := config.Load(getenv)
	if err != nil {
		return err
	}
	logger := logging.New(logOutput, cfg.LogLevel)
	bootCtx, cancel := context.WithTimeout(ctx, bootTimeout)
	defer cancel()
	pool, err := postgres.Connect(bootCtx, cfg.DatabaseURL.Reveal(), logger)
	if err != nil {
		return fmt.Errorf("connect to the database: %w", err)
	}
	defer pool.Close()
	// The command may run before the server ever started.
	if _, err := postgres.Migrate(bootCtx, pool, migrations.FS, logger); err != nil {
		return fmt.Errorf("migrate the database: %w", err)
	}
	_, staff, err := newIdentityServices(cfg, pool, logger)
	if err != nil {
		return err
	}

	admin, link, err := staff.CreateSetupLink(bootCtx, *email, *name, *language)
	switch {
	case errors.Is(err, identity.ErrAdminExists):
		return errors.New("an administrator can already sign in: they create the other accounts, and can send a new invitation to one who lost their password")
	case errors.Is(err, identity.ErrEmailTaken):
		return errors.New("this email belongs to another staff account: choose another address")
	case err != nil:
		return err
	}
	_, err = fmt.Fprintf(out, "Setup link of the first administrator, valid until %s and usable once:\n\n  %s%s#token=%s\n\n"+
		"Open it to choose the administrator's password, then sign in with %s.\n",
		link.ExpiresAt.UTC().Format(time.RFC1123), base, invitationPath, link.Token, admin.Email)
	return err
}

// linkBase checks the address where staff open Escale.
//
// raw is the -url flag. It returns the address without a trailing slash,
// or an error when it is not an absolute http or https URL without a query
// or fragment.
func linkBase(raw string) (string, error) {
	u, err := url.Parse(raw)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" || u.RawQuery != "" || u.Fragment != "" || u.User != nil {
		return "", errors.New("-url must be the http or https address where staff open Escale, such as https://support.example.com")
	}
	return strings.TrimRight(u.String(), "/"), nil
}
