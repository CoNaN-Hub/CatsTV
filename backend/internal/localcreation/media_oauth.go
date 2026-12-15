package localcreation

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"os"
	"sync"
	"time"

	"golang.org/x/oauth2"
)

const libTVMCP = "https://mcp.liblib.tv/mcp"
const libTVIssuer = "https://mcp.liblib.tv"

var libTVScopes = []string{"libtv:account:read", "libtv:project:read", "libtv:project:write", "libtv:task:write"}

type mediaOAuthAccount struct {
	ClientID     string        `json:"client_id"`
	ClientSecret string        `json:"client_secret,omitempty"`
	RedirectURL  string        `json:"redirect_url"`
	Token        *oauth2.Token `json:"token"`
}

type mediaOAuthLogin struct{ url string }

type mediaOAuthProvider struct {
	id       string
	label    string
	issuer   string
	resource string
	endpoint oauth2.Endpoint
	scopes   []string
}

var (
	libTVOAuth = mediaOAuthProvider{id: "libtv", label: "LibTV", issuer: libTVIssuer, resource: libTVMCP, scopes: libTVScopes,
		endpoint: oauth2.Endpoint{AuthURL: libTVIssuer + "/authorize", TokenURL: libTVIssuer + "/token", AuthStyle: oauth2.AuthStyleInParams}}
	lovartOAuth = mediaOAuthProvider{id: "lovart", label: "Lovart", issuer: "https://api.lovart.ai/api/www", resource: "https://lgw.lovart.ai/v1/openapi/mcp/widgets",
		endpoint: oauth2.Endpoint{AuthURL: "https://api.lovart.ai/api/www/oauth/authorize", TokenURL: "https://api.lovart.ai/api/www/oauth/token", AuthStyle: oauth2.AuthStyleInParams}}
)

func (a mediaOAuthAccount) config(provider mediaOAuthProvider) oauth2.Config {
	return oauth2.Config{
		ClientID: a.ClientID, ClientSecret: a.ClientSecret, RedirectURL: a.RedirectURL, Scopes: provider.scopes, Endpoint: provider.endpoint,
	}
}

func (p *MediaProviders) AuthorizeLibTV(ctx context.Context, owner string) (string, error) {
	return p.authorizeMedia(ctx, owner, libTVOAuth)
}

func (p *MediaProviders) AuthorizeLovart(ctx context.Context, owner string) (string, error) {
	if p.boundLovartClient(owner) == "" {
		return "", errLovartClientRegistration
	}
	return p.authorizeMedia(ctx, owner, lovartOAuth)
}

func (p *MediaProviders) authorizeMedia(ctx context.Context, owner string, provider mediaOAuthProvider) (string, error) {
	if owner == "" {
		return "", ErrInvalidRequest
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	loginKey := provider.id + "\x00" + owner
	if login := p.logins[loginKey]; login != nil {
		return login.url, nil
	}
	listener, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		return "", errors.New("无法启动 Cat’s TV 本机授权回调")
	}
	redirect := "http://" + listener.Addr().String() + "/callback"
	account := mediaOAuthAccount{RedirectURL: redirect}
	if provider.id == lovartOAuth.id {
		account.ClientID = p.boundLovartClient(owner)
	}
	if provider.id == libTVOAuth.id {
		account, err = p.registerLibTV(ctx, redirect)
	}
	if err != nil {
		_ = listener.Close()
		return "", err
	}
	conf := account.config(provider)
	state, verifier := rand.Text(), oauth2.GenerateVerifier()
	login := &mediaOAuthLogin{url: conf.AuthCodeURL(state, oauth2.S256ChallengeOption(verifier), oauth2.SetAuthURLParam("resource", provider.resource))}
	lifetime, cancel := context.WithTimeout(context.Background(), 5*time.Minute)
	handler := http.NewServeMux()
	var callback sync.Once
	handler.HandleFunc("GET /callback", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		reply := r.URL.Query()
		if subtle.ConstantTimeCompare([]byte(reply.Get("state")), []byte(state)) != 1 ||
			(reply.Get("iss") != "" && reply.Get("iss") != provider.issuer && reply.Get("iss") != provider.issuer+"/") {
			http.Error(w, "授权请求无法验证，请回到 Cat’s TV。", http.StatusBadRequest)
			return
		}
		handled := false
		callback.Do(func() {
			handled = true
			defer cancel()
			code := reply.Get("code")
			if code == "" || reply.Get("error") != "" {
				http.Error(w, provider.label+" 授权未完成。请回到 Cat’s TV。", http.StatusBadRequest)
				return
			}
			exchange, done := context.WithTimeout(context.WithValue(lifetime, oauth2.HTTPClient, p.http), 15*time.Second)
			defer done()
			token, err := conf.Exchange(exchange, code, oauth2.VerifierOption(verifier), oauth2.SetAuthURLParam("resource", provider.resource))
			if err == nil && token != nil && token.Valid() {
				lock := p.oauthLock(owner, provider.id)
				lock.Lock()
				account.Token = token
				err = p.saveCredential(owner, provider.id, account)
				lock.Unlock()
			} else if err == nil {
				err = errors.New("invalid token")
			}
			if err != nil {
				http.Error(w, "无法保存 "+provider.label+" 授权。请回到 Cat’s TV 重试。", http.StatusBadGateway)
				return
			}
			_, _ = io.WriteString(w, provider.label+" 授权成功。请回到 Cat’s TV。")
		})
		if !handled {
			http.Error(w, "此授权链接已使用。", http.StatusGone)
		}
	})
	server := &http.Server{Handler: handler, ReadHeaderTimeout: 5 * time.Second, MaxHeaderBytes: 16 << 10}
	p.logins[loginKey] = login
	go func() {
		<-lifetime.Done()
		shutdown, done := context.WithTimeout(context.Background(), time.Second)
		defer done()
		_ = server.Shutdown(shutdown)
		p.mu.Lock()
		defer p.mu.Unlock()
		if p.logins[loginKey] == login {
			delete(p.logins, loginKey)
		}
	}()
	go func() { defer cancel(); _ = server.Serve(listener) }()
	return login.url, nil
}

