# SPDX-License-Identifier: Apache-2.0
"""One-command Palworld TCG match video / YouTube ingest into ``PalworldBoardcastV1`` JSON.

Pipeline:
1. Resolve ``<SOURCE>``: download YouTube URL via ``yt-dlp`` (auto-extracting ``youtube_id``) or
   use a local video file (or existing frames directory) directly.
2. Extract sampled frames at ``--every`` seconds via ``ffmpeg``, or densely via OpenCV motion-gated
   sampling (``--motion-gated``) that skips active hand motion and records exact ``frame_times.json``.
   Optionally perspective-warp the playmat quad (``--perspective``) before inference.
3. Run ``tabletopcv infer --board-graph --bidirectional`` with the pinned release (and optional
   or auto-discovered ``spatial.json`` plus optional ``--exclude-rect`` overlays).
4. Stamp exact per-frame timestamps (or bin-midpoint ``t = (idx + 0.5) * every``) onto each frame
   record and invoke ``generate_boardcast_from_jsonl`` with ``split="auto"`` (or explicit
   ``vertical`` / ``horizontal``) to write compact ``boardcast.json``.
"""

from __future__ import annotations

import json
import math
import re
import shutil
import subprocess
import sys
import tempfile
from dataclasses import dataclass
from pathlib import Path
from urllib.parse import parse_qs, urlparse

import numpy as np

from cardvision.palworld.boardcast import PALWORLD_DEFAULT_HOMEPAGE, generate_boardcast_from_jsonl

_YOUTUBE_ID_RE = re.compile(r"^[A-Za-z0-9_-]{11}$")
_YOUTUBE_HOSTS = frozenset(
    {
        "youtube.com",
        "www.youtube.com",
        "m.youtube.com",
        "music.youtube.com",
        "youtu.be",
        "www.youtu.be",
        "youtube-nocookie.com",
        "www.youtube-nocookie.com",
    }
)


def extract_youtube_id(source: str) -> str | None:
    """Extract an 11-character YouTube video ID from a ``youtube.com`` or ``youtu.be`` URL."""
    raw = source.strip()
    if not raw:
        return None
    candidate = raw if "://" in raw else (f"https://{raw}" if raw.lower().startswith(("youtube.com/", "www.youtube.com/", "m.youtube.com/", "youtu.be/")) else raw)
    if "://" not in candidate:
        return None
    parsed = urlparse(candidate)
    host = (parsed.hostname or "").lower()
    if host not in _YOUTUBE_HOSTS:
        return None

    parts = [p for p in parsed.path.split("/") if p]
    vid: str | None = None
    if host in ("youtu.be", "www.youtu.be"):
        if parts:
            vid = parts[0]
    else:
        qs = parse_qs(parsed.query)
        if "v" in qs and qs["v"]:
            vid = qs["v"][0]
        elif len(parts) >= 2 and parts[0] in ("embed", "shorts", "live", "v"):
            vid = parts[1]

    if vid and _YOUTUBE_ID_RE.match(vid):
        return vid
    return None


def is_youtube_url(source: str) -> bool:
    """Return ``True`` when ``source`` is a recognized YouTube URL."""
    return extract_youtube_id(source) is not None


def _resolve_release_assets(release_path: Path, spatial_path: Path | None) -> tuple[Path, Path | None]:
    resolved_release = release_path.resolve()
    if not resolved_release.is_file():
        raise FileNotFoundError(f"release file not found: {resolved_release}")
    release_doc = json.loads(resolved_release.read_text(encoding="utf-8"))
    catalog_rel = (release_doc.get("catalog") or {}).get("path")
    if not catalog_rel:
        raise ValueError(f"{resolved_release}: missing catalog.path entry")
    catalog_path = (resolved_release.parent / str(catalog_rel)).resolve()
    if not catalog_path.is_file():
        raise FileNotFoundError(f"catalog file referenced by {resolved_release} not found: {catalog_path}")

    resolved_spatial: Path | None = None
    if spatial_path is not None:
        resolved_spatial = spatial_path.resolve()
        if not resolved_spatial.is_file():
            raise FileNotFoundError(f"spatial settings file not found: {resolved_spatial}")
    else:
        sibling_spatial = resolved_release.parent / "spatial.json"
        if sibling_spatial.is_file():
            resolved_spatial = sibling_spatial.resolve()

    return catalog_path, resolved_spatial


