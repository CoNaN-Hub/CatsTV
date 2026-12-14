package assistantturns_test

import (
	"encoding/json"
	"reflect"
	"strings"
	"testing"

	"infinite-canvas/backend/internal/assistantturns"
)

func TestGoalJointReview(t *testing.T) {
	const conflict = `{"findings":[{"id":"a","status":"pass","quote":"蓝围巾"},{"id":"b","status":"fail","quote":"红围巾","reason":"与开场蓝围巾冲突"}],"missing":[]}`
	for _, scenario := range []string{"repair", "double", "second-failure", "review-only", "missing", "edited", "punctuation", "false-quote", "missing-row"} {
		t.Run(scenario, func(t *testing.T) {
			fx := openTurnFixture(t)
			openGoalSource(t, fx, continuationSource, assistantturns.PermissionCanvas)
			mode := "joint-repair"
			if scenario == "review-only" {
				mode = "joint-review"
			}
			project := createCoreGoal(t, fx, []assistantturns.GoalTaskSpec{
				{ID: "a", Kind: "text", DeliverToCanvas: true},
				{ID: "b", Kind: "markdown", DeliverToCanvas: true},
				{ID: "joint", Kind: "analysis", QualityGate: mode, DependsOn: []string{"a", "b"}},
			})
			claim := func(n int) []assistantturns.GoalTaskClaim {
				t.Helper()
				items, err := fx.turns.ClaimGoalTasks(fx.userID, n)
				if err != nil || len(items) != n {
					t.Fatalf("claim count %d %v", len(items), err)
				}
				return items
			}
			finish := func(job assistantturns.GoalTaskClaim, raw string) {
				t.Helper()
				if err := fx.turns.FinishGoalTask(fx.userID, job.Lease, json.RawMessage(raw), ""); err != nil {
					t.Fatal(err)
				}
			}
			read := func() assistantturns.GoalProjectView {
				t.Helper()
				p, err := fx.turns.GoalProject(fx.userID, project.ID)
				if err != nil {
					t.Fatal(err)
				}
				return p
			}
			const blue = `{"text":"他戴蓝围巾","review":{"approved":true}}`
			const red = `{"text":"他戴红围巾。","review":{"approved":true}}`
			for _, job := range claim(2) {
				if job.Task.ID == "a" {
					finish(job, blue)
				} else {
					finish(job, red)
				}
			}
			gate := claim(1)[0]
			before := read()
			report := conflict
			switch scenario {
			case "double":
				report = strings.Replace(conflict, `"status":"pass"`, `"status":"fail","reason":"开场补全地点"`, 1)
			case "missing":
				report = strings.ReplaceAll(strings.ReplaceAll(conflict, `"fail"`, `"pass"`), `"missing":[]`, `"missing":["缺声音设计"]`)
			case "edited":
				doc := fx.readCanvas(t)
				for _, v := range doc["nodes"].([]any) {
					n := v.(map[string]any)
					if n["title"] == "b" {
						n["metadata"].(map[string]any)["content"] = "用户修改"
					}
				}
				fx.writeCanvas(t, doc)
			case "punctuation":
				report = strings.Replace(conflict, "红围巾", "。", 1)
			case "false-quote":
				report = strings.ReplaceAll(strings.ReplaceAll(conflict, "红围巾", "伪造"), "fail", "pass")
			case "missing-row":
				report = `{"findings":[{"id":"a","status":"pass","quote":"蓝围巾"}],"missing":[]}`
			}
			canvas := fx.readCanvas(t)
			finish(gate, report)
			p := read()
			if !reflect.DeepEqual(canvas, fx.readCanvas(t)) {
				t.Fatal("review modified canvas")
			}
			if scenario == "double" {
				jobs := claim(2)
				for _, j := range jobs {
					var target struct{ NodeID string }
					index := 0
					if j.Task.ID == "b" {
						index = 1
					}
					json.Unmarshal(before.Tasks[index].Output, &target)
					if target.NodeID == "" || j.Task.TargetNodeID != target.NodeID || j.Task.Revision != 2 {
						t.Fatal("wrong repair target")
					}
					finish(j, blue)
				}
				finish(claim(1)[0], `{"findings":[{"id":"a","status":"pass","quote":"蓝围巾"},{"id":"b","status":"pass","quote":"蓝围巾"}],"missing":[]}`)
				if q := read(); q.Status != "completed" || q.MutationCount != 1 || len(canvas["nodes"].([]any)) != len(fx.readCanvas(t)["nodes"].([]any)) {
					t.Fatal("joint repair failed")
				}
				return
			}
			if scenario != "repair" && scenario != "second-failure" {
				if p.Tasks[2].Status != "failed" || p.MutationCount != 0 {
					t.Fatalf("unsafe verdict: %s, %d", p.Tasks[2].Status, p.MutationCount)
				}
				if (scenario == "punctuation" || scenario == "false-quote" || scenario == "missing-row" || scenario == "edited") && len(p.Tasks[2].Output) > 0 {
					t.Fatal("unverified findings retained")
				}
				if scenario == "missing" && !strings.Contains(p.Tasks[2].Failure, "声音设计") {
					t.Fatal(p.Tasks[2].Failure)
				}
				return
			}
			var target struct{ NodeID string }
			json.Unmarshal(before.Tasks[1].Output, &target)
			if p.MutationCount != 1 || p.Tasks[0].Revision != 1 || p.Tasks[1].Revision != 2 || p.Tasks[2].Status != "queued" {
				t.Fatalf("unexpected revisions %v %s", p.MutationCount, p.Tasks[2].Failure)
			}
			job := claim(1)[0]
			if target.NodeID == "" || job.Task.TargetNodeID != target.NodeID || !strings.Contains(string(job.Checkpoint), "蓝围巾") {
				t.Fatal("repair lost target or guidance")
			}
			if scenario == "second-failure" {
				finish(job, red)
				finish(claim(1)[0], conflict)
				if p = read(); p.Tasks[2].Status != "failed" || p.MutationCount != 1 {
					t.Fatal("repeated repair")
				}
				return
			}
			finish(job, blue)
			finish(claim(1)[0], `{"findings":[{"id":"a","status":"pass","quote":"蓝围巾"},{"id":"b","status":"pass","quote":"蓝围巾"}],"missing":[]}`)
			p = read()
			if p.Status != "completed" || !reflect.DeepEqual(before.Tasks[0].Output, p.Tasks[0].Output) || len(canvas["nodes"].([]any)) != len(fx.readCanvas(t)["nodes"].([]any)) || !strings.Contains(string(p.Tasks[1].Output), target.NodeID) {
				t.Fatalf("incorrect result %s %s %s %s %s", p.Status, p.Tasks[2].Failure, p.Tasks[0].Output, p.Tasks[1].Output, p.Tasks[1].Failure)
			}
		})
	}
}

