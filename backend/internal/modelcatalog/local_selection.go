package modelcatalog

import (
	"encoding/json"
	"slices"
	"strings"
)

// ValidateLocalTaskSelection checks new submissions and retries against the
// saved switches. ChannelID is reserved for system routing. Desktop clients
// identify a saved BYOK connection separately from its URL and credentials.
func ValidateLocalTaskSelection(input map[string]any, readConfig func() ([]byte, error)) error {
	cfg, _ := input["config"].(map[string]any)
	model := admissionString(cfg["model"])
	if model == "" {
		return nil
	}
	body, err := readConfig()
	if err != nil {
		return err
	}
	var snapshot struct {
		Channels []struct {
			ID             string            `json:"id"`
			LegacyIDs      []string          `json:"legacyIds"`
			BaseURL        string            `json:"baseUrl"`
			APIKey         string            `json:"apiKey"`
			Enabled        *bool             `json:"enabled"`
			DisabledModels []string          `json:"disabledModels"`
			ModelAliases   map[string]string `json:"modelAliases"`
		} `json:"channels"`
	}
	if err := json.Unmarshal(body, &snapshot); err != nil {
		return InvalidModelSelection("无法读取 API 配置，请检查模型设置")
	}
	id := admissionString(cfg["localChannelId"])
	base := strings.TrimRight(admissionString(cfg["baseUrl"]), "/")
	key := admissionString(cfg["apiKey"])
	var blocked error
	for _, channel := range snapshot.Channels {
		if id != "" {
			if channel.ID != id && !slices.Contains(channel.LegacyIDs, id) {
				continue
			}
		} else if strings.TrimRight(strings.TrimSpace(channel.BaseURL), "/") != base || strings.TrimSpace(channel.APIKey) != key {
			// Older task inputs have only endpoint and key. A paused account
			// must not disable another key at the same endpoint.
			continue
		}
		var reason error
		if channel.Enabled != nil && !*channel.Enabled {
			reason = InvalidModelSelection("此 API 已停用，请在设置中开启或选择其他 API")
		} else if alias := strings.TrimSpace(channel.ModelAliases[model]); slices.Contains(channel.DisabledModels, model) || (alias != "" && slices.Contains(channel.DisabledModels, alias)) {
			reason = InvalidModelSelection("此模型已停用，请在 API 设置中开启或选择其他模型")
		}
		if id != "" && channel.ID == id {
			return reason
		}
		if id == "" && reason == nil {
			return nil
		}
		blocked = reason
	}
	// Unbound requests such as testing a new API before saving remain valid.
	return blocked
}
