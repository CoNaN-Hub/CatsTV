package localcreation

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"golang.org/x/oauth2"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/modelcontextprotocol/go-sdk/mcp"
)

type providerFixtureTransport func(*http.Request) (*http.Response, error)

func (f providerFixtureTransport) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func providerJSON(body string) *http.Response {
	return &http.Response{StatusCode: 200, Header: http.Header{"Content-Type": {"application/json"}}, Body: io.NopCloser(strings.NewReader(body))}
}

func TestDirectLovartSignsOfficialCallsAndKeepsOriginalTask(t *testing.T) {
	root := t.TempDir()
	p := NewMediaProviders(root)
	var submissions int
	p.http = &http.Client{Transport: providerFixtureTransport(func(r *http.Request) (*http.Response, error) {
		path := r.URL.Path
		mac := hmac.New(sha256.New, []byte("private-test-secret"))
		_, _ = io.WriteString(mac, r.Method+"\n"+path+"\n"+r.Header.Get("X-Timestamp"))
		if r.URL.Host != "lgw.lovart.ai" || r.Header.Get("X-Access-Key") != "test-access" || r.Header.Get("X-Signature") != hex.EncodeToString(mac.Sum(nil)) {
			t.Fatalf("request signing mismatch for %s", path)
		}
		switch path {
		case "/v1/openapi/project/save":
			return providerJSON(`{"code":0,"data":{"project_id":"project-1"}}`), nil
		case "/v1/openapi/chat":
			submissions++
			if r.Header.Get("Idempotency-Key") != "catstv-direct-job-001-prompt" {
				t.Fatal("submission requires stable idempotency")
			}
			return providerJSON(`{"code":0,"data":{"thread_id":"lovart-task-1"}}`), nil
		case "/v1/openapi/chat/status":
			return providerJSON(`{"code":0,"data":{"status":"pending_confirmation","thread_id":"lovart-task-1"}}`), nil
		case "/v1/openapi/chat/result":
			return providerJSON(`{"code":0,"data":{"pending_confirmation":{"estimated_cost":3}}}`), nil
		default:
			t.Fatalf("unexpected Lovart call %s", path)
			return nil, nil
		}
	})}
	ctx := context.Background()
	keys := LovartCredentials{AccessKey: "test-access", SecretKey: "private-test-secret"}
	if err := p.saveCredential("owner", "lovart", keys); err != nil {
		t.Fatal(err)
	}
	path, err := p.credentialFile("owner", "lovart")
	if err != nil {
		t.Fatal(err)
	}
	raw, err := os.ReadFile(path)
	if err != nil || strings.Contains(string(raw), keys.SecretKey) || !strings.HasPrefix(string(raw), "enc:v1:") {
		t.Fatal("credentials must be encrypted")
	}
	wrong, _ := p.Status(ctx, "lovart", "other-owner")
	if wrong.Connected {
		t.Fatal("credentials must be isolated by account")
	}
	req := Request{Owner: "owner", Kind: "video", Prompt: "A model testing a video"}
	dir := filepath.Join(root, "catstv-direct-job-001", "output")
	job, err := p.runLovartAPI(ctx, req, dir)
	if err != nil || !job.Pending || job.JobID != "lovart-task-1" {
		t.Fatalf("job=%+v err=%v", job, err)
	}
	req.JobID = job.JobID
	job, err = p.runLovartAPI(ctx, req, dir)
	if err != nil || !job.NeedsApproval || job.ConfirmationCredits == nil || *job.ConfirmationCredits != 3 || submissions != 1 {
		t.Fatalf("quote=%+v, submits=%d, err=%v", job, submissions, err)
	}
}

func TestLibTVAuthorizationIssuesCatsTVClientAndChecksCallbackState(t *testing.T) {
	p := NewMediaProviders(t.TempDir())
	var redirect string
	p.http = &http.Client{Transport: providerFixtureTransport(func(r *http.Request) (*http.Response, error) {
		switch r.URL.String() {
		case libTVIssuer + "/register":
			var registration struct {
				Name      string   `json:"client_name"`
				Redirects []string `json:"redirect_uris"`
			}
			if json.NewDecoder(r.Body).Decode(&registration) != nil || registration.Name != "Cat’s TV" || len(registration.Redirects) != 1 {
				t.Fatal("invalid DCR request")
			}
			redirect = registration.Redirects[0]
			if !strings.HasPrefix(redirect, "http://127.0.0.1:") {
				t.Fatal("callback is not loopback")
			}
			return providerJSON(`{"client_id":"catstv-fixture"}`), nil
		case libTVIssuer + "/token":
			if r.ParseForm() != nil || r.Form.Get("client_id") != "catstv-fixture" || r.Form.Get("code_verifier") == "" || r.Form.Get("code") != "official-code" {
				t.Fatal("callback did not exchange the code using PKCE")
			}
			return providerJSON(`{"access_token":"fixture-token","refresh_token":"fixture-refresh","expires_in":3600,"token_type":"Bearer"}`), nil
		default:
			t.Fatalf("unexpected OAuth call %s", r.URL.Host)
			return nil, nil
		}
	})}
	ctx := context.Background()
	target, err := p.AuthorizeLibTV(ctx, "owner")
	if err != nil {
		t.Fatal(err)
	}
	authorize, err := url.Parse(target)
	if err != nil || authorize.Host != "mcp.liblib.tv" || authorize.Query().Get("code_challenge_method") != "S256" {
		t.Fatal("invalid authorization URL")
	}
	for _, state := range []string{"invalid", authorize.Query().Get("state")} {
		q := url.Values{"state": {state}, "code": {"official-code"}}
		res, err := http.Get(redirect + "?" + q.Encode())
		if err != nil {
			t.Fatal(err)
		}
		_ = res.Body.Close()
		if state == "invalid" && res.StatusCode != http.StatusBadRequest || state != "invalid" && res.StatusCode != http.StatusOK {
			t.Fatalf("callback returned %d", res.StatusCode)
		}
	}
	token, err := p.mediaToken(ctx, "owner", libTVOAuth)
	if err != nil || token.AccessToken != "fixture-token" {
		t.Fatalf("token was not saved: %v", err)
	}
	if _, err := p.mediaToken(ctx, "other-owner", libTVOAuth); err == nil {
		t.Fatal("other account obtained authorization")
	}
}

