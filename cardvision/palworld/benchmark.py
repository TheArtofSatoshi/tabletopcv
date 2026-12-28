# SPDX-License-Identifier: Apache-2.0
"""Quantitative Palworld CV benchmark & threshold calibration helpers.

Evaluates a built Palworld release on generated tabletop board scenes (portrait Pals,
landscape Structures, rested Souls, Gears, Events, EN + JP cards, foil finishes, dice,
opponent flipped 180 degrees) with per-card-type and per-language breakdowns plus
``tau`` / ``delta`` grid calibration.
"""

from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from cardvision.evaluate.config import open_configuration, spec_from_release
from cardvision.evaluate.events import BACK, FACE, NOTHING, RIGHT, WRONG, Scored
from cardvision.evaluate.scenes import read_scenes
from cardvision.evaluate.scoring import analyze_hover
from cardvision.recognize.accept import AcceptRule


@dataclass(frozen=True)
class BreakdownStats:
    """Named-right and wrong-of-shown counts for one slice (e.g. card kind or language)."""

    events: int
    shown: int
    right: int
    wrong: int
    nothing: int

    @property
    def named_right_pct(self) -> float:
        return (100.0 * self.right / self.events) if self.events else 0.0

    @property
    def wrong_of_shown_pct(self) -> float:
        return (100.0 * self.wrong / self.shown) if self.shown else 0.0

    def to_json(self) -> dict[str, Any]:
        return {
            "events": self.events,
            "shown": self.shown,
            "right": self.right,
            "wrong": self.wrong,
            "nothing": self.nothing,
            "namedRightPct": round(self.named_right_pct, 2),
            "wrongOfShownPct": round(self.wrong_of_shown_pct, 2),
        }


def _aggregate(outcomes: list[str]) -> BreakdownStats:
    right = sum(1 for o in outcomes if o == RIGHT)
    wrong = sum(1 for o in outcomes if o == WRONG)
    nothing = sum(1 for o in outcomes if o == NOTHING)
    shown = right + wrong
    return BreakdownStats(events=len(outcomes), shown=shown, right=right, wrong=wrong, nothing=nothing)


def _overall_counts(scored: list[Scored]) -> dict[str, Any]:
    faces = [s for s in scored if s.event.role == FACE]
    backs = [s for s in scored if s.event.role == BACK]
    face_right = sum(1 for s in faces if s.outcome == RIGHT)
    face_wrong = sum(1 for s in faces if s.outcome == WRONG)
    face_nothing = sum(1 for s in faces if s.outcome == NOTHING)
    back_wrong = sum(1 for s in backs if s.outcome == WRONG)
    wrong_total = face_wrong + back_wrong
    shown_total = face_right + wrong_total
    named_right = (face_right / len(faces)) if faces else 0.0
    wrong_of_shown = (wrong_total / shown_total) if shown_total else 0.0
    return {
        "events": len(faces),
        "backs": len(backs),
        "shown": shown_total,
        "right": face_right,
        "wrong": wrong_total,
        "backWrong": back_wrong,
        "nothing": face_nothing,
        "named_right": named_right,
        "wrong_of_shown": wrong_of_shown,
        "namedRightPct": round(100.0 * named_right, 2),
        "wrongOfShownPct": round(100.0 * wrong_of_shown, 2),
    }


def evaluate_palworld_scenes(
    release_json: Path,
    scenes_dir: Path,
    *,
    spatial_json: Path | None = None,
    tau_grid: tuple[float, ...] = (0.48, 0.52, 0.54, 0.56, 0.58, 0.60, 0.62, 0.64, 0.66, 0.68, 0.70, 0.72, 0.74),
    delta_grid: tuple[float, ...] = (0.02, 0.03, 0.04, 0.05, 0.06, 0.08),
    max_wrong_rate: float = 0.01,
) -> dict[str, Any]:
    """Evaluate a Palworld release on generated scenes with per-kind/language breakdown & grid calibration."""
    spec = spec_from_release(release_json)
    if spatial_json is not None:
        spec = spec.replacing(spatial=spatial_json)
    config = open_configuration(spec)
    catalog = config.catalog
    rule = config.pipeline.recognizer.rule

    rows, account, frames = read_scenes(scenes_dir, catalog)
    analysis = analyze_hover(rows, frames, config, account)
    scored = analysis.score(rule)
    overall = _overall_counts(scored)

    by_kind: dict[str, list[str]] = defaultdict(list)
    by_lang: dict[str, list[str]] = defaultdict(list)
    wrong_examples: list[dict[str, Any]] = []

    for item in scored:
        if item.event.role != FACE or item.event.truth_id is None:
            continue
        card = catalog.card(item.event.truth_id)
        kind = card.kind or "unknown"
        lang = str(card.extra.get("language") or "en")
        by_kind[kind].append(item.outcome)
        by_lang[lang].append(item.outcome)

        if item.outcome == WRONG and len(wrong_examples) < 15:
            wrong_examples.append(
                {
                    "truthId": item.event.truth_id,
                    "truthName": card.name,
                    "truthKind": kind,
                    "truthLang": lang,
                    "shownId": item.shown_id,
                    "shownName": item.shown,
                }
            )

    calibration_rows: list[dict[str, Any]] = []
    best: dict[str, Any] | None = None
    for tau in tau_grid:
        for delta in delta_grid:
            candidate_rule = AcceptRule(tau=tau, delta=delta, rotation_retry=rule.rotation_retry)
            cand_counts = _overall_counts(analysis.score(candidate_rule))
            row_entry = {
                "tau": tau,
                "delta": delta,
                "namedRightPct": cand_counts["namedRightPct"],
                "wrongOfShownPct": cand_counts["wrongOfShownPct"],
                "shown": cand_counts["shown"],
                "right": cand_counts["right"],
                "wrong": cand_counts["wrong"],
                "events": cand_counts["events"],
            }
            calibration_rows.append(row_entry)
            if cand_counts["wrong_of_shown"] <= max_wrong_rate:
                if best is None or (cand_counts["named_right"], -cand_counts["wrong_of_shown"], tau) > (
                    best["namedRightPct"] / 100.0,
                    -best["wrongOfShownPct"] / 100.0,
                    best["tau"],
                ):
                    best = row_entry

    return {
        "release": str(release_json),
        "spatial": str(spatial_json) if spatial_json else None,
        "scenes": str(scenes_dir),
        "currentRule": {
            "tau": rule.tau,
            "delta": rule.delta,
            "rotationRetry": rule.rotation_retry,
        },
        "overall": {k: v for k, v in overall.items() if k not in ("named_right", "wrong_of_shown")},
        "byKind": {k: _aggregate(v).to_json() for k, v in sorted(by_kind.items())},
        "byLanguage": {k: _aggregate(v).to_json() for k, v in sorted(by_lang.items())},
        "recommendedUnderMaxWrong": best,
        "maxWrongRate": max_wrong_rate,
        "wrongExamples": wrong_examples,
        "grid": calibration_rows,
    }


__all__ = ["BreakdownStats", "evaluate_palworld_scenes"]
