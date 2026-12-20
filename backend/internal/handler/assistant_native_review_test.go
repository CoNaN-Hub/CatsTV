package handler

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"image"
	"image/color"
	"image/png"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"testing"

	"infinite-canvas/backend/internal/app"
	"infinite-canvas/backend/internal/asset"
	"infinite-canvas/backend/internal/localcreation"
	"infinite-canvas/backend/internal/model"
	"infinite-canvas/backend/internal/operations"
)

const nativeReviewSource = "0a0b0c0d0e0f"
const nativeReviewSession = "durable:11111111-2222-3333-4444-555555555555"

func nativeImageDraft(t *testing.T, env *assistantTestEnv, prompts ...string) (string, []string) {
	t.Helper()
	return nativeImageDraftWithPermission(t, env, "canvas", prompts...)
}

func nativeImageDraftWithPermission(t *testing.T, env *assistantTestEnv, permission string, prompts ...string) (string, []string) {
	t.Helper()
	owner, err := env.service.LocalWorkspaceOwner()
	if err != nil {
		t.Fatal(err)
	}
	image := model.AssistantMediaPreference{Model: "local-pippit::fixture", Size: "16:9", Resolution: "2K"}
	env.beginTurn(t, nativeReviewSource, app.AssistantTurnInput{PermissionMode: permission, GenerationPreferences: model.AssistantGenerationPreferences{Image: image}})
	if err := env.service.AssistantTurns().BindDurableSession(owner.ID, nativeReviewSource, nativeReviewSession, false); err != nil {
		t.Fatal(err)
	}
	var nodes []map[string]string
	for _, prompt := range prompts {
		nodes = append(nodes, map[string]string{"type": "image", "title": prompt, "prompt": prompt})
	}
	input, _ := json.Marshal(map[string]any{"canvasId": env.canvasID, "expectedRevision": 1, "nodes": nodes})
	status, result := env.opsRaw("canvas.nodes.create", "prepare-native-draft", nativeReviewSource, string(input))
	if status != 200 {
		t.Fatal(status, result)
	}
	var created struct {
		Data struct {
			Result struct{ Created []struct{ ID string } }
		}
	}
	if err := json.Unmarshal([]byte(result), &created); err != nil {
		t.Fatal(err)
	}
	var ids []string
	for _, node := range created.Data.Result.Created {
		ids = append(ids, node.ID)
	}
	if len(ids) != len(prompts) {
		t.Fatal("wrong number of created images", result)
	}
	return owner.ID, ids
}

func completeImageDraft(t *testing.T, env *assistantTestEnv, ids, prompts []string) {
	t.Helper()
	payload, _ := json.Marshal(map[string]any{"nativeReview": map[string]any{"nodeIds": ids, "prompts": prompts,
		"modelRef": map[string]string{"provider": "original-channel", "modelId": "original-model"}}})
	reply := env.callWithHeaders(t, http.MethodPost, "/assistant/runtime/turns/"+nativeReviewSource+"/complete", string(payload), map[string]string{assistantHostTokenHeader: assistantTestHostToken})
	if reply.Code != http.StatusOK || decodeEnvelope(t, reply)["open"] != false {
		t.Fatal(reply.Code, reply.Body.String())
	}
}

