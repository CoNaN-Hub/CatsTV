package repository

import (
	"testing"
	"time"

	"infinite-canvas/backend/internal/model"
)

func TestUserAssetsPageSearchesCurrentCanvasNodeNames(t *testing.T) {
	repo, db := newAssetLibraryTestRepository(t)
	if err := db.AutoMigrate(&model.ProjectAssetLink{}); err != nil {
		t.Fatal(err)
	}
	now := time.Now().UTC()
	assets := []model.Asset{
		{ID: "img", UserID: "owner", Kind: "image", Title: "横版关键帧", PayloadJSON: `{"data":{"storageKey":"resource:img"},"metadata":{"canvasId":"canvas","nodeId":"n1"}}`, UpdatedAt: now},
		{ID: "film", UserID: "owner", Kind: "video", Title: "原创横屏", PayloadJSON: `{"metadata":{"resourceKey":"resource:film","canvasId":"canvas","nodeId":"n2"}}`, UpdatedAt: now.Add(time.Second)},
		{ID: "other", UserID: "owner", Kind: "image", Title: "未匹配", PayloadJSON: `{"data":{"storageKey":"resource:other"}}`, UpdatedAt: now.Add(2 * time.Second)},
		{ID: "private", UserID: "other-user", Kind: "image", Title: "他人素材", PayloadJSON: `{"data":{"storageKey":"resource:img"}}`},
	}
	if err := db.Create(&assets).Error; err != nil {
		t.Fatal(err)
	}
	canvases := []model.CanvasProject{
		{ID: "canvas", ProjectID: "story", UserID: "owner", PayloadJSON: `{"nodes":[
			{"id":"n1","type":"image","title":"02 · 灯塔与鲸｜美术定帧","metadata":{"assetId":"img","storageKey":"resource:img"}},
			{"id":"n2","type":"video","title":"03 · 夜航｜成片 30 秒","metadata":{"assetId":"film","storageKey":"resource:film"}},
			{"id":"n3","type":"video","title":"夜航｜另一个片段","metadata":{"assetId":"film","storageKey":"resource:film"}},
			{"id":"n4","type":"image","title":"错误资源","metadata":{"assetId":"other","storageKey":"resource:img"}},
			{"id":"n5","type":"image","title":"他人素材","metadata":{"assetId":"private","storageKey":"resource:img"}}
		]}`},
		{ID: "foreign", ProjectID: "story", UserID: "other-user", PayloadJSON: `{"nodes":[
			{"id":"n1","type":"image","title":"他人节点","metadata":{"assetId":"img","storageKey":"resource:img"}}
		]}`},
		{ID: "damaged", UserID: "owner", PayloadJSON: `{broken`},
		{ID: "mixed", UserID: "owner", PayloadJSON: `{"nodes":[null,42,"bad"]}`},
	}
	if err := db.Create(&canvases).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Create(&[]model.ProjectAssetLink{
		{ID: "link", ProjectID: "story", AssetID: "film"},
		{ID: "other-link", ProjectID: "other-story", AssetID: "film"},
	}).Error; err != nil {
		t.Fatal(err)
	}
	search := func(keyword, projectID string, page int, want int64, ids string) {
		t.Helper()
		got, total, err := repo.UserAssetsPage("owner", page, 1, UserAssetPageFilter{Status: "active", Query: keyword, ProjectID: projectID})
		if err != nil || total != want || assetIDs(got) != ids {
			t.Errorf("%q page %d: total=%d ids=%q err=%v, want %d %q", keyword, page, total, assetIDs(got), err, want, ids)
		}
		if len(got) == 1 && got[0].ID == "img" && got[0].Title != "横版关键帧" {
			t.Errorf("search changed the asset title to %q", got[0].Title)
		}
	}
	search("灯塔与鲸", "", 1, 1, "img")
	search("成片 30 秒", "", 1, 1, "film")
	search("另一个片段", "", 1, 1, "film")
	search("｜", "", 1, 2, "film")
	search("｜", "", 2, 2, "img")
	search("横版关键帧", "", 1, 1, "img")
	search("他人", "", 1, 0, "")
	search("错误资源", "", 1, 0, "")
	search("成片 30 秒", "story", 1, 1, "film")
	search("成片 30 秒", "other-story", 1, 0, "")
	search("原创横屏", "other-story", 1, 1, "film")
	if err := db.Model(&model.CanvasProject{}).Where("id = ?", "canvas").Update("payload_json",
		`{"nodes":[{"id":"n1","type":"image","title":"新灯塔","metadata":{"assetId":"img","storageKey":"resource:img"}}]}`).Error; err != nil {
		t.Fatal(err)
	}
	search("灯塔与鲸", "", 1, 0, "")
	search("新灯塔", "", 1, 1, "img")
	search("成片 30 秒", "", 1, 0, "")
}