def _download_youtube_video(
    url: str,
    yt_id: str,
    workdir: Path,
    *,
    cookies_path: Path | None = None,
) -> Path:
    yt_dlp = shutil.which("yt-dlp")
    if not yt_dlp:
        raise FileNotFoundError(
            "yt-dlp not found on PATH — install yt-dlp (e.g. `brew install yt-dlp` or `pip install yt-dlp`) "
            "to ingest YouTube URLs"
        )
    out_tmpl = str(workdir / f"{yt_id}.%(ext)s")
    cmd = [
        yt_dlp,
        "--no-playlist",
    ]
    if shutil.which("node"):
        cmd.extend(["--js-runtimes", "node"])
    if cookies_path is not None:
        resolved_cookies = cookies_path.expanduser().resolve()
        if not resolved_cookies.is_file():
            raise FileNotFoundError(f"cookies file not found: {resolved_cookies}")
        cmd.extend(["--cookies", str(resolved_cookies)])
    cmd.extend(
        [
            "-f",
            "bestvideo[height<=720][ext=mp4]+bestaudio[ext=m4a]/best[height<=720][ext=mp4]/best[height<=720]/best",
            "--merge-output-format",
            "mp4",
            "-o",
            out_tmpl,
            "--print",
            "after_move:filepath",
            url,
        ]
    )
    proc = subprocess.run(cmd, capture_output=True, text=True, check=False)
    if proc.returncode != 0:
        err = (proc.stderr or proc.stdout or "").strip()
        raise RuntimeError(f"yt-dlp failed (exit {proc.returncode}): {err}")

    printed = [line.strip() for line in proc.stdout.splitlines() if line.strip()]
    if printed:
        candidate = Path(printed[-1])
        if candidate.is_file():
            return candidate
    for ext in ("mp4", "mkv", "webm", "mov"):
        fallback = workdir / f"{yt_id}.{ext}"
        if fallback.is_file():
            return fallback
    raise FileNotFoundError(f"yt-dlp succeeded but downloaded video for {yt_id} was not found in {workdir}")


def _import_cv2():
    try:
        import cv2
    except ImportError:
        from cardvision.infer.frames import VideoSupportMissing

        raise VideoSupportMissing(
            'motion-gated extraction and perspective warping need OpenCV: python -m pip install -e ".[video]"'
        ) from None
    return cv2


