# SPDX-License-Identifier: Apache-2.0
"""The ``tabletopcv palworld`` subcommand: export bilingual catalogs and build Palworld packs.

::

    tabletopcv palworld export-catalog --source DIR --out catalog.json
                                       [--region all|en|jp] [--no-prototypes]
                                       [--art-base-url URL] [--overwrite] [--json]
    tabletopcv palworld build-pack --source DIR --weights DIR --out DIR
                                   [--art DIR] [--region all|en|jp] [--no-prototypes]
                                   [--detector-tier quad-s|quad-nano] [--views N]
                                   [--tau FLOAT] [--delta FLOAT]
                                   [--hosted-base-url HTTPS_URL] [--overwrite] [--json]
    tabletopcv palworld benchmark --release R.json --scenes DIR
                                  [--spatial S.json] [--max-wrong RATE] [--out FILE] [--json]
    tabletopcv palworld boardcast --jsonl RESULTS.jsonl --catalog catalog.json --out boardcast.json
                                  [--youtube-id ID] [--title TITLE] [--p1 NAME] [--p2 NAME]
                                  [--split auto|vertical|horizontal] [--min-turn-gap SECONDS] [--json]
    tabletopcv palworld ingest SOURCE --release R.json --out boardcast.json
                               [--spatial S.json] [--every 8] [--motion-gated]
                               [--dense-every 1.5] [--change-thresh 6.0] [--settle-thresh 12.0]
                               [--max-gap 12.0] [--perspective "X1,Y1;X2,Y2;X3,Y3;X4,Y4"]
                               [--split auto|vertical|horizontal]
                               [--exclude-rect X,Y,W,H] [--title TITLE] [--event TEXT]
                               [--p1 NAME] [--p2 NAME] [--id SLUG] [--youtube-id ID]
                               [--workdir DIR] [--json]
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

SUMMARY = "Export Palworld Official Card Game catalogs and build verified Game Packs."


def add_arguments(parser: argparse.ArgumentParser) -> None:
    """Declare ``palworld export-catalog`` and ``palworld build-pack`` subparsers."""
    sub = parser.add_subparsers(dest="palworld_action", metavar="ACTION")

    exp = sub.add_parser(
        "export-catalog",
        help="Export PalworldCenter seed data to a validated TabletopCV catalog.json.",
        description="Export PalworldCenter seed data (sets/cards/printings) to a validated TabletopCV catalog.json.",
    )
    exp.add_argument(
        "--source",
        required=True,
        type=Path,
        metavar="DIR",
        help="PalworldCenter repo root or src/db/seeds directory",
    )
    exp.add_argument("--out", required=True, type=Path, metavar="FILE", help="output catalog.json path")
    exp.add_argument("--region", choices=("all", "en", "jp"), default="all", help="card region filter (default: all)")
    exp.add_argument("--no-prototypes", action="store_true", help="exclude PROMO-NFS prototype cards")
    exp.add_argument(
        "--art-base-url",
        default="https://palworldcenter.com",
        metavar="URL",
        help="public base URL for extra.artUrl and extra.palworldCenterUrl (empty string to omit)",
    )
    exp.add_argument("--overwrite", action="store_true", help="replace an existing catalog file")
    exp.add_argument("--json", action="store_true", help="print machine-readable JSON summary")

    bld = sub.add_parser(
        "build-pack",
        help="Build a full Palworld release (bank.bin + spatial.bin) and verified Pack v1 bundle.",
        description="Export catalog, build DINOv2 bank + spatial index, pin release.json, and verify Game Pack v1.",
    )
    bld.add_argument("--source", required=True, type=Path, metavar="DIR", help="PalworldCenter repo root")
    bld.add_argument("--weights", required=True, type=Path, metavar="DIR", help="universal v0.20.0 ONNX weights folder")
    bld.add_argument("--out", required=True, type=Path, metavar="DIR", help="output workspace directory outside git")
    bld.add_argument("--art", type=Path, metavar="DIR", help="override card images folder (default: SOURCE/public/images/cards)")
    bld.add_argument("--region", choices=("all", "en", "jp"), default="all", help="card region filter (default: all)")
    bld.add_argument("--no-prototypes", action="store_true", help="exclude PROMO-NFS prototype cards")
    bld.add_argument(
        "--detector-tier",
        choices=("quad-s", "quad-nano"),
        default="quad-s",
        help="quad detector tier to pin in release.json (default: quad-s)",
    )
    bld.add_argument("--views", type=int, default=1, help="views per card for DINOv2 bank (default: 1 clean view)")
    bld.add_argument("--tau", type=float, default=0.68, help="calibrated Palworld accept similarity threshold tau (default: 0.68)")
    bld.add_argument("--delta", type=float, default=0.06, help="calibrated Palworld accept margin threshold delta (default: 0.06)")
    bld.add_argument(
        "--reuse-bank",
        action="store_true",
        help="reuse existing OUT/bank.json and matching spatial.bin when repinning thresholds/packs",
    )
    bld.add_argument(
        "--hosted-base-url",
        metavar="HTTPS_URL",
        help="optional HTTPS base URL to also emit a hosted pack under OUT/palworld-pack-hosted/",
    )
    bld.add_argument("--overwrite", action="store_true", help="replace existing generated files")
    bld.add_argument("--json", action="store_true", help="print machine-readable JSON summary")

    bench = sub.add_parser(
        "benchmark",
        help="Evaluate a Palworld release on labeled scenes with per-kind/language breakdown and calibration.",
        description="Run per-kind (Pal/Structure/Gear/Event/Soul) & EN/JP accuracy evaluation and tau/delta calibration.",
    )
    bench.add_argument("--release", required=True, type=Path, metavar="R.json", help="Palworld release.json")
    bench.add_argument("--scenes", required=True, type=Path, metavar="DIR", help="generated scenes directory")
    bench.add_argument("--spatial", type=Path, metavar="S.json", help="optional spatial.json or spatial.bin")
    bench.add_argument("--max-wrong", type=float, default=0.01, help="max wrong-of-shown target rate (default: 0.01)")
    bench.add_argument("--out", type=Path, metavar="FILE", help="optional path to write JSON benchmark report")
    bench.add_argument("--json", action="store_true", help="print machine-readable JSON report to stdout")

    bc = sub.add_parser(
        "boardcast",
        help="Build a synchronized Palworld Boardcast replay JSON (auto turns + PWCF fork codes) from infer JSONL.",
        description="Convert `tabletopcv infer --board-graph --bidirectional` JSONL into a PalworldBoardcastV1 replay.",
    )
    bc.add_argument("--jsonl", required=True, type=Path, metavar="FILE", help="infer --board-graph JSONL file")
    bc.add_argument("--catalog", required=True, type=Path, metavar="FILE", help="Palworld catalog.json")
    bc.add_argument("--out", required=True, type=Path, metavar="FILE", help="output boardcast.json path")
    bc.add_argument("--id", dest="boardcast_id", metavar="SLUG", help="replay slug identifier")
    bc.add_argument("--title", default="Palworld TCG Match Replay", help="display title for the match")
    bc.add_argument("--event", dest="event_name", metavar="TEXT", help="optional tournament/event label")
    bc.add_argument("--youtube-id", metavar="ID", help="optional YouTube video ID for synchronized embed playback")
    bc.add_argument("--video-url", metavar="URL", help="optional local/HTTPS video URL")
    bc.add_argument("--p1", default="Player 1", help="Player 1 display label")
    bc.add_argument("--p2", default="Player 2", help="Player 2 display label")
    bc.add_argument(
        "--split",
        choices=("auto", "vertical", "horizontal"),
        default="vertical",
        help="table split orientation: auto, vertical (top/bottom), or horizontal (left/right)",
    )
    bc.add_argument("--min-turn-gap", type=float, default=18.0, help="minimum seconds between auto-detected turns (default: 18)")
    bc.add_argument("--every", type=float, default=None, help="sampling cadence in seconds (recorded in metadata)")
    bc.add_argument(
        "--life-keyframes",
        default=None,
        metavar="SPEC",
        help="optional Life keyframes (e.g. 'p1:180=8,p2:240=6' or path to JSON file)",
    )
    bc.add_argument("--json", action="store_true", help="print machine-readable JSON summary")

    ing = sub.add_parser(
        "ingest",
        help="End-to-end ingest of a YouTube URL or local video into a PalworldBoardcastV1 replay JSON.",
        description="Download (YouTube via yt-dlp) or read local video, extract frames via ffmpeg, run bidirectional BoardGraph inference, and emit boardcast.json.",
    )
    ing.add_argument("source", metavar="SOURCE", help="YouTube URL, local video file, or frames directory")
    ing.add_argument("--release", required=True, type=Path, metavar="R.json", help="Palworld release.json")
    ing.add_argument("--out", required=True, type=Path, metavar="FILE", help="output boardcast.json path")
    ing.add_argument("--spatial", type=Path, metavar="S.json", help="optional spatial.json (auto-detected beside release.json if omitted)")
    ing.add_argument("--every", type=float, default=8.0, metavar="SECONDS", help="frame sampling cadence in seconds (default: 8)")
    ing.add_argument(
        "--motion-gated",
        action="store_true",
        help="sample video densely via OpenCV, skipping active hand motion and keeping settled board changes",
    )
    ing.add_argument(
        "--dense-every",
        type=float,
        default=1.5,
        metavar="SECONDS",
        help="with --motion-gated, dense probe interval in seconds (default: 1.5)",
    )
    ing.add_argument(
        "--change-thresh",
        type=float,
        default=6.0,
        metavar="MAE",
        help="with --motion-gated, minimum grayscale MAE vs last kept frame to emit a new keyframe (default: 6.0)",
    )
    ing.add_argument(
        "--settle-thresh",
        type=float,
        default=12.0,
        metavar="MAE",
        help="with --motion-gated, maximum grayscale MAE vs previous dense sample to consider settled (default: 12.0)",
    )
    ing.add_argument(
        "--max-gap",
        type=float,
        default=12.0,
        metavar="SECONDS",
        help="with --motion-gated, maximum seconds between kept keyframes (default: 12.0)",
    )
    ing.add_argument(
        "--perspective",
        default=None,
        metavar="X1,Y1;X2,Y2;X3,Y3;X4,Y4",
        help="optional 4-corner playmat quad (TL;TR;BR;BL, normalized 0..1 or pixel coords) to perspective-warp",
    )
    ing.add_argument(
        "--split",
        choices=("auto", "vertical", "horizontal"),
        default="auto",
        help="table split orientation (default: auto)",
    )
    ing.add_argument(
        "--exclude-rect",
        action="append",
        default=None,
        metavar="X,Y,W,H",
        help="normalized [0..1] overlay/facecam rectangle to ignore before recognition (repeatable)",
    )
    ing.add_argument("--title", default="Palworld TCG Match Replay", help="display title for the match")
    ing.add_argument("--event", dest="event_name", metavar="TEXT", help="optional tournament/event label")
    ing.add_argument("--p1", default="Player 1", help="Player 1 display label")
    ing.add_argument("--p2", default="Player 2", help="Player 2 display label")
    ing.add_argument("--id", dest="boardcast_id", metavar="SLUG", help="replay slug identifier")
    ing.add_argument("--youtube-id", metavar="ID", help="override auto-extracted YouTube video ID")
    ing.add_argument("--workdir", type=Path, metavar="DIR", help="optional persistent working directory for video, frames, and JSONL")
    ing.add_argument("--min-turn-gap", type=float, default=20.0, help="minimum seconds between auto-detected turns (default: 20)")
    ing.add_argument(
        "--life-keyframes",
        default=None,
        metavar="SPEC",
        help="optional Life keyframes (e.g. 'p1:180=8,p2:240=6' or path to JSON file)",
    )
    ing.add_argument(
        "--cookies",
        type=Path,
        default=None,
        metavar="FILE",
        help="optional Netscape cookies.txt file passed to yt-dlp for authorized YouTube downloads",
    )
    ing.add_argument("--json", action="store_true", help="print machine-readable JSON summary")


def run(args: argparse.Namespace) -> int:
    """Execute ``palworld export-catalog`` or ``palworld build-pack``."""
    action = getattr(args, "palworld_action", None)
    if action is None:
        print("usage: tabletopcv palworld {export-catalog,build-pack,benchmark,boardcast,ingest} ...", file=sys.stderr)
        return 2

    if action == "export-catalog":
        from cardvision.palworld.catalog_export import export_palworld_catalog

        try:
            summary = export_palworld_catalog(
                args.source,
                args.out,
                region=args.region,
                include_prototypes=not args.no_prototypes,
                art_base_url=args.art_base_url or None,
                overwrite=args.overwrite,
            )
        except Exception as exc:
            print(f"tabletopcv palworld export-catalog: {exc}", file=sys.stderr)
            return 1

        if args.json:
            print(
                json.dumps(
                    {
                        "ok": True,
                        "outPath": str(summary.out_path),
                        "totalCards": summary.total_cards,
                        "enCards": summary.en_cards,
                        "jpCards": summary.jp_cards,
                        "canonicalIdentities": summary.canonical_identities,
                        "linkedPrintings": summary.linked_printings,
                        "landscapeCards": summary.landscape_cards,
                        "soulCards": summary.soul_cards,
                        "jpLinkedToEn": summary.jp_linked_to_en,
                        "jpOnlyIdentities": summary.jp_only_identities,
                    },
                    indent=2,
                )
            )
        else:
            print(
                f"wrote {summary.out_path}: {summary.total_cards} cards "
                f"({summary.en_cards} EN, {summary.jp_cards} JP; "
                f"{summary.canonical_identities} identities, {summary.linked_printings} linked printings, "
                f"{summary.landscape_cards} landscape structures, {summary.jp_linked_to_en} JP->EN links)"
            )
        return 0

    if action == "build-pack":
        from cardvision.palworld.build import build_palworld_pack

        try:
            result = build_palworld_pack(
                args.source,
                args.weights,
                args.out,
                art_dir=args.art,
                region=args.region,
                include_prototypes=not args.no_prototypes,
                detector_tier=args.detector_tier,
                views=args.views,
                tau=args.tau,
                delta=args.delta,
                hosted_base_url=args.hosted_base_url,
                reuse_bank=args.reuse_bank,
                overwrite=args.overwrite,
            )
        except Exception as exc:
            print(f"tabletopcv palworld build-pack: {exc}", file=sys.stderr)
            return 1

        if args.json:
            print(
                json.dumps(
                    {
                        "ok": True,
                        "workDir": str(result.work_dir),
                        "releaseDir": str(result.release_dir),
                        "packDir": str(result.pack.out_dir),
                        "packId": result.pack.manifest["packId"],
                        "cardCount": result.catalog_summary.total_cards,
                        "identities": result.catalog_summary.canonical_identities,
                        "hostedPackDir": str(result.hosted_pack.out_dir) if result.hosted_pack else None,
                    },
                    indent=2,
                )
            )
        else:
            print(
                f"OK: built Palworld pack {result.pack.manifest['packId']} at {result.pack.out_dir} "
                f"({result.catalog_summary.total_cards} cards, {result.catalog_summary.canonical_identities} identities)"
            )
            if result.hosted_pack:
                print(f"OK: built hosted pack at {result.hosted_pack.out_dir}")
        return 0

    if action == "benchmark":
        from cardvision.palworld.benchmark import evaluate_palworld_scenes

        try:
            report = evaluate_palworld_scenes(
                args.release,
                args.scenes,
                spatial_json=args.spatial,
                max_wrong_rate=args.max_wrong,
            )
        except Exception as exc:
            print(f"tabletopcv palworld benchmark: {exc}", file=sys.stderr)
            return 1

        if args.out is not None:
            args.out.parent.mkdir(parents=True, exist_ok=True)
            args.out.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")

        if args.json:
            print(json.dumps(report, indent=2))
        else:
            ov = report["overall"]
            print(
                f"Palworld benchmark ({ov['events']} events): "
                f"named right {ov['right']}/{ov['events']} = {ov['namedRightPct']:.2f}%, "
                f"wrong of shown {ov['wrong']}/{ov['shown']} = {ov['wrongOfShownPct']:.2f}%"
            )
            print("  By card kind:")
            for kind, st in report["byKind"].items():
                print(
                    f"    {kind:10s}: right {st['right']:3d}/{st['events']:3d} ({st['namedRightPct']:5.1f}%), "
                    f"wrong {st['wrong']:2d}/{st['shown']:3d} ({st['wrongOfShownPct']:4.1f}%)"
                )
            print("  By language:")
            for lang, st in report["byLanguage"].items():
                print(
                    f"    {lang:10s}: right {st['right']:3d}/{st['events']:3d} ({st['namedRightPct']:5.1f}%), "
                    f"wrong {st['wrong']:2d}/{st['shown']:3d} ({st['wrongOfShownPct']:4.1f}%)"
                )
            rec = report.get("recommendedUnderMaxWrong")
            if rec:
                print(
                    f"  Recommended (<= {100.0 * report['maxWrongRate']:.1f}% wrong): "
                    f"tau={rec['tau']}, delta={rec['delta']} -> "
                    f"{rec['namedRightPct']:.2f}% named right, {rec['wrongOfShownPct']:.2f}% wrong of shown"
                )
        return 0

    if action == "boardcast":
        from cardvision.palworld.boardcast import generate_boardcast_from_jsonl

        try:
            summary = generate_boardcast_from_jsonl(
                args.jsonl,
                args.catalog,
                args.out,
                boardcast_id=args.boardcast_id,
                title=args.title,
                event_name=args.event_name,
                youtube_id=args.youtube_id,
                video_url=args.video_url,
                p1_label=args.p1,
                p2_label=args.p2,
                split=args.split,
                min_turn_gap_sec=args.min_turn_gap,
                sample_every_sec=args.every,
                life_overrides=args.life_keyframes,
            )
        except Exception as exc:
            print(f"tabletopcv palworld boardcast: {exc}", file=sys.stderr)
            return 1

        if args.json:
            print(
                json.dumps(
                    {
                        "ok": True,
                        "outPath": str(summary.out_path),
                        "split": summary.split,
                        "frames": summary.frames,
                        "turns": summary.turns,
                        "events": summary.events,
                        "distinctCards": summary.distinct_cards,
                    },
                    indent=2,
                )
            )
        else:
            print(
                f"wrote {summary.out_path}: {summary.turns} turns, {summary.events} events, "
                f"{summary.distinct_cards} distinct cards across {summary.frames} frames (split={summary.split})"
            )
        return 0

    if action == "ingest":
        from cardvision.palworld.ingest import ingest_palworld_match

        try:
            summary = ingest_palworld_match(
                args.source,
                args.release,
                args.out,
                spatial_path=args.spatial,
                every=args.every,
                split=args.split,
                exclude_rects=args.exclude_rect,
                boardcast_id=args.boardcast_id,
                title=args.title,
                event_name=args.event_name,
                youtube_id=args.youtube_id,
                p1_label=args.p1,
                p2_label=args.p2,
                workdir=args.workdir,
                min_turn_gap_sec=args.min_turn_gap,
                life_overrides=args.life_keyframes,
                motion_gated=args.motion_gated,
                dense_every=args.dense_every,
                change_thresh=args.change_thresh,
                settle_thresh=args.settle_thresh,
                max_gap_sec=args.max_gap,
                perspective=args.perspective,
                cookies_path=args.cookies,
            )
        except Exception as exc:
            print(f"tabletopcv palworld ingest: {exc}", file=sys.stderr)
            return 1

        if args.json:
            print(
                json.dumps(
                    {
                        "ok": True,
                        "outPath": str(summary.out_path),
                        "workdir": str(summary.workdir) if summary.workdir else None,
                        "youtubeId": summary.youtube_id,
                        "split": summary.split,
                        "spatialPath": str(summary.spatial_path) if summary.spatial_path else None,
                        "frames": summary.frames,
                        "turns": summary.turns,
                        "events": summary.events,
                        "distinctCards": summary.distinct_cards,
                    },
                    indent=2,
                )
            )
        else:
            print(
                f"wrote {summary.out_path}: {summary.turns} turns, {summary.events} events, "
                f"{summary.distinct_cards} distinct cards across {summary.frames} frames (split={summary.split})"
            )
        return 0

    return 2


COMMANDS = {"palworld": (SUMMARY, add_arguments, run)}
