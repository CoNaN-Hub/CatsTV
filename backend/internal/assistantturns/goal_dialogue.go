package assistantturns

import (
	"encoding/json"
	"slices"
	"strings"
)

// Each addressed turn is a durable read-only job. Its output and wait edge
// commit together through the same scheduler as any other prerequisite.
type GoalPeer struct {
	ID     string `json:"id"`
	Title  string `json:"title"`
	Kind   string `json:"kind"`
	Status string `json:"status"`
}

type GoalExchange struct {
	Answer     string `json:"answer,omitempty"`
	ID         string `json:"id"`
	From       string `json:"from"`
	To         string `json:"to"`
	Question   string `json:"question"`
	Assignment string `json:"assignment,omitempty"`
}

func goalTeamContext(current goalTaskState, tasks []goalTaskState, byID map[string]goalTaskState) ([]GoalPeer, []GoalExchange) {
	// Waiting for a reply from a downstream task would deadlock the caller.
	children := make(map[string][]string)
	for _, task := range tasks {
		for _, parent := range task.view.DependsOn {
			children[parent] = append(children[parent], task.TaskID)
		}
	}
	blocked := map[string]bool{current.TaskID: true}
	queue := []string{current.TaskID}
	for i := 0; i < len(queue); i++ {
		for _, child := range children[queue[i]] {
			if !blocked[child] {
				blocked[child] = true
				queue = append(queue, child)
			}
		}
	}
	var peers []GoalPeer
	var messages []GoalExchange
	joint := jointGate(current.view.QualityGate)
	inherit := current.RequestedByTaskID == "" && auditDraft(current.view)
	for _, t := range tasks {
		if t.view.ReplyAs != "" {
			prior := t.Status == goalCompleted && slices.Contains(current.view.DependsOn, t.TaskID) &&
				(t.RequestedByTaskID == current.TaskID || (t.RequestedByTaskID == current.RequestedByTaskID && current.view.ReplyAs == t.view.ReplyAs))
			if joint || (inherit && !prior) {
				// Only reviewed answers still linked to the draft under review.
				owner := byID[t.RequestedByTaskID]
				if t.Status == goalCompleted && owner.Status == goalCompleted &&
					slices.Contains(current.view.DependsOn, owner.TaskID) && slices.Contains(owner.view.DependsOn, t.TaskID) {
					var result struct {
						Text   string
						Review struct{ Approved bool }
					}
					if json.Unmarshal(t.view.Output, &result) == nil && result.Review.Approved && strings.TrimSpace(result.Text) != "" {
						messages = append(messages, GoalExchange{ID: t.TaskID, From: owner.TaskID, To: t.view.ReplyAs, Question: t.view.Instruction, Answer: result.Text})
					}
				}
				continue
			}
			if t.TaskID == current.TaskID || prior {
				msg := GoalExchange{ID: t.TaskID, From: t.RequestedByTaskID, To: t.view.ReplyAs, Question: t.view.Instruction}
				if t.TaskID == current.TaskID {
					msg.Assignment = byID[t.view.ReplyAs].view.Instruction
				}
				messages = append(messages, msg)
			}
			continue
		}
		if !blocked[t.TaskID] && !jointGate(t.view.QualityGate) && t.view.MediaMode == "" && (goalTaskLive(t.Status) || t.Status == goalCompleted) {
			peers = append(peers, GoalPeer{ID: t.TaskID, Title: t.view.Title, Kind: t.view.Kind, Status: t.Status})
		}
	}
	return peers, messages
}

func validateGoalQuestions(tasks []goalTaskState, caller string, change goalGraphMutation) error {
	byID := make(map[string]goalTaskState, len(tasks))
	for _, t := range tasks {
		byID[t.TaskID] = t
	}
	for _, rewire := range change.RewireDeps {
		if byID[rewire.TaskID].view.ReplyAs != "" {
			return invalidGoalProject()
		}
	}
	for _, amend := range change.AmendTasks {
		if byID[amend.TaskID].view.ReplyAs != "" {
			return invalidGoalProject()
		}
	}
	for _, spec := range change.AddTasks {
		if spec.ReplyAs == "" {
			continue
		}
		peer, ok := byID[spec.ReplyAs]
		if !ok || caller == "" || caller == peer.TaskID || byID[caller].view.ReplyAs != "" || peer.view.ReplyAs != "" ||
			peer.view.MediaMode != "" || (!goalTaskLive(peer.Status) && peer.Status != goalCompleted) ||
			spec.Kind != "analysis" || spec.DeliverToCanvas || spec.TargetNodeID != "" || spec.QualityGate != "" ||
			len(spec.DependsOn) == 0 || spec.DependsOn[0] != peer.TaskID || len(change.alsoWaitTaskIDs()) != 0 {
			return goalError("goal_peer_invalid", "请选择同工程中另一位可答复的专员")
		}
		for _, id := range spec.DependsOn[1:] {
			prev := byID[id]
			if prev.RequestedByTaskID != caller || prev.view.ReplyAs != peer.TaskID || prev.Status != goalCompleted {
				return invalidGoalProject()
			}
		}
		for _, prev := range tasks {
			if prev.RequestedByTaskID == caller && prev.view.ReplyAs == peer.TaskID && strings.TrimSpace(prev.view.Instruction) == strings.TrimSpace(spec.Instruction) {
				return goalError("goal_peer_duplicate", "相同问题已提出，请使用现有答复")
			}
		}
	}
	return nil
}