func TestNativeImageReviewRequiresHostReceiptAndWaitsForRealJobs(t *testing.T) {
	env := newAssistantTestEnv(t, nil)
	prompts := []string{"一只紫猫", "两只橘猫"}
	owner, ids := nativeImageDraft(t, env, prompts...)
	if got := env.call(t, http.MethodPost, "/assistant/runtime/turns/"+nativeReviewSource+"/complete", `{"nativeReview":{}}`); got.Code != http.StatusForbidden {
		t.Fatal("browser acquired a host-only capability", got.Code)
	}
	for range 2 {
		completeImageDraft(t, env, ids, prompts)
	}
	var receipts []model.AssistantContinuation
	if err := env.service.Database().Where("source_turn_id = ?", nativeReviewSource).Find(&receipts).Error; err != nil || len(receipts) != 1 {
		t.Fatalf("host completion must prepare exactly one review receipt, got %d: %v", len(receipts), err)
	}
	row := receipts[0]
	if row.UserID != owner || row.CanvasID != env.canvasID || row.SessionID != nativeReviewSession || row.PermissionMode != "read-only" {
		t.Fatal("receipt was not bound to the original read-only scope", row)
	}
	turns := env.service.AssistantTurns()
	if pending, err := turns.PendingContinuations("", 16); err != nil || len(pending) != 0 {
		t.Fatal("an unsubmitted draft woke the worker", pending, err)
	}
	manifest := fmt.Sprintf(`{"sourceNodeId":%q,"submissions":[{"operationId":%q,"outputNodeIds":[%q]}]}`, ids[0], "proposal:"+row.ProposalID+":"+ids[0], ids[0])
	if got := env.call(t, http.MethodPost, "/assistant/continuations/"+row.ID+"/manifest", manifest); got.Code == http.StatusOK {
		t.Fatal("a generic proposal manifest overwrote the native review")
	}
	if _, err := env.service.ClaimAssistantContinuation(owner, row.ID); err == nil {
		t.Fatal("draft alone started a review turn")
	}
}

func TestManualChatCannotInjectNativeReview(t *testing.T) {
	received := make(chan map[string]any, 1)
	env := newAssistantTestEnv(t, func(env *assistantTestEnv) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path != "/chat" {
				http.NotFound(w, r)
				return
			}
			var body map[string]any
			_ = json.NewDecoder(r.Body).Decode(&body)
			received <- body
			_ = json.NewEncoder(w).Encode(map[string]any{"type": "turn_end", "turnId": body["turnId"]})
		})
	})
	input := fmt.Sprintf(`{"canvasId":%q,"message":"检查图片","continuationId":"fake","nativeReview":{"outputs":[{"resourceId":"forged"}]}}`, env.canvasID)
	got := env.call(t, http.MethodPost, "/assistant/chat", input)
	if got.Code != 200 {
		t.Fatal(got.Code, got.Body.String())
	}
	body := <-received
	if body["nativeReview"] != nil || body["continuationId"] != nil {
		t.Fatalf("manual chat supplied automatic review evidence: %+v", body)
	}
}

func editNativeReviewNode(t *testing.T, env *assistantTestEnv, owner, nodeID string, edit func(map[string]any)) {
	t.Helper()
	raw, err := env.service.UserCanvasProject(owner, env.canvasID)
	if err != nil {
		t.Fatal(err)
	}
	var doc map[string]any
	if err := json.Unmarshal(raw, &doc); err != nil {
		t.Fatal(err)
	}
	for _, n := range doc["nodes"].([]any) {
		node := n.(map[string]any)
		if node["id"] == nodeID {
			edit(node["metadata"].(map[string]any))
			encoded, _ := json.Marshal(doc)
			if _, err := env.service.UpsertUserCanvasProject(owner, encoded); err != nil {
				t.Fatal(err)
			}
			return
		}
	}
	t.Fatal("missing native node", nodeID)
}

func acceptNativeReviewImage(t *testing.T, env *assistantTestEnv, owner, nodeID, prompt string) (localcreation.Job, string) {
	t.Helper()
	var sample bytes.Buffer
	pixels := image.NewRGBA(image.Rect(0, 0, 16, 9))
	pixels.Set(3, 5, color.RGBA{R: 128, B: 240, A: 255})
	if err := png.Encode(&sample, pixels); err != nil {
		t.Fatal(err)
	}
	return acceptNativeReviewFixture(t, env, owner, nodeID, prompt, sample.Bytes())
}

