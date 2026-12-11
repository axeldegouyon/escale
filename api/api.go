// Package api embeds the API contract, api/openapi.yaml, so that the server
// validates every request against the very file its code is generated from.
package api

import _ "embed"

// OpenAPI is the API contract, in OpenAPI 3.1 YAML.
//
//go:embed openapi.yaml
var OpenAPI []byte
