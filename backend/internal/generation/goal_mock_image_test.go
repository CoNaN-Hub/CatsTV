package generation

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
)

func TestGoalMockImageCannotRedirectOrReturnRemoteOutput(t *testing.T) {
	var escaped atomic.Int32
	sink := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		escaped.Add(1)
		w.WriteHeader(http.StatusNoContent)
	}))
	defer sink.Close()

	for _, scenario := range []string{"redirect", "remote output", "multiple outputs", "inline output"} {
		t.Run(scenario, func(t *testing.T) {
			mock := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				switch scenario {
				case "redirect":
					http.Redirect(w, r, sink.URL, http.StatusTemporaryRedirect)
				case "remote output":
					fmt.Fprintf(w, `{"data":[{"url":%q}]}`, sink.URL)
				case "multiple outputs":
					fmt.Fprint(w, `{"data":[{"b64_json":"iVBORw0KGgo="},{"b64_json":"iVBORw0KGgo="}]}`)
				default:
					fmt.Fprint(w, `{"data":[{"b64_json":"iVBORw0KGgo="}]}`)
				}
			}))
			defer mock.Close()
			t.Setenv("BEEFTV_GOAL_MOCK_IMAGE_URL", mock.URL+"/v1")
			t.Setenv("BEEFTV_GOAL_MOCK_IMAGE_MODEL", "fixture::image")
			result, err := Execute(context.Background(), Input{Mode: "image", Prompt: "黄色围巾", Config: Config{
				BaseURL: mock.URL + "/v1", InterfaceType: "openai-image", Model: "fixture", GoalMockImage: true,
			}})
			if scenario == "inline output" {
				if err != nil || result["mode"] != "image" {
					t.Fatalf("inline mock output: %v %v", result, err)
				}
			} else if err == nil {
				t.Fatalf("unsafe mock outcome accepted: %v", result)
			}
		})
	}
	if escaped.Load() != 0 {
		t.Fatal("mock output escaped the configured provider")
	}
}
