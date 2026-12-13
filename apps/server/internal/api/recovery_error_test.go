package api

import (
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/fnos-editor/server/internal/config"
	"github.com/fnos-editor/server/internal/save"
)

func TestSaveFailureDistinguishesUnchangedOriginal(t *testing.T) {
	router := &Router{cfg: &config.Config{GatewayName: "com-example-editor"}}
	operationErr := &save.OperationError{
		Operation:         save.Journal{OperationID: "save_00000000000000000000000000000001", OriginalHash: "old", NewHash: "new"},
		Cause:             errors.New("fsync original: operation not supported"),
		OriginalUnchanged: true,
	}
	response := httptest.NewRecorder()
	router.writeSaveFailure(response, httptest.NewRequest(http.MethodPut, "/save", nil), operationErr)
	if response.Code != http.StatusInternalServerError {
		t.Fatalf("status = %d", response.Code)
	}
	body := response.Body.String()
	if !strings.Contains(body, "SAVE_FAILED_UNCHANGED") || !strings.Contains(body, "operation not supported") {
		t.Fatalf("response lacks precise unchanged failure details: %s", body)
	}
	if strings.Contains(body, `"code":"RECOVERY_REQUIRED"`) {
		t.Fatalf("unchanged original was mislabeled as recovery required: %s", body)
	}
}

func TestSaveFailureIncludesRecoveryCause(t *testing.T) {
	router := &Router{cfg: &config.Config{GatewayName: "com-example-editor"}}
	operationErr := &save.OperationError{
		Operation: save.Journal{OperationID: "save_00000000000000000000000000000001", OriginalHash: "old", NewHash: "new"},
		Cause:     errors.New("restore original: permission denied"),
	}
	response := httptest.NewRecorder()
	router.writeSaveFailure(response, httptest.NewRequest(http.MethodPut, "/save", nil), operationErr)
	body := response.Body.String()
	if !strings.Contains(body, "RECOVERY_REQUIRED") || !strings.Contains(body, "permission denied") {
		t.Fatalf("response lacks recovery cause: %s", body)
	}
}
