package app

import (
	"context"
	"errors"

	"infinite-canvas/backend/internal/catstv"
	"infinite-canvas/backend/internal/modelcatalog"
)

// Desktop execution uses its provider snapshot, not hosted database channels.
// The public sanitizer excludes execution addresses, headers and credentials.
func (s *operationSession) AgentModelCatalog() (*modelcatalog.CatalogResponse, error) {
	if !s.service.IsLocalMode() {
		return s.service.ModelCatalog(nil)
	}
	body, err := s.service.ReadLocalModelConfig()
	if err != nil {
		return nil, err
	}
	return modelcatalog.PublicCatalogFromLocalSnapshot(body, s.service.PluginDomain().LookupWorkflow)
}

func (s *operationSession) EstimateServerPricing(ctx context.Context, req catstv.PricingEstimateRequest) (catstv.PricingEstimateResponse, error) {
	if s.service == nil || s.service.catsTV == nil || !s.service.catsTV.HasManagedCredential() {
		return catstv.PricingEstimateResponse{}, errors.New("catstv connection unavailable")
	}
	return s.service.catsTV.EstimatePricing(ctx, req)
}