func (p *MediaProviders) registerLibTV(ctx context.Context, redirect string) (mediaOAuthAccount, error) {
	payload, err := json.Marshal(map[string]any{
		"client_name": "Cat’s TV", "redirect_uris": []string{redirect}, "grant_types": []string{"authorization_code", "refresh_token"},
		"response_types": []string{"code"}, "token_endpoint_auth_method": "none",
	})
	if err != nil {
		return mediaOAuthAccount{}, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, libTVIssuer+"/register", bytes.NewReader(payload))
	if err != nil {
		return mediaOAuthAccount{}, err
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := p.http.Do(req)
	if err != nil {
		return mediaOAuthAccount{}, errors.New("无法连接 LibTV 官方授权服务")
	}
	defer resp.Body.Close()
	var registered struct {
		ClientID     string   `json:"client_id"`
		ClientSecret string   `json:"client_secret"`
		Redirects    []string `json:"redirect_uris"`
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 || json.NewDecoder(io.LimitReader(resp.Body, 128<<10)).Decode(&registered) != nil ||
		registered.ClientID == "" || (len(registered.Redirects) > 0 && (len(registered.Redirects) != 1 || registered.Redirects[0] != redirect)) {
		return mediaOAuthAccount{}, errors.New("LibTV 未接受 Cat’s TV 的本机客户端注册")
	}
	return mediaOAuthAccount{ClientID: registered.ClientID, ClientSecret: registered.ClientSecret, RedirectURL: redirect}, nil
}

func (p *MediaProviders) oauthLock(owner, provider string) *sync.Mutex {
	lock, _ := p.oauthLocks.LoadOrStore(provider+"\x00"+owner, &sync.Mutex{})
	return lock.(*sync.Mutex)
}

func (p *MediaProviders) mediaToken(ctx context.Context, owner string, provider mediaOAuthProvider) (*oauth2.Token, error) {
	lock := p.oauthLock(owner, provider.id)
	lock.Lock()
	defer lock.Unlock()
	var account mediaOAuthAccount
	if err := p.readCredential(owner, provider.id, &account); err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return nil, errors.New("请先在 Cat’s TV 登录并授权 " + provider.label + " 账号")
		}
		return nil, errors.New("无法读取本机 " + provider.label + " 授权，请重新连接")
	}
	if provider.id == lovartOAuth.id && (account.ClientID == "" || (p.lovartClientID != "" && account.ClientID != p.lovartClientID)) {
		return nil, errors.New("请重新授权 Lovart 账号")
	}
	if account.Token.Valid() {
		return account.Token, nil
	}
	if account.Token == nil || account.Token.RefreshToken == "" {
		return nil, errors.New(provider.label + " 授权已过期，请重新登录")
	}
	ctx, cancel := context.WithTimeout(context.WithValue(ctx, oauth2.HTTPClient, p.http), 15*time.Second)
	defer cancel()
	conf := account.config(provider)
	token, err := conf.TokenSource(ctx, account.Token).Token()
	if err != nil {
		var reply *oauth2.RetrieveError
		if errors.As(err, &reply) && reply.ErrorCode == "invalid_grant" {
			return nil, errors.New(provider.label + " 授权已过期，请重新登录")
		}
		return nil, errors.New("暂时无法刷新 " + provider.label + " 授权，请检查网络后重试")
	}
	account.Token = token
	if err := p.saveCredential(owner, provider.id, account); err != nil {
		return nil, errors.New("无法保存刷新后的 " + provider.label + " 授权")
	}
	return token, nil
}
