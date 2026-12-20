package handler

import (
	"io"
	"net/http"

	"github.com/gin-gonic/gin"

	"infinite-canvas/backend/internal/app"
	"infinite-canvas/backend/internal/imagetools"
	"infinite-canvas/backend/internal/mediatools"
	"infinite-canvas/backend/internal/transcription"
)

func registerLocalTranscriptionTools(r gin.IRouter, allowUI func(*gin.Context) bool) {
	r.GET("/assistant/local-creation/transcription-tools", func(c *gin.Context) {
		if !allowUI(c) {
			return
		}
		c.Header("Cache-Control", "no-store")
		ok(c, gin.H{"configured": transcription.ConfiguredLocalModels()})
	})
}

func registerLocalImageTools(r gin.IRouter, allowUI func(*gin.Context) bool) {
	r.POST("/assistant/local-creation/image-loop", func(c *gin.Context) {
		if !allowUI(c) {
			return
		}
		c.Header("Cache-Control", "no-store")
		c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, mediatools.MaxLoopInput+(128<<10))
		stream, err := c.Request.MultipartReader()
		if err != nil {
			fail(c, 400, app.BadAuthRequest("请选择原图和动作关键帧。"))
			return
		}
		frames := map[string][]byte{}
		remaining := int64(mediatools.MaxLoopInput)
		for {
			part, err := stream.NextPart()
			if err == io.EOF {
				break
			}
			if err != nil || part.FileName() == "" || (part.FormName() != "source" && part.FormName() != "pose") || frames[part.FormName()] != nil {
				fail(c, 400, app.BadAuthRequest("只接受一张原图和一份动作结果。"))
				return
			}
			data, err := io.ReadAll(io.LimitReader(part, remaining+1))
			remaining -= int64(len(data))
			if err != nil || remaining < 0 || len(data) == 0 {
				fail(c, 400, app.BadAuthRequest("请使用总大小不超过 64 MiB 的两张图片。"))
				return
			}
			frames[part.FormName()] = data
		}
		if len(frames) != 2 {
			fail(c, 400, app.BadAuthRequest("缺少原图或动作关键帧。"))
			return
		}
		out, err := mediatools.MakeImageLoopGIF(c.Request.Context(), frames["source"], frames["pose"])
		if err != nil {
			fail(c, 422, app.BadAuthRequest(err.Error()))
			return
		}
		ok(c, gin.H{"gif": out})
	})
	r.POST("/assistant/local-creation/video-loop", func(c *gin.Context) {
		if !allowUI(c) {
			return
		}
		c.Header("Cache-Control", "no-store")
		c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, mediatools.MaxLoopInput+(128<<10))
		stream, err := c.Request.MultipartReader()
		if err != nil {
			fail(c, 400, app.BadAuthRequest("请选择一个短视频。"))
			return
		}
		part, err := stream.NextPart()
		if err != nil || part.FormName() != "video" || part.FileName() == "" {
			fail(c, 400, app.BadAuthRequest("请选择一个短视频。"))
			return
		}
		defer part.Close()
		out, err := mediatools.MakeLoopGIF(c.Request.Context(), part)
		if err != nil {
			fail(c, 422, app.BadAuthRequest(err.Error()))
			return
		}
		ok(c, gin.H{"gif": out})
	})
	service := imagetools.New()
	const route = "/assistant/local-creation/image-tools"
	r.GET(route, func(c *gin.Context) {
		if !allowUI(c) {
			return
		}
		c.Header("Cache-Control", "no-store")
		engines, err := service.Engines(c.Request.Context())
		if err != nil {
			fail(c, http.StatusServiceUnavailable, err)
			return
		}
		ok(c, gin.H{"engines": engines})
	})
	r.POST(route, func(c *gin.Context) {
		if !allowUI(c) {
			return
		}
		c.Header("Cache-Control", "no-store")
		c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, imagetools.MaxInput+(128<<10))
		if err := c.Request.ParseMultipartForm(2 << 20); err != nil {
			fail(c, http.StatusBadRequest, app.BadAuthRequest("请发送有效图片和标记，图片不能超过 36 MiB。"))
			return
		}
		form := c.Request.MultipartForm
		defer form.RemoveAll()
		if len(form.File["image"]) != 1 || len(form.File) != 1 || len(form.Value["options"]) != 1 {
			fail(c, http.StatusBadRequest, app.BadAuthRequest("请选择一张图片并指定处理方式。"))
			return
		}
		readFile := func(key string, limit int64) []byte {
			part := form.File[key][0]
			if part.Size < 1 || part.Size > limit {
				return nil
			}
			f, err := part.Open()
			if err != nil {
				return nil
			}
			defer f.Close()
			buf, err := io.ReadAll(io.LimitReader(f, limit+1))
			if err != nil || int64(len(buf)) != part.Size {
				return nil
			}
			return buf
		}
		source := readFile("image", imagetools.MaxInput)
		if source == nil {
			fail(c, http.StatusBadRequest, app.BadAuthRequest("图片无法读取或超过 36 MiB。"))
			return
		}
		result, err := service.Run(c.Request.Context(), source, []byte(form.Value["options"][0]))
		if err != nil {
			fail(c, http.StatusUnprocessableEntity, app.BadAuthRequest(err.Error()))
			return
		}
		ok(c, result)
	})
}