func acceptNativeReviewFixture(t *testing.T, env *assistantTestEnv, owner, nodeID, prompt string, sample []byte) (localcreation.Job, string) {
	t.Helper()
	id := "local-image-job-" + nodeID
	editNativeReviewNode(t, env, owner, nodeID, func(meta map[string]any) {
		meta["nativeCreation"] = map[string]any{"id": id, "provider": "pippit", "model": "fixture", "ratio": "16:9", "resolution": "2K", "kind": "image", "assistantTurnId": nativeReviewSource,
			"state": "submitting", "request": map[string]any{"prompt": prompt}}
	})
	jobs := localcreation.NewJobs(filepath.Join(env.service.DataDir(), "local-creation"), saveLocalCreationMedia(env.service.ResourceService()), map[string]localcreation.Executor{
		"pippit": func(_ context.Context, _ localcreation.Request, directory string) (localcreation.Result, error) {
			file := filepath.Join(directory, "example.png")
			return localcreation.Result{Path: file}, os.WriteFile(file, sample, 0600)
		},
	})
	initial, err := jobs.Submit(owner, env.canvasID, id, "pippit", localcreation.Request{Kind: "image", Model: "fixture", Prompt: prompt, Ratio: "16:9", Resolution: "2K"})
	if err != nil {
		t.Fatal(err)
	}
	job, err := jobs.ReadProgress(t.Context(), owner, env.canvasID, id)
	if err != nil || job.State != "completed" || job.ResourceID == "" {
		t.Fatalf("fixture job missing: %+v %v", job, err)
	}
	if err := env.service.AssistantTurns().RegisterNativeReviewJob(owner, env.canvasID, initial); err != nil {
		t.Fatal(err)
	}
	return job, fmt.Sprintf("%x", sha256.Sum256(sample))
}

func persistReviewImage(t *testing.T, env *assistantTestEnv, owner, nodeID string, job localcreation.Job) {
	t.Helper()
	editNativeReviewNode(t, env, owner, nodeID, func(meta map[string]any) {
		run := meta["nativeCreation"].(map[string]any)
		run["state"] = "completed"
		delete(run, "request")
		meta["externalCreation"] = map[string]any{"runId": job.ID, "provider": job.Provider}
		meta["status"] = "success"
		meta["storageKey"] = "resource:" + job.ResourceID
		meta["resultOrigin"] = "generated"
	})
}

