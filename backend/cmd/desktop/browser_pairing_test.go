package main

import (
	"net/http/httptest"
	"testing"
)

func TestBrowserDiscoveryOnce(t *testing.T) {
	h := pairingHandler("http://127.0.0.1:12345", "test")
	for _, x := range []struct {
		method, origin string
		status         int
	}{{"GET", extensionOrigin, 404}, {"POST", "https://example.org", 404}, {"OPTIONS", extensionOrigin, 204}, {"POST", extensionOrigin, 200}, {"POST", extensionOrigin, 404}} {
		r := httptest.NewRequest(x.method, "http://"+pairingAddress+"/pairing", nil)
		r.Header.Set("Origin", x.origin)
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		if w.Code != x.status {
			t.Fatal(w.Code, x)
		}
	}
}