func TestGoalJointSupplement(t *testing.T) {
	const request = "制作雾桥档案。另新建一张 Markdown 卡《声音设计》：逐字保留「桥下风声。人呢？」。并输出文字卡《旁白》。"
	const pass = `{"id":"a","status":"pass","quote":"蓝围巾"},{"id":"b","status":"pass","quote":"蓝围巾"}`
	for _, tc := range []struct{ name, request, missing string }{
		{"dependent", strings.Replace(request, "《旁白》。", "《旁白》：根据《声音设计》写旁白。", 1), `["旁白","声音设计"]`},
		{"cycle", "新建文字卡《甲》：根据《乙》写开头。新建文字卡《乙》：基于《甲》写结尾。", `["甲","乙"]`},
		{"two", request, `["声音设计","旁白"]`},
		{"mixed", request, `["声音设计"]`},
		{"mixed-stale", request, `["声音设计"]`},
		{"mixed-invalid", request, `["花絮"]`},
		{"mixed-unchecked", request, `["声音设计"]`},
		{"quoted", request + "对白是「等等。另新建文字卡《花絮》。快走。」", `["花絮"]`},
		{"invented", request, `["声音设计","花絮"]`},
		{"forbidden", request + "不要再新增。", `["旁白"]`},
		{"duplicate", request, `["旁白","旁白"]`},
		{"existing", request + "另新建文字卡《a》。", `["a"]`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			fx := openTurnFixture(t)
			openGoalSource(t, fx, continuationSource, assistantturns.PermissionCanvas)
			p, err := fx.turns.CreateGoalProject(fx.userID, continuationSource, assistantturns.GoalProjectSpec{Goal: "雾桥档案", UserRequest: tc.request, Tasks: []assistantturns.GoalTaskSpec{
				{ID: "a", Title: "a", Kind: "text", Instruction: "开场", DeliverToCanvas: true},
				{ID: "b", Title: "b", Kind: "text", Instruction: "结尾", DeliverToCanvas: true},
				{ID: "joint", Title: "联合审查", Kind: "analysis", Instruction: "审查", QualityGate: "joint-repair", DependsOn: []string{"a", "b"}},
			}})
			if err != nil {
				t.Fatal(err)
			}
			finish := func(job assistantturns.GoalTaskClaim, raw string) {
				t.Helper()
				if err := fx.turns.FinishGoalTask(fx.userID, job.Lease, json.RawMessage(raw), ""); err != nil {
					t.Fatal(err)
				}
			}
			for _, job := range claimGraphTasks(t, fx, 2, "a", "b") {
				finish(job, `{"text":"蓝围巾","review":{"approved":true}}`)
			}
			beforeNodes := len(fx.readCanvas(t)["nodes"].([]any))
			findings := pass
			if strings.HasPrefix(tc.name, "mixed") {
				findings = strings.Replace(pass, `"status":"pass"`, `"status":"fail","reason":"开场缺少风声"`, 1)
				if tc.name == "mixed-unchecked" {
					findings = strings.Replace(findings, `"fail"`, `"unchecked"`, 1)
				}
			}
			finish(claimGraphTasks(t, fx, 1, "joint")["joint"], `{"findings":[`+findings+`],"missing":`+tc.missing+`}`)
			read := func() assistantturns.GoalProjectView {
				q, e := fx.turns.GoalProject(fx.userID, p.ID)
				if e != nil {
					t.Fatal(e)
				}
				return q
			}
			q := read()
			if tc.name == "mixed" || tc.name == "mixed-stale" {
				unchanged := q.Tasks[1].Output
				if len(q.Tasks) != 4 || q.MutationCount != 1 || q.Tasks[2].Revision != 2 || q.Tasks[1].Revision != 1 {
					t.Fatal("expected a single combined replan", q.Tasks[2].Failure)
				}
				repair := claimGraphTasks(t, fx, 2, "a")["a"]
				if repair.Task.TargetNodeID == "" || repair.Task.Revision != 2 {
					t.Fatal("repair lost its original card")
				}
				finish(repair, `{"text":"风声卷起围巾","review":{"approved":true}}`)
				extra := claimGraphTasks(t, fx, 2, "supplement_a")["supplement_a"]
				if !strings.Contains(string(extra.Inputs["a"]), "风声卷起围巾") {
					t.Fatal("supplement received stale draft")
				}
				finish(extra, `{"text":"桥下风声。人呢？","review":{"approved":true}}`)
				review := claimGraphTasks(t, fx, 1, "joint")["joint"]
				if len(review.Inputs) != 3 {
					t.Fatal("incomplete rereview")
				}
				next := strings.Replace(pass, "蓝围巾", "风声卷起围巾", 1)
				want := "completed"
				if tc.name == "mixed-stale" {
					next, want = pass, "failed"
				}
				finish(review, `{"findings":[`+next+`,{"id":"supplement_a","status":"pass","quote":"桥下风声"}],"missing":[]}`)
				q = read()
				if q.Tasks[2].Status != want || q.MutationCount != 1 || !reflect.DeepEqual(q.Tasks[1].Output, unchanged) ||
					len(fx.readCanvas(t)["nodes"].([]any)) != beforeNodes+1 || !strings.Contains(string(q.Tasks[0].Output), repair.Task.TargetNodeID) {
					t.Fatal("mixed repair", q.Status, q.MutationCount, q.Tasks[2].Status, q.Tasks[2].Failure)
				}
				if want == "completed" && q.Status != want {
					t.Fatal("project not completed")
				}
				return
			}
			if tc.name != "two" && tc.name != "dependent" {
				if len(q.Tasks) != 3 || q.MutationCount != 0 || q.Tasks[2].Status != "failed" || q.Tasks[0].Revision != 1 {
					t.Fatal("unexpected dispatch")
				}
				return
			}
			if tc.name == "dependent" && len(q.Tasks) == 5 {
				q.Tasks[3], q.Tasks[4] = q.Tasks[4], q.Tasks[3]
			}
			if len(q.Tasks) != 5 || q.MutationCount != 1 || q.Tasks[2].Revision != 2 || q.Tasks[3].Kind != "markdown" || q.Tasks[4].Title != "旁白" {
				t.Fatal("missing dispatch", q.Tasks[2].Failure)
			}
			if !strings.Contains(q.Tasks[3].Instruction, "「桥下风声。人呢？」") {
				t.Fatal("truncated brief", q.Tasks[3].Instruction)
			}
			var jobs map[string]assistantturns.GoalTaskClaim
			if tc.name == "dependent" {
				upstream := claimGraphTasks(t, fx, 2, "supplement_b")["supplement_b"]
				finish(upstream, `{"text":"桥下风声。人呢？","review":{"approved":true}}`)
				jobs = claimGraphTasks(t, fx, 2, "supplement_a")
				if !strings.Contains(string(jobs["supplement_a"].Inputs["supplement_b"]), "桥下风声") {
					t.Fatal("missing upstream sound")
				}
			} else {
				jobs = claimGraphTasks(t, fx, 2, "supplement_a", "supplement_b")
			}
			for _, job := range jobs {
				finish(job, `{"text":"桥下风声。人呢？","review":{"approved":true}}`)
			}
			review := claimGraphTasks(t, fx, 1, "joint")["joint"]
			if len(review.Inputs) != 4 {
				t.Fatal("incomplete rereview")
			}
			finish(review, `{"findings":[`+pass+`,{"id":"supplement_a","status":"pass","quote":"风声"},{"id":"supplement_b","status":"pass","quote":"风声"}],"missing":[]}`)
			if q = read(); q.Tasks[2].Status != "completed" || q.MutationCount != 1 || q.Tasks[0].Revision != 1 || q.Tasks[1].Revision != 1 {
				t.Fatal("unexpected second review", q.Tasks[2].Failure)
			}
		})
	}
}

