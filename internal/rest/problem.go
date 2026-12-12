package rest

import (
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"strconv"
	"time"

	"github.com/axeldegouyon/escale/internal/domain"
)

// problemContentType is the media type of RFC 9457 problem details documents.
const problemContentType = "application/problem+json"

// problemTypeBlank is the problem type of an error whose HTTP status says it
// all (RFC 9457, section 4.2.1).
const problemTypeBlank = "about:blank"

// Client-safe details of the errors answered outside a domain category.
const (
	detailInternal  = "An unexpected error occurred."
	detailMalformed = "The request is malformed."
	detailTooLarge  = "The request body is too large."
	detailInvalid   = "The request has invalid fields."
)

// categoryResponse is the HTTP answer to one domain error category.
type categoryResponse struct {
	category error
	status   int
	detail   string
}

// categoryResponses maps each domain error category to its answer; a new
// category is a new entry. The details are written for clients and reveal
// nothing about the failure.
var categoryResponses = []categoryResponse{
	{domain.ErrNotFound, http.StatusNotFound, "The resource does not exist."},
	{domain.ErrConflict, http.StatusConflict, "The request conflicts with the current state of the resource."},
	{domain.ErrUnauthenticated, http.StatusUnauthorized, "Authentication is required."},
	{domain.ErrForbidden, http.StatusForbidden, "You are not allowed to perform this operation."},
	{domain.ErrUnavailable, http.StatusServiceUnavailable, "The service is temporarily unavailable. Retry later."},
	{domain.ErrTooManyRequests, http.StatusTooManyRequests, "Too many attempts. Retry after the time the Retry-After header gives."},
}

// newProblem returns the problem document for an HTTP status.
//
// status is an HTTP status code from 400 to 599; its standard phrase becomes
// the title. detail explains this occurrence to the client and must never
// hold internal details; an empty detail is left out. It returns the document.
func newProblem(status int, detail string) Problem {
	p := Problem{Type: problemTypeBlank, Title: http.StatusText(status), Status: status}
	if detail != "" {
		p.Detail = &detail
	}
	return p
}

// problemFromError returns the problem that answers err without revealing
// it: the status and detail come from the error's category, a
// *domain.ValidationError also lists its fields, and an error outside every
// category becomes a 500 with a generic detail.
//
// err is the error a handler or a request decoder returned. It returns the
// problem document to send.
func problemFromError(err error) Problem {
	var validation *domain.ValidationError
	if errors.As(err, &validation) {
		p := newProblem(http.StatusUnprocessableEntity, detailInvalid)
		fields := make([]FieldError, 0, len(validation.Fields))
		for _, f := range validation.Fields {
			fields = append(fields, FieldError{Field: f.Field, Reason: f.Reason})
		}
		p.Errors = &fields
		return p
	}
	var tooLarge *http.MaxBytesError
	if errors.As(err, &tooLarge) {
		return newProblem(http.StatusRequestEntityTooLarge, detailTooLarge)
	}
	for _, response := range categoryResponses {
		if errors.Is(err, response.category) {
			return newProblem(response.status, response.detail)
		}
	}
	return newProblem(http.StatusInternalServerError, detailInternal)
}

// writeProblem sends p as the response, with its status and the problem media
// type. A 401 also gets the WWW-Authenticate header that HTTP requires.
//
// w is the response to write. A write error is ignored on purpose: the status
// line is already sent, so the client has gone or the connection is broken.
func writeProblem(w http.ResponseWriter, p Problem) {
	body, err := json.Marshal(p)
	if err != nil {
		// Unreachable for this type; answer with a valid response anyway.
		http.Error(w, http.StatusText(http.StatusInternalServerError), http.StatusInternalServerError)
		return
	}
	header := w.Header()
	header.Set("Content-Type", problemContentType)
	if p.Status == http.StatusUnauthorized {
		header.Set("WWW-Authenticate", "Bearer")
	}
	w.WriteHeader(p.Status)
	_, _ = w.Write(body)
}

// errorResponder answers failed requests with problem documents, and logs the
// failures that are the server's fault.
type errorResponder struct {
	logger *slog.Logger
}

// handlerError answers the error a handler returned. A 5xx is logged with
// the error, since it means a bug or a failing dependency; a 4xx is the
// client's doing and is only logged at debug level. A *domain.RetryAfterError
// also sets the Retry-After header.
//
// w and r are the response and request being served; err is the handler's error.
func (e errorResponder) handlerError(w http.ResponseWriter, r *http.Request, err error) {
	p := problemFromError(err)
	var retry *domain.RetryAfterError
	if errors.As(err, &retry) {
		w.Header().Set("Retry-After", strconv.Itoa(retryAfterSeconds(retry.Wait)))
	}
	if p.Status >= http.StatusInternalServerError {
		e.logger.ErrorContext(r.Context(), "request failed", "status", p.Status, "error", err)
	} else {
		e.logger.DebugContext(r.Context(), "request refused", "status", p.Status, "error", err)
	}
	writeProblem(w, p)
}

// retryAfterSeconds returns wait in whole seconds, rounded up and at least
// one, as the Retry-After header takes it.
func retryAfterSeconds(wait time.Duration) int {
	return max(1, int((wait+time.Second-1)/time.Second))
}

// requestError answers a request the generated code could not decode, such
// as a malformed parameter or JSON body, with a 400, or a 413 when the body
// is over the size limit. The decoding error may quote the input, which can
// be personal data, so neither the answer nor the log holds its message: the
// log names its type only.
//
// w and r are the response and request being served; err is the decoding error.
func (e errorResponder) requestError(w http.ResponseWriter, r *http.Request, err error) {
	var tooLarge *http.MaxBytesError
	if errors.As(err, &tooLarge) {
		writeProblem(w, newProblem(http.StatusRequestEntityTooLarge, detailTooLarge))
		return
	}
	e.logger.DebugContext(r.Context(), "malformed request", "error_type", fmt.Sprintf("%T", err))
	writeProblem(w, newProblem(http.StatusBadRequest, detailMalformed))
}