func TestDirectLibTVUsesStreamableHTTPForCatalogAndTaskStatus(t *testing.T) {
	server := mcp.NewServer(&mcp.Implementation{Name: "LibTV fixture", Version: "1"}, nil)
	type StatusInput struct {
		TaskID string `json:"task_id"`
	}
	type StatusOutput struct {
		TaskID string `json:"task_id"`
		Status string `json:"status"`
	}
	mcp.AddTool(server, &mcp.Tool{Name: "task_status"}, func(_ context.Context, _ *mcp.CallToolRequest, input StatusInput) (*mcp.CallToolResult, StatusOutput, error) {
		return nil, StatusOutput{TaskID: input.TaskID, Status: "pending"}, nil
	})
	testServer := httptest.NewServer(mcp.NewStreamableHTTPHandler(func(*http.Request) *mcp.Server { return server }, nil))
	defer testServer.Close()
	ctx := context.Background()
	session, status, err := connectMediaMCP(ctx, testServer.URL, "LibTV", testServer.Client())
	if err != nil {
		t.Fatal(err)
	}
	defer session.close()
	result, err := runLibTVPlugin(ctx, session, status, Request{Kind: "video", JobID: "mcp:task:libtv-fixture"}, t.TempDir())
	if err != nil || !result.Pending || result.JobID != "mcp:task:libtv-fixture" {
		t.Fatalf("result=%+v, err=%v", result, err)
	}
}

func TestLovartOAuthUsesConfiguredPublicClientAndExchangesWithLovart(t *testing.T) {
	p := NewMediaProviders(t.TempDir())
	ctx := context.Background()
	p.lovartClientID = ""
	if _, err := p.AuthorizeLovart(ctx, "owner"); err != errLovartClientRegistration {
		t.Fatalf("missing client accepted: %v", err)
	}
	p.lovartClientID = lovartOfficialPluginClientID
	p.http = &http.Client{Transport: providerFixtureTransport(func(req *http.Request) (*http.Response, error) {
		if req.URL.String() != lovartOAuth.endpoint.TokenURL || req.ParseForm() != nil ||
			req.Form.Get("client_id") != p.lovartClientID || req.Form.Get("code_verifier") == "" ||
			req.Form.Get("resource") != lovartOAuth.resource {
			t.Fatal("expected a direct Lovart OAuth request carrying PKCE")
		}
		return providerJSON(`{"access_token":"fixture","expires_in":3600,"token_type":"Bearer"}`), nil
	})}
	raw, err := p.AuthorizeLovart(ctx, "owner")
	if err != nil {
		t.Fatal(err)
	}
	target, err := url.Parse(raw)
	if err != nil || target.Host != "api.lovart.ai" {
		t.Fatal("authorization did not go directly to Lovart")
	}
	query := target.Query()
	callback := query.Get("redirect_uri")
	if !strings.HasPrefix(callback, "http://127.0.0.1:") {
		t.Fatal("authorization did not come back to CatsTV")
	}
	response, err := http.Get(callback + "?" + (url.Values{"code": {"test-code"}, "state": {query.Get("state")}}).Encode())
	if err != nil {
		t.Fatal(err)
	}
	_ = response.Body.Close()
	if response.StatusCode != http.StatusOK {
		t.Fatalf("callback returned %d", response.StatusCode)
	}
	token, err := p.mediaToken(ctx, "owner", lovartOAuth)
	if err != nil || token.AccessToken != "fixture" {
		t.Fatalf("direct OAuth token unavailable: %v", err)
	}
}

func TestLovartBoundClientRestart(t *testing.T) {
	p := NewMediaProviders(t.TempDir())
	p.lovartClientID = ""
	account := mediaOAuthAccount{ClientID: "test-client", Token: &oauth2.Token{AccessToken: "test"}}
	if err := p.saveCredential("owner", "lovart", account); err != nil {
		t.Fatal(err)
	}
	if p.boundLovartClient("owner") != "test-client" || p.boundLovartClient("other") != "" {
		t.Fatal("owner binding")
	}
	if _, err := p.mediaToken(context.Background(), "owner", lovartOAuth); err != nil {
		t.Fatal(err)
	}
	p.lovartClientID = "changed"
	if _, err := p.mediaToken(context.Background(), "owner", lovartOAuth); err == nil {
		t.Fatal("client mismatch")
	}
}
