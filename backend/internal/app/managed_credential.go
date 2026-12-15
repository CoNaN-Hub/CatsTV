package app

import (
	"infinite-canvas/backend/internal/catstv"
	"infinite-canvas/backend/internal/generation"
)

const managedCatsTVRef = catstv.CredentialRef

func (s *Service) SetCatsTV(connection *catstv.Service) {
	if s != nil {
		s.catsTV = connection
	}
}

func (s *Service) CatsTV() *catstv.Service {
	if s == nil {
		return nil
	}
	return s.catsTV
}

func (s *Service) resolveManagedCatsTVSecrets(input map[string]any) (map[string]any, error) {
	return generation.ResolveManagedCatsTVSecrets(input, s.catsTV, s.ReadLocalModelConfig)
}

func (s *Service) lookupCatsTVCredential() (apiKey, baseURL, accountID, tokenID string, err error) {
	return generation.LookupCatsTVCredential(s.catsTV, s.ReadLocalModelConfig)
}

func (s *Service) resolveChannelModelsRequest(input *ChannelModelsRequest) error {
	return generation.ResolveChannelModelsRequest(input, s.catsTV, s.ReadLocalModelConfig)
}

func (s *Service) ResolveCustomRelayAPIKey(targetURL, incoming string) (string, error) {
	return generation.ResolveCustomRelayKey(targetURL, incoming, s.catsTV, s.ReadLocalModelConfig)
}
