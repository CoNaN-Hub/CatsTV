"""Local Atelier image inference. Inputs and output files live in a per-request directory."""
import hashlib
import json
import math
import sys
from pathlib import Path

import cv2
import numpy as np
import onnxruntime as ort
from PIL import Image, ImageOps

MAX_PIXELS = 24 * 1024 * 1024
MAX_SIDE = 8192
LAMA_SHA256 = "351e481e287f345b7fbfd026068cfb9ec0c7f24b440e6501458ebe54a833d1a1"


class EditError(ValueError):
    pass


def size_ok(width, height):
    if not (0 < width <= MAX_SIDE and 0 < height <= MAX_SIDE and width * height <= MAX_PIXELS):
        raise EditError("图片尺寸超限，请使用 24 MP、单边 8192 像素以内的图片。")


def session(weights):
    options = ort.SessionOptions()
    options.intra_op_num_threads = 4
    return ort.InferenceSession(weights, sess_options=options, providers=["CPUExecutionProvider"])


def subject_mask(source, model_dir):
    info = json.loads((model_dir / "resources.json").read_bytes())["/models/isnet_fp16"]
    chunks = []
    for item in info["chunks"]:
        name = item["name"]
        if len(name) != 64 or not all(c in "0123456789abcdef" for c in name):
            raise EditError("ISNet 权重清单损坏。")
        data = (model_dir / name).read_bytes()
        if hashlib.sha256(data).hexdigest() != name:
            raise EditError("ISNet 权重校验失败。")
        chunks.append(data)
    rgb = source.convert("RGB").resize((1024, 1024), Image.Resampling.BILINEAR)
    tensor = (np.asarray(rgb, dtype=np.float32) - 128) / 256
    model = session(b"".join(chunks))
    alpha = model.run(["output"], {"input": tensor.transpose(2, 0, 1)[None]})[0][0, 0]
    alpha = cv2.resize(alpha, source.size, interpolation=cv2.INTER_LINEAR)
    mask = np.rint(np.clip(alpha, 0, 1) * np.asarray(source.getchannel("A"))).astype("uint8")
    if not np.any(mask > 128) or not np.any(mask < 32):
        raise EditError("没有检测到可分离的主体，请换一张主体更清晰的图片。")
    return mask


def regions(mask, max_parts=6):
    count, labels, stats, _ = cv2.connectedComponentsWithStats((mask > 90).astype("uint8"))
    # Keep fine disconnected pieces with their nearest subject, including antialiased edges.
    parts = sorted(range(1, count), key=lambda i: -stats[i, 4])
    parts = [i for i in parts[:max_parts] if stats[i, 4] >= stats[parts[0], 4] * 0.035]
    if len(parts) == 1:
        return [mask]
    seeds = np.isin(labels, parts)
    _, nearest = cv2.distanceTransformWithLabels((~seeds).astype("uint8"), cv2.DIST_L2, 5)
    return [np.where(nearest == nearest[labels == i][0], mask, 0).astype("uint8") for i in parts]


def center(mask):
    dist = cv2.distanceTransform((mask > 90).astype("uint8"), cv2.DIST_L2, 5)
    x, y = cv2.minMaxLoc(dist)[3]
    return [round(x / mask.shape[1], 5), round(y / mask.shape[0], 5)]


def inpaint(canvas, hole, runtime):
    """LaMa predicts only missing pixels. The original pixels are copied losslessly."""
    weights = (runtime / "lama.onnx").read_bytes()
    if hashlib.sha256(weights).hexdigest() != LAMA_SHA256:
        raise EditError("LaMa 权重校验失败。")
    model = session(weights)
    rgb = cv2.resize(np.asarray(canvas.convert("RGB")), (512, 512), interpolation=cv2.INTER_AREA)
    binary = cv2.resize(hole, (512, 512), interpolation=cv2.INTER_NEAREST) > 0
    tensor = rgb.transpose(2, 0, 1)[None].astype("float32") / 255
    output = model.run(None, {"l_image_": tensor, "l_mask_": binary[None, None].astype("float32")})[0]
    fill = np.rint(output[0].transpose(1, 2, 0).clip(0, 255)).astype("uint8")
    # Remove the slight change of tone introduced by the 512px model at the boundary.
    enlarged = cv2.resize(fill, canvas.size, interpolation=cv2.INTER_CUBIC)
    original = np.asarray(canvas.convert("RGB"))
    ring = cv2.dilate(hole, np.ones((5, 5), "uint8")) > hole
    if ring.any():
        delta = np.median(original[ring].astype("float32") - enlarged[ring], axis=0)
        enlarged = np.clip(enlarged + delta.astype("float32"), 0, 255).astype("uint8")
    return Image.composite(Image.fromarray(enlarged), canvas.convert("RGB"), Image.fromarray(hole))


def background(source, mask, runtime):
    pad = max(3, round(max(source.size) * 0.023))
    hole = cv2.dilate((mask > 12).astype("uint8") * 255,
                      cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * pad + 1,) * 2))
    return inpaint(source, hole, runtime)