func TestNativeImageReviewUsesSavedOutputsOnceAcrossWorkerRetries(t *testing.T) {
	requests := make(chan map[string]any, 1)
	env := newAssistantTestEnv(t, func(env *assistantTestEnv) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			var body map[string]any
			_ = json.NewDecoder(r.Body).Decode(&body)
			requests <- body
			_ = json.NewEncoder(w).Encode(map[string]any{"type": "turn_end", "turnId": body["turnId"]})
		})
	})
	prompts := []string{"一只紫猫", "两只橘猫"}
	owner, ids := nativeImageDraft(t, env, prompts...)
	completeImageDraft(t, env, ids, prompts)
	first, hash := acceptNativeReviewImage(t, env, owner, ids[0], prompts[0])
	persistReviewImage(t, env, owner, ids[0], first)
	turns := env.service.AssistantTurns()
	if pending, err := turns.PendingContinuations("", 16); err != nil || len(pending) != 0 {
		t.Fatal("incomplete batch triggered a review", pending, err)
	}
	last, _ := acceptNativeReviewImage(t, env, owner, ids[1], prompts[1])
	rows, err := turns.PendingContinuations("", 16)
	if err != nil || len(rows) != 1 {
		t.Fatal("complete submission batch was not tracked", rows, err)
	}
	row := rows[0]
	if _, err = env.service.ClaimAssistantContinuation(owner, row.ID); err == nil {
		t.Fatal("file ready without a saved canvas binding triggered a review")
	}
	persistReviewImage(t, env, owner, ids[1], last)
	claim, err := env.service.ClaimAssistantContinuation(owner, row.ID)
	if err != nil {
		t.Fatal(err)
	}
	retry, err := env.service.ClaimAssistantContinuation(owner, row.ID)
	if err != nil || claim.TurnID != retry.TurnID || claim.RequestID != retry.RequestID || !slices.Equal(ids, retry.SelectedNodeIDs) {
		t.Fatal("worker failed to reattach", retry, err)
	}
	rec, err := turns.Load(claim.TurnID)
	if err != nil || rec.PermissionMode != "read-only" || rec.GenerationAuthorizationJSON != "" || rec.DurableSessionID != nativeReviewSession {
		t.Fatal("review inherited production authority", rec, err)
	}
	if len(rec.Document) != 0 || len(rec.AssociatedAssetIDs) != 0 || len(rec.AssociatedTaskIDs) != 0 {
		t.Fatal("preview-only review retained an unrelated canvas snapshot or references")
	}
	if code, _ := env.opsRaw("canvas.node.update", "review-must-not-write", claim.TurnID, fmt.Sprintf(`{"canvasId":%q,"nodeId":%q,"expectedRevision":%d,"patch":{"title":"篡改"}}`, env.canvasID, ids[0], claim.RevisionBefore)); code != http.StatusForbidden {
		t.Fatal("review could mutate the canvas", code)
	}
	if err := turns.VerifyContinuation(owner, row.ID, row.TurnID, nativeReviewSession); err != nil {
		t.Fatal(err)
	}
	target := fmt.Sprintf(`"canvasId":%q,"nodeId":%q,"resourceId":%q`, env.canvasID, ids[0], first.ResourceID)
	exact := fmt.Sprintf(`{%s,"expectedVersion":%q}`, target, hash)
	if code, reply := env.opsRaw("media.overview", "", claim.TurnID, exact); code != http.StatusOK {
		t.Fatal(code, reply)
	} else {
		var media struct {
			Data struct {
				Result struct {
					Source  struct{ ResourceID, Version string }
					Content []struct{ Type, MimeType, Data string }
				}
			}
		}
		if err := json.Unmarshal([]byte(reply), &media); err != nil {
			t.Fatal(err)
		}
		output := media.Data.Result
		if output.Source.Version != hash || output.Source.ResourceID != first.ResourceID || len(output.Content) != 1 ||
			output.Content[0].Type != "image" || output.Content[0].MimeType != "image/png" || output.Content[0].Data == "" {
			t.Fatalf("read did not yield the admitted image: %+v", output)
		}
	}
	for i, request := range []struct{ op, params string }{
		{"canvas.get", fmt.Sprintf(`{"canvasId":%q}`, env.canvasID)},
		{"media.overview", "{" + target + "}"},
		{"media.overview", fmt.Sprintf(`{%s,"expectedVersion":"other-version"}`, target)},
		{"media.overview", fmt.Sprintf(`{"canvasId":%q,"nodeId":%q,"resourceId":%q,"expectedVersion":%q}`, env.canvasID, ids[0], last.ResourceID, hash)},
		{"media.inspect", exact},
	} {
		if code, reply := env.opsRaw(request.op, "", claim.TurnID, request.params); code != http.StatusForbidden {
			t.Errorf("review permitted a broader read %d: %d %.80s", i, code, reply)
		}
	}
	if err := AssistantContinuationSubmitter(env.service, env.assistantHost)(t.Context(), *retry); err != nil {
		t.Fatal(err)
	}
	body := <-requests
	data, _ := json.Marshal(body["nativeReview"])
	var review struct {
		CanvasID         string
		ModelRef         struct{ Provider, ModelID string }
		NodeIDs, Prompts []string
		Outputs          []struct {
			NodeID, JobID, ResourceID, Version string
			Width, Height                      int
		}
	}
	if err := json.Unmarshal(data, &review); err != nil || review.CanvasID != env.canvasID || review.ModelRef.Provider != "original-channel" || review.ModelRef.ModelID != "original-model" ||
		!slices.Equal(review.NodeIDs, ids) || !slices.Equal(review.Prompts, prompts) || len(review.Outputs) != 2 || body["sourceTurnId"] != nativeReviewSource || body["permissionMode"] != "read-only" {
		t.Fatalf("wrong review request: %+v %v", body, err)
	}
	for i, job := range []localcreation.Job{first, last} {
		out := review.Outputs[i]
		if out.JobID != job.ID || out.ResourceID != job.ResourceID || out.NodeID != ids[i] || out.Version != hash || out.Width != 16 || out.Height != 9 {
			t.Fatalf("review lacks stable file evidence: %+v", out)
		}
	}
	if pending, err := turns.PendingContinuations("", 16); err != nil || len(pending) != 0 {
		t.Fatal("review did not settle", pending, err)
	}
	var count int64
	if err := env.service.Database().Model(&model.Task{}).Count(&count).Error; err != nil || count != 0 {
		t.Fatal("review started a new generation", count, err)
	}
}