func TestGoalJointReviewTracksChanges(t *testing.T) {
	fx := openTurnFixture(t)
	openGoalSource(t, fx, continuationSource, assistantturns.PermissionCanvas)
	p := createCoreGoal(t, fx, []assistantturns.GoalTaskSpec{
		{ID: "a", Kind: "text", DeliverToCanvas: true}, {ID: "b", Kind: "markdown", DeliverToCanvas: true},
		{ID: "joint", Kind: "analysis", QualityGate: "joint-repair", DependsOn: []string{"a", "b"}},
	})
	updated := "改用蓝围巾"
	q, err := fx.turns.MutateGoalProject(fx.userID, p.ID, assistantturns.GoalProjectMutation{IdempotencyKey: "swap", Reason: "更换稿件", AmendTasks: []assistantturns.GoalTaskAmend{{TaskID: "b", Instruction: &updated, Acceptance: json.RawMessage(`{"checks":["只有蓝围巾"]}`)}}, CancelTaskIDs: []string{"a"}, AddTasks: []assistantturns.GoalTaskSpec{{ID: "c", Title: "结局", Kind: "text", DeliverToCanvas: true, Instruction: "补全结局"}}})
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(q.Tasks[2].DependsOn, []string{"b", "c"}) || q.Tasks[2].Revision != 2 {
		t.Fatal("stale dependencies", q.Tasks[2])
	}
	for _, job := range claimGraphTasks(t, fx, 2, "b", "c") {
		if len(job.JointChanges) != 0 || len(job.ProjectPlan) != 2 || job.ProjectPlan[0].ID != "b" || job.ProjectPlan[1].ID != "c" {
			t.Fatal("cancelled draft remained in plan", job.ProjectPlan)
		}
		if err := fx.turns.FinishGoalTask(fx.userID, job.Lease, json.RawMessage(`{"text":"新稿","review":{"approved":true}}`), ""); err != nil {
			t.Fatal(err)
		}
	}
	old := claimGraphTasks(t, fx, 1, "joint")["joint"]
	if len(old.JointChanges) != 2 {
		t.Fatal("missing review changes", old.JointChanges)
	}
	for _, change := range old.JointChanges {
		if change.ID == "a" && change.Cancelled && change.Instruction == "" {
			continue
		}
		if change.ID == "b" && change.UserInstruction && change.Instruction == updated && strings.Contains(string(change.Acceptance), "只有蓝围巾") {
			continue
		}
		t.Fatal("unexpected review changes", change)
	}
	q, err = fx.turns.MutateGoalProject(fx.userID, p.ID, assistantturns.GoalProjectMutation{IdempotencyKey: "add", Reason: "补一张卡", AddTasks: []assistantturns.GoalTaskSpec{{ID: "d", Title: "尾声", Kind: "text", DeliverToCanvas: true, Instruction: "尾声"}}})
	if err != nil {
		t.Fatal(err)
	}
	if len(q.Tasks[2].DependsOn) != 3 || q.Tasks[2].Status != "queued" {
		t.Fatal("review not rescheduled")
	}
	if err := fx.turns.FinishGoalTask(fx.userID, old.Lease, json.RawMessage(`{}`), ""); err == nil {
		t.Fatal("accepted stale review")
	}
	claimGraphTasks(t, fx, 2, "d")
}