def layer(source, mask):
    output = source.copy()
    output.putalpha(Image.fromarray(mask))
    # Do not retain invisible RGB from the rest of the photograph.
    return Image.composite(output, Image.new("RGBA", output.size), Image.fromarray((mask > 0).astype("uint8") * 255))


def redraw(reference, prompt, runtime, resolution):
    from mflux.models.flux2.cli.flux2_edit_generate import main as flux_edit
    size = tuple(max(128, round(v * resolution / max(reference.size) / 16) * 16) for v in reference.size)
    reference.convert("RGB").resize(size, Image.Resampling.LANCZOS).save("reference.png")
    sys.argv = ["mflux-generate-flux2-edit", "--model", str(runtime / "flux2-klein-4b-4bit"),
                "--base-model", "flux2-klein-4b", "--image-paths", "reference.png",
                "--width", str(size[0]), "--height", str(size[1]), "--steps", "4",
                "--seed", "314159", "--prompt=" + prompt, "--output", "redrawn.png"]
    flux_edit()
    return Image.open("redrawn.png").convert("RGB").resize(reference.size, Image.Resampling.LANCZOS)


def expand(source, spec, runtime):
    w, h, x, y = (int(spec[key]) for key in ("width", "height", "left", "top"))
    size_ok(w, h)
    if x < 0 or y < 0 or x + source.width > w or y + source.height > h or source.size == (w, h):
        raise EditError("扩图区域须包含整张原图，并留出新增区域。")
    canvas = Image.fromarray(cv2.copyMakeBorder(np.asarray(source.convert("RGB")), y, h-y-source.height,
                                                 x, w-x-source.width, cv2.BORDER_REPLICATE))
    hole = np.full((h, w), 255, dtype="uint8")
    hole[y:y + source.height, x:x + source.width] = 0
    inset = max(2, round(min(source.size) * 0.022))
    model_hole = cv2.dilate(hole, np.ones((2*inset + 1,)*2, "uint8"))
    result = inpaint(canvas, model_hole, runtime)
    if spec["engine"] == "flux":
        generated = redraw(result, "Preserve the central subject, its size and position. "
                           "Extend the existing setting naturally into the outer margins. " + spec["prompt"],
                           runtime, spec["resolution"])
        distance = cv2.distanceTransform((hole > 0).astype("uint8"), cv2.DIST_L2, 5)
        ramp = (255 * np.minimum(1, distance / max(8, min(source.size) * 0.045))).astype("uint8")
        result = Image.composite(generated, result, Image.fromarray(ramp))
    output = result.convert("RGBA")
    output.paste(source, (x, y))
    return output


def pixel(point, size):
    if len(point) != 2 or not all(0 <= v <= 1 for v in point):
        raise EditError("标记超出画面。")
    return tuple(min(dim - 1, round(v * dim)) for dim, v in zip(size, point))


def motion_layers(source, marks, model_dir):
    if not 1 <= len(marks) <= 8:
        raise EditError("请添加 1 到 8 个标记。")
    w, h = source.size
    parts = None
    owned = np.zeros((h, w), "uint8")
    selections = []
    # A lasso or local point takes precedence over a whole-object suggestion.
    for mark in sorted(marks, key=lambda item: item["scope"] == "object"):
        x, y = pixel(mark["at"], source.size)
        mask = np.zeros_like(owned)
        scope = mark["scope"]
        if scope == "object":
            if parts is None:
                parts = regions(subject_mask(source, model_dir))
            mask = max(parts, key=lambda part: part[y, x])
            if mask[y, x] < 20:
                raise EditError("标记未落在识别到的主体上，请改用局部或圈选。")
        elif scope == "lasso" and 3 <= len(mark["path"]) <= 256:
            polygon = np.array([pixel(p, source.size) for p in mark["path"]], "int32")
            cv2.fillPoly(mask, [polygon], 255)
        elif scope == "area" and 0.01 <= mark["radius"] <= 0.5:
            cv2.circle(mask, (x, y), round(min(w, h) * mark["radius"]), 255, -1)
        else:
            raise EditError("请重新圈选区域。")
        if scope != "object":
            mask = cv2.GaussianBlur(mask, (0, 0), max(1, min(w, h) / 280))
            mask = np.minimum(mask, np.asarray(source.getchannel("A")))
        mask = np.minimum(mask, 255 - owned)
        if not np.any(mask > 90):
            raise EditError("标记重复或没有可见内容，请移动标记或切换到局部。")
        owned += mask
        selections.append((mark, mask))
    return selections, owned


