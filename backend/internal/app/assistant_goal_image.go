package app

import (
	"time"

	"gorm.io/gorm"
	"infinite-canvas/backend/internal/assistantturns"
	"infinite-canvas/backend/internal/operations"
)

func (s *Service) GoalImageMockModel() string {
	key, _, _ := operations.GoalImageMockConfig(operations.GenerationTarget{}, s.assistantGenerationConfig)
	return key
}

func (s *Service) GrantAssistantGoalImages(userID, canvasID string, count, minutes int) (*assistantturns.GoalImageAuthorizationView, error) {
	if minutes < 1 || minutes > 60 {
		return nil, &assistantturns.Error{Reason: "invalid_goal_image_grant", Message: "授权有效期须为 1 到 60 分钟"}
	}
	modelKey, _, err := operations.GoalImageMockConfig(operations.GenerationTarget{}, s.assistantGenerationConfig)
	if err != nil {
		return nil, err
	}
	return s.AssistantTurns().AuthorizeGoalImages(userID, canvasID, modelKey, count, time.Duration(minutes)*time.Minute)
}

func (s *Service) SubmitAssistantGoalImage(userID string, lease assistantturns.GoalTaskLease, prompt string) (assistantturns.GoalImageAdmission, error) {
	return s.AssistantTurns().SubmitGoalImage(userID, lease, prompt, func(tx *gorm.DB, work assistantturns.GoalImageWork, grantedModel string) (string, int64, error) {
		domain := s.BindDomain(tx).(*operationSession)
		return operations.AdmitGoalImageInTx(tx, domain, userID, work, grantedModel, s.assistantGenerationConfig,
			func(plan operations.GenerationAuthorization, targets []operations.GenerationTarget, settings map[string]any) (map[string]any, error) {
				return domain.admitProductionUsing(userID, work.CanvasID, plan, targets, "", func(operations.GenerationTarget) (map[string]any, error) {
					return settings, nil
				})
			})
	})
}

func (s *Service) ObserveAssistantGoalImage(userID string, lease assistantturns.GoalTaskLease) (assistantturns.GoalImageObservation, error) {
	return s.AssistantTurns().ObserveGoalImageAsset(userID, lease, s.OpenResource)
}