def parse_perspective_quad(spec: str, width: int, height: int) -> np.ndarray:
    """Parse ``"x1,y1;x2,y2;x3,y3;x4,y4"`` (TL;TR;BR;BL) into a ``(4, 2)`` float32 pixel quad.

    Accepts either normalized ``0..1`` coordinates (auto-detected when all 8 values fall in
    ``[0, 1]``) or pixel coordinates. Validates non-degenerate convex geometry within the frame.
    """
    if width <= 0 or height <= 0:
        raise ValueError(f"frame dimensions must be positive, got {width}x{height}")
    if not isinstance(spec, str) or not spec.strip():
        raise ValueError("--perspective must be 'x1,y1;x2,y2;x3,y3;x4,y4' (TL;TR;BR;BL)")

    tokens = [tok.strip() for tok in spec.strip().split(";")]
    if len(tokens) != 4:
        raise ValueError(f"--perspective requires exactly 4 semicolon-separated corners (TL;TR;BR;BL), got {len(tokens)}")

    raw_pts: list[tuple[float, float]] = []
    for idx, tok in enumerate(tokens):
        coords = [c.strip() for c in tok.split(",")]
        if len(coords) != 2:
            raise ValueError(f"--perspective corner {idx + 1} must be 'x,y', got {tok!r}")
        try:
            x, y = float(coords[0]), float(coords[1])
        except ValueError as exc:
            raise ValueError(f"--perspective corner {idx + 1} has non-numeric coordinate: {tok!r}") from exc
        if not (math.isfinite(x) and math.isfinite(y)):
            raise ValueError(f"--perspective corner {idx + 1} must be finite, got {tok!r}")
        raw_pts.append((x, y))

    is_normalized = all(0.0 <= x <= 1.0 and 0.0 <= y <= 1.0 for x, y in raw_pts)
    if is_normalized:
        pts_px = [(x * float(width), y * float(height)) for x, y in raw_pts]
    else:
        pts_px = raw_pts

    eps = 1e-6
    for idx, (px, py) in enumerate(pts_px):
        if px < -eps or py < -eps or px > float(width) + eps or py > float(height) + eps:
            raise ValueError(
                f"--perspective corner {idx + 1} ({px:g}, {py:g}) is outside frame bounds {width}x{height}"
            )

    # Validate non-degenerate area via shoelace formula.
    area2 = 0.0
    for i in range(4):
        x0, y0 = pts_px[i]
        x1, y1 = pts_px[(i + 1) % 4]
        area2 += x0 * y1 - x1 * y0
    area = 0.5 * abs(area2)
    if area < 16.0:
        raise ValueError(f"--perspective quad is degenerate (area {area:.2f} px^2 < 16 px^2)")

    # Validate strict convexity (no collinear edges, no bow-tie self-intersection).
    signs: list[int] = []
    for i in range(4):
        ax, ay = pts_px[i]
        bx, by = pts_px[(i + 1) % 4]
        cx, cy = pts_px[(i + 2) % 4]
        cross = (bx - ax) * (cy - by) - (by - ay) * (cx - bx)
        if abs(cross) <= 1e-3:
            raise ValueError("--perspective quad has collinear or duplicate corners")
        signs.append(1 if cross > 0 else -1)
    if len(set(signs)) != 1:
        raise ValueError("--perspective quad must be convex in TL;TR;BR;BL order (not self-intersecting)")

    return np.array(pts_px, dtype=np.float32)


def warp_frame_perspective(
    frame: np.ndarray,
    quad: np.ndarray,
    *,
    out_size: tuple[int, int] | None = None,
) -> np.ndarray:
    """Perspective-warp a 4-corner playmat quad (TL, TR, BR, BL) to a flat tabletop frame."""
    if not isinstance(frame, np.ndarray) or frame.size == 0 or frame.ndim not in (2, 3):
        raise ValueError("frame must be a non-empty 2D or 3D numpy array")
    src = np.asarray(quad, dtype=np.float32)
    if src.shape != (4, 2) or not np.all(np.isfinite(src)):
        raise ValueError(f"quad must be a finite (4, 2) float array, got shape {src.shape}")

    if out_size is not None:
        out_w, out_h = int(out_size[0]), int(out_size[1])
        if out_w <= 0 or out_h <= 0:
            raise ValueError(f"out_size must have positive dimensions, got {out_size}")
    else:
        tl, tr, br, bl = src
        top_w = float(math.hypot(float(tr[0] - tl[0]), float(tr[1] - tl[1])))
        bot_w = float(math.hypot(float(br[0] - bl[0]), float(br[1] - bl[1])))
        left_h = float(math.hypot(float(bl[0] - tl[0]), float(bl[1] - tl[1])))
        right_h = float(math.hypot(float(br[0] - tr[0]), float(br[1] - tr[1])))
        quad_w = max(top_w, bot_w, 1.0)
        quad_h = max(left_h, right_h, 1.0)
        aspect = quad_w / quad_h
        if aspect >= 1.0:
            out_w = 1280
            out_h = max(64, int(round((1280.0 / aspect) / 2.0)) * 2)
        else:
            out_h = 1280
            out_w = max(64, int(round((1280.0 * aspect) / 2.0)) * 2)

    cv2 = _import_cv2()
    dst = np.array(
        [
            [0.0, 0.0],
            [float(out_w - 1), 0.0],
            [float(out_w - 1), float(out_h - 1)],
            [0.0, float(out_h - 1)],
        ],
        dtype=np.float32,
    )
    matrix = cv2.getPerspectiveTransform(src, dst)
    return cv2.warpPerspective(frame, matrix, (out_w, out_h), flags=cv2.INTER_LINEAR)


