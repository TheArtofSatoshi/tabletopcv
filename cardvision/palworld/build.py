# SPDX-License-Identifier: Apache-2.0
"""End-to-end Palworld Official Card Game release & portable Game Pack v1 builder."""

from __future__ import annotations

import json
import shutil
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from cardvision import release_assets
from cardvision.pack.build import BuiltPack, build_pack
from cardvision.pack.verify import PackVerifyReport, verify_local_pack
from cardvision.palworld.catalog_export import (
    PALWORLD_HOMEPAGE,
    PALWORLD_TWITCH_CATEGORIES,
    PALWORLD_YOUTUBE_PATTERNS,
    PalworldExportSummary,
    export_palworld_catalog,
)


@dataclass(frozen=True)
class PalworldPackBuildResult:
    """Artifacts and verification produced by :func:`build_palworld_pack`."""

    work_dir: Path
    catalog_summary: PalworldExportSummary
    release_dir: Path
    pack: BuiltPack
    verification: PackVerifyReport
    hosted_pack: BuiltPack | None = None


# Calibrated jointly on 24 synthetic Palworld scenes (180 scored faces) and 40 frames (421 faces)
# of real Palworld TCG YouTube gameplay (49VOLfzLulo & CwfKePkDAHA):
# - Keeps synthetic global wrong-of-shown <= 1% (0.91%) and cuts +spatial wrong rate 2.6x (4.17% -> 1.63%)
# - Eliminates real-footage dark-rectangle SOUL-000/ESOUL-000 false positives (3 -> 0)
# - Prevents upside-down look=0 early exits (flipping 0.66 false positives to 0.85+ look=2 true positives)
PALWORLD_DEFAULT_TAU = 0.68
PALWORLD_DEFAULT_DELTA = 0.06


def _run_cli(argv: list[str]) -> None:
    from cardvision.cli import main as cli_main

    code = cli_main(argv)
    if code != 0:
        raise RuntimeError(f"command failed (exit {code}): tabletopcv {' '.join(argv)}")


