package main

import (
	"encoding/json"
	"net/http/httptest"
	"testing"
)

func TestHealthExposesOnlyLivenessStatus(t *testing.T) {
	d := presenceTestDaemon(t)
	recorder := httptest.NewRecorder()
	d.handleHealth(recorder, httptest.NewRequest("GET", "/healthz", nil))

	var response map[string]any
	if err := json.Unmarshal(recorder.Body.Bytes(), &response); err != nil {
		t.Fatalf("decode health response: %v", err)
	}
	if recorder.Code != 200 || len(response) != 1 || response["status"] != "ok" {
		t.Fatalf("health response = %d %v, want only status=ok", recorder.Code, response)
	}
	if recorder.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("health Cache-Control = %q, want no-store", recorder.Header().Get("Cache-Control"))
	}
}
