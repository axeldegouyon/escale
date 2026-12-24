# To do

What is left after v1 and its review, for the two repositories. Remove a line once it is done.

## User side

1. Make the first commit of `escale-web-template`: it has none yet. Push it with this repository, since
   the `ci.yml` of each one reads the other.
2. GitHub, in both repositories: "GitHub Actions" as the source of Pages, and an environment named
   `release` with its reviewers. If a repository stays private, let the workflows of the other read it.
3. npm: create the `@escale` scope and the trusted publishing of `@escale/sdk` with `release.yml`.
4. Choose a licence. Until then, nobody else has the right to use the code.
5. Run the simulations with the model you choose, then set its budget. Only a scripted model was used.
6. Try your real services: SMTP server, S3 bucket, ClamAV, CAPTCHA. Only stand-ins were used.
7. Create the website in your Umami, set the three `ESCALE_ANALYTICS_*` variables, and mention it in
   your privacy notice.
8. Go through the chat with a screen reader, and with people who have never seen it.

## Agent side

1. Read the first runs of the pipelines, and fix what only shows on GitHub.
2. Use `@escale/sdk` from npm in the web template once it is published, and delete `vendor/`.
3. Move the example questions of the chat ("Where is my order?") to settings, per language: they are
   texts of the web template today, and suit a shop only.
4. Run the end-to-end tests in Firefox and WebKit too.
5. Write `README.md`, `CONTRIBUTING.md`, `SECURITY.md` and `LICENSE` when asked.
6. Update `typedoc` when it drops the version of `minimatch` that has two moderate advisories
   (development only).

## Further

- Rate limits shared by the instances: they count per instance today.
- Other adapters when somebody needs them: CAPTCHA, malware scan, storage. Each has its interface.
- Business events, such as a refund confirmed, sent to the analytics by the server.
- Read a mailbox, so that a customer can answer an email.
- Other channels: WhatsApp, Slack, SMS.
- Overdue targets per category, with working hours.
- More languages: two files in the web template, and the emails of the Core.
- Data policies ready for the usual platforms, such as WooCommerce, PrestaShop or Medusa.