def build_palworld_pack(
    source_dir: Path,
    weights_dir: Path,
    out_dir: Path,
    *,
    art_dir: Path | None = None,
    region: str = "all",
    include_prototypes: bool = True,
    detector_tier: str = "quad-s",
    views: int = 1,
    tau: float = PALWORLD_DEFAULT_TAU,
    delta: float = PALWORLD_DEFAULT_DELTA,
    rotation_retry: bool = True,
    hosted_base_url: str | None = None,
    reuse_bank: bool = False,
    overwrite: bool = False,
) -> PalworldPackBuildResult:
    """Export Palworld catalog, build universal DINOv2 bank + spatial index, release, and Pack v1."""
    from cardvision.core.preprocess import DINOV2_224
    from cardvision.try_game.run import resolve_weights_folder

    work = out_dir.resolve()
    work.mkdir(parents=True, exist_ok=True)
    resolved_art = art_dir.resolve() if art_dir is not None else (source_dir.resolve() / "public" / "images" / "cards")
    if not resolved_art.is_dir():
        raise FileNotFoundError(f"Palworld card image folder not found: {resolved_art}")

    resolved_weights = weights_dir.resolve()
    weights = resolve_weights_folder(resolved_weights, detector_tier=detector_tier)
    if weights is None or not weights.is_universal:
        raise FileNotFoundError(
            f"universal v0.20.0 weights not found in {resolved_weights} — "
            f"run `tabletopcv fetch-weights {resolved_weights}`"
        )

    # 1. Export bilingual Palworld catalog.
    catalog_path = work / "catalog.json"
    summary = export_palworld_catalog(
        source_dir,
        catalog_path,
        region=region,
        include_prototypes=include_prototypes,
        overwrite=overwrite,
    )

    # 2. Check catalog and card images before embedding.
    _run_cli(["check-catalog", str(catalog_path), "--art", str(resolved_art)])

    # 3. Build DINOv2-Small reference bank (or reuse/incrementally extend existing artV vectors).
    bank_json_path = work / "bank.json"
    bank_groups_path = bank_json_path.with_suffix(".identity-groups.json")
    reused_bank_ready = False
    incremental_base_path: Path | None = None
    if reuse_bank and bank_json_path.is_file():
        from cardvision.bank.build import identity_groups_document
        from cardvision.bank.documents import canonical_bytes, read_json, sha256_hex, write_document
        from cardvision.core.catalog import load_catalog

        catalog_obj = load_catalog(catalog_path)
        bank_doc = read_json(bank_json_path)
        entries = list(bank_doc.get("entries") or [])
        bank_card_ids = {entry["cardId"] for entry in entries}
        catalog_ids = set(catalog_obj.ids())
        if catalog_ids.issubset(bank_card_ids):
            if bank_card_ids != catalog_ids:
                filtered = [entry for entry in entries if entry["cardId"] in catalog_ids]
                bank_doc = {
                    **bank_doc,
                    "locale": catalog_obj.locale,
                    "cardCount": len({entry["cardId"] for entry in filtered}),
                    "entryCount": len(filtered),
                    "entries": filtered,
                }
                bank_bytes = canonical_bytes(bank_doc)
                write_document(bank_json_path, bank_bytes, overwrite=True)
            else:
                bank_bytes = bank_json_path.read_bytes()
            refreshed_groups = identity_groups_document(bank_doc, sha256_hex(bank_bytes), catalog_obj)
            write_document(bank_groups_path, canonical_bytes(refreshed_groups), overwrite=True)
            reused_bank_ready = True
        elif (
            bank_doc.get("views") == views
            and (bank_doc.get("preprocessing") or {}).get("id") == DINOV2_224
            and (bank_card_ids & catalog_ids)
        ):
            common = [entry for entry in entries if entry["cardId"] in catalog_ids]
            base_doc = {
                **bank_doc,
                "locale": catalog_obj.locale,
                "cardCount": len({entry["cardId"] for entry in common}),
                "entryCount": len(common),
                "entries": common,
            }
            incremental_base_path = work / ".base-bank.json"
            write_document(incremental_base_path, canonical_bytes(base_doc), overwrite=True)

    if not reused_bank_ready:
        bank_argv = [
            "build-bank",
            "--catalog",
            str(catalog_path),
            "--art",
            str(resolved_art),
            "--recognizer",
            str(weights.recognizer),
            "--contract",
            DINOV2_224,
            "--views",
            str(views),
            "--out",
            str(bank_json_path),
        ]
        if incremental_base_path is not None:
            bank_argv.extend(["--base", str(incremental_base_path)])
        if overwrite:
            bank_argv.append("--overwrite")
        try:
            _run_cli(bank_argv)
        finally:
            if incremental_base_path is not None:
                incremental_base_path.unlink(missing_ok=True)

    # Preserve an existing spatial.bin if reusing the bank and its bankSha256 still matches.
    saved_spatial_bin: bytes | None = None
    saved_spatial_json: bytes | None = None
    prev_spatial_bin = work / "release" / "spatial.bin"
    prev_spatial_json = work / "release" / "spatial.json"
    if reuse_bank and prev_spatial_bin.is_file() and prev_spatial_json.is_file():
        saved_spatial_bin = prev_spatial_bin.read_bytes()
        saved_spatial_json = prev_spatial_json.read_bytes()

    # 4. Assemble raw release folder, pin release.json, and convert to compact binary bank.bin.
    raw_release = work / ".release-raw"
    release_dir = work / "release"
    if raw_release.exists():
        shutil.rmtree(raw_release)
    raw_release.mkdir(parents=True)
    if release_dir.exists():
        if not overwrite:
            raise FileExistsError(f"{release_dir} already exists (pass --overwrite to replace)")
        shutil.rmtree(release_dir)

    det_dst = raw_release / weights.detector.name
    rec_dst = raw_release / weights.recognizer.name
    acc_dst = raw_release / "accept.json"
    shutil.copyfile(weights.detector, det_dst)
    shutil.copyfile(weights.recognizer, rec_dst)
    shutil.copyfile(catalog_path, raw_release / "catalog.json")
    shutil.copyfile(bank_json_path, raw_release / "bank.json")
    shutil.copyfile(bank_json_path.with_suffix(".identity-groups.json"), raw_release / "bank.identity-groups.json")

    accept_doc = {
        "tau": round(float(tau), 4),
        "delta": round(float(delta), 4),
        "rotationRetry": bool(rotation_retry),
    }
    acc_dst.write_text(json.dumps(accept_doc, indent=2) + "\n", encoding="utf-8")

    settings_doc: dict[str, Any] = {}
    if weights.detector_weights_format:
        settings_doc["detector"] = {"weights": weights.detector_weights_format}
    if weights.recognizer_weights_format:
        settings_doc["recognizer"] = {"weights": weights.recognizer_weights_format}
    settings_path = work / ".release-settings.json"
    settings_path.write_text(json.dumps(settings_doc) + "\n", encoding="utf-8")

    try:
        _run_cli(
            [
                "build-release",
                "--detector",
                str(det_dst),
                "--recognizer",
                str(rec_dst),
                "--bank",
                str(raw_release / "bank.json"),
                "--catalog",
                str(raw_release / "catalog.json"),
                "--accept",
                str(acc_dst),
                "--settings",
                str(settings_path),
                "--out",
                str(raw_release / "release.json"),
                "--overwrite",
            ]
        )
        _run_cli(["convert-release", str(raw_release / "release.json"), "--out", str(release_dir)])
    finally:
        settings_path.unlink(missing_ok=True)
        shutil.rmtree(raw_release, ignore_errors=True)

    _run_cli(["verify-release", str(release_dir / "release.json")])

    # 5. Build multi-scale spatial index (CVSPAT v2) + spatial.json settings (or reuse if bank unchanged).
    spatial_bin_path = release_dir / "spatial.bin"
    spatial_json_path = release_dir / "spatial.json"
    reused_spatial = False
    if saved_spatial_bin is not None and saved_spatial_json is not None:
        from cardvision.spatial.index import bank_mismatch, decode_spatial

        try:
            idx = decode_spatial(saved_spatial_bin)
            if bank_mismatch(idx, release_dir / "bank.bin") is None:
                spatial_bin_path.write_bytes(saved_spatial_bin)
                spatial_json_path.write_bytes(saved_spatial_json)
                reused_spatial = True
        except Exception:
            reused_spatial = False

    if not reused_spatial:
        _run_cli(
            [
                "build-spatial",
                "--recognizer",
                str(release_dir / release_assets.UNIVERSAL_RECOGNIZER_NAME),
                "--catalog",
                str(release_dir / "catalog.json"),
                "--art",
                str(resolved_art),
                "--bank",
                str(release_dir / "bank.bin"),
                "--preset",
                "dinov2",
                "--out",
                str(spatial_bin_path),
                "--write-settings",
                str(spatial_json_path),
                "--overwrite",
            ]
        )

    # 6. Package & verify portable Game Pack v1 (`tabletopcv-pack.json`).
    languages = ["en", "ja"] if region == "all" else (["ja"] if region == "jp" else ["en"])
    pack_id = "palworld-ocg-bilingual" if region == "all" else f"palworld-ocg-{region}"
    display_name = (
        "Palworld Official Card Game (EN+JP)"
        if region == "all"
        else f"Palworld Official Card Game ({region.upper()})"
    )
    pack_dir = work / "palworld-pack"
    built_pack = build_pack(
        release_dir,
        pack_dir,
        pack_id=pack_id,
        display_name=display_name,
        short_name="Palworld TCG",
        card_format="standard",
        languages=languages,
        twitch_categories=PALWORLD_TWITCH_CATEGORIES,
        youtube_title_patterns=PALWORLD_YOUTUBE_PATTERNS,
        homepage=PALWORLD_HOMEPAGE,
        license_id="Apache-2.0",
        spatial_path=spatial_bin_path,
        overwrite=overwrite,
    )
    verification = verify_local_pack(pack_dir, expected_pack_id=pack_id)
    if not verification.ok:
        details = "; ".join(f"[{i.code}] {i.path}: {i.message}" for i in verification.issues)
        raise RuntimeError(f"built Palworld pack failed verification: {details}")

    # Optional hosted HTTPS variant ready to deploy to palworldcenter.com or CDN.
    hosted_pack: BuiltPack | None = None
    if hosted_base_url:
        hosted_dir = work / "palworld-pack-hosted"
        hosted_pack = build_pack(
            release_dir,
            hosted_dir,
            base_url=hosted_base_url,
            pack_id=pack_id,
            display_name=display_name,
            short_name="Palworld TCG",
            card_format="standard",
            languages=languages,
            twitch_categories=PALWORLD_TWITCH_CATEGORIES,
            youtube_title_patterns=PALWORLD_YOUTUBE_PATTERNS,
            homepage=PALWORLD_HOMEPAGE,
            license_id="Apache-2.0",
            spatial_path=spatial_bin_path,
            overwrite=overwrite,
        )

    return PalworldPackBuildResult(
        work_dir=work,
        catalog_summary=summary,
        release_dir=release_dir,
        pack=built_pack,
        verification=verification,
        hosted_pack=hosted_pack,
    )