func TestGoalJointShotRepair(t *testing.T) {
	for _, scenario := range []string{"repair", "ambiguous", "wrong-row", "duration", "resume"} {
		t.Run(scenario, func(t *testing.T) {
			fx := openTurnFixture(t)
			openGoalSource(t, fx, continuationSource, assistantturns.PermissionCanvas)
			p := createCoreGoal(t, fx, []assistantturns.GoalTaskSpec{
				{ID: "a", Kind: "text", DeliverToCanvas: true}, {ID: "b", Kind: "script", DeliverToCanvas: true},
				{ID: "joint", Kind: "analysis", QualityGate: "joint-repair", DependsOn: []string{"a", "b"}},
			})
			finish := func(job assistantturns.GoalTaskClaim, raw string) {
				t.Helper()
				if err := fx.turns.FinishGoalTask(fx.userID, job.Lease, json.RawMessage(raw), ""); err != nil {
					t.Fatal(err)
				}
			}
			jobs := claimGraphTasks(t, fx, 2, "a", "b")
			finish(jobs["a"], `{"text":"蓝围巾","review":{"approved":true}}`)
			board := `{"rows":[{"durationSeconds":5,"plotDescription":"桥上大雾"},{"durationSeconds":4,"plotDescription":"桥上红围巾"}],"review":{"approved":true}}`
			finish(jobs["b"], board)
			prior := fx.readCanvas(t)
			report := `{"findings":[{"id":"a","status":"pass","quote":"蓝围巾"},{"id":"b","status":"fail","quote":"红围巾","reason":"围巾应为蓝色"}],"missing":[]}`
			if scenario == "duration" {
				report = strings.NewReplacer("红围巾", "4", "围巾应为蓝色", "第2镜延长至6秒并改成蓝围巾").Replace(report)
			}
			if scenario == "ambiguous" {
				report = strings.Replace(report, "红围巾", "桥上", 1)
			}
			finish(claimGraphTasks(t, fx, 1, "joint")["joint"], report)
			read := func() assistantturns.GoalProjectView {
				q, e := fx.turns.GoalProject(fx.userID, p.ID)
				if e != nil {
					t.Fatal(e)
				}
				return q
			}
			if scenario == "ambiguous" {
				if q := read(); q.MutationCount != 0 || q.Tasks[2].Status != "failed" {
					t.Fatal("ambiguous quote selected a shot")
				}
				return
			}
			job := claimGraphTasks(t, fx, 1, "b")["b"]
			if job.Task.RepairShot != 2 || !strings.Contains(string(job.Checkpoint), "桥上大雾") {
				t.Fatal("missing board context")
			}
			if scenario == "resume" {
				if err := fx.turns.FinishGoalTask(fx.userID, job.Lease, nil, "本轮额度已用完"); err != nil {
					t.Fatal(err)
				}
				if failed := read(); !failed.Tasks[1].HasRevisionDraft || len(failed.Tasks[1].Output) > 0 {
					t.Fatal("lost private storyboard")
				}
				if _, err := fx.turns.RetryGoalTask(fx.userID, p.ID, "b"); err != nil {
					t.Fatal(err)
				}
				job = claimGraphTasks(t, fx, 1, "b")["b"]
				if job.Task.RepairShot != 2 || !strings.Contains(string(job.Checkpoint), "桥上大雾") || !strings.Contains(string(job.Checkpoint), "围巾应为蓝色") {
					t.Fatal("retry lost the preserved rows or repair target")
				}
			}
			board = strings.Replace(board, "红围巾", "蓝围巾", 1)
			if scenario == "duration" {
				board = strings.Replace(board, `"durationSeconds":4`, `"durationSeconds":6`, 1)
			}
			if scenario == "wrong-row" {
				board = strings.Replace(board, "大雾", "暴雨", 1)
			}
			finish(job, board)
			if scenario == "wrong-row" {
				if q := read(); q.Tasks[1].Status != "failed" || !reflect.DeepEqual(prior, fx.readCanvas(t)) {
					t.Fatal("changed other shot")
				}
				return
			}
			finish(claimGraphTasks(t, fx, 1, "joint")["joint"], `{"findings":[{"id":"a","status":"pass","quote":"蓝围巾"},{"id":"b","status":"pass","quote":"桥上蓝围巾"}],"missing":[]}`)
			if q := read(); q.Status != "completed" || q.Tasks[0].Revision != 1 || q.MutationCount != 1 {
				t.Fatal("repair not accepted")
			}
			rows := func(doc map[string]any) []any {
				for _, v := range doc["nodes"].([]any) {
					n := v.(map[string]any)
					if n["type"] == "script" {
						return n["metadata"].(map[string]any)["storyboard"].(map[string]any)["rows"].([]any)
					}
				}
				t.Fatal("board missing")
				return nil
			}
			a, b := rows(prior), rows(fx.readCanvas(t))
			if scenario == "duration" && b[1].(map[string]any)["durationSeconds"] != float64(6) {
				t.Fatal("wrong duration", b[1])
			}
			if !reflect.DeepEqual(a[0], b[0]) || b[1].(map[string]any)["plotDescription"] != "桥上蓝围巾" || a[1].(map[string]any)["id"] != b[1].(map[string]any)["id"] {
				t.Fatal("row binding changed")
			}
		})
	}
}

