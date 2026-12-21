package handler

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"infinite-canvas/backend/internal/canvas"
	"infinite-canvas/backend/internal/model"
	"infinite-canvas/backend/internal/repository"

	"github.com/gin-gonic/gin"
	"gorm.io/driver/sqlite"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"
)

type canvasDetailOwner struct{ workspaceOwners }

func (canvasDetailOwner) LocalWorkspaceOwner() (*model.User, error) {
	return &model.User{ID: "owner"}, nil
}

func TestCanvasDetailDistinguishesMissingFromReadFailure(t *testing.T) {
	db, err := gorm.Open(sqlite.Open(":memory:"), &gorm.Config{Logger: logger.Default.LogMode(logger.Silent)})
	if err != nil {
		t.Fatal(err)
	}
	conn, err := db.DB()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = conn.Close() })
	conn.SetMaxOpenConns(1)
	if err := db.AutoMigrate(&model.CanvasProject{}); err != nil {
		t.Fatal(err)
	}
	if err := db.Create(&[]model.CanvasProject{
		{ID: "owned", UserID: "owner", PayloadJSON: "{}"},
		{ID: "private", UserID: "other", PayloadJSON: "{}"},
		{ID: "broken", UserID: "owner", PayloadJSON: "{"},
	}).Error; err != nil {
		t.Fatal(err)
	}
	gin.SetMode(gin.TestMode)
	router := gin.New()
	RegisterDesktopUserDataRoutes(router.Group("/api"), canvasDetailOwner{}, canvas.New(repository.New(db), nil), nil, nil, nil, nil, nil, nil, nil)

	check := func(id string, status int) string {
		t.Helper()
		resp := httptest.NewRecorder()
		router.ServeHTTP(resp, httptest.NewRequest(http.MethodGet, "/api/canvas-projects/"+id, nil))
		var result struct {
			Code int    `json:"code"`
			Msg  string `json:"msg"`
			Data struct {
				Project model.CanvasProject `json:"project"`
			} `json:"data"`
		}
		if err := json.Unmarshal(resp.Body.Bytes(), &result); err != nil {
			t.Fatal(err)
		}
		if resp.Code != status || (status != http.StatusOK && result.Code != status) {
			t.Errorf("GET %s returned %d, want %d, body %s", id, resp.Code, status, resp.Body.String())
		}
		if status == http.StatusOK && result.Data.Project.ID != id {
			t.Errorf("expected project %s, got %s", id, resp.Body.String())
		}
		if status == http.StatusInternalServerError && result.Msg != internalErrorMessage {
			t.Errorf("unexpected internal error message %q", result.Msg)
		}
		return resp.Body.String()
	}
	check("owned", http.StatusOK)
	if check("missing", http.StatusNotFound) != check("private", http.StatusNotFound) {
		t.Error("another owner's canvas must be indistinguishable from a missing canvas")
	}
	check("broken", http.StatusInternalServerError)
	if err := conn.Close(); err != nil {
		t.Fatal(err)
	}
	check("owned", http.StatusInternalServerError)
}
