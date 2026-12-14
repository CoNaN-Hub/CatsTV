package assistantturns

import (
	"regexp"
	"slices"
	"strings"

	"gorm.io/gorm"
	"infinite-canvas/backend/internal/model"
)

// A reviewer may identify omissions, but only the original request supplies
// the card type, title and writing instructions.
var newDraftClause = regexp.MustCompile(`(?is)^(?:请)?(?:另请|另外|另|再|并|还需|同时)?(?:单独)?(?:新建|创建|增加|新增|补充|交付|输出)\s*(?:一张|一份)?\s*(文本|文字|markdown)\s*卡\s*[:：]?\s*《([^《》]+)》\s*(?:[:：]\s*(.+))?$`)
var noNewDraft = regexp.MustCompile(`(?i)无需|不要|禁止|取消|改为|替换|覆盖|原卡|已有卡|仅规划|不写入|先别|暂不|不得|不再|不允许|仅限|只需|只要|只做|只读|如果|假如|例如|举例|示例|do not|don't|review only`)

// A sentence in quoted dialogue cannot authorize a new canvas card.
func draftClauses(request string) []string {
	pairs := map[rune]rune{'《': '》', '「': '」', '『': '』', '“': '”', '"': '"'}
	var ends []rune
	var clauses []string
	start := 0
	for i, r := range request {
		if n := len(ends); n > 0 && ends[n-1] == r {
			ends = ends[:n-1]
		} else if close, ok := pairs[r]; ok {
			ends = append(ends, close)
		} else if len(ends) == 0 && strings.ContainsRune("。；;\n", r) {
			clauses = append(clauses, request[start:i])
			start = i + len(string(r))
		}
	}
	if len(ends) > 0 {
		return nil
	}
	return append(clauses, request[start:])
}

// A brief may reference a sibling that the reviewer listed later.
var draftSources = regexp.MustCompile(`^(?:请)?(?:依据|基于|根据|沿用|使用|汇总|对照|综合)\s*(《[^》]+》(?:[、，,和及与 \t]+《[^》]+》)*)`)
var draftTitle = regexp.MustCompile(`《([^》]+)》`)

func planJointSupplement(tx *gorm.DB, goal *model.AssistantGoal, source Record, tasks []goalTaskState, gate GoalTaskView, missing []string, change *goalGraphMutation) (bool, error) {
	if len(missing) > goalMaxTasksPerMutation || len(tasks)+len(missing) > goalTaskHardLimit || source.HandoffNodeID != "" || noNewDraft.MatchString(goal.UserRequest) {
		return false, nil
	}
	mutations, err := readGoalMutations(tx, *goal)
	if err != nil {
		return false, err
	}
	for _, m := range mutations {
		if m.Actor == "user" || m.TurnID != "" {
			return false, nil
		}
	}
	used := map[string]bool{}
	ids := map[string]bool{}
	for _, t := range tasks {
		used[strings.ToLower(strings.TrimSpace(t.view.Title))] = true
		ids[t.TaskID] = true
		if t.view.TargetNodeID != "" || t.Failure == goalTaskCancelled {
			return false, nil
		}
	}
	clauses := draftClauses(goal.UserRequest)

	briefs := map[string]string{}
	rewire := GoalTaskRewire{TaskID: gate.ID}
	for i, name := range missing {
		title := strings.TrimSpace(name)
		key := strings.ToLower(title)
		if used[key] {
			return false, nil
		}
		used[key] = true
		var spec GoalTaskSpec
		for _, clause := range clauses {
			m := newDraftClause.FindStringSubmatch(strings.TrimSpace(clause))
			if m == nil || strings.TrimSpace(m[2]) != title {
				continue
			}
			if spec.ID != "" {
				return false, nil
			}
			id := "supplement_" + string(rune('a'+i))
			if ids[id] {
				return false, nil
			}
			kind := "text"
			if strings.EqualFold(m[1], "markdown") {
				kind = "markdown"
			}
			briefs[id] = strings.TrimSpace(m[3])
			spec = GoalTaskSpec{ID: id, Kind: kind, Title: title, Instruction: "结合已交付稿件，仅完成用户要求的这一项：" + m[0], DeliverToCanvas: true, DependsOn: slices.Clone(gate.DependsOn)}
		}
		if validateGoalTaskSpec(spec, 6000) != nil {
			return false, nil
		}
		change.AddTasks = append(change.AddTasks, spec)
		rewire.AddDependsOn = append(rewire.AddDependsOn, spec.ID)
	}
	graph := make([]GoalTaskSpec, 0, len(tasks)+len(missing))
	for _, task := range tasks {
		graph = append(graph, task.view.GoalTaskSpec)
	}
	for i := range change.AddTasks {
		spec := &change.AddTasks[i]
		if match := draftSources.FindStringSubmatch(briefs[spec.ID]); match != nil {
			for _, ref := range draftTitle.FindAllStringSubmatch(match[1], -1) {
				for _, other := range change.AddTasks {
					if other.Title == strings.TrimSpace(ref[1]) && !slices.Contains(spec.DependsOn, other.ID) {
						spec.DependsOn = append(spec.DependsOn, other.ID)
					}
				}
			}
		}
		graph = append(graph, *spec)
	}
	if validateGoalGraph(graph) != nil {
		return false, nil
	}
	change.RewireDeps = []GoalTaskRewire{rewire}
	return true, nil
}
