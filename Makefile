# Developer tasks for Escale. Run `make` or `make help` to list them.

GO            ?= go
GOLANGCI_LINT ?= golangci-lint
GOVULNCHECK   ?= $(GO) run golang.org/x/vuln/cmd/govulncheck@v1.10.0
VERSION       ?= $(shell git describe --tags --always --dirty 2>/dev/null || echo dev)
BIN           := bin/escale

.DEFAULT_GOAL := help
.PHONY: help build run test test-integration lint vuln generate check-generated docker up down diagrams clean

help: ## List the tasks
	@awk 'BEGIN {FS = ":.*## "} /^[a-zA-Z_-]+:.*## / {printf "  %-18s %s\n", $$1, $$2}' $(MAKEFILE_LIST)

build: ## Build the binary into bin/escale
	CGO_ENABLED=0 $(GO) build -trimpath -ldflags "-s -w -X main.version=$(VERSION)" -o $(BIN) ./cmd/escale

run: ## Run the server with the ESCALE_* variables of the environment
	$(GO) run ./cmd/escale

test: ## Run the unit tests
	$(GO) test -race ./...

test-integration: ## Run the unit and integration tests (needs Docker)
	$(GO) test -race -tags integration ./...

lint: ## Run the linters and the format checks
	$(GOLANGCI_LINT) run ./...

vuln: ## Scan the code and its dependencies for known vulnerabilities
	$(GOVULNCHECK) ./...

generate: ## Regenerate the server code from api/openapi.yaml and the SQL queries
	$(GO) generate ./...

check-generated: generate ## Fail when the committed generated code does not match api/openapi.yaml or the SQL queries
	@git diff --exit-code --stat -- '*.gen.go' internal/infra/postgres/queries || { echo "Generated code is out of date: run make generate and commit the result."; exit 1; }

docker: ## Build the container image escale:$(VERSION)
	docker build --build-arg VERSION=$(VERSION) -t escale:$(VERSION) .

up: ## Start Escale and PostgreSQL with Docker Compose (needs .env)
	docker compose up -d --build --wait

down: ## Stop the Docker Compose stack, keeping the data
	docker compose down

diagrams: ## Render the PlantUML diagrams into docs/images
	plantuml -tpng -DPLANTUML_LIMIT_SIZE=16384 -o ../images docs/diagrams/*.puml

clean: ## Remove the build outputs
	rm -rf bin
