package localcreation

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

const lovartAPI = "https://lgw.lovart.ai/v1/openapi"

type LovartCredentials struct {
	AccessKey string `json:"accessKey"`
	SecretKey string `json:"secretKey"`
}

type lovartAPIResult struct {
	lovartResponse
	Items []struct {
		Artifacts []struct {
			Type    string `json:"type"`
			Content string `json:"content"`
		} `json:"artifacts"`
	} `json:"items"`
}

func (p *MediaProviders) lovartCall(ctx context.Context, credentials LovartCredentials, method, endpoint, key string, query url.Values, body any, dst any) error {
	ctx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	var reader io.Reader
	if body != nil {
		data, err := json.Marshal(body)
		if err != nil {
			return err
		}
		reader = bytes.NewReader(data)
	}
	addr := lovartAPI + endpoint
	if len(query) > 0 {
		addr += "?" + query.Encode()
	}
	req, err := http.NewRequestWithContext(ctx, method, addr, reader)
	if err != nil {
		return err
	}
	path, ts := req.URL.EscapedPath(), strconv.FormatInt(time.Now().Unix(), 10)
	h := hmac.New(sha256.New, []byte(credentials.SecretKey))
	_, _ = io.WriteString(h, method+"\n"+path+"\n"+ts)
	req.Header.Set("X-Access-Key", credentials.AccessKey)
	req.Header.Set("X-Timestamp", ts)
	req.Header.Set("X-Signature", hex.EncodeToString(h.Sum(nil)))
	req.Header.Set("X-Signed-Method", method)
	req.Header.Set("X-Signed-Path", path)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("User-Agent", "CatsTV/1")
	if key != "" {
		req.Header.Set("Idempotency-Key", key)
	}
	resp, err := p.http.Do(req)
	if err != nil {
		return errors.New("无法连接 Lovart 官方接口，请检查网络")
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusUnauthorized || resp.StatusCode == http.StatusForbidden {
		return errors.New("Lovart 拒绝了账户密钥，请核对 Access Key 和 Secret Key")
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return errors.New("Lovart 官方接口返回异常，请刷新同一任务后再试")
	}
	var envelope struct {
		Code int             `json:"code"`
		Data json.RawMessage `json:"data"`
	}
	raw, err := io.ReadAll(io.LimitReader(resp.Body, 8<<20))
	if err != nil || json.Unmarshal(raw, &envelope) != nil || envelope.Code != 0 {
		return errors.New("Lovart 未返回可用结果，请在原任务中检查状态")
	}
	if dst == nil {
		return nil
	}
	if len(envelope.Data) > 0 && string(envelope.Data) != "null" {
		raw = envelope.Data
	}
	if json.Unmarshal(raw, dst) != nil {
		return errors.New("Lovart 返回的数据格式无效")
	}
	return nil
}

func (p *MediaProviders) runLovartAPI(ctx context.Context, req Request, dir string) (Result, error) {
	result := Result{JobID: req.JobID}
	if strings.HasPrefix(req.JobID, "mcp:") {
		return result, errors.New("此历史任务来自原连接。请在 Lovart 查看成品，或通过新连接生成")
	}
	var credentials LovartCredentials
	if err := p.readCredential(req.Owner, "lovart", &credentials); err != nil {
		return result, errors.New("请先在 Cat’s TV 连接 Lovart 账号")
	}
	key := filepath.Base(filepath.Dir(dir))
	if !requestIDPattern.MatchString(key) {
		return result, ErrInvalidRequest
	}
	if req.JobID == "" {
		var project struct {
			ID string `json:"project_id"`
		}
		if err := p.lovartCall(ctx, credentials, http.MethodPost, "/project/save", key+"-project", nil, map[string]any{
			"project_id": "", "canvas": "", "project_cover_list": []string{}, "pic_count": 0, "project_type": 3, "project_name": "Cat’s TV",
		}, &project); err != nil {
			return result, err
		}
		if !lovartThreadID.MatchString(project.ID) {
			return result, errors.New("Lovart 未返回创作项目编号")
		}
		var response lovartResponse
		if err := p.lovartCall(ctx, credentials, http.MethodPost, "/chat", key+"-prompt", nil, map[string]any{
			"project_id": project.ID, "prompt": lovartPrompt(req, req.Prompt),
		}, &response); err != nil {
			return result, err
		}
		if !lovartThreadID.MatchString(response.ThreadID) {
			return result, errors.New("Lovart 未返回任务编号，请在 Lovart 查看原任务")
		}
		result.JobID = response.ThreadID
		if err := rememberProviderJob(ctx, result.JobID); err != nil {
			return result, err
		}
		result.Pending = true
		return result, nil
	}
	if !lovartThreadID.MatchString(req.JobID) {
		return result, ErrInvalidRequest
	}
	query := url.Values{"thread_id": {req.JobID}}
	var state lovartResponse
	if err := p.lovartCall(ctx, credentials, http.MethodGet, "/chat/status", "", query, nil, &state); err != nil {
		return result, receiptQueryError{err}
	}
	switch state.Status {
	case "abort", "failed", "cancelled":
		return result, errors.New("Lovart 已终止生成，请在 Lovart 查看原任务")
	case "running", "queued", "pending", "pending_confirmation", "done":
	default:
		return result, errors.New("Lovart 返回了未知的任务状态")
	}
	if state.ThreadID != "" && state.ThreadID != req.JobID {
		return result, ErrInvalidRequest
	}
	var detail lovartAPIResult
	if err := p.lovartCall(ctx, credentials, http.MethodGet, "/chat/result", "", query, nil, &detail); err != nil {
		if !req.Confirm && state.Status != "done" && state.Status != "pending_confirmation" {
			result.Pending = true
			return result, nil
		}
		return result, receiptQueryError{err}
	}
	if detail.ThreadID != "" && detail.ThreadID != req.JobID {
		return result, ErrInvalidRequest
	}
	if approval, credits := detail.approval(); approval || state.Status == "pending_confirmation" {
		if req.Confirm && credits != nil && req.ConfirmationCredits != nil && *credits == *req.ConfirmationCredits {
			if err := p.lovartCall(ctx, credentials, http.MethodPost, "/chat/confirm", key+"-confirm", nil, map[string]any{"thread_id": req.JobID}, nil); err != nil {
				return result, err
			}
			result.Pending = true
			return result, nil
		}
		result.NeedsApproval, result.ConfirmationCredits = true, credits
		return result, nil
	}
	if state.Status == "done" {
		for _, item := range detail.Items {
			for _, a := range item.Artifacts {
				if a.Type != req.Kind || a.Content == "" {
					continue
				}
				path, err := saveProviderMedia(ctx, dir, a.Content, req.Kind)
				result.Path = path
				return result, err
			}
		}
		if len(detail.Failures) > 0 {
			return result, errors.New("Lovart 未生成所需类型的素材，请查看原任务")
		}
		// The official API can mark the reply done before its media subtask starts.
		marker := filepath.Join(dir, ".lovart-missing-artifact")
		if info, err := os.Stat(marker); err == nil && time.Since(info.ModTime()) > time.Minute {
			return result, errors.New("Lovart 已结束，未返回与节点类型相符的成品")
		} else if errors.Is(err, os.ErrNotExist) {
			if err := os.WriteFile(marker, nil, 0600); err != nil {
				return result, err
			}
		}
	}
	result.Pending = true
	return result, nil
}