def motion(source, spec, runtime, model_dir):
    animate = spec["action"] == "animate"
    if animate:
        source.thumbnail((960, 960), Image.Resampling.LANCZOS)
    marks = spec["marks"]
    if not animate and spec["engine"] == "flux":
        marks = [mark for mark in marks if mark["instruction"].strip()]
    selected, mask = motion_layers(source, marks, model_dir)
    if not animate and spec["engine"] == "flux":
        prompts = []
        for mark, _ in selected:
            x, y = mark["at"]
            prompts.append(f"At ({x:.0%} from left, {y:.0%} from top): {mark['instruction']}")
        image = redraw(source, "Edit only the specified regions, preserve the framing and proportions. " +
                       " ".join(prompts), runtime, spec["resolution"])
        return [Image.composite(image.convert("RGBA"), source, Image.fromarray(mask))]
    base = background(source, mask, runtime).convert("RGBA")
    frames = []
    count = 24 if animate else 1
    for index in range(count):
        phase = (1 - math.cos(math.tau * index / count)) / 2 if animate else 1
        frame = base.copy()
        for mark, part in selected:
            start = pixel(mark["at"], source.size)
            end = pixel(mark["to"], source.size)
            x, y, width, height = cv2.boundingRect(part)
            center_xy = (x + width / 2, y + height / 2)
            angle = float(mark["angle"])
            if not -90 <= angle <= 90:
                raise EditError("旋转角度超出范围。")
            transform = cv2.getRotationMatrix2D(center_xy, -phase * angle, 1)
            transform[:, 2] += (np.array(end) - start) * phase
            # Resample premultiplied colors so that transparent edges don't turn dark.
            rgba = layer(source, part).convert("RGBa")
            moved = cv2.warpAffine(np.asarray(rgba), transform, source.size)
            frame.alpha_composite(Image.frombytes("RGBa", source.size, moved.tobytes()).convert("RGBA"))
        frames.append(frame)
    return frames


def split_sheet(source):
    # One ordinary picture cut into nine pieces must never pass as animation.
    w, h = source.width // 3, source.height // 3
    if min(w, h) < 48:
        raise EditError("模型返回的帧表尺寸过小。")
    frames = []
    for row in range(3):
        for col in range(3):
            x, y = round(col * source.width / 3), round(row * source.height / 3)
            frames.append(source.crop((x, y, x+w, y+h)))
    small = np.array([np.asarray(f.convert("RGB").resize((48, 48))) for f in frames], dtype="float32")
    median = np.median(small, axis=0)
    # Aligned shots share spatial structure. Compare with a displaced control.
    error = np.mean((small - median)**2, axis=(1, 2, 3))
    shifted = np.mean((small - np.roll(median, (20, 20), (0, 1)))**2, axis=(1, 2, 3))
    if np.count_nonzero(error < shifted * 0.85) < 7:
        raise EditError("模型没有返回对齐的九帧序列，已停止合成，未重新提交。")
    return frames


def save_gif(frames):
    rgb = [frame.convert("RGB") for frame in frames]
    palette = rgb[0].quantize(colors=256)
    indexed = [frame.quantize(palette=palette, dither=Image.Dither.NONE) for frame in rgb]
    indexed[0].save("0.gif", save_all=True, append_images=indexed[1:], duration=80, loop=0, optimize=False)
    if getattr(Image.open("0.gif"), "n_frames", 1) < 2:
        raise EditError("没有可见的运动，请拖动箭头或调整角度。")


def run(runtime, model_dir):
    spec = json.loads(Path("options.json").read_text())
    action = spec["action"]
    with Image.open("source") as image:
        size_ok(*image.size)
        source = ImageOps.exif_transpose(image).convert("RGBA")
    if spec.get("resolution", 768) not in (512, 768, 1024):
        raise EditError("请选择有效的模型分辨率。")
    if action == "sheet":
        with Image.open("source") as image:
            if getattr(image, "n_frames", 1) > 1:
                frames = []
                for i in range(min(image.n_frames, 60)):
                    image.seek(i)
                    frame = image.convert("RGB")
                    frame.thumbnail((960, 960))
                    frames.append(frame)
            else:
                frames = split_sheet(source)
        save_gif(frames)
        return {"count": 1, "gif": True}
    if action == "expand":
        outputs = [expand(source, spec, runtime)]
    elif action in ("animate", "edit"):
        outputs = motion(source, spec, runtime, model_dir)
        if action == "animate":
            save_gif(outputs)
            return {"count": 1, "gif": True}
    elif action in ("cutout", "layers", "suggest"):
        alpha = subject_mask(source, model_dir)
        if action == "suggest":
            return {"points": [center(part) for part in regions(alpha)], "count": 0}
        if action == "layers":
            max_parts = min(5, max(1, int(spec.get("limit", 6)) - 1))
            outputs = [background(source, alpha, runtime)] + [layer(source, part) for part in regions(alpha, max_parts)]
        else:
            outputs = [layer(source, alpha)]
    else:
        raise EditError("未知图片工具。")
    for i, output in enumerate(outputs):
        output.save(f"{i}.png", compress_level=3)
    return {"count": len(outputs)}


if __name__ == "__main__":
    try:
        result = run(Path(sys.argv[1]), Path(sys.argv[2]))
        Path("result.json").write_text(json.dumps(result))
    except EditError as error:
        Path("error.json").write_text(json.dumps(str(error)))
        sys.exit(1)
