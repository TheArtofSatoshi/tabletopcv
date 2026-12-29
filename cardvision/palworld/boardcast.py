# SPDX-License-Identifier: Apache-2.0
"""Offline Palworld Official Card Game Boardcast replay builder.

Converts a Palworld match video (or directory of frames) + calibrated TabletopCV release into a
synchronized ``PalworldBoardcastV1`` replay JSON bundle:

* Runs ``tabletopcv`` detection, bilingual EN+JP recognition, optional ``spatial.bin`` patch
  reranking, and bidirectional ``BoardGraph`` track consolidation.
* Tracks Palworld tabletop zones (Base Pals up to 5, landscape Structures, Gears, Standing vs.
  Rested Souls, Graveyard) and per-player inferred copy counts (with portable ``PWC.`` deck codes).
* Automatically segments turns (refresh/stand-up transitions & Soul economy shifts), annotates
  play-by-play events with card rules effects, and encodes per-turn ``PWCF.<base64url>`` fork
  codes compatible with PalworldCenter's ``/play/local?fork=...`` simulator.
"""

from __future__ import annotations

import base64
import json
import math
import statistics
from collections import Counter
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Literal

from cardvision.core.catalog import Catalog, load_catalog

DECK_CODE_PREFIX = "PWC."
FORK_CODE_PREFIX = "PWCF."
DECK_CODE_VERSION = 0x01
PALWORLD_DEFAULT_HOMEPAGE = "https://palworldcenter.com"
_PALWORLD_DECK_COLORS = frozenset({"Red", "Blue", "Green", "Purple"})
_PRIOR_HIGH_CONF = 0.78
_PRIOR_SUPPRESS_CONF = 0.72
_PRIOR_COLOR_BOOST = 0.04
_PRIOR_POOL_BOOST = 0.05
_PRIOR_RESCORE_MARGIN = 0.02
_PRIOR_MIN_COLORED_EVIDENCE = 4
_GRAVEYARD_CLUSTER_RADIUS = 0.095

# Default two-player overhead layout matching examples/palworld-tracker/zones.ts.
DEFAULT_ZONES: dict[str, dict[str, tuple[float, float, float, float]]] = {
    "p1": {
        "base": (0.04, 0.50, 0.80, 0.77),
        "soul-area": (0.04, 0.77, 0.80, 0.98),
        "graveyard": (0.80, 0.50, 0.98, 0.74),
        "deck": (0.80, 0.74, 0.98, 0.98),
    },
    "p2": {
        "base": (0.20, 0.23, 0.96, 0.50),
        "soul-area": (0.20, 0.02, 0.96, 0.23),
        "graveyard": (0.02, 0.26, 0.20, 0.50),
        "deck": (0.02, 0.02, 0.20, 0.26),
    },
}

# Default face-down Life-zone rectangles (10 face-down Life cards per player on Palworld TCG playmats).
DEFAULT_LIFE_ZONES: dict[str, dict[str, tuple[float, float, float, float]]] = {
    "vertical": {
        "p1": (0.00, 0.50, 0.18, 0.90),
        "p2": (0.82, 0.10, 1.00, 0.50),
    },
    "horizontal": {
        "p1": (0.02, 0.02, 0.44, 0.24),
        "p2": (0.56, 0.76, 0.98, 0.98),
    },
}

_LIFE_MIN = 0
_LIFE_MAX = 10
_LIFE_DEFAULT = 10
_LIFE_MIN_CONFIDENCE = 0.65
_LIFE_CONFIRM_FRAMES = 2
_LIFE_DEDUP_RADIUS = 0.025


@dataclass
class SideState:
    """Serialized board state for one player side on a Boardcast turn or step."""

    label: str
    life: int = _LIFE_DEFAULT
    deck_remaining: int = 50
    pals: list[dict[str, Any]] | None = None
    structures: list[dict[str, Any]] | None = None
    gears: list[dict[str, Any]] | None = None
    souls: dict[str, int] | None = None
    graveyard_top: str | None = None
    graveyard_seen: list[str] | None = None
    total_power: int = 0
    standing_strike: int = 0

    def __post_init__(self) -> None:
        self.life = _clamp_life(self.life)
        if self.pals is None:
            self.pals = []
        if self.structures is None:
            self.structures = []
        if self.gears is None:
            self.gears = []
        if self.souls is None:
            self.souls = {"total": 0, "standing": 0, "rested": 0}
        if self.graveyard_seen is None:
            self.graveyard_seen = []

    def to_dict(self) -> dict[str, Any]:
        return {
            "label": self.label,
            "life": _clamp_life(self.life),
            "deckRemaining": int(self.deck_remaining),
            "pals": list(self.pals or []),
            "structures": list(self.structures or []),
            "gears": list(self.gears or []),
            "souls": dict(self.souls or {"total": 0, "standing": 0, "rested": 0}),
            "graveyardTop": self.graveyard_top,
            "graveyardSeen": list(self.graveyard_seen or []),
            "totalPower": int(self.total_power),
            "standingStrike": int(self.standing_strike),
        }

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> SideState:
        return cls(
            label=str(data.get("label", "")),
            life=_clamp_life(data.get("life", _LIFE_DEFAULT)),
            deck_remaining=int(data.get("deckRemaining", 50)),
            pals=list(data.get("pals") or []),
            structures=list(data.get("structures") or []),
            gears=list(data.get("gears") or []),
            souls=dict(data.get("souls") or {"total": 0, "standing": 0, "rested": 0}),
            graveyard_top=data.get("graveyardTop"),
            graveyard_seen=list(data.get("graveyardSeen") or []),
            total_power=int(data.get("totalPower", 0)),
            standing_strike=int(data.get("standingStrike", 0)),
        )


def _clamp_life(value: Any, *, default: int = _LIFE_DEFAULT) -> int:
    if isinstance(value, bool) or value is None:
        return default
    try:
        iv = int(value)
    except (TypeError, ValueError):
        return default
    return max(_LIFE_MIN, min(_LIFE_MAX, iv))


def _parse_timestamp_sec(raw: Any) -> float:
    if isinstance(raw, bool):
        raise ValueError(f"invalid life keyframe timestamp: {raw!r}")
    if isinstance(raw, (int, float)):
        val = float(raw)
    elif isinstance(raw, str):
        text = raw.strip()
        if not text:
            raise ValueError("empty life keyframe timestamp")
        if ":" in text:
            parts = text.split(":")
            if len(parts) not in (2, 3):
                raise ValueError(f"invalid mm:ss life keyframe timestamp: {raw!r}")
            nums = [float(p.strip()) for p in parts]
            if any(not math.isfinite(x) or x < 0 for x in nums):
                raise ValueError(f"invalid life keyframe timestamp: {raw!r}")
            val = nums[0] * 60.0 + nums[1] if len(nums) == 2 else nums[0] * 3600.0 + nums[1] * 60.0 + nums[2]
        else:
            val = float(text)
    else:
        raise ValueError(f"invalid life keyframe timestamp: {raw!r}")
    if not math.isfinite(val) or val < 0.0:
        raise ValueError(f"life keyframe timestamp must be finite and >= 0, got {raw!r}")
    return round(val, 3)


def _parse_life_int(raw: Any) -> int:
    if isinstance(raw, bool):
        raise ValueError(f"life value must be an integer 0..10, got {raw!r}")
    if isinstance(raw, int):
        iv = raw
    elif isinstance(raw, float) and raw.is_integer():
        iv = int(raw)
    elif isinstance(raw, str) and raw.strip():
        try:
            iv = int(raw.strip())
        except ValueError as exc:
            raise ValueError(f"life value must be an integer 0..10, got {raw!r}") from exc
    else:
        raise ValueError(f"life value must be an integer 0..10, got {raw!r}")
    if iv < _LIFE_MIN or iv > _LIFE_MAX:
        raise ValueError(f"life value must be in 0..10, got {iv}")
    return iv


def parse_life_keyframes(
    spec: str | Path | dict[str, Any] | list[dict[str, Any]] | None,
) -> dict[str, list[tuple[float, int]]]:
    """Parse optional Life keyframes from CLI syntax (``p1:180=8,p2:240=6``), JSON file, or dict/list.

    Returns ``{"p1": [(t_sec, life), ...], "p2": [(t_sec, life), ...]}`` sorted by ascending
    timestamp with duplicate timestamps resolved to the latest specified value.
    """
    raw_by_side: dict[str, dict[float, int]] = {"p1": {}, "p2": {}}
    if spec is None:
        return {"p1": [], "p2": []}

    def _add(side_raw: Any, t_raw: Any, life_raw: Any) -> None:
        side = str(side_raw).strip().lower()
        if side not in ("p1", "p2"):
            raise ValueError(f"life keyframe side must be 'p1' or 'p2', got {side_raw!r}")
        t_sec = _parse_timestamp_sec(t_raw)
        life_val = _parse_life_int(life_raw)
        raw_by_side[side][t_sec] = life_val

    data: Any = spec
    if isinstance(spec, Path):
        data = json.loads(spec.read_text(encoding="utf-8"))
    elif isinstance(spec, str):
        text = spec.strip()
        if not text:
            return {"p1": [], "p2": []}
        if text.startswith("{") or text.startswith("["):
            data = json.loads(text)
        else:
            candidate_path = Path(text)
            if candidate_path.is_file():
                data = json.loads(candidate_path.read_text(encoding="utf-8"))
            elif text.lower().endswith(".json") and "=" not in text:
                raise FileNotFoundError(f"life keyframes JSON file not found: {text}")
            else:
                tokens = [tok.strip() for tok in text.replace(";", ",").split(",") if tok.strip()]
                for tok in tokens:
                    if "=" not in tok or ":" not in tok:
                        raise ValueError(
                            f"invalid life keyframe token {tok!r}; expected 'p1:<sec>=<0..10>' (e.g. 'p1:180=8')"
                        )
                    lhs, rhs = tok.split("=", 1)
                    side_part, time_part = lhs.split(":", 1)
                    _add(side_part, time_part, rhs)
                data = None

    if isinstance(data, dict):
        for side_key, entries in data.items():
            side = str(side_key).strip().lower()
            if side not in ("p1", "p2"):
                raise ValueError(f"life keyframes object key must be 'p1' or 'p2', got {side_key!r}")
            if isinstance(entries, dict):
                for t_key, life_val in entries.items():
                    _add(side, t_key, life_val)
            elif isinstance(entries, (list, tuple)):
                for item in entries:
                    if isinstance(item, dict):
                        t_raw = item["t"] if "t" in item else item.get("tSec")
                        life_raw = item["life"] if "life" in item else item.get("value")
                        _add(side, t_raw, life_raw)
                    elif isinstance(item, (list, tuple)) and len(item) == 2:
                        _add(side, item[0], item[1])
                    else:
                        raise ValueError(f"invalid life keyframe entry for {side}: {item!r}")
            else:
                raise ValueError(f"invalid life keyframes container for {side}: {entries!r}")
    elif isinstance(data, (list, tuple)):
        for item in data:
            if not isinstance(item, dict):
                raise ValueError(f"invalid life keyframe entry: {item!r}")
            t_raw = item["t"] if "t" in item else item.get("tSec")
            life_raw = item["life"] if "life" in item else item.get("value")
            _add(item.get("side"), t_raw, life_raw)
    elif data is not None:
        raise ValueError(f"unsupported life_overrides type: {type(data).__name__}")

    return {
        side: sorted(entries.items(), key=lambda kv: kv[0])
        for side, entries in raw_by_side.items()
    }