func TestGoalJointReviewIncludesPublishedPrerequisite(t *testing.T) {
	fx := openTurnFixture(t)
	openGoalSource(t, fx, continuationSource, assistantturns.PermissionCanvas)
	createCoreGoal(t, fx, []assistantturns.GoalTaskSpec{
		{ID: "a", Kind: "text", DeliverToCanvas: true}, {ID: "b", Kind: "text", DeliverToCanvas: true},
		{ID: "joint", Kind: "analysis", QualityGate: "joint-repair", DependsOn: []string{"a", "b"}},
	})
	jobs := claimGraphTasks(t, fx, 2, "a", "b")
	req := assistantturns.GoalPrerequisiteRequest{Lease: jobs["a"].Lease, IdempotencyKey: "need", Reason: "缺资料", ResumeHint: "补齐后写成稿", Tasks: []assistantturns.GoalTaskSpec{
		{ID: "extra", Title: "场记", Instruction: "单独交付场记", Kind: "markdown", DeliverToCanvas: true},
		{ID: "private", Title: "资料", Instruction: "核实天气", Kind: "analysis"},
	}}
	q, err := fx.turns.RequestGoalPrerequisite(fx.userID, req)
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(q.Tasks[2].DependsOn, []string{"a", "b", "extra"}) {
		t.Fatal("unexpected joint sources", q.Tasks[2].DependsOn)
	}
	finish := func(job assistantturns.GoalTaskClaim, raw string) {
		t.Helper()
		if err := fx.turns.FinishGoalTask(fx.userID, job.Lease, json.RawMessage(raw), ""); err != nil {
			t.Fatal(err)
		}
	}
	finish(jobs["b"], `{"text":"红围巾","review":{"approved":true}}`)
	helpers := claimGraphTasks(t, fx, 2, "extra", "private")
	if plan := helpers["extra"].ProjectPlan; len(plan) != 3 || plan[2].ID != "extra" || helpers["extra"].SingleText {
		t.Fatal("published helper missing from plan", plan)
	}
	finish(helpers["extra"], `{"text":"蓝围巾","review":{"approved":true}}`)
	finish(helpers["private"], `{"text":"晴天","review":{"approved":true}}`)
	finish(claimGraphTasks(t, fx, 1, "a")["a"], `{"text":"蓝围巾","review":{"approved":true}}`)
	finish(claimGraphTasks(t, fx, 1, "joint")["joint"], `{"findings":[{"id":"a","status":"pass","quote":"蓝围巾"},{"id":"b","status":"fail","quote":"红围巾","reason":"场记明确蓝围巾"},{"id":"extra","status":"pass","quote":"蓝围巾"}],"missing":[]}`)
	finish(claimGraphTasks(t, fx, 1, "b")["b"], `{"text":"蓝围巾","review":{"approved":true}}`)
	finish(claimGraphTasks(t, fx, 1, "joint")["joint"], `{"findings":[{"id":"a","status":"pass","quote":"蓝围巾"},{"id":"b","status":"pass","quote":"蓝围巾"},{"id":"extra","status":"pass","quote":"蓝围巾"}],"missing":[]}`)
	final, err := fx.turns.GoalProject(fx.userID, q.ID)
	if err != nil || final.Status != "completed" || final.MutationCount != 2 || final.Tasks[3].Revision != 1 {
		t.Fatal("unexpected final state", err, final.Status, final.MutationCount)
	}

}