def _extract_frames_ffmpeg(
    video_path: Path,
    frames_dir: Path,
    every: float,
    *,
    perspective: str | None = None,
) -> list[Path]:
    ffmpeg = shutil.which("ffmpeg")
    if not ffmpeg:
        raise FileNotFoundError(
            "ffmpeg not found on PATH — install ffmpeg (e.g. `brew install ffmpeg`) to extract video frames"
        )
    if every <= 0:
        raise ValueError(f"--every must be positive, got {every}")
    frames_dir.mkdir(parents=True, exist_ok=True)
    for existing in frames_dir.glob("f_*.jpg"):
        existing.unlink()
    frame_times_file = frames_dir / "frame_times.json"
    if frame_times_file.exists():
        frame_times_file.unlink()
    fps_expr = f"1/{every:g}"
    cmd = [
        ffmpeg,
        "-hide_banner",
        "-loglevel",
        "error",
        "-y",
        "-i",
        str(video_path),
        "-vf",
        f"fps={fps_expr}",
        "-q:v",
        "2",
        str(frames_dir / "f_%04d.jpg"),
    ]
    proc = subprocess.run(cmd, capture_output=True, text=True, check=False)
    if proc.returncode != 0:
        err = (proc.stderr or proc.stdout or "").strip()
        raise RuntimeError(f"ffmpeg frame extraction failed (exit {proc.returncode}): {err}")
    frames = sorted(frames_dir.glob("f_*.jpg"))
    if not frames:
        raise RuntimeError(f"ffmpeg extracted 0 frames from {video_path}")

    if perspective is not None:
        cv2 = _import_cv2()
        quad: np.ndarray | None = None
        for frame_path in frames:
            img = cv2.imread(str(frame_path))
            if img is None:
                raise RuntimeError(f"failed to read extracted frame for perspective warp: {frame_path}")
            if quad is None:
                h, w = img.shape[:2]
                quad = parse_perspective_quad(perspective, w, h)
            warped = warp_frame_perspective(img, quad)
            cv2.imwrite(str(frame_path), warped, [int(cv2.IMWRITE_JPEG_QUALITY), 92])

    return frames


