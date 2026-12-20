package localcreation

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"
)

type pippitReceipt struct {
	Thread string `json:"thread_id"`
	Run    string `json:"run_id"`
}

var pippitRunID = regexp.MustCompile(`^[A-Za-z0-9_-]{1,256}$`)

func (r pippitReceipt) valid() bool {
	return pippitRunID.MatchString(r.Thread) && pippitRunID.MatchString(r.Run)
}

func runPippit(ctx context.Context, req Request, dir string) (Result, error) {
	if req.Kind != "image" && req.Kind != "video" {
		return Result{}, ErrInvalidRequest
	}
	if req.JobID != "" {
		return queryPippit(ctx, req, dir)
	}
	options, err := describePippit(ctx, req.Model, req.Kind)
	if err != nil {
		return Result{}, err
	}
	args, err := options.args(req)
	if err != nil {
		return Result{}, err
	}
	var refs []BrowserImageReference
	if req.BrowserReference != nil {
		refs = []BrowserImageReference{*req.BrowserReference}
	} else if req.AssistantImages != nil {
		refs = req.AssistantImages.Parts
	}
	if req.ToolLoop {
		if !options.LoopFrames || req.Kind != "video" || len(refs) != 1 {
			return Result{}, errors.New("所选模型未开放首尾帧生成，请选择支持循环动图的模型。")
		}
		// First and last are the same original. This is one job, never two paid submissions.
		args = append(args, "--generate-type", "1")
		refs = []BrowserImageReference{refs[0], refs[0]}
	}
	if options.MaxImages > 0 && len(refs) > options.MaxImages {
		return Result{}, errors.New("参考图数量超过小云雀当前模型上限。")
	}
	if len(refs) > 0 {
		input, err := os.MkdirTemp(dir, "references-")
		if err != nil {
			return Result{}, errors.New("无法创建小云雀参考图目录。")
		}
		defer os.RemoveAll(input)
		for idx, ref := range refs {
			ext := map[string]string{"image/png": ".png", "image/jpeg": ".jpg", "image/webp": ".webp"}[ref.Mime]
			if ext == "" || len(ref.Data) == 0 || (options.maxImageSize > 0 && len(ref.Data) > options.maxImageSize) {
				return Result{}, errors.New("小云雀参考图格式或大小不符合当前模型要求。")
			}
			path := filepath.Join(input, strconv.Itoa(idx)+ext)
			if err := os.WriteFile(path, ref.Data, 0600); err != nil {
				return Result{}, errors.New("无法写入小云雀参考图。")
			}
			args = append(args, "--image", path)
		}
	}
	var submitted pippitReceipt
	if err := pippitCommand(ctx, &submitted, args...); err != nil {
		return Result{}, errors.New("小云雀未确认提交，请先在小云雀检查原任务、登录状态和积分，避免重复生成。")
	}
	if !submitted.valid() {
		return Result{}, errors.New("未收到完整的小云雀任务编号，请先检查小云雀中的任务，避免重复生成。")
	}
	id := submitted.Thread + ":" + submitted.Run
	result := Result{JobID: id, Pending: true}
	if err := rememberProviderJob(ctx, id); err != nil {
		return result, errors.New("无法保存小云雀任务编号，请在小云雀中查看结果。")
	}
	return result, nil
}

type pippitFile struct {
	Path string `json:"output_path"`
}

func queryPippit(ctx context.Context, req Request, dir string) (Result, error) {
	result := Result{JobID: req.JobID}
	thread, run, _ := strings.Cut(req.JobID, ":")
	receipt := pippitReceipt{thread, run}
	if !receipt.valid() {
		return result, ErrInvalidRequest
	}
	// Each query uses a fresh directory: the official downloader otherwise
	// reuses same-name files without checking the original run.
	out, err := os.MkdirTemp(dir, "download-")
	if err != nil {
		return result, errors.New("无法创建小云雀下载目录。")
	}
	defer func() {
		if result.Path == "" {
			_ = os.RemoveAll(out)
		}
	}()
	var reply struct {
		pippitReceipt
		Status         string
		Completed      bool
		ErrorMessage   string `json:"error_message"`
		Images, Videos []pippitFile
	}
	// The CLI interval is between query starts. A slow read (including a
	// disconnected one) already consumes that time. Only the receipt is retried.
	next := time.Now().Add(10 * time.Second).UnixMilli()
	if err := pippitCommand(ctx, &reply, "query-result", "--thread-id", thread, "--run-id", run, "--download-dir", out); err != nil {
		result.NextQueryAt = next
		return result, receiptQueryError{err}
	}
	if reply.pippitReceipt != receipt {
		return result, errors.New("小云雀返回的任务编号不符，未导入结果。")
	}
	switch reply.Status {
	case "failed":
		return result, errors.New("小云雀生成失败，请前往小云雀查看原任务。")
	case "canceled", "interrupted":
		return result, errors.New("小云雀任务已取消或中断。")
	case "input_required":
		return result, errors.New("请在小云雀原任务中补充输入，再取回结果。")
	}
	if reply.ErrorMessage != "" {
		result.NextQueryAt = next
		return result, receiptQueryError{errors.New("小云雀查询或下载未成功，请检查网络和授权后取回原任务。")}
	}
	if reply.Status == "running" && !reply.Completed {
		result.Pending = true
		result.NextQueryAt = next
		return result, nil
	}
	if reply.Status != "succeeded" || !reply.Completed {
		return result, receiptQueryError{errors.New("小云雀暂未确认任务状态，请稍后取回原任务。")}
	}
	files := reply.Images
	if req.Kind == "video" {
		files = reply.Videos
	}
	result.Path = pippitCandidate(out, files, req)
	if result.Path != "" {
		return result, nil
	}
	return result, errors.New("小云雀任务已完成，未下载到有效素材，请取回原任务。")
}