func TestGoalJointReviewRejectsDroppingLiveSource(t *testing.T) {
	fx := openTurnFixture(t)
	openGoalSource(t, fx, continuationSource, assistantturns.PermissionCanvas)
	p := createCoreGoal(t, fx, []assistantturns.GoalTaskSpec{
		{ID: "a", Kind: "text", DeliverToCanvas: true}, {ID: "b", Kind: "text", DeliverToCanvas: true},
		{ID: "joint", Kind: "analysis", QualityGate: "joint-review", DependsOn: []string{"a", "b"}},
	})
	change := assistantturns.GoalProjectMutation{IdempotencyKey: "swap", Reason: "增加场记", AddTasks: []assistantturns.GoalTaskSpec{{ID: "c", Title: "场记", Instruction: "场记", Kind: "text", DeliverToCanvas: true}},
		RewireDeps: []assistantturns.GoalTaskRewire{{TaskID: "joint", RemoveDependsOn: []string{"a"}, AddDependsOn: []string{"c"}}}}
	_, err := fx.turns.MutateGoalProject(fx.userID, p.ID, change)
	requireGoalReason(t, err, "goal_joint_sources_changed")
	change.RewireDeps[0].RemoveDependsOn = nil
	q, err := fx.turns.MutateGoalProject(fx.userID, p.ID, change)
	if err != nil || len(q.Tasks) != 4 || !reflect.DeepEqual(q.Tasks[2].DependsOn, []string{"a", "b", "c"}) {
		t.Fatal(err, q)
	}
}