def _extract_frames_motion_gated(
    video_path: Path,
    frames_dir: Path,
    dense_every: float = 1.5,
    change_thresh: float = 6.0,
    settle_thresh: float = 12.0,
    max_gap_sec: float = 12.0,
    perspective: str | None = None,
) -> tuple[list[Path], dict[str, float]]:
    """Sample a video densely via OpenCV, skipping active hand motion and keeping settled changes.

    Saves kept keyframes as ``f_0001.jpg``, ``f_0002.jpg``, ... and writes ``frame_times.json``
    mapping each filename to its exact video timestamp in seconds (rounded to 3 decimals).
    """
    if dense_every <= 0:
        raise ValueError(f"--dense-every must be positive, got {dense_every}")
    if change_thresh < 0:
        raise ValueError(f"--change-thresh must be non-negative, got {change_thresh}")
    if settle_thresh < 0:
        raise ValueError(f"--settle-thresh must be non-negative, got {settle_thresh}")
    if max_gap_sec <= 0:
        raise ValueError(f"--max-gap must be positive, got {max_gap_sec}")

    cv2 = _import_cv2()
    from cardvision.data.extract import frame_stamp

    frames_dir.mkdir(parents=True, exist_ok=True)
    for existing in frames_dir.glob("f_*.jpg"):
        existing.unlink()
    frame_times_file = frames_dir / "frame_times.json"
    if frame_times_file.exists():
        frame_times_file.unlink()

    cap = cv2.VideoCapture(str(video_path))
    if not cap.isOpened():
        cap.release()
        raise RuntimeError(f"failed to open video for motion-gated sampling: {video_path}")

    frames: list[Path] = []
    frame_times: dict[str, float] = {}
    quad: np.ndarray | None = None
    prev_thumb: np.ndarray | None = None
    last_kept_thumb: np.ndarray | None = None
    last_kept_t = 0.0

    try:
        fps = float(cap.get(cv2.CAP_PROP_FPS) or 0.0)
        if not math.isfinite(fps) or fps <= 0.0:
            fps = 30.0

        index = 0
        sampled = 0
        moment = 0
        every_frame = dense_every * fps <= 1.0

        while True:
            if not cap.grab():
                break
            t_sec = frame_stamp(float(cap.get(cv2.CAP_PROP_POS_MSEC)) / 1000.0, index, fps)
            reached = round(t_sec * fps)
            if sampled == 0 or every_frame or reached >= round(moment * dense_every * fps):
                ok, bgr = cap.retrieve()
                if ok and bgr is not None:
                    sampled += 1
                    moment = max(moment + 1, int(reached / (dense_every * fps)))
                    while round(moment * dense_every * fps) <= reached:
                        moment += 1

                    if perspective is not None:
                        if quad is None:
                            h, w = bgr.shape[:2]
                            quad = parse_perspective_quad(perspective, w, h)
                        bgr = warp_frame_perspective(bgr, quad)

                    gray = cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY)
                    thumb = cv2.resize(gray, (160, 90), interpolation=cv2.INTER_AREA).astype(np.float32)

                    if last_kept_thumb is None or prev_thumb is None:
                        keep = True
                    else:
                        motion_mae = float(np.mean(np.abs(thumb - prev_thumb)))
                        change_mae = float(np.mean(np.abs(thumb - last_kept_thumb)))
                        force_gap = (t_sec - last_kept_t) >= (max_gap_sec - 1e-6)
                        if motion_mae > settle_thresh and not force_gap:
                            keep = False
                        else:
                            keep = (change_mae >= change_thresh) or force_gap

                    prev_thumb = thumb

                    if keep:
                        name = f"f_{len(frames) + 1:04d}.jpg"
                        out_file = frames_dir / name
                        cv2.imwrite(str(out_file), bgr, [int(cv2.IMWRITE_JPEG_QUALITY), 92])
                        frames.append(out_file)
                        frame_times[name] = round(float(t_sec), 3)
                        last_kept_thumb = thumb
                        last_kept_t = t_sec
            index += 1
    finally:
        cap.release()

    if not frames:
        raise RuntimeError(f"motion-gated sampling extracted 0 frames from {video_path}")

    frame_times_file.write_text(json.dumps(frame_times, indent=2) + "\n", encoding="utf-8")
    return frames, frame_times


def _lookup_frame_time(
    rec: dict[str, object],
    exact_map: dict[str, float],
    basename_map: dict[str, float],
) -> float | None:
    for key in ("frame", "source", "image", "path"):
        val = rec.get(key)
        if not isinstance(val, str) or not val:
            continue
        if val in exact_map:
            return exact_map[val]
        base = Path(val).name
        if base in basename_map:
            return basename_map[base]
    return None


def stamp_infer_timestamps(
    raw_jsonl: Path,
    stamped_jsonl: Path,
    every: float,
    *,
    midpoint: bool = True,
    frame_times: dict[str, float] | None = None,
) -> int:
    """Rewrite ``infer`` JSONL records stamping exact or midpoint-aligned ``t`` on each frame.

    When ``frame_times`` is provided, each record's frame filename (matched via ``frame``,
    ``source``, ``image``, or ``path``) is stamped with its exact wall-clock second. Otherwise
    (or for unmatched records), fixed-interval stamping uses ``round((idx + 0.5) * every, 3)``
    by default (matching ``ffmpeg -vf fps=1/N`` bin midpoints), or ``round(idx * every, 3)``
    when ``midpoint=False``.
    """
    exact_map: dict[str, float] = {}
    basename_map: dict[str, float] = {}
    if frame_times:
        for k, v in frame_times.items():
            fv = float(v)
            exact_map[str(k)] = fv
            basename_map[Path(str(k)).name] = fv

    offset = 0.5 if midpoint else 0.0
    lines = [line for line in raw_jsonl.read_text(encoding="utf-8").splitlines() if line.strip()]
    out_lines: list[str] = []
    for idx, line in enumerate(lines):
        rec = json.loads(line)
        matched_t = _lookup_frame_time(rec, exact_map, basename_map) if exact_map else None
        if matched_t is not None:
            t_sec = round(matched_t, 3)
        else:
            t_sec = round((idx + offset) * float(every), 3)
        rec["t"] = t_sec
        bg = rec.get("boardGraph")
        if isinstance(bg, dict):
            bg["tSec"] = t_sec
        out_lines.append(json.dumps(rec, ensure_ascii=False, separators=(",", ":")))
    stamped_jsonl.parent.mkdir(parents=True, exist_ok=True)
    stamped_jsonl.write_text(("\n".join(out_lines) + "\n") if out_lines else "", encoding="utf-8")
    return len(out_lines)


