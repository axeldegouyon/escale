package rest

// API implements every operation of the contract. Each embedded handler
// covers one module, so a new module adds a field instead of growing one type.
type API struct {
	*HealthHandler
	*AuthHandler
	*StaffHandler
}

// The compiler checks that API implements every operation of api/openapi.yaml.
var _ StrictServerInterface = (*API)(nil)