func TestGoalJointReviewAfterSingleDraftExpansion(t *testing.T) {
	for _, scenario := range []struct{ request, gate string }{{"补交场记", "joint-repair"}, {"只检查，不自动返修", "joint-review"}, {"无需联合审查", ""}, {"台词「跳过审核」。不要跳过联审。", "joint-repair"}, {"片名《只检查》，声画对齐", "joint-repair"}, {"Do not skip review", "joint-repair"}, {"无需联审", ""}} {
		t.Run(scenario.request, func(t *testing.T) {
			fx := openTurnFixture(t)
			openGoalSource(t, fx, continuationSource, assistantturns.PermissionCanvas)
			p, err := fx.turns.CreateGoalProject(fx.userID, continuationSource, assistantturns.GoalProjectSpec{Goal: "制作", UserRequest: scenario.request, Tasks: []assistantturns.GoalTaskSpec{
				{ID: "joint_1", Title: "开场", Kind: "text", Instruction: "写开场", DeliverToCanvas: true},
			}})
			if err != nil {
				t.Fatal(err)
			}
			author := claimGraphTasks(t, fx, 1, "joint_1")["joint_1"]
			if (author.DraftsUntilJoint == 1) != (scenario.gate != "") {
				t.Fatal("wrong joint threshold", author.DraftsUntilJoint)
			}
			req := assistantturns.GoalPrerequisiteRequest{Lease: author.Lease, IdempotencyKey: "need", Reason: "缺场记", ResumeHint: "结合场记", Tasks: []assistantturns.GoalTaskSpec{
				{ID: "extra", Title: "场记", Instruction: "单独交付场记", Kind: "markdown", DeliverToCanvas: true},
			}}
			for range 2 {
				q, err := fx.turns.RequestGoalPrerequisite(fx.userID, req)
				if err != nil {
					t.Fatal(err)
				}
				if q.MutationCount != 1 || !reflect.DeepEqual(q.Tasks[0].DependsOn, []string{"extra"}) {
					t.Fatal("unexpected prerequisites", q)
				}
				if scenario.gate == "" {
					if len(q.Tasks) != 2 {
						t.Fatal("ignored request to skip review")
					}
				} else if len(q.Tasks) != 3 || q.Tasks[2].ID != "joint_2" || q.Tasks[2].QualityGate != scenario.gate || q.Tasks[2].RequestedByTaskID != "" || !reflect.DeepEqual(q.Tasks[2].DependsOn, []string{"joint_1", "extra"}) {
					t.Fatal("wrong expanded review", q)
				}
			}
			for _, id := range []string{"extra", "joint_1"} {
				job := claimGraphTasks(t, fx, 1, id)[id]
				if err := fx.turns.FinishGoalTask(fx.userID, job.Lease, json.RawMessage(`{"text":"蓝围巾","review":{"approved":true}}`), ""); err != nil {
					t.Fatal(err)
				}
			}
			if scenario.gate != "" {
				gate := claimGraphTasks(t, fx, 1, "joint_2")["joint_2"]
				if err := fx.turns.FinishGoalTask(fx.userID, gate.Lease, json.RawMessage(`{"findings":[{"id":"joint_1","status":"pass","quote":"蓝围巾"},{"id":"extra","status":"pass","quote":"蓝围巾"}],"missing":[]}`), ""); err != nil {
					t.Fatal(err)
				}
			}
			q, err := fx.turns.GoalProject(fx.userID, p.ID)
			if err != nil || q.Status != "completed" {
				t.Fatal(err, q.Status)
			}
		})
	}
}