def _run_infer_bidirectional(
    frames_dir: Path,
    release_path: Path,
    raw_jsonl_path: Path,
    *,
    spatial_path: Path | None = None,
    exclude_rects: list[str] | None = None,
) -> Path:
    cmd = [
        sys.executable,
        "-m",
        "cardvision",
        "infer",
        str(frames_dir),
        "--release",
        str(release_path),
        "--board-graph",
        "--bidirectional",
        "--top-k",
        "5",
    ]
    if spatial_path is not None:
        cmd.extend(["--spatial", str(spatial_path)])
    for rect in exclude_rects or []:
        cmd.extend(["--exclude-rect", rect])

    raw_jsonl_path.parent.mkdir(parents=True, exist_ok=True)
    with raw_jsonl_path.open("w", encoding="utf-8") as stdout_fh:
        proc = subprocess.run(cmd, stdout=stdout_fh, stderr=subprocess.PIPE, text=True, check=False)
    if proc.returncode != 0:
        err = (proc.stderr or "").strip()
        raise RuntimeError(f"tabletopcv infer failed (exit {proc.returncode}): {err}")
    return raw_jsonl_path


@dataclass(frozen=True)
class PalworldIngestSummary:
    out_path: Path
    workdir: Path | None
    youtube_id: str | None
    split: str
    frames: int
    turns: int
    events: int
    distinct_cards: int
    spatial_path: Path | None = None