def _explicit_frame_life(rec: dict[str, Any], side: str) -> int | None:
    """Return an explicit ``0..10`` Life annotation on ``rec`` for ``side``, or ``None``."""
    life_field = rec.get("life")
    if isinstance(life_field, dict) and side in life_field and life_field[side] is not None:
        raw = life_field[side]
        if not isinstance(raw, bool):
            try:
                return _clamp_life(int(raw))
            except (TypeError, ValueError):
                return None
    alt_key = f"{side}Life"
    if alt_key in rec and rec[alt_key] is not None:
        raw = rec[alt_key]
        if not isinstance(raw, bool):
            try:
                return _clamp_life(int(raw))
            except (TypeError, ValueError):
                return None
    return None


def estimate_life_from_frame(
    rec: dict[str, Any],
    side: str,
    *,
    split: str = "vertical",
    life_zones: dict[str, tuple[float, float, float, float]] | None = None,
    min_confidence: float = _LIFE_MIN_CONFIDENCE,
) -> int | None:
    """Conservatively estimate a player's remaining Life (``0..10``) from a single frame record.

    Priority:
    1. Explicit ``rec["life"][side]`` or ``rec["p1Life"]``/``rec["p2Life"]`` annotation (``0..10``).
    2. High-confidence face-down (``class == "back"`` / ``cls == 1``) card detections cleanly
       positioned inside ``side``'s Life zone, deduplicated by proximity.

    Returns ``None`` when no explicit annotation is present and no high-confidence face-down Life
    cards are visible — NEVER returning ``0`` from missing/occluded detections.
    """
    side_key = side.strip().lower()
    if side_key not in ("p1", "p2"):
        raise ValueError(f"side must be 'p1' or 'p2', got {side!r}")

    explicit = _explicit_frame_life(rec, side_key)
    if explicit is not None:
        return explicit

    zones = life_zones if life_zones is not None else DEFAULT_LIFE_ZONES.get(split, DEFAULT_LIFE_ZONES["vertical"])
    rect = zones.get(side_key)
    if rect is None:
        return None

    fw = float(rec.get("analysisW") or rec.get("frameW") or 1280)
    fh = float(rec.get("analysisH") or rec.get("frameH") or 720)
    centers: list[tuple[float, float]] = []

    raw_boxes = rec.get("boxes") or []
    found_back_in_boxes = False
    for b in raw_boxes:
        if not isinstance(b, dict):
            continue
        is_back = b.get("class") == "back" or b.get("cls") == 1
        if not is_back:
            continue
        found_back_in_boxes = True
        conf_raw = b.get("confidence") if b.get("confidence") is not None else b.get("score")
        if conf_raw is not None:
            try:
                if float(conf_raw) < min_confidence:
                    continue
            except (TypeError, ValueError):
                continue
        box = b.get("box")
        if not box or len(box) < 4:
            continue
        nx = (float(box[0]) + 0.5 * float(box[2])) / max(1.0, fw)
        ny = (float(box[1]) + 0.5 * float(box[3])) / max(1.0, fh)
        if _point_in_box(nx, ny, rect):
            centers.append((nx, ny))

    if not found_back_in_boxes:
        bg = rec.get("boardGraph") or {}
        for tr in bg.get("tracks") or []:
            if not isinstance(tr, dict):
                continue
            if tr.get("state") not in ("VISIBLE", "OCCLUDED_BY", "MOVING"):
                continue
            if tr.get("cls") != 1 and tr.get("class") != "back":
                continue
            conf_raw = tr.get("rawConfidence") if tr.get("rawConfidence") is not None else tr.get("confidence")
            if conf_raw is not None:
                try:
                    if float(conf_raw) < min_confidence:
                        continue
                except (TypeError, ValueError):
                    continue
            box = tr.get("box")
            if not box or len(box) < 4:
                continue
            nx = (float(box[0]) + 0.5 * float(box[2])) / max(1.0, fw)
            ny = (float(box[1]) + 0.5 * float(box[3])) / max(1.0, fh)
            if _point_in_box(nx, ny, rect):
                centers.append((nx, ny))

    if not centers:
        return None

    # Deduplicate overlapping detections deterministically.
    centers.sort()
    deduped: list[tuple[float, float]] = []
    for nx, ny in centers:
        if all(math.hypot(nx - ox, ny - oy) > _LIFE_DEDUP_RADIUS for ox, oy in deduped):
            deduped.append((nx, ny))

    return min(_LIFE_MAX, len(deduped)) if deduped else None


def _resolve_frame_life_series(
    records: list[dict[str, Any]],
    frame_times: list[float],
    split: str,
    life_keyframes: dict[str, list[tuple[float, int]]],
    *,
    detect_life_zone: bool = True,
    confirm_frames: int = _LIFE_CONFIRM_FRAMES,
    min_confidence: float = _LIFE_MIN_CONFIDENCE,
) -> tuple[list[dict[str, int | None]], dict[str, bool]]:
    """Compute strictly monotonic non-increasing (``10 -> 0``) per-frame Life series per side.

    Returns ``(per_frame_life, authoritative_by_side)``. When neither keyframes nor explicit frame
    annotations nor corroborated multi-card face-down Life-zone detections exist for a side,
    returns ``None`` entries and ``authoritative_by_side[side] = False``.
    """
    n = len(records)
    per_frame: list[dict[str, int | None]] = [{"p1": None, "p2": None} for _ in range(n)]
    authoritative: dict[str, bool] = {"p1": False, "p2": False}
    required_confirm = max(1, int(confirm_frames))

    for side in ("p1", "p2"):
        kfs = life_keyframes.get(side) or []
        if kfs:
            authoritative[side] = True
            running = _LIFE_DEFAULT
            kf_idx = 0
            for i in range(n):
                t_sec = frame_times[i]
                while kf_idx < len(kfs) and kfs[kf_idx][0] <= t_sec + 1e-9:
                    running = min(running, kfs[kf_idx][1])
                    kf_idx += 1
                per_frame[i][side] = running
            continue

        if not detect_life_zone:
            continue

        explicit_obs = [_explicit_frame_life(rec, side) for rec in records]
        if any(v is not None for v in explicit_obs):
            authoritative[side] = True
            running = _LIFE_DEFAULT
            for i, obs in enumerate(explicit_obs):
                if obs is not None:
                    running = min(running, obs)
                per_frame[i][side] = running
            continue

        visual_obs = [
            estimate_life_from_frame(rec, side, split=split, min_confidence=min_confidence)
            for rec in records
        ]
        valid_visual = [v for v in visual_obs if v is not None]
        # Conservative visibility baseline: require >= 2 corroborated frames AND at least 2 distinct
        # face-down cards seen together so a stray deck/pile card never invents spurious Life drops.
        if len(valid_visual) < required_confirm or max(valid_visual) < 2:
            continue

        authoritative[side] = True
        running = _LIFE_DEFAULT
        for i in range(n):
            obs = visual_obs[i]
            if obs is not None and obs < running:
                window_start = i - required_confirm + 1
                if window_start >= 0:
                    window = visual_obs[window_start : i + 1]
                    if all(w is not None and w < running for w in window):
                        confirmed = max(int(w) for w in window if w is not None)
                        running = min(running, confirmed)
            per_frame[i][side] = running

    return per_frame, authoritative


def _b64url_encode(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).decode("ascii").rstrip("=")


def _b64url_decode(text: str) -> bytes:
    pad = "=" * ((4 - len(text) % 4) % 4)
    return base64.urlsafe_b64decode((text + pad).encode("ascii"))


def _checksum_byte(data: bytes | bytearray) -> int:
    return sum(data) & 0xFF


def encode_pwc_deck_code(
    main_deck: list[str],
    soul_deck: list[str],
    metadata: dict[str, str] | None = None,
) -> str:
    """Encode a portable ``PWC.<base64url>`` deck code byte-for-byte compatible with PalworldCenter."""
    meta_pairs: list[tuple[str, str]] = []
    if metadata:
        for k, v in metadata.items():
            key = k.strip().lower()
            val = str(v)
            if not key or not val:
                continue
            if not all(0x20 <= ord(ch) <= 0x7E for ch in key):
                continue
            if len(key.encode("utf-8")) > 255 or len(val.encode("utf-8")) > 255:
                continue
            meta_pairs.append((key, val))
        meta_pairs = sorted(meta_pairs, key=lambda kv: kv[0])[:255]

    def _counts(items: list[str]) -> list[tuple[str, int]]:
        c: Counter[str] = Counter()
        for raw in items:
            num = raw.strip().upper()
            if num:
                c[num] += 1
        return sorted(c.items(), key=lambda kv: kv[0])

    buf = bytearray([DECK_CODE_VERSION, len(meta_pairs)])
    for key, val in meta_pairs:
        kb = key.encode("utf-8")
        vb = val.encode("utf-8")
        buf.append(len(kb))
        buf.extend(kb)
        buf.append(len(vb))
        buf.extend(vb)

    for section in (_counts(main_deck), _counts(soul_deck)):
        buf.append(len(section))
        for num, count in section:
            buf.append(min(count, 255))
            buf.append(len(num))
            buf.extend(ord(ch) & 0xFF for ch in num)

    buf.append(_checksum_byte(buf))
    return DECK_CODE_PREFIX + _b64url_encode(bytes(buf))


