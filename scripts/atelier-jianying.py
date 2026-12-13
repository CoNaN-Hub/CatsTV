"""Package a canvas sequence in an isolated directory. Never open a user-supplied path."""
import json
import time
import uuid
import zipfile
from pathlib import Path

import pyJianYingDraft as jy
from PIL import Image


def export():
    spec = json.loads(Path("options.json").read_text())
    width, height, fps = (int(spec[key]) for key in ("width", "height", "fps"))
    if not (0 < width <= 8192 and 0 < height <= 8192 and 0 < fps <= 120):
        raise ValueError("output")
    draft_id = str(uuid.uuid4()).upper()
    folder = Path("CatsTV-" + draft_id[:8])
    drafts = jy.DraftFolder(str(Path.cwd()))
    project = drafts.create_draft(folder.name, width, height, fps, maintrack_adsorb=False)
    resources = folder / "Resources"
    resources.mkdir()
    files = []
    durations = []
    for i, ext in enumerate(spec["formats"]):
        if ext not in ("webp", "png", "jpg", "gif", "mp4", "mov", "webm", "mp3", "m4a", "wav", "aac", "flac", "ogg"):
            raise ValueError("format")
        original = Path(f"media-{i}")
        target = resources / f"asset-{i+1}.{ext}"
        if ext == "webp":
            target = target.with_suffix(".png")
            with Image.open(original) as im:
                if im.width * im.height > 32 * 1024 * 1024 or im.n_frames > 1:
                    raise ValueError("webp")
                im.convert("RGBA").save(target)
        else:
            original.rename(target)
        audio = ext in ("mp3", "m4a", "wav", "aac", "flac", "ogg")
        material = (jy.AudioMaterial if audio else jy.VideoMaterial)(str(target))
        material.path = f"##_draftpath_placeholder_{draft_id}_##/Resources/{target.name}"
        files.append((audio, material))
    numbers = {True: 0, False: 0}
    for lane in spec["tracks"]:
        audio = lane["audio"]
        kind = jy.TrackType.audio if audio else jy.TrackType.video
        numbers[audio] += 1
        name = ("音频 " if audio else "画面 ") + str(numbers[audio])
        ref = project.append_track(jy.TrackSpec(kind, name=name, mute=lane["muted"]))
        for clip in lane["clips"]:
            index = int(clip["index"])
            if not 0 <= index < len(files) or audio != files[index][0]:
                raise ValueError("source")
            material = files[index][1]
            start, length, offset = (int(round(1000 * clip[k])) for k in ("start", "length", "offset"))
            if min(start, offset) < 0 or length <= 0 or start + length > 86400 * 1000000:
                raise ValueError("time")
            # Container duration can include one trailing audio frame. Trim the
            # input range only, keeping the next cut exactly on the timeline.
            available = material.duration - offset
            if available <= 0 or length - available > 100000:
                raise ValueError("source duration")
            source_length = min(length, available)
            settings = {}
            frame = clip.get("frame")
            if not audio and frame:
                sx, sy, x, y, angle = (float(frame[k]) for k in ("sx", "sy", "x", "y", "angle"))
                if not (1 <= sx <= 300 and 1 <= sy <= 300 and abs(x) <= width and abs(y) <= height and abs(angle) <= 360):
                    raise ValueError("invalid frame")
                ratio = (material.width / material.height) / (width / height)
                fit = max(ratio, 1 / ratio) if frame.get("fill") else 1
                settings["clip_settings"] = jy.ClipSettings(scale_x=sx * fit / 100, scale_y=sy * fit / 100,
                    transform_x=2*x/width, transform_y=-2*y/height, rotation=angle)
            segment = (jy.AudioSegment if audio else jy.VideoSegment)(
                material, jy.Timerange(start, length), source_timerange=jy.Timerange(offset, source_length),
                volume=max(0, min(10, float(clip["volume"]))), **settings)
            project.add_segment(segment, ref)
            durations.append(start + length)
    project.save()
    content_path = folder / "draft_content.json"
    content = json.loads(content_path.read_bytes())
    if len(durations) != sum(len(t["segments"]) for t in content["tracks"]):
        raise ValueError("missing segment")
    if str(Path.cwd()) in content_path.read_text():
        raise ValueError("nonportable")
    meta_path = folder / "draft_meta_info.json"
    meta = json.loads(meta_path.read_bytes())
    now = int(time.time() * 1000000)
    meta.update(draft_id=draft_id, draft_name=folder.name, tm_duration=max(durations),
                tm_draft_create=now, tm_draft_modified=now)
    meta_path.write_text(json.dumps(meta, ensure_ascii=False))
    drafts.load_template(folder.name)
    with zipfile.ZipFile("draft.zip", "w") as archive:
        for path in folder.rglob("*"):
            if path.is_file():
                archive.write(path, path.as_posix())


if __name__ == "__main__":
    export()
