package skills

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestMarketSearchReturnsLocalSkillsOnUpstreamFailure(t *testing.T) {
	s, _ := agentSkillFixture(t)
	if err := s.EnsureBuiltinSkills(); err != nil {
		t.Fatal(err)
	}
	if err := s.EnsureSkillPackages(); err != nil {
		t.Fatal(err)
	}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Error(w, "offline", http.StatusServiceUnavailable)
	}))
	defer server.Close()
	t.Setenv("CATSTV_SKILLHUB_URL", server.URL)
	result, err := s.MarketSearch(context.Background(), "", 1, 20)
	if err != nil || result == nil || !result.Offline || result.Total == 0 || len(result.Items) != result.Total {
		t.Fatalf("expected offline catalog, got %v, %v", result, err)
	}
}