def encode_boardcast_fork_code(payload: dict[str, Any]) -> str:
    """Encode a ``PWCF.<base64url>`` board-state fork code matching PalworldCenter's ``boardcastFork.ts``."""
    raw = json.dumps(payload, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    framed = raw + bytes([_checksum_byte(raw)])
    return FORK_CODE_PREFIX + _b64url_encode(framed)


def decode_boardcast_fork_code(code: str) -> dict[str, Any] | None:
    """Decode and checksum-verify a ``PWCF.<base64url>`` board-state fork code."""
    clean = "".join(code.split())
    if not clean.lower().startswith("pwcf."):
        return None
    try:
        raw = _b64url_decode(clean.split(".", 1)[1])
    except Exception:
        return None
    if len(raw) < 3:
        return None
    body, chk = raw[:-1], raw[-1]
    if _checksum_byte(body) != chk:
        return None
    try:
        doc = json.loads(body.decode("utf-8"))
    except Exception:
        return None
    if not isinstance(doc, dict) or doc.get("v") != 1:
        return None
    if not isinstance(doc.get("p"), list) or len(doc["p"]) != 2:
        return None
    if doc.get("a") not in (0, 1) or not isinstance(doc.get("t"), int) or doc["t"] < 1:
        return None
    return doc


def _point_in_box(nx: float, ny: float, rect: tuple[float, float, float, float]) -> bool:
    return rect[0] <= nx <= rect[2] and rect[1] <= ny <= rect[3]


def _axis_bimodal_score(values: list[float]) -> float:
    """Score how cleanly normalized coordinates split across the 0.5 midline into two sides."""
    n = len(values)
    if n < 2:
        return 0.0
    low = sum(1 for v in values if v < 0.42) / n
    high = sum(1 for v in values if v > 0.58) / n
    ext = low + high
    lo_vals = [v for v in values if v < 0.5]
    hi_vals = [v for v in values if v >= 0.5]
    p_lo = len(lo_vals) / n
    p_hi = len(hi_vals) / n
    bal_half = 2.0 * min(p_lo, p_hi)
    bal_ext = 2.0 * min(low, high)
    var = statistics.pvariance(values)
    if lo_vals and hi_vals and var > 1e-6:
        gap = statistics.mean(hi_vals) - statistics.mean(lo_vals)
        sep = min(1.0, (p_lo * p_hi * gap * gap) / var)
    else:
        sep = 0.0
    return 0.35 * (ext * sep) + 0.35 * (ext * bal_half) + 0.30 * bal_ext


def detect_table_split(records: list[dict[str, Any]]) -> Literal["vertical", "horizontal"]:
    """Classify an overhead tabletop match as side-by-side (``horizontal``) or top-bottom (``vertical``).

    Inspects normalized ``(nx, ny)`` centers of all visible non-hand card tracks (falling back to
    non-hand boxes when ``boardGraph`` is absent) and compares horizontal vs. vertical bimodal
    separation and midline balance across ``x = 0.5`` vs. ``y = 0.5``.
    """
    xs: list[float] = []
    ys: list[float] = []

    for rec in records:
        fw = float(rec.get("analysisW") or rec.get("frameW") or 1280)
        fh = float(rec.get("analysisH") or rec.get("frameH") or 720)
        bg = rec.get("boardGraph") or {}
        tracks = bg.get("tracks") or []
        used_track = False
        for tr in tracks:
            if tr.get("state") not in ("VISIBLE", "OCCLUDED_BY", "MOVING"):
                continue
            if tr.get("cls") == 2:  # hand track
                continue
            box = tr.get("box")
            if not box or len(box) < 4:
                continue
            nx = (float(box[0]) + 0.5 * float(box[2])) / max(1.0, fw)
            ny = (float(box[1]) + 0.5 * float(box[3])) / max(1.0, fh)
            if 0.0 <= nx <= 1.0 and 0.0 <= ny <= 1.0:
                xs.append(nx)
                ys.append(ny)
                used_track = True
        if not used_track and rec.get("boxes"):
            for b in rec["boxes"]:
                if b.get("class") == "hand":
                    continue
                box = b.get("box")
                if not box or len(box) < 4:
                    continue
                nx = (float(box[0]) + 0.5 * float(box[2])) / max(1.0, fw)
                ny = (float(box[1]) + 0.5 * float(box[3])) / max(1.0, fh)
                if 0.0 <= nx <= 1.0 and 0.0 <= ny <= 1.0:
                    xs.append(nx)
                    ys.append(ny)

    if len(xs) < 2:
        return "vertical"
    return "horizontal" if _axis_bimodal_score(xs) > _axis_bimodal_score(ys) else "vertical"


def classify_table_zone(nx: float, ny: float, split: str = "vertical") -> tuple[str, str]:
    """Classify a normalized ``(nx, ny)`` point into ``(side, zone)``."""
    if split == "horizontal":
        side = "p1" if nx < 0.5 else "p2"
        # Side-by-side table cameras (left player = P1 facing right, right player = P2 facing left,
        # rotated 180°): each player's right-hand corner holds Deck + face-up Graveyard
        # (bottom-left for P1, top-right for P2), outer flanks hold Soul Area, center holds Base.
        if side == "p1" and nx < 0.28 and ny > 0.68:
            return side, "graveyard"
        if side == "p2" and nx > 0.65 and ny < 0.24:
            return side, "graveyard"
        rel_x = nx * 2.0 if side == "p1" else (1.0 - nx) * 2.0
        if rel_x < 0.34:
            return side, "soul-area"
        return side, "base"

    for side in ("p1", "p2"):
        rects = DEFAULT_ZONES[side]
        for zone_name in ("soul-area", "graveyard", "deck", "base"):
            if _point_in_box(nx, ny, rects[zone_name]):
                return side, zone_name
    return ("p1" if ny >= 0.5 else "p2"), "base"


def _is_graveyard_candidate_region(side: str, nx: float, ny: float, split: str) -> bool:
    """Return True if ``(nx, ny)`` lies in an outer flank/corner that can host a discard pile."""
    if split == "horizontal":
        return (ny > 0.62 or nx < 0.24) if side == "p1" else (ny < 0.30 or nx > 0.76)
    return (nx > 0.66 or (ny > 0.72 and nx > 0.58)) if side == "p1" else (nx < 0.34 or (ny < 0.24 and nx < 0.42))


def _is_canonical_graveyard_corner(side: str, nx: float, ny: float, split: str) -> bool:
    """Return True if ``(nx, ny)`` lies in the player's right-hand Graveyard corner quadrant."""
    if split == "horizontal":
        return (nx < 0.32 and ny > 0.64) if side == "p1" else (nx > 0.62 and ny < 0.28)
    return (nx > 0.68 and ny > 0.58) if side == "p1" else (nx < 0.32 and ny < 0.40)


def _infer_graveyard_anchors(
    records: list[dict[str, Any]],
    catalog: Catalog,
    split: str,
    *,
    canonical_ids: bool = True,
) -> dict[str, tuple[float, float] | None]:
    """Pass 1 zero-input spatial detector: locate each player's face-up Graveyard pile anchor.

    A physical Graveyard pile sits in an outer corner/flank of the player's mat and exhibits
    sustained card-identity churn (multiple distinct cards stacked sequentially at one fixed
    coordinate) and/or persistent Event card detections (Events never remain in play).
    """
    by_side: dict[str, list[tuple[float, float, str, str]]] = {"p1": [], "p2": []}
    for rec in records:
        fw = float(rec.get("analysisW") or rec.get("frameW") or 1280)
        fh = float(rec.get("analysisH") or rec.get("frameH") or 720)
        tracks, _ = _extract_tracks_and_boxes(rec)
        for tr in tracks:
            if tr.get("state") not in ("VISIBLE", "OCCLUDED_BY", "MOVING"):
                continue
            if tr.get("cls") == 2:
                continue
            raw_cid = tr.get("lockedCardId") or (tr.get("rawTopId") if tr.get("rawAccepted") else None)
            box = tr.get("box")
            if not raw_cid or not box or len(box) < 4:
                continue
            cid = _resolve_canonical_id(catalog, str(raw_cid), canonical_ids)
            kind = (catalog.card(cid).kind or "pal").lower() if cid in catalog else "pal"
            if kind == "soul":
                continue
            nx = (float(box[0]) + 0.5 * float(box[2])) / max(1.0, fw)
            ny = (float(box[1]) + 0.5 * float(box[3])) / max(1.0, fh)
            side = ("p1" if nx < 0.5 else "p2") if split == "horizontal" else ("p1" if ny >= 0.5 else "p2")
            by_side[side].append((nx, ny, cid, kind))

    anchors: dict[str, tuple[float, float] | None] = {"p1": None, "p2": None}
    for side in ("p1", "p2"):
        pts = by_side[side]
        cands = [pt for pt in pts if _is_graveyard_candidate_region(side, pt[0], pt[1], split)]
        if not cands:
            continue
        # Deduplicate candidate centers on a fine 40x40 grid for fast evaluation.
        grid_seen: dict[tuple[int, int], tuple[float, float]] = {}
        for cx, cy, _, _ in cands:
            key = (int(cx * 40), int(cy * 40))
            if key not in grid_seen:
                grid_seen[key] = (cx, cy)

        best: tuple[float, list[tuple[float, float, str, str]]] | None = None
        for cx, cy in grid_seen.values():
            near = [pt for pt in pts if math.hypot(pt[0] - cx, pt[1] - cy) <= 0.085]
            distinct = {pt[2] for pt in near}
            events = {pt[2] for pt in near if pt[3] == "event"}
            in_corner = _is_canonical_graveyard_corner(side, cx, cy, split)
            if in_corner:
                qualifies = (
                    len(distinct) >= 3
                    or (len(events) >= 1 and len(near) >= 6)
                    or (len(distinct) >= 2 and len(near) >= 12)
                )
            else:
                qualifies = (
                    (len(distinct) >= 3 and len(near) >= 15)
                    or (len(events) >= 1 and len(near) >= 8)
                )
            if not qualifies:
                continue
            score = (
                len(events) * 4.0
                + len(distinct) * 2.0
                + (3.0 if in_corner else 0.0)
                + math.log1p(len(near))
            )
            if best is None or score > best[0]:
                best = (score, near)

        if best is not None:
            near = best[1]
            anchors[side] = (
                statistics.median(pt[0] for pt in near),
                statistics.median(pt[1] for pt in near),
            )
    return anchors


def classify_orientation(
    box: list[float] | tuple[float, float, float, float],
    kind: str,
    quad: list[list[float]] | None = None,
) -> str:
    """Return ``'stand'`` or ``'rest'`` from quad long-axis angle (falling back to box ratio)."""
    if quad and len(quad) == 4:
        p0, p1, p2, p3 = quad
        e01 = (p1[0] - p0[0], p1[1] - p0[1])
        e23 = (p2[0] - p3[0], p2[1] - p3[1])
        e12 = (p2[0] - p1[0], p2[1] - p1[1])
        e03 = (p3[0] - p0[0], p3[1] - p0[1])
        len_a = 0.5 * (math.hypot(*e01) + math.hypot(*e23))
        len_b = 0.5 * (math.hypot(*e12) + math.hypot(*e03))
        if len_a > 1.0 and len_b > 1.0 and max(len_a, len_b) / min(len_a, len_b) >= 1.05:
            dx = 0.5 * (e01[0] + e23[0]) if len_a >= len_b else 0.5 * (e12[0] + e03[0])
            dy = 0.5 * (e01[1] + e23[1]) if len_a >= len_b else 0.5 * (e12[1] + e03[1])
            adx, ady = abs(dx), abs(dy)
            if adx > ady * 1.15:
                return "stand" if kind == "structure" else "rest"
            if ady > adx * 1.15:
                return "rest" if kind == "structure" else "stand"

    w = max(1.0, float(box[2]))
    h = max(1.0, float(box[3]))
    ratio = w / h
    if kind == "structure":
        return "rest" if ratio < (1.0 / 1.08) else "stand"
    return "rest" if ratio > 1.08 else "stand"


def _resolve_canonical_id(catalog: Catalog, card_id: str, canonical_ids: bool = True) -> str:
    """Resolve alternate/JP/promo printing IDs to their canonical base ID in ``catalog``."""
    if not canonical_ids or card_id not in catalog:
        return card_id
    seen: set[str] = set()
    cur = card_id
    while cur in catalog and cur not in seen:
        seen.add(cur)
        po = catalog.card(cur).printing_of
        if po and po in catalog:
            cur = po
        else:
            break
    return cur


def _card_color(catalog: Catalog, card_id: str) -> str | None:
    """Return a card's color string from ``extra.color`` (falling back to facets or base printing)."""
    if card_id not in catalog:
        return None
    card = catalog.card(card_id)
    ex = card.extra or {}
    color = ex.get("color")
    if isinstance(color, str) and color:
        return color
    facet_colors = card.facets.get("color")
    if facet_colors and isinstance(facet_colors[0], str) and facet_colors[0]:
        return facet_colors[0]
    if card.printing_of and card.printing_of in catalog:
        base_ex = catalog.card(card.printing_of).extra or {}
        base_color = base_ex.get("color")
        if isinstance(base_color, str) and base_color:
            return base_color
    return None


def _card_meta_dict(catalog: Catalog, card_id: str) -> dict[str, Any]:
    if card_id in catalog:
        c = catalog.card(card_id)
        ex = dict(c.extra or {})
        kind = (c.kind or "pal").lower()
        return {
            "id": c.id,
            "name": c.name,
            "kind": kind if kind in {"pal", "structure", "gear", "event", "soul"} else "pal",
            "color": _card_color(catalog, card_id),
            "cost": ex.get("cost"),
            "power": ex.get("power"),
            "durability": ex.get("durability"),
            "strike": ex.get("strike"),
            "elements": ex.get("elements") or [],
            "workSuitability": ex.get("workSuitability") or [],
            "keywords": ex.get("keywords") or [],
            "lucky": bool(ex.get("lucky", False)),
            "quick": bool(ex.get("quick", False)),
            "rulesText": ex.get("rulesText") or None,
            "nameJp": ex.get("nameJp") or None,
            "setCode": ex.get("setCode") or None,
            "rarity": ex.get("rarity") or None,
            "palworldCenterUrl": ex.get("palworldCenterUrl") or None,
            "art": c.art,
            "artUrl": ex.get("artUrl") or None,
        }
    is_soul = "SOUL" in card_id.upper()
    return {"id": card_id, "name": card_id, "kind": "soul" if is_soul else "pal"}


def _extract_tracks_and_boxes(
    rec: dict[str, Any],
) -> tuple[list[dict[str, Any]], dict[int, dict[str, Any]]]:
    """Return ``(tracks, boxes_by_i)`` for a record, synthesizing tracks from accepted face boxes when needed."""
    boxes_by_i: dict[int, dict[str, Any]] = {}
    raw_boxes = rec.get("boxes") or []
    for b_idx, b in enumerate(raw_boxes):
        if isinstance(b, dict):
            key = b.get("i", b_idx)
            if isinstance(key, int):
                boxes_by_i[key] = b

    bg = rec.get("boardGraph") or {}
    tracks = bg.get("tracks") or []
    if not tracks and raw_boxes:
        synthesized: list[dict[str, Any]] = []
        for b_idx, b in enumerate(raw_boxes):
            if not isinstance(b, dict):
                continue
            if b.get("class") == "face" and b.get("accepted"):
                bi = b.get("i", b_idx)
                conf = b.get("similarity") if b.get("similarity") is not None else b.get("confidence")
                tr_doc: dict[str, Any] = {
                    "trackId": f"B{bi}",
                    "state": "VISIBLE",
                    "box": b["box"],
                    "quad": b.get("quad"),
                    "lockedCardId": b.get("cardId") or b.get("topId"),
                    "lockedName": b.get("name") or b.get("topName"),
                    "detIndex": bi if isinstance(bi, int) else None,
                }
                if conf is not None:
                    tr_doc["lockConfidence"] = conf
                    tr_doc["rawConfidence"] = conf
                if b.get("topK"):
                    tr_doc["topK"] = b["topK"]
                synthesized.append(tr_doc)
        tracks = synthesized
    return tracks, boxes_by_i


def _track_confidence(tr: dict[str, Any], box_ref: dict[str, Any] | None = None) -> float | None:
    vals: list[float] = []
    for key in ("lockConfidence", "rawConfidence", "confidence", "similarity"):
        raw = tr.get(key)
        if raw is not None:
            try:
                vals.append(float(raw))
            except (TypeError, ValueError):
                pass
    if not vals and box_ref is not None:
        for key in ("similarity", "confidence"):
            raw = box_ref.get(key)
            if raw is not None:
                try:
                    vals.append(float(raw))
                except (TypeError, ValueError):
                    pass
    return max(vals) if vals else None


def _track_topk(
    tr: dict[str, Any],
    boxes_by_i: dict[int, dict[str, Any]],
) -> list[dict[str, Any]] | None:
    direct = tr.get("topK")
    if isinstance(direct, list) and direct:
        return direct
    det_idx = tr.get("detIndex")
    if isinstance(det_idx, int):
        bx = boxes_by_i.get(det_idx)
        if bx is not None:
            btk = bx.get("topK")
            if isinstance(btk, list) and btk:
                return btk
    return None


def _infer_side_priors(
    records: list[dict[str, Any]],
    catalog: Catalog,
    split: str,
    *,
    canonical_ids: bool = True,
) -> dict[str, dict[str, Any]]:
    """Pass 1 zero-input prior: infer each side's top 1–2 Palworld deck colors and high-confidence card pool."""
    hi_colors: dict[str, Counter[str]] = {"p1": Counter(), "p2": Counter()}
    pool: dict[str, set[str]] = {"p1": set(), "p2": set()}
    card_counts: dict[str, Counter[str]] = {"p1": Counter(), "p2": Counter()}

    for rec in records:
        fw = float(rec.get("analysisW") or rec.get("frameW") or 1280)
        fh = float(rec.get("analysisH") or rec.get("frameH") or 720)
        tracks, boxes_by_i = _extract_tracks_and_boxes(rec)
        for tr in tracks:
            if tr.get("state") not in ("VISIBLE", "OCCLUDED_BY", "MOVING"):
                continue
            if tr.get("cls") == 2:
                continue
            raw_cid = tr.get("lockedCardId") or (tr.get("rawTopId") if tr.get("rawAccepted") else None)
            if not raw_cid:
                continue
            cid = _resolve_canonical_id(catalog, str(raw_cid), canonical_ids)
            box = tr.get("box") or [0, 0, 1, 1]
            nx = (float(box[0]) + 0.5 * float(box[2])) / max(1.0, fw)
            ny = (float(box[1]) + 0.5 * float(box[3])) / max(1.0, fh)
            side, _ = classify_table_zone(nx, ny, split=split)
            card_counts[side][cid] += 1

            det_idx = tr.get("detIndex")
            box_ref = boxes_by_i.get(det_idx) if isinstance(det_idx, int) else None
            conf = _track_confidence(tr, box_ref)
            if conf is not None and conf >= _PRIOR_HIGH_CONF:
                pool[side].add(cid)
                col = _card_color(catalog, cid)
                if col in _PALWORLD_DECK_COLORS:
                    hi_colors[side][col] += 1

    out: dict[str, dict[str, Any]] = {}
    for side in ("p1", "p2"):
        colored_count = sum(hi_colors[side].values())
        mc = hi_colors[side].most_common(2)
        if not mc:
            colors: list[str] = []
        elif len(mc) == 1:
            colors = [mc[0][0]]
        else:
            min_second = max(2, int(mc[0][1] * 0.02))
            colors = [mc[0][0]] + ([mc[1][0]] if mc[1][1] >= min_second else [])
        out[side] = {
            "colors": colors,
            "coloredCount": colored_count,
            "strong": colored_count >= _PRIOR_MIN_COLORED_EVIDENCE and len(colors) > 0,
            "pool": pool[side],
            "cardCounts": card_counts[side],
        }
    return out


def _compact_step_side(side_board: dict[str, Any]) -> dict[str, Any]:
    """Strip redundant ``label`` and ``graveyardSeen`` fields from a step side snapshot."""
    return {
        "life": side_board["life"],
        "deckRemaining": side_board["deckRemaining"],
        "pals": side_board["pals"],
        "structures": side_board["structures"],
        "gears": side_board["gears"],
        "souls": side_board["souls"],
        "graveyardTop": side_board["graveyardTop"],
        "totalPower": side_board["totalPower"],
        "standingStrike": side_board["standingStrike"],
    }


def _build_inferred_deck(
    counts: dict[str, int],
    catalog: Catalog,
    label: str,
    homepage: str,
) -> dict[str, Any]:
    main_entries: list[dict[str, Any]] = []
    soul_entries: list[dict[str, Any]] = []
    main_flat: list[str] = []
    soul_flat: list[str] = []

    for cid, count in sorted(counts.items(), key=lambda kv: (-kv[1], kv[0])):
        meta = _card_meta_dict(catalog, cid)
        entry = {
            "cardId": cid,
            "name": meta["name"],
            "kind": meta["kind"],
            "count": count,
            "palworldCenterUrl": meta.get("palworldCenterUrl"),
        }
        if meta["kind"] == "soul":
            soul_entries.append(entry)
            soul_flat.extend([cid] * count)
        else:
            main_entries.append(entry)
            main_flat.extend([cid] * count)

    pwc_code = (
        encode_pwc_deck_code(main_flat, soul_flat, {"name": f"{label} (Boardcast)", "region": "en"})
        if (main_flat or soul_flat)
        else None
    )
    import_url = f"{homepage.rstrip('/')}/decks/builder?import={pwc_code}" if pwc_code else None
    lines: list[str] = []
    if main_entries:
        lines.append("// Main Deck")
        lines.extend(f"{e['count']}x {e['cardId']} {e['name']}" for e in main_entries)
    if soul_entries:
        if lines:
            lines.append("")
        lines.append("// Soul Deck")
        lines.extend(f"{e['count']}x {e['cardId']} {e['name']}" for e in soul_entries)
    return {
        "main": main_entries,
        "soul": soul_entries,
        "totalMainCopies": len(main_flat),
        "totalSoulCopies": len(soul_flat),
        "pwcCode": pwc_code,
        "palworldCenterImportUrl": import_url,
        "textList": "\n".join(lines),
    }


def _side_to_fork_compact(
    side_board: dict[str, Any],
    inferred_deck: dict[str, Any],
) -> dict[str, Any]:
    pals = [
        [c["cardId"], 1 if c["orientation"] == "rest" else 0, 0]
        for c in side_board["pals"][:5]
    ]
    structs = [
        [c["cardId"], 1 if c["orientation"] == "rest" else 0, 0]
        for c in side_board["structures"]
    ]
    gears = [
        [c["cardId"], 1 if c["orientation"] == "rest" else 0]
        for c in side_board["gears"]
    ]
    standing = min(10, int(side_board["souls"]["standing"]))
    rested = min(10 - standing, int(side_board["souls"]["rested"]))
    deck_pairs = [[e["cardId"], int(e["count"])] for e in inferred_deck["main"][:30]]
    out: dict[str, Any] = {
        "name": side_board["label"][:32],
        "life": max(1, min(_LIFE_MAX, int(side_board.get("life", _LIFE_DEFAULT)))),
        "pals": pals,
        "structs": structs,
        "souls": [standing, rested],
    }
    if gears:
        out["gears"] = gears
    if side_board.get("graveyardSeen"):
        out["grave"] = list(side_board["graveyardSeen"][-12:])
    if deck_pairs:
        out["deck"] = deck_pairs
    return out


_PERMANENT_BASE_KINDS = ("pal", "structure", "gear")


def _is_permanent_base_entry(entry: dict[str, Any]) -> bool:
    return entry["kind"] in _PERMANENT_BASE_KINDS and entry["zone"] == "base"


def _stabilize_frame_entries(
    raw_frames: list[list[dict[str, Any]]],
    leave_grace_frames: int,
) -> list[list[dict[str, Any]]]:
    """Bridge short occlusion dropouts and drop 1-frame transient Base detection blips.

    * Pass 1 (occlusion grace window): if a permanent Base card (Pal/Structure/Gear) vanishes at
      frame ``i`` and the same track or ``(side, identity, zone)`` reappears at frame ``j`` with
      ``j - i <= leave_grace_frames``, bridge the card across frames ``i .. j - 1`` and unify any
      re-acquired ``trackId`` without colliding with another copy on the same frame.
    * Pass 2 (1-frame transient blips): drop isolated 1-frame Base permanents (``1 <= i < n - 1``)
      that appear for a single frame and immediately vanish on ``i + 1``.
    """
    n = len(raw_frames)
    if n < 4 or leave_grace_frames <= 0:
        return raw_frames

    frames: list[list[dict[str, Any]]] = [[dict(e) for e in entries] for entries in raw_frames]

    orig_perm_counts: list[Counter[tuple[str, str, str]]] = []
    orig_tids: list[dict[str, dict[str, Any]]] = []
    for entries in frames:
        orig_perm_counts.append(
            Counter((e["side"], e["identity"], e["zone"]) for e in entries if _is_permanent_base_entry(e))
        )
        orig_tids.append({e["trackId"]: e for e in entries if _is_permanent_base_entry(e)})

    tid_alias: dict[str, str] = {}

    def _resolve_tid(tid: str) -> str:
        seen: set[str] = set()
        while tid in tid_alias and tid_alias[tid] != tid and tid not in seen:
            seen.add(tid)
            tid = tid_alias[tid]
        return tid

    for i in range(1, n):
        # Apply existing aliases only when they do not collide with another track in frame i.
        present_raw = {e["trackId"] for e in frames[i]}
        used_tids: set[str] = set()
        for e in frames[i]:
            resolved = _resolve_tid(e["trackId"])
            if resolved != e["trackId"] and (resolved in used_tids or resolved in present_raw):
                used_tids.add(e["trackId"])
            else:
                e["trackId"] = resolved
                used_tids.add(resolved)

        prev_perms = [e for e in frames[i - 1] if _is_permanent_base_entry(e)]
        curr_perms = [e for e in frames[i] if _is_permanent_base_entry(e)]
        curr_by_tid = {e["trackId"]: e for e in curr_perms}
        matched_curr_tids: set[str] = set()
        unmatched_prev: list[dict[str, Any]] = []

        for pe in prev_perms:
            if pe["trackId"] in curr_by_tid:
                matched_curr_tids.add(pe["trackId"])
            else:
                unmatched_prev.append(pe)

        unmatched_curr_by_key: dict[tuple[str, str, str], list[dict[str, Any]]] = {}
        for ce in curr_perms:
            if ce["trackId"] not in matched_curr_tids:
                unmatched_curr_by_key.setdefault((ce["side"], ce["identity"], ce["zone"]), []).append(ce)

        still_missing: list[dict[str, Any]] = []
        for pe in unmatched_prev:
            key = (pe["side"], pe["identity"], pe["zone"])
            bucket = unmatched_curr_by_key.get(key)
            if bucket and pe["trackId"] not in used_tids:
                bucket.sort(key=lambda c: (float(c["nx"]) - float(pe["nx"])) ** 2 + (float(c["ny"]) - float(pe["ny"])) ** 2)
                ce = bucket.pop(0)
                old_new_tid = ce["trackId"]
                if old_new_tid != pe["trackId"]:
                    tid_alias[old_new_tid] = pe["trackId"]
                    used_tids.discard(old_new_tid)
                    ce["trackId"] = pe["trackId"]
                    used_tids.add(pe["trackId"])
                matched_curr_tids.add(pe["trackId"])
            else:
                still_missing.append(pe)

        curr_key_counts = Counter(
            (e["side"], e["identity"], e["zone"]) for e in frames[i] if _is_permanent_base_entry(e)
        )
        for pe in still_missing:
            if pe.get("_bridged"):
                continue
            key = (pe["side"], pe["identity"], pe["zone"])
            reappear_j: int | None = None
            for j in range(i + 1, min(n, i + leave_grace_frames + 1)):
                same_tid = orig_tids[j].get(pe["trackId"])
                if same_tid is not None and (same_tid["side"], same_tid["zone"]) == (pe["side"], pe["zone"]):
                    reappear_j = j
                    break
                if orig_perm_counts[j][key] > curr_key_counts[key]:
                    reappear_j = j
                    break
            if reappear_j is not None:
                curr_key_counts[key] += 1
                for fill_k in range(i, reappear_j):
                    if not any(e["trackId"] == pe["trackId"] for e in frames[fill_k]):
                        frames[fill_k].append({**pe, "_bridged": True})

    # Pass 2: drop 1-frame transient Base permanents (appear at fi, vanish at fi + 1).
    tid_runs: dict[str, list[list[int]]] = {}
    for i, entries in enumerate(frames):
        for e in entries:
            if _is_permanent_base_entry(e):
                runs = tid_runs.setdefault(e["trackId"], [])
                if runs and runs[-1][-1] == i - 1:
                    runs[-1].append(i)
                else:
                    runs.append([i])

    drop_single: set[tuple[int, str]] = set()
    for tid, runs in tid_runs.items():
        for run in runs:
            if len(run) == 1:
                fi = run[0]
                if 1 <= fi < n - 1:
                    drop_single.add((fi, tid))

    if drop_single:
        for fi, tid in drop_single:
            frames[fi] = [e for e in frames[fi] if not (_is_permanent_base_entry(e) and e["trackId"] == tid)]

    return frames


def build_boardcast_from_records(
    records: list[dict[str, Any]],
    catalog: Catalog,
    *,
    boardcast_id: str = "palworld-match",
    title: str = "Palworld TCG Match Replay",
    event_name: str | None = None,
    youtube_id: str | None = None,
    video_url: str | None = None,
    p1_label: str = "Player 1",
    p2_label: str = "Player 2",
    split: str = "vertical",
    min_turn_gap_sec: float = 18.0,
    sample_every_sec: float | None = None,
    leave_grace_frames: int = 2,
    canonical_ids: bool = True,
    auto_prior: bool = True,
    auto_graveyard: bool = True,
    life_overrides: str | Path | dict[str, Any] | list[dict[str, Any]] | None = None,
    detect_life_zone: bool = True,
    homepage: str = PALWORLD_DEFAULT_HOMEPAGE,
) -> dict[str, Any]:
    """Convert ``tabletopcv infer --board-graph`` frame records into ``PalworldBoardcastV1``."""
    if split not in ("auto", "vertical", "horizontal"):
        raise ValueError(f"split must be 'auto', 'vertical', or 'horizontal', got {split!r}")
    parsed_life_keyframes = parse_life_keyframes(life_overrides)
    resolved_split = detect_table_split(records) if split == "auto" else split
    effective_grace = leave_grace_frames if (len(records) >= 4 and leave_grace_frames > 0) else 0
    priors = _infer_side_priors(records, catalog, resolved_split, canonical_ids=canonical_ids)
    grave_anchors = (
        _infer_graveyard_anchors(records, catalog, resolved_split, canonical_ids=canonical_ids)
        if auto_graveyard
        else {"p1": None, "p2": None}
    )

    frame_times: list[float] = []
    raw_frames: list[list[dict[str, Any]]] = []
    for rec_idx, rec in enumerate(records):
        t_sec = float(rec.get("t", rec_idx * (sample_every_sec or 1.0)))
        frame_times.append(t_sec)
        fw = float(rec.get("analysisW") or rec.get("frameW") or 1280)
        fh = float(rec.get("analysisH") or rec.get("frameH") or 720)
        tracks, boxes_by_i = _extract_tracks_and_boxes(rec)

        entries: list[dict[str, Any]] = []
        seen_tids_in_frame: set[str] = set()
        for tr in tracks:
            state = tr.get("state")
            if state not in ("VISIBLE", "OCCLUDED_BY", "MOVING"):
                continue
            if tr.get("cls") == 2:
                continue
            raw_cid = tr.get("lockedCardId") or (tr.get("rawTopId") if tr.get("rawAccepted") else None)
            if not raw_cid:
                continue
            tid = str(tr.get("trackId") or tr.get("id") or f"T{len(seen_tids_in_frame)}")
            if tid in seen_tids_in_frame:
                continue
            seen_tids_in_frame.add(tid)

            cid = _resolve_canonical_id(catalog, str(raw_cid), canonical_ids)
            box = tr.get("box") or [0, 0, 1, 1]
            quad = tr.get("quad")
            nx = (float(box[0]) + 0.5 * float(box[2])) / max(1.0, fw)
            ny = (float(box[1]) + 0.5 * float(box[3])) / max(1.0, fh)
            side, zone = classify_table_zone(nx, ny, split=resolved_split)

            if auto_prior and priors[side]["strong"]:
                det_idx = tr.get("detIndex")
                box_ref = boxes_by_i.get(det_idx) if isinstance(det_idx, int) else None
                conf = _track_confidence(tr, box_ref)
                est_colors = set(priors[side]["colors"])
                side_pool = priors[side]["pool"]
                topk = _track_topk(tr, boxes_by_i)
                if conf is not None and conf < _PRIOR_HIGH_CONF and topk:
                    raw_col = _card_color(catalog, cid)
                    raw_boost = (
                        (_PRIOR_COLOR_BOOST if raw_col in est_colors else 0.0)
                        + (_PRIOR_POOL_BOOST if cid in side_pool else 0.0)
                    )
                    raw_topk_sim = 0.0
                    for cand in topk:
                        if not isinstance(cand, dict):
                            continue
                        cand_raw = cand.get("cardId") or cand.get("id")
                        if not cand_raw:
                            continue
                        if _resolve_canonical_id(catalog, str(cand_raw), canonical_ids) == cid:
                            sim_val = cand.get("similarity") if cand.get("similarity") is not None else cand.get("score")
                            if sim_val is not None:
                                raw_topk_sim = max(raw_topk_sim, float(sim_val))
                    base_score = max(conf, raw_topk_sim) + raw_boost
                    best_cid: str | None = None
                    best_score = base_score
                    best_sim = conf
                    for cand in topk:
                        if not isinstance(cand, dict):
                            continue
                        cand_raw = cand.get("cardId") or cand.get("id")
                        if not cand_raw:
                            continue
                        cand_id = _resolve_canonical_id(catalog, str(cand_raw), canonical_ids)
                        if cand_id == cid:
                            continue
                        sim_val = cand.get("similarity") if cand.get("similarity") is not None else cand.get("score")
                        if sim_val is None:
                            continue
                        cand_sim = float(sim_val)
                        cand_col = _card_color(catalog, cand_id)
                        cand_boost = (
                            (_PRIOR_COLOR_BOOST if cand_col in est_colors else 0.0)
                            + (_PRIOR_POOL_BOOST if cand_id in side_pool else 0.0)
                        )
                        cand_score = cand_sim + cand_boost
                        if cand_score > best_score:
                            best_score = cand_score
                            best_cid = cand_id
                            best_sim = cand_sim
                    if best_cid is not None and best_score >= base_score + _PRIOR_RESCORE_MARGIN - 1e-9:
                        cid = best_cid
                        conf = max(conf, best_sim)

                if conf is not None and conf < _PRIOR_SUPPRESS_CONF:
                    cur_col = _card_color(catalog, cid)
                    if (
                        cur_col in _PALWORLD_DECK_COLORS
                        and cur_col not in est_colors
                        and priors[side]["cardCounts"].get(cid, 0) <= 2
                    ):
                        continue

            meta = _card_meta_dict(catalog, cid)
            anchor = grave_anchors.get(side)
            if (
                anchor is not None
                and meta["kind"] != "soul"
                and zone != "graveyard"
                and math.hypot(nx - anchor[0], ny - anchor[1]) <= _GRAVEYARD_CLUSTER_RADIUS
            ):
                zone = "graveyard"
            ident = catalog.identity_of(cid) if cid in catalog else cid
            orient = classify_orientation(box, meta["kind"], quad)
            entries.append(
                {
                    "trackId": tid,
                    "cardId": cid,
                    "identity": ident,
                    "name": meta["name"],
                    "kind": meta["kind"],
                    "side": side,
                    "zone": zone,
                    "nx": nx,
                    "ny": ny,
                    "orientation": orient,
                    "power": meta.get("power"),
                    "durability": meta.get("durability"),
                    "strike": meta.get("strike"),
                    "rulesText": meta.get("rulesText"),
                    "_bridged": False,
                }
            )
        raw_frames.append(entries)

    stabilized_frames = _stabilize_frame_entries(raw_frames, effective_grace)
    per_frame_life, authoritative_life = _resolve_frame_life_series(
        records,
        frame_times,
        resolved_split,
        parsed_life_keyframes,
        detect_life_zone=detect_life_zone,
    )

    prev_tracks: dict[str, dict[str, Any]] = {}
    prev_souls: dict[str, tuple[int, int, int]] = {"p1": (0, 0, 0), "p2": (0, 0, 0)}
    max_copies: dict[str, dict[str, int]] = {"p1": {}, "p2": {}}
    grave_seen: dict[str, list[str]] = {"p1": [], "p2": []}
    seen_card_ids: set[str] = set()

    frame_states: list[dict[str, Any]] = []
    all_events: list[dict[str, Any]] = []

    for rec_idx, entries in enumerate(stabilized_frames):
        t_sec = frame_times[rec_idx]
        live_ids: set[str] = set()
        side_cards: dict[str, list[dict[str, Any]]] = {"p1": [], "p2": []}
        frame_counts: dict[str, Counter[str]] = {"p1": Counter(), "p2": Counter()}
        frame_events: list[dict[str, Any]] = []
        stood_by_side: Counter[str] = Counter()

        for card_entry in entries:
            tid = card_entry["trackId"]
            cid = card_entry["cardId"]
            side = card_entry["side"]
            zone = card_entry["zone"]
            orient = card_entry["orientation"]
            live_ids.add(tid)
            seen_card_ids.add(cid)
            side_cards[side].append(card_entry)
            frame_counts[side][cid] += 1
            if zone == "graveyard" and cid not in grave_seen[side]:
                grave_seen[side].append(cid)

            prev = prev_tracks.get(tid)
            if prev is None:
                effect_text = card_entry.get("rulesText") if card_entry.get("rulesText") and card_entry["kind"] != "soul" else None
                if card_entry["kind"] == "pal" and zone == "base":
                    frame_events.append(
                        {
                            "tSec": round(t_sec, 2),
                            "side": side,
                            "kind": "pal_deployed",
                            "cardId": cid,
                            "cardName": card_entry["name"],
                            "summary": f"{side.upper()} deployed {card_entry['name']}",
                            **({"effectText": effect_text} if effect_text else {}),
                        }
                    )
                elif card_entry["kind"] == "structure" and zone == "base":
                    frame_events.append(
                        {
                            "tSec": round(t_sec, 2),
                            "side": side,
                            "kind": "structure_built",
                            "cardId": cid,
                            "cardName": card_entry["name"],
                            "summary": f"{side.upper()} built {card_entry['name']}",
                            **({"effectText": effect_text} if effect_text else {}),
                        }
                    )
                elif card_entry["kind"] == "gear" and zone == "base":
                    frame_events.append(
                        {
                            "tSec": round(t_sec, 2),
                            "side": side,
                            "kind": "gear_played",
                            "cardId": cid,
                            "cardName": card_entry["name"],
                            "summary": f"{side.upper()} equipped {card_entry['name']}",
                            **({"effectText": effect_text} if effect_text else {}),
                        }
                    )
                elif card_entry["kind"] == "event":
                    frame_events.append(
                        {
                            "tSec": round(t_sec, 2),
                            "side": side,
                            "kind": "event_cast",
                            "cardId": cid,
                            "cardName": card_entry["name"],
                            "summary": f"{side.upper()} played {card_entry['name']}",
                            **({"effectText": effect_text} if effect_text else {}),
                        }
                    )
            else:
                if prev["orientation"] != orient:
                    if orient == "stand" and (card_entry["kind"] == "soul" or zone == "base"):
                        stood_by_side[side] += 1
                    if card_entry["kind"] != "soul" and zone == "base":
                        ev_doc: dict[str, Any] = {
                            "tSec": round(t_sec, 2),
                            "side": side,
                            "kind": "card_rested" if orient == "rest" else "card_stood",
                            "cardId": cid,
                            "cardName": card_entry["name"],
                            "summary": f"{side.upper()} {'rested' if orient == 'rest' else 'stood'} {card_entry['name']}",
                        }
                        if orient == "rest" and card_entry["kind"] == "pal":
                            ev_doc["note"] = "attack_or_rest"
                        frame_events.append(ev_doc)
            prev_tracks[tid] = card_entry

        for tid in list(prev_tracks):
            if tid not in live_ids:
                prev = prev_tracks.pop(tid)
                if prev["kind"] != "soul" and prev["zone"] == "base":
                    left_ev: dict[str, Any] = {
                        "tSec": round(t_sec, 2),
                        "side": prev["side"],
                        "kind": "card_left_board",
                        "cardId": prev["cardId"],
                        "cardName": prev["name"],
                        "summary": f"{prev['side'].upper()} {prev['name']} left Base",
                    }
                    if prev["kind"] == "pal":
                        left_ev["note"] = "ko_or_left"
                    frame_events.append(left_ev)

        for side in ("p1", "p2"):
            for cid, cnt in frame_counts[side].items():
                if cnt > max_copies[side].get(cid, 0):
                    max_copies[side][cid] = cnt

        def _make_side(side: str, label: str) -> dict[str, Any]:
            mine = side_cards[side]
            pals = [c for c in mine if c["kind"] == "pal" and c["zone"] == "base"]
            structs = [c for c in mine if c["kind"] == "structure" and c["zone"] == "base"]
            gears = [c for c in mine if c["kind"] == "gear" and c["zone"] == "base"]
            souls = [c for c in mine if c["kind"] == "soul"]
            standing = sum(1 for c in souls if c["orientation"] == "stand")
            rested = len(souls) - standing
            soul_tuple = (len(souls), standing, rested)
            if soul_tuple != prev_souls[side]:
                prev_souls[side] = soul_tuple
                frame_events.append(
                    {
                        "tSec": round(t_sec, 2),
                        "side": side,
                        "kind": "soul_economy_changed",
                        "cardId": None,
                        "cardName": "Soul",
                        "summary": f"{side.upper()} Souls: {standing} ready / {rested} rested ({len(souls)} total)",
                    }
                )
            grave_cards = [c for c in mine if c["zone"] == "graveyard"]
            total_power = sum(int(c["power"] or 0) for c in pals)
            standing_strike = sum(int(c["strike"] or 0) for c in pals if c["orientation"] == "stand")
            # Proximity-based Pal -> Structure assignment matching examples/palworld-tracker/zones.ts.
            pal_docs: list[dict[str, Any]] = []
            for c in pals[:5]:
                assigned_to: str | None = None
                if structs:
                    nearest = min(
                        structs,
                        key=lambda s: math.hypot(float(c["nx"]) - float(s["nx"]), float(c["ny"]) - float(s["ny"])),
                    )
                    if math.hypot(float(c["nx"]) - float(nearest["nx"]), float(c["ny"]) - float(nearest["ny"])) <= 0.14:
                        assigned_to = nearest["cardId"]
                pal_doc: dict[str, Any] = {
                    "cardId": c["cardId"],
                    "name": c["name"],
                    "orientation": c["orientation"],
                    "power": c["power"],
                    "strike": c["strike"],
                }
                if assigned_to is not None:
                    pal_doc["assignedTo"] = assigned_to
                pal_docs.append(pal_doc)
            return {
                "label": label,
                "life": 10,
                "deckRemaining": max(0, 50 - sum(v for k, v in max_copies[side].items() if "SOUL" not in k)),
                "pals": pal_docs,
                "structures": [
                    {
                        "cardId": c["cardId"],
                        "name": c["name"],
                        "orientation": c["orientation"],
                        "durability": c["durability"],
                    }
                    for c in structs
                ],
                "gears": [
                    {"cardId": c["cardId"], "name": c["name"], "orientation": c["orientation"]}
                    for c in gears
                ],
                "souls": {"total": len(souls), "standing": standing, "rested": rested},
                "graveyardTop": grave_cards[-1]["cardId"] if grave_cards else (grave_seen[side][-1] if grave_seen[side] else None),
                "graveyardSeen": list(grave_seen[side]),
                "totalPower": total_power,
                "standingStrike": standing_strike,
            }

        p1_board = _make_side("p1", p1_label)
        p2_board = _make_side("p2", p2_label)
        frame_states.append(
            {
                "tSec": round(t_sec, 2),
                "p1": p1_board,
                "p2": p2_board,
                "events": frame_events,
                "stoodBySide": dict(stood_by_side),
                "detectedLife": per_frame_life[rec_idx],
            }
        )

    inferred_p1 = _build_inferred_deck(max_copies["p1"], catalog, p1_label, homepage)
    inferred_p2 = _build_inferred_deck(max_copies["p2"], catalog, p2_label, homepage)

    # Automatic turn segmentation: detect refresh/stand-up or opposite-side Soul growth / deployments.
    turns: list[dict[str, Any]] = []
    if frame_states:
        current_turn = 1
        active_player = "p1"
        turn_start_idx = 0
        last_turn_t = frame_states[0]["tSec"]
        prev_soul_total = {
            "p1": frame_states[0]["p1"]["souls"]["total"],
            "p2": frame_states[0]["p2"]["souls"]["total"],
        }
        life: dict[str, int] = {"p1": 10, "p2": 10}

        def _flush_turn(start_i: int, end_i: int, turn_num: int, active: str) -> None:
            seg = frame_states[start_i : end_i + 1]
            # Pick the richest frame inside the turn window (most non-soul cards + souls) as canonical board view.
            best = max(
                seg,
                key=lambda fs: (
                    len(fs["p1"]["pals"])
                    + len(fs["p2"]["pals"])
                    + len(fs["p1"]["structures"])
                    + len(fs["p2"]["structures"])
                    + 0.25 * (fs["p1"]["souls"]["total"] + fs["p2"]["souls"]["total"])
                ),
            )
            raw_events_with_frame: list[tuple[dict[str, Any], dict[str, Any]]] = []
            for fs in seg:
                for ev in fs["events"]:
                    tagged = {**ev, "turnNumber": turn_num}
                    raw_events_with_frame.append((tagged, fs))

            # Enrich events with subEffects, Structure assignment targets, combat/KO target arrows,
            # and heuristic direct-strike Life decrements.
            turn_events: list[dict[str, Any]] = []
            step_candidates: list[tuple[int, dict[str, Any], dict[str, Any], dict[str, Any]]] = []
            seen_step_keys: set[str] = set()
            struck_in_turn: set[tuple[int, str]] = set()
            has_non_soul_ev = any(ev["kind"] != "soul_economy_changed" for ev, _ in raw_events_with_frame)

            for ev_idx, (ev, fs) in enumerate(raw_events_with_frame):
                det_life = fs.get("detectedLife") or {}
                for lside in ("p1", "p2"):
                    if authoritative_life[lside] and det_life.get(lside) is not None:
                        life[lside] = min(life[lside], int(det_life[lside]))

                targets: list[dict[str, Any]] = []
                sub_effects: list[str] = []
                if ev.get("effectText"):
                    for line in str(ev["effectText"]).splitlines():
                        clean = line.strip()
                        if clean:
                            sub_effects.append(clean)

                side = ev["side"]
                cid = ev.get("cardId")
                if ev["kind"] in ("pal_deployed", "card_rested") and cid:
                    for pal in fs[side]["pals"]:
                        if pal["cardId"] == cid and pal.get("assignedTo"):
                            st_id = pal["assignedTo"]
                            st_name = next((s["name"] for s in fs[side]["structures"] if s["cardId"] == st_id), st_id)
                            targets.append(
                                {
                                    "side": side,
                                    "cardId": st_id,
                                    "cardName": st_name,
                                    "zone": "structure",
                                    "kind": "assign",
                                    "badge": "Assigned",
                                }
                            )
                            sub_effects.append(f"Assigned to {st_name}")
                            break

                if (ev.get("note") == "attack_or_rest" or ev["kind"] == "event_cast") and cid:
                    opp = "p2" if side == "p1" else "p1"
                    meta = _card_meta_dict(catalog, cid)
                    dmg_tag = f"−{meta['power']} · KO" if meta.get("power") else "KO"
                    seen_ko: set[str] = set()
                    for later_ev, _ in raw_events_with_frame[ev_idx + 1 :]:
                        if float(later_ev["tSec"]) - float(ev["tSec"]) > 12.0:
                            break
                        later_cid = later_ev.get("cardId")
                        if (
                            later_ev["side"] == opp
                            and later_ev.get("note") == "ko_or_left"
                            and later_cid
                            and later_cid not in seen_ko
                        ):
                            seen_ko.add(later_cid)
                            targets.append(
                                {
                                    "side": opp,
                                    "cardId": later_cid,
                                    "cardName": later_ev.get("cardName"),
                                    "zone": "pal",
                                    "kind": "ko",
                                    "badge": dmg_tag,
                                }
                            )
                            sub_effects.append(f"{later_ev.get('cardName') or later_cid} knocked out / left Base")

                is_assigned = any(t["kind"] == "assign" for t in targets)
                has_ko = any(t["kind"] == "ko" for t in targets)
                if ev.get("note") == "attack_or_rest" and cid and not is_assigned and not has_ko:
                    opp = "p2" if side == "p1" else "p1"
                    if not authoritative_life[opp]:
                        strike_key = (turn_num, cid)
                        if strike_key not in struck_in_turn:
                            struck_in_turn.add(strike_key)
                            meta = _card_meta_dict(catalog, cid)
                            dmg = min(max(1, int(meta.get("strike") or 1)), 3)
                            old_life = life[opp]
                            new_life = max(1, old_life - dmg)
                            life[opp] = new_life
                            if new_life < old_life:
                                sub_effects.append(f"Estimated direct strike (Life {old_life} → {new_life})")

                enriched = {
                    **ev,
                    **({"targets": targets} if targets else {}),
                    **({"subEffects": sub_effects} if sub_effects else {}),
                }
                turn_events.append(enriched)
                all_events.append(enriched)

                if has_non_soul_ev and enriched["kind"] == "soul_economy_changed":
                    continue
                step_key = f"{fs['tSec']}:{enriched['kind']}:{cid or ''}"
                if step_key not in seen_step_keys:
                    seen_step_keys.add(step_key)
                    step_candidates.append(
                        (
                            ev_idx,
                            enriched,
                            {**fs["p1"], "life": _clamp_life(life["p1"])},
                            {**fs["p2"], "life": _clamp_life(life["p2"])},
                        )
                    )

            # Advance authoritative Life across all frames in the turn window (including quiet frames).
            for fs in seg:
                det_life = fs.get("detectedLife") or {}
                for lside in ("p1", "p2"):
                    if authoritative_life[lside] and det_life.get(lside) is not None:
                        life[lside] = min(life[lside], int(det_life[lside]))

            turn_p1 = {**best["p1"], "life": _clamp_life(life["p1"])}
            turn_p2 = {**best["p2"], "life": _clamp_life(life["p2"])}
            turn_p1_compact = _compact_step_side(turn_p1)
            turn_p2_compact = _compact_step_side(turn_p2)

            steps: list[dict[str, Any]] = []
            prev_step_sig: tuple[Any, ...] | None = None
            for ev_idx, enriched, raw_p1, raw_p2 in step_candidates:
                if len(steps) >= 16:
                    break
                c_p1 = _compact_step_side(raw_p1)
                c_p2 = _compact_step_side(raw_p2)
                emit_p1 = None if c_p1 == turn_p1_compact else c_p1
                emit_p2 = None if c_p2 == turn_p2_compact else c_p2
                step_sig = (
                    enriched.get("cardId"),
                    enriched.get("targets"),
                    emit_p1,
                    emit_p2,
                )
                if step_sig == prev_step_sig:
                    continue
                prev_step_sig = step_sig
                step_doc: dict[str, Any] = {
                    "stepIndex": len(steps),
                    "tSec": enriched["tSec"],
                    "side": enriched["side"],
                    "headline": enriched["summary"],
                    "eventIndex": ev_idx,
                    "actingCardId": enriched.get("cardId"),
                    "actingSide": enriched["side"],
                }
                if emit_p1 is not None:
                    step_doc["p1"] = emit_p1
                if emit_p2 is not None:
                    step_doc["p2"] = emit_p2
                if enriched.get("targets"):
                    step_doc["targets"] = enriched["targets"]
                if enriched.get("subEffects"):
                    step_doc["subEffects"] = enriched["subEffects"]
                if enriched.get("casterNote"):
                    step_doc["casterNote"] = str(enriched["casterNote"])
                steps.append(step_doc)

            featured_card_ids: list[str] = []

            def _add_featured(card_id: str | None) -> None:
                if not card_id or "SOUL" in card_id.upper():
                    return
                if len(featured_card_ids) >= 3 or card_id in featured_card_ids:
                    return
                featured_card_ids.append(card_id)

            for ev in turn_events:
                if ev["kind"] in ("pal_deployed", "structure_built", "event_cast") or ev.get("note") == "attack_or_rest":
                    _add_featured(ev.get("cardId"))
            other_side = "p2" if active == "p1" else "p1"
            for pal in turn_p1["pals"] if active == "p1" else turn_p2["pals"]:
                _add_featured(pal["cardId"])
            for st in turn_p1["structures"] if active == "p1" else turn_p2["structures"]:
                _add_featured(st["cardId"])
            for pal in turn_p2["pals"] if other_side == "p2" else turn_p1["pals"]:
                _add_featured(pal["cardId"])

            t_start = seg[0]["tSec"]
            t_end = seg[-1]["tSec"]
            src_tag = f"{youtube_id or boardcast_id}@{int(best['tSec'])}"
            p1_c = _side_to_fork_compact(turn_p1, inferred_p1)
            p2_c = _side_to_fork_compact(turn_p2, inferred_p2)

            p1_payload = {"v": 1, "t": turn_num, "a": 0 if active == "p1" else 1, "n": 0, "src": src_tag, "p": [p1_c, p2_c]}
            p2_payload = {"v": 1, "t": turn_num, "a": 0 if active == "p2" else 1, "n": 0, "src": src_tag, "p": [p2_c, p1_c]}
            fork_p1_code = encode_boardcast_fork_code(p1_payload)
            fork_p2_code = encode_boardcast_fork_code(p2_payload)
            base_play = f"{homepage.rstrip('/')}/play/local?fork="
            turn_doc: dict[str, Any] = {
                "turnNumber": turn_num,
                "activePlayer": active,
                "tStartSec": t_start,
                "tEndSec": t_end,
                "snapshotSec": best["tSec"],
                "timeOfDay": "day",
                "p1": turn_p1,
                "p2": turn_p2,
                "events": turn_events,
                "forkP1Code": fork_p1_code,
                "forkP2Code": fork_p2_code,
                "forkP1Url": f"{base_play}{fork_p1_code}",
                "forkP2Url": f"{base_play}{fork_p2_code}",
            }
            if steps:
                turn_doc["steps"] = steps
            if featured_card_ids:
                turn_doc["featuredCardIds"] = featured_card_ids
            turns.append(turn_doc)

        use_composite_turn_scoring = len(frame_states) >= 10
        long_gap_sec = max(min_turn_gap_sec * 2.2, 42.0)

        for idx in range(1, len(frame_states)):
            fs = frame_states[idx]
            dt = fs["tSec"] - last_turn_t
            other = "p2" if active_player == "p1" else "p1"
            other_deployed = any(
                ev["side"] == other and ev["kind"] in ("pal_deployed", "structure_built", "event_cast")
                for ev in fs["events"]
            )
            other_stood_count = int(fs["stoodBySide"].get(other, 0))
            other_soul_grew = fs[other]["souls"]["total"] > prev_soul_total[other]

            if use_composite_turn_scoring:
                evidence = (
                    (2 if other_soul_grew else 0)
                    + (2 if other_stood_count >= 2 else (1 if other_stood_count == 1 else 0))
                    + (1 if other_deployed else 0)
                )
                should_switch = (dt >= min_turn_gap_sec and evidence >= 2) or (
                    dt >= long_gap_sec and evidence >= 1
                )
            else:
                should_switch = dt >= min_turn_gap_sec and (
                    other_stood_count >= 1 or other_soul_grew or other_deployed
                )

            if should_switch:
                _flush_turn(turn_start_idx, idx - 1, current_turn, active_player)
                current_turn += 1
                active_player = other
                turn_start_idx = idx
                last_turn_t = fs["tSec"]
            prev_soul_total["p1"] = max(prev_soul_total["p1"], fs["p1"]["souls"]["total"])
            prev_soul_total["p2"] = max(prev_soul_total["p2"], fs["p2"]["souls"]["total"])

        _flush_turn(turn_start_idx, len(frame_states) - 1, current_turn, active_player)

    cards_index = {cid: _card_meta_dict(catalog, cid) for cid in sorted(seen_card_ids)}
    duration_sec = frame_states[-1]["tSec"] if frame_states else 0.0
    source_doc: dict[str, Any] = {
        "type": "youtube" if youtube_id else ("video" if video_url else "frames"),
        "durationSec": duration_sec,
    }
    if youtube_id:
        source_doc["youtubeId"] = youtube_id
    if video_url:
        source_doc["videoUrl"] = video_url
    if sample_every_sec is not None:
        source_doc["sampleEverySec"] = sample_every_sec

    return {
        "schemaVersion": 1,
        "kind": "palworld-boardcast",
        "id": boardcast_id,
        "title": title,
        **({"event": event_name} if event_name else {}),
        "source": source_doc,
        "players": {"p1": p1_label, "p2": p2_label},
        "deckColors": {
            "p1": list(priors["p1"]["colors"]),
            "p2": list(priors["p2"]["colors"]),
        },
        "turns": turns,
        "events": all_events,
        "inferredDecks": {"p1": inferred_p1, "p2": inferred_p2},
        "cards": cards_index,
    }


@dataclass(frozen=True)
class BoardcastBuildSummary:
    out_path: Path
    frames: int
    turns: int
    events: int
    distinct_cards: int
    split: str = "vertical"


def generate_boardcast_from_jsonl(
    jsonl_path: Path,
    catalog_path: Path,
    out_path: Path,
    *,
    boardcast_id: str | None = None,
    title: str = "Palworld TCG Match Replay",
    event_name: str | None = None,
    youtube_id: str | None = None,
    video_url: str | None = None,
    p1_label: str = "Player 1",
    p2_label: str = "Player 2",
    split: str = "vertical",
    min_turn_gap_sec: float = 18.0,
    sample_every_sec: float | None = None,
    leave_grace_frames: int = 2,
    canonical_ids: bool = True,
    auto_prior: bool = True,
    life_overrides: str | Path | dict[str, Any] | list[dict[str, Any]] | None = None,
    detect_life_zone: bool = True,
    homepage: str = PALWORLD_DEFAULT_HOMEPAGE,
) -> BoardcastBuildSummary:
    """Build and write a ``PalworldBoardcastV1`` JSON file from ``tabletopcv infer --board-graph`` JSONL."""
    if split not in ("auto", "vertical", "horizontal"):
        raise ValueError(f"split must be 'auto', 'vertical', or 'horizontal', got {split!r}")
    catalog = load_catalog(catalog_path)
    records = [
        json.loads(line)
        for line in jsonl_path.read_text(encoding="utf-8").splitlines()
        if line.strip()
    ]
    resolved_split = detect_table_split(records) if split == "auto" else split
    doc = build_boardcast_from_records(
        records,
        catalog,
        boardcast_id=boardcast_id or out_path.stem,
        title=title,
        event_name=event_name,
        youtube_id=youtube_id,
        video_url=video_url,
        p1_label=p1_label,
        p2_label=p2_label,
        split=resolved_split,
        min_turn_gap_sec=min_turn_gap_sec,
        sample_every_sec=sample_every_sec,
        leave_grace_frames=leave_grace_frames,
        canonical_ids=canonical_ids,
        auto_prior=auto_prior,
        life_overrides=life_overrides,
        detect_life_zone=detect_life_zone,
        homepage=homepage,
    )
    out_resolved = out_path.resolve()
    out_resolved.parent.mkdir(parents=True, exist_ok=True)
    out_resolved.write_text(json.dumps(doc, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
    return BoardcastBuildSummary(
        out_path=out_resolved,
        frames=len(records),
        turns=len(doc["turns"]),
        events=len(doc["events"]),
        distinct_cards=len(doc["cards"]),
        split=resolved_split,
    )