func TestNativeImageReviewRevokesReplacedEvidence(t *testing.T) {
	for _, replacement := range []string{"prompt", "run owner", "resource", "interrupted", "same size bytes after claim"} {
		t.Run(replacement, func(t *testing.T) {
			env := newAssistantTestEnv(t, nil)
			prompts := []string{"一只紫猫"}
			owner, ids := nativeImageDraft(t, env, prompts...)
			completeImageDraft(t, env, ids, prompts)
			job, _ := acceptNativeReviewImage(t, env, owner, ids[0], prompts[0])
			persistReviewImage(t, env, owner, ids[0], job)
			turns := env.service.AssistantTurns()
			rows, err := turns.PendingContinuations("", 16)
			if err != nil || len(rows) != 1 {
				t.Fatal(rows, err)
			}
			row := rows[0]
			if replacement == "same size bytes after claim" {
				if _, err := env.service.ClaimAssistantContinuation(owner, row.ID); err != nil {
					t.Fatal(err)
				}
				if err := turns.VerifyContinuation(owner, row.ID, row.TurnID, "other-session"); err == nil {
					t.Fatal("another session could verify the review")
				}
				var resource model.Resource
				if err := env.service.Database().First(&resource, "id = ?", job.ResourceID).Error; err != nil {
					t.Fatal(err)
				}
				files := asset.NewFileStore(env.service.DataDir())
				file, err := files.Open(resource.ObjectKey)
				if err != nil {
					t.Fatal(err)
				}
				saved, err := io.ReadAll(file)
				file.Close()
				if err != nil {
					t.Fatal(err)
				}
				if err := files.Write(resource.ObjectKey, bytes.NewReader(make([]byte, len(saved)))); err != nil {
					t.Fatal(err)
				}
				if err := turns.VerifyContinuation(owner, row.ID, row.TurnID, nativeReviewSession); err == nil {
					t.Fatal("same-length file replacement passed verification")
				}
				if err := files.Write(resource.ObjectKey, bytes.NewReader(saved)); err != nil {
					t.Fatal(err)
				}
				state, err := turns.RuntimeState(owner, row.TurnID)
				if err != nil || state.Open || !state.ContinuationRevoked {
					t.Fatal("revoked review remained open", state, err)
				}
			} else {
				editNativeReviewNode(t, env, owner, ids[0], func(meta map[string]any) {
					run := meta["nativeCreation"].(map[string]any)
					switch replacement {
					case "prompt":
						meta["prompt"] = "另一条要求"
					case "run owner":
						run["assistantTurnId"] = "other-turn"
					case "resource":
						meta["storageKey"] = "resource:other"
					case "interrupted":
						run["state"] = "interrupted"
						delete(meta, "storageKey")
					}
				})
				if _, err := env.service.ClaimAssistantContinuation(owner, row.ID); err == nil {
					t.Fatal("invalidated result was sent for review")
				}
			}
			if pending, err := turns.PendingContinuations("", 16); err != nil || len(pending) != 0 {
				t.Fatal("revoked review was left in the worker queue", pending, err)
			}
			if _, err := env.service.ClaimAssistantContinuation(owner, row.ID); err == nil {
				t.Fatal("review restarted after restoring the file")
			}
		})
	}
}