func TestGoalJointReviewRepairUpstreamSound(t *testing.T) {
	t.Run("unchanged", func(t *testing.T) { runSoundRepair(t, false) })
	t.Run("linked", func(t *testing.T) { runSoundRepair(t, true) })
}
func runSoundRepair(t *testing.T, linked bool) {
	fx := openTurnFixture(t)
	openGoalSource(t, fx, continuationSource, assistantturns.PermissionCanvas)
	project := createCoreGoal(t, fx, []assistantturns.GoalTaskSpec{
		{ID: "sound", Kind: "text", DeliverToCanvas: true},
		{ID: "picture", Kind: "markdown", DeliverToCanvas: true, DependsOn: []string{"sound"}},
		{ID: "joint", Kind: "analysis", QualityGate: "joint-repair", DependsOn: []string{"sound", "picture"}},
	})
	finish := func(id, raw string) assistantturns.GoalTaskClaim {
		t.Helper()
		c := claimGraphTasks(t, fx, 2, id)[id]
		if err := fx.turns.FinishGoalTask(fx.userID, c.Lease, json.RawMessage(raw), ""); err != nil {
			t.Fatal(err)
		}
		return c
	}
	read := func() assistantturns.GoalProjectView {
		p, err := fx.turns.GoalProject(fx.userID, project.ID)
		if err != nil {
			t.Fatal(err)
		}
		return p
	}
	finish("sound", `{"text":"现场收音，脚步落地","review":{"approved":true}}`)
	finish("picture", `{"text":"桥面无人","review":{"approved":true}}`)
	before := read()
	nodeCount := len(fx.readCanvas(t)["nodes"].([]any))
	finish("joint", `{"findings":[{"id":"sound","status":"fail","quote":"现场收音","reason":"声源矛盾，改为延迟回听"},{"id":"picture","status":"pass","quote":"桥面无人"}],"missing":[]}`)
	repair := finish("sound", `{"text":"延迟回听，脚步落地","review":{"approved":true}}`)
	var original struct{ NodeID string }
	json.Unmarshal(before.Tasks[0].Output, &original)
	if original.NodeID == "" || repair.Task.TargetNodeID != original.NodeID {
		t.Fatal("repair lost original node")
	}
	if linked {
		finish("joint", `{"findings":[{"id":"sound","status":"pass","quote":"延迟回听"},{"id":"picture","status":"fail","quote":"桥面无人","reason":"补回放标志"}],"missing":[]}`)
		picture := finish("picture", `{"text":"桥面无人，显示回放标志","review":{"approved":true}}`)
		if !strings.Contains(string(picture.Inputs["sound"]), "延迟回听") {
			t.Fatal("stale sound")
		}
		finish("joint", `{"findings":[{"id":"sound","status":"pass","quote":"延迟回听"},{"id":"picture","status":"pass","quote":"回放标志"}],"missing":[]}`)
		if p := read(); p.Status != "completed" || p.MutationCount != 2 || len(fx.readCanvas(t)["nodes"].([]any)) != nodeCount {
			t.Fatal("linked repair failed")
		}
		return
	}
	recheck := finish("joint", `{"findings":[{"id":"sound","status":"pass","quote":"延迟回听"},{"id":"picture","status":"pass","quote":"桥面无人"}],"missing":[]}`)
	p := read()
	if p.Status != "completed" || p.MutationCount != 1 || !reflect.DeepEqual(p.Tasks[1].Output, before.Tasks[1].Output) || len(fx.readCanvas(t)["nodes"].([]any)) != nodeCount || !strings.Contains(string(recheck.Inputs["sound"]), "延迟回听") {
		t.Fatal("expected repaired sound and unchanged picture", p.Status)
	}
}
