package app

import (
	"errors"

	"gorm.io/gorm"
	"infinite-canvas/backend/internal/assistantturns"
	"infinite-canvas/backend/internal/operations"
)

func (s *Service) PrepareAssistantGoalMedia(userID string, lease assistantturns.GoalTaskLease, prompt string) (string, error) {
	return s.AssistantTurns().PrepareGoalMedia(userID, lease, prompt, func(tx *gorm.DB, work assistantturns.GoalMediaWork) error {
		domain := s.BindDomain(tx)
		order, err := operations.PrepareGoalMediaOrder(domain, work, userID)
		if err != nil {
			business := operations.AsError(err)
			return &assistantturns.Error{Reason: business.Reason, Message: business.Message}
		}
		return operations.UpsertGenerationOrderInTx(tx, userID, order)
	})
}

func (s *Service) approveAssistantGoalMedia(userID, proposalID string) (result any, err error) {
	err = s.repo.DB().Transaction(func(tx *gorm.DB) error {
		order, err := operations.LookupOrderForApprovalInDB(tx, userID, proposalID)
		if err != nil {
			return err
		}
		if order.GoalMedia == nil {
			return operations.Conflict("goal_media_stale", "目标工程生成单已变化", nil)
		}
		if order.Status == operations.GenerationOrderSubmitted {
			result = operations.SubmittedOrderResponse(order)
			return nil
		}
		work, err := s.AssistantTurns().GoalMediaApprovalWork(tx, userID, proposalID, *order.GoalMedia)
		if err != nil {
			var business *assistantturns.Error
			if errors.As(err, &business) {
				return operations.Conflict(business.Reason, business.Message, nil)
			}
			return err
		}
		domain := s.BindDomain(tx).(*operationSession)
		result, err = operations.ApproveGoalMediaInTx(tx, domain, userID, work, order, func(plan operations.GenerationAuthorization, targets []operations.GenerationTarget) (any, error) {
			return domain.admitProductionTargets(userID, work.CanvasID, plan, targets)
		})
		return err
	})
	return result, err
}