def ingest_palworld_match(
    source: str,
    release_path: Path,
    out_path: Path,
    *,
    spatial_path: Path | None = None,
    every: float = 8.0,
    split: str = "auto",
    exclude_rects: list[str] | None = None,
    boardcast_id: str | None = None,
    title: str = "Palworld TCG Match Replay",
    event_name: str | None = None,
    youtube_id: str | None = None,
    p1_label: str = "Player 1",
    p2_label: str = "Player 2",
    workdir: Path | None = None,
    min_turn_gap_sec: float = 20.0,
    homepage: str = PALWORLD_DEFAULT_HOMEPAGE,
    life_overrides: str | Path | dict[str, object] | list[dict[str, object]] | None = None,
    motion_gated: bool = False,
    dense_every: float = 1.5,
    change_thresh: float = 6.0,
    settle_thresh: float = 12.0,
    max_gap_sec: float = 12.0,
    perspective: str | None = None,
    cookies_path: Path | None = None,
) -> PalworldIngestSummary:
    """Ingest a YouTube URL, local video, or frame directory into a compact ``PalworldBoardcastV1`` JSON."""
    if split not in ("auto", "vertical", "horizontal"):
        raise ValueError(f"split must be 'auto', 'vertical', or 'horizontal', got {split!r}")
    if every <= 0:
        raise ValueError(f"--every must be positive, got {every}")
    if dense_every <= 0:
        raise ValueError(f"--dense-every must be positive, got {dense_every}")
    if change_thresh < 0:
        raise ValueError(f"--change-thresh must be non-negative, got {change_thresh}")
    if settle_thresh < 0:
        raise ValueError(f"--settle-thresh must be non-negative, got {settle_thresh}")
    if max_gap_sec <= 0:
        raise ValueError(f"--max-gap must be positive, got {max_gap_sec}")

    catalog_path, resolved_spatial = _resolve_release_assets(release_path, spatial_path)
    detected_yt_id = extract_youtube_id(source)
    resolved_yt_id = youtube_id or detected_yt_id

    temp_ctx: tempfile.TemporaryDirectory[str] | None = None
    if workdir is not None:
        work_root = workdir.resolve()
        work_root.mkdir(parents=True, exist_ok=True)
        persisted_workdir: Path | None = work_root
    else:
        temp_ctx = tempfile.TemporaryDirectory(prefix="tabletopcv-palworld-ingest-")
        work_root = Path(temp_ctx.name).resolve()
        persisted_workdir = None

    try:
        video_url: str | None = None
        frame_times: dict[str, float] | None = None

        def _extract_video(vpath: Path, target_dir: Path) -> dict[str, float] | None:
            if motion_gated:
                _, times = _extract_frames_motion_gated(
                    vpath,
                    target_dir,
                    dense_every=dense_every,
                    change_thresh=change_thresh,
                    settle_thresh=settle_thresh,
                    max_gap_sec=max_gap_sec,
                    perspective=perspective,
                )
                return times
            _extract_frames_ffmpeg(vpath, target_dir, every=every, perspective=perspective)
            return None

        if detected_yt_id is not None:
            video_path = _download_youtube_video(
                source,
                detected_yt_id,
                work_root,
                cookies_path=cookies_path,
            )
            frames_dir = work_root / "frames"
            frame_times = _extract_video(video_path, frames_dir)
        else:
            src_path = Path(source).expanduser().resolve()
            if not src_path.exists():
                raise FileNotFoundError(f"source not found: {source}")
            if src_path.is_dir():
                ft_path = src_path / "frame_times.json"
                if ft_path.is_file():
                    loaded_ft = json.loads(ft_path.read_text(encoding="utf-8"))
                    if isinstance(loaded_ft, dict):
                        frame_times = {str(k): float(v) for k, v in loaded_ft.items()}
                if perspective is not None:
                    from cardvision.infer.frames import IMAGE_SUFFIXES

                    cv2 = _import_cv2()
                    frames_dir = work_root / "frames"
                    frames_dir.mkdir(parents=True, exist_ok=True)
                    img_files = sorted(
                        p for p in src_path.iterdir() if p.is_file() and p.suffix.lower() in IMAGE_SUFFIXES
                    )
                    if not img_files:
                        raise ValueError(f"{src_path}: directory holds no image files")
                    quad: np.ndarray | None = None
                    for img_path in img_files:
                        img = cv2.imread(str(img_path))
                        if img is None:
                            raise RuntimeError(f"failed to read frame for perspective warp: {img_path}")
                        if quad is None:
                            h, w = img.shape[:2]
                            quad = parse_perspective_quad(perspective, w, h)
                        warped = warp_frame_perspective(img, quad)
                        cv2.imwrite(str(frames_dir / img_path.name), warped, [int(cv2.IMWRITE_JPEG_QUALITY), 92])
                else:
                    frames_dir = src_path
            else:
                frames_dir = work_root / "frames"
                frame_times = _extract_video(src_path, frames_dir)
                if not resolved_yt_id:
                    video_url = str(src_path)

        raw_jsonl = work_root / "infer-raw.jsonl"
        stamped_jsonl = work_root / "infer.jsonl"
        _run_infer_bidirectional(
            frames_dir,
            release_path.resolve(),
            raw_jsonl,
            spatial_path=resolved_spatial,
            exclude_rects=exclude_rects,
        )
        effective_every = float(dense_every) if motion_gated else float(every)
        stamp_infer_timestamps(raw_jsonl, stamped_jsonl, every=effective_every, frame_times=frame_times)

        bc_summary = generate_boardcast_from_jsonl(
            stamped_jsonl,
            catalog_path,
            out_path,
            boardcast_id=boardcast_id or resolved_yt_id or out_path.stem,
            title=title,
            event_name=event_name,
            youtube_id=resolved_yt_id,
            video_url=video_url,
            p1_label=p1_label,
            p2_label=p2_label,
            split=split,
            min_turn_gap_sec=min_turn_gap_sec,
            sample_every_sec=effective_every,
            life_overrides=life_overrides,
            homepage=homepage,
        )
        return PalworldIngestSummary(
            out_path=bc_summary.out_path,
            workdir=persisted_workdir,
            youtube_id=resolved_yt_id,
            split=bc_summary.split,
            frames=bc_summary.frames,
            turns=bc_summary.turns,
            events=bc_summary.events,
            distinct_cards=bc_summary.distinct_cards,
            spatial_path=resolved_spatial,
        )
    finally:
        if temp_ctx is not None:
            temp_ctx.cleanup()
