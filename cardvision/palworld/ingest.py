# SPDX-License-Identifier: Apache-2.0
"""One-command Palworld TCG match video / YouTube ingest into ``PalworldBoardcastV1`` JSON.

Pipeline:
1. Resolve ``<SOURCE>``: download YouTube URL via ``yt-dlp`` (auto-extracting ``youtube_id``) or
   use a local video file (or existing frames directory) directly.
2. Extract sampled frames at ``--every`` seconds via ``ffmpeg``.
3. Run ``tabletopcv infer --board-graph --bidirectional`` with the pinned release (and optional
   or auto-discovered ``spatial.json`` plus optional ``--exclude-rect`` overlays).
4. Stamp ``t = idx * every`` onto each frame record and invoke ``generate_boardcast_from_jsonl``
   with ``split="auto"`` (or explicit ``vertical`` / ``horizontal``) to write compact ``boardcast.json``.
"""

from __future__ import annotations

import json
import re
import shutil
import subprocess
import sys
import tempfile
from dataclasses import dataclass
from pathlib import Path
from urllib.parse import parse_qs, urlparse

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


def _download_youtube_video(url: str, yt_id: str, workdir: Path) -> Path:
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


def _extract_frames_ffmpeg(video_path: Path, frames_dir: Path, every: float) -> list[Path]:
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
    return frames


def stamp_infer_timestamps(raw_jsonl: Path, stamped_jsonl: Path, every: float) -> int:
    """Rewrite ``infer`` JSONL records stamping ``t = round(idx * every, 3)`` on each frame."""
    lines = [line for line in raw_jsonl.read_text(encoding="utf-8").splitlines() if line.strip()]
    out_lines: list[str] = []
    for idx, line in enumerate(lines):
        rec = json.loads(line)
        rec["t"] = round(idx * float(every), 3)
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
) -> PalworldIngestSummary:
    """Ingest a YouTube URL, local video, or frame directory into a compact ``PalworldBoardcastV1`` JSON."""
    if split not in ("auto", "vertical", "horizontal"):
        raise ValueError(f"split must be 'auto', 'vertical', or 'horizontal', got {split!r}")
    if every <= 0:
        raise ValueError(f"--every must be positive, got {every}")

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
        if detected_yt_id is not None:
            video_path = _download_youtube_video(source, detected_yt_id, work_root)
            frames_dir = work_root / "frames"
            _extract_frames_ffmpeg(video_path, frames_dir, every=every)
        else:
            src_path = Path(source).expanduser().resolve()
            if not src_path.exists():
                raise FileNotFoundError(f"source not found: {source}")
            if src_path.is_dir():
                frames_dir = src_path
            else:
                frames_dir = work_root / "frames"
                _extract_frames_ffmpeg(src_path, frames_dir, every=every)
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
        stamp_infer_timestamps(raw_jsonl, stamped_jsonl, every=every)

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
            sample_every_sec=float(every),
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