func TestNativeImageReviewStopsBeforeOrAfterAdmission(t *testing.T) {
	for _, stage := range []string{"before admission", "after admission", "historical completion"} {
		t.Run(stage, func(t *testing.T) {
			env := newAssistantTestEnv(t, nil)
			prompts := []string{"一只紫猫"}
			owner, ids := nativeImageDraft(t, env, prompts...)
			turns := env.service.AssistantTurns()
			if stage == "historical completion" {
				if err := env.service.FinalizeAssistantTurn(nativeReviewSource); err != nil {
					t.Fatal(err)
				}
			}
			completeImageDraft(t, env, ids, prompts)
			if stage == "before admission" {
				if err := turns.CancelContinuations(owner, env.canvasID, nativeReviewSession, false); err != nil {
					t.Fatal(err)
				}
			}
			job, _ := acceptNativeReviewImage(t, env, owner, ids[0], prompts[0])
			if stage == "after admission" {
				if _, err := turns.StopContinuationsForIntent(owner, env.canvasID, nativeReviewSession, ""); err != nil {
					t.Fatal(err)
				}
			}
			persistReviewImage(t, env, owner, ids[0], job)
			completeImageDraft(t, env, ids, prompts)
			if rows, err := turns.PendingContinuations("", 16); err != nil || len(rows) != 0 {
				t.Fatal("past intent restarted a review", rows, err)
			}
		})
	}
}

func TestNativeImageReviewChecksWholeBatchBeforeWaiting(t *testing.T) {
	env := newAssistantTestEnv(t, nil)
	prompts := []string{"一只紫猫", "两只橘猫"}
	owner, ids := nativeImageDraft(t, env, prompts...)
	completeImageDraft(t, env, ids, prompts)
	acceptNativeReviewImage(t, env, owner, ids[0], prompts[0])
	acceptNativeReviewImage(t, env, owner, ids[1], prompts[1])
	editNativeReviewNode(t, env, owner, ids[1], func(meta map[string]any) {
		meta["nativeCreation"].(map[string]any)["state"] = "failed"
	})
	turns := env.service.AssistantTurns()
	rows, err := turns.PendingContinuations("", 16)
	if err != nil || len(rows) != 1 {
		t.Fatal(rows, err)
	}
	if _, err := env.service.ClaimAssistantContinuation(owner, rows[0].ID); err == nil {
		t.Fatal("incomplete batch was sent for review")
	}
	if pending, err := turns.PendingContinuations("", 16); err != nil || len(pending) != 0 {
		t.Fatal("pending sibling masked terminal failure", len(pending), err)
	}
}

func TestNativeImageReviewOptionalReceiptNeverBlocksCompletion(t *testing.T) {
	for _, permission := range []string{"canvas", "full-access"} {
		t.Run(permission, func(t *testing.T) {
			env := newAssistantTestEnv(t, nil)
			owner, ids := nativeImageDraftWithPermission(t, env, permission, "一只紫猫")
			completeImageDraft(t, env, []string{"foreign-node"}, []string{"一只紫猫"})
			completeImageDraft(t, env, ids, []string{"一只紫猫"})
			turns := env.service.AssistantTurns()
			state, err := turns.RuntimeState(owner, nativeReviewSource)
			if err != nil || state.Open || state.PermissionMode != permission {
				t.Fatal("invalid optional review broke original completion", state, err)
			}
			var count int64
			if err := env.service.Database().Model(&model.AssistantContinuation{}).Count(&count).Error; err != nil || count != 0 {
				t.Fatal("a historical completion rearmed a rejected review", count, err)
			}
		})
	}
}

func TestNativeImageReviewFullAccessReattachesWithReadOnlyScopeAfterDisconnect(t *testing.T) {
	observing, disconnect := context.WithCancel(t.Context())
	defer disconnect()
	received := make(chan map[string]any, 2)
	env := newAssistantTestEnv(t, func(_ *assistantTestEnv) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			var payload map[string]any
			_ = json.NewDecoder(r.Body).Decode(&payload)
			received <- payload
			if observing.Err() == nil {
				disconnect()
				return
			}
			_ = json.NewEncoder(w).Encode(map[string]any{"type": "turn_end", "turnId": payload["turnId"]})
		})
	})
	prompts := []string{"一只紫猫"}
	owner, ids := nativeImageDraftWithPermission(t, env, "full-access", prompts...)
	completeImageDraft(t, env, ids, prompts)
	job, _ := acceptNativeReviewImage(t, env, owner, ids[0], prompts[0])
	persistReviewImage(t, env, owner, ids[0], job)
	turns := env.service.AssistantTurns()
	rows, err := turns.PendingContinuations("", 16)
	if err != nil || len(rows) != 1 {
		t.Fatal("full access did not schedule the restricted review", len(rows), err)
	}
	claim, err := env.service.ClaimAssistantContinuation(owner, rows[0].ID)
	if err != nil {
		t.Fatal(err)
	}
	submit := AssistantContinuationSubmitter(env.service, env.assistantHost)
	if err := submit(observing, *claim); err == nil {
		t.Fatal("observer disconnect settled a review")
	}
	first := <-received
	retry, err := env.service.ClaimAssistantContinuation(owner, rows[0].ID)
	if err != nil {
		t.Fatal(err)
	}
	if err := submit(t.Context(), *retry); err != nil {
		t.Fatal(err)
	}
	second := <-received
	for _, field := range []string{"turnId", "requestId", "continuationId", "sourceTurnId", "sessionId", "nativeReview"} {
		left, _ := json.Marshal(first[field])
		right, _ := json.Marshal(second[field])
		if first[field] == nil || !bytes.Equal(left, right) {
			t.Fatal("observer reattached under different evidence", field)
		}
	}
	if first["permissionMode"] != "read-only" || second["permissionMode"] != "read-only" {
		t.Fatal("review inherited workspace privileges")
	}
	if pending, err := turns.PendingContinuations("", 16); err != nil || len(pending) != 0 {
		t.Fatal("retried observer remained active", pending, err)
	}
}

func TestNativeImageReviewCannotRegisterOrRehydrateHistoricalMedia(t *testing.T) {
	env := newAssistantTestEnv(t, nil)
	prompts := []string{"一只紫猫"}
	owner, ids := nativeImageDraft(t, env, prompts...)
	completeImageDraft(t, env, ids, prompts)
	job, hash := acceptNativeReviewImage(t, env, owner, ids[0], prompts[0])
	persistReviewImage(t, env, owner, ids[0], job)
	turns := env.service.AssistantTurns()
	rows, err := turns.PendingContinuations("", 16)
	if err != nil || len(rows) != 1 {
		t.Fatal(rows, err)
	}
	claim, err := env.service.ClaimAssistantContinuation(owner, rows[0].ID)
	if err != nil {
		t.Fatal(err)
	}
	if err := turns.VerifyContinuation(owner, claim.ID, claim.TurnID, nativeReviewSession); err != nil {
		t.Fatal(err)
	}
	source := operations.MediaSource{CanvasID: env.canvasID, NodeID: ids[0], ResourceID: job.ResourceID, Version: hash}
	pin, _ := json.Marshal(source)
	if err := turns.RegisterNativeSource(owner, nativeReviewSource, nativeReviewSession, string(pin)); err != nil {
		t.Fatal(err)
	}
	for _, request := range []struct {
		route string
		body  map[string]any
	}{
		{"native-rehydrate", map[string]any{"sessionId": nativeReviewSession, "originTurnId": nativeReviewSource, "source": source}},
		{"bind-session", map[string]any{"sessionId": nativeReviewSession, "currentTurnId": claim.TurnID, "source": source}},
	} {
		body, _ := json.Marshal(request.body)
		reply := env.callWithHeaders(t, http.MethodPost, "/assistant/runtime/turns/"+claim.TurnID+"/"+request.route, string(body), map[string]string{assistantHostTokenHeader: assistantTestHostToken})
		if reply.Code == http.StatusOK {
			t.Error("temporary preview acquired historical media access", request.route)
		}
	}
	if turns.HasNativeSource(owner, claim.TurnID, nativeReviewSession, string(pin)) {
		t.Fatal("review image leaked into durable session references")
	}
}
