#!/usr/bin/env python3
"""
UniEngine - Official Anki 26.x Python Worker (JSON-RPC over stdio)

Single-threaded persistent worker holding an open anki.collection.Collection
with native FSRS enabled. Communicates via newline-delimited JSON on stdin/stdout.
"""

from __future__ import annotations

import argparse
import datetime
import json
import os
import re
import shutil
import signal
import sys
import time
from typing import Any, Dict, List, Optional, Tuple

# Import anki.collection before anki.scheduler.v3 to avoid circular import in Anki 26.x
import anki.buildinfo
import anki.collection as ac
from anki.collection import (
    Collection,
    DeckIdLimit,
    ExportAnkiPackageOptions,
    ImportAnkiPackageRequest,
)
from anki.scheduler.v3 import CardAnswer

DAY_SECS = 86400
DAY_MS = 86400 * 1000

BUILTIN_MODEL_ALIAS_TO_NAME: Dict[str, str] = {
    "basic": "Basic",
    "basic-reversed": "Basic (and reversed card)",
    "cloze": "Cloze",
}

BUILTIN_NAME_TO_ALIAS: Dict[str, str] = {
    v: k for k, v in BUILTIN_MODEL_ALIAS_TO_NAME.items()
}


class WorkerError(Exception):
    def __init__(self, kind: str, message: str) -> None:
        super().__init__(message)
        self.kind = kind
        self.message = message


def _now_ms() -> int:
    return int(time.time() * 1000)


def _today_int() -> int:
    now = datetime.datetime.now()
    return now.year * 10000 + now.month * 100 + now.day


def _start_of_today_ms() -> int:
    now = datetime.datetime.now()
    midnight = now.replace(hour=0, minute=0, second=0, microsecond=0)
    return int(midnight.timestamp() * 1000)


def _ms_to_date_str(ms: int) -> str:
    dt = datetime.datetime.fromtimestamp(ms / 1000.0)
    return dt.strftime("%Y-%m-%d")


def _clean_anki_text(text: str) -> str:
    # Strip Anki Unicode isolate markers U+2068 / U+2069 if present
    return text.replace("\u2068", "").replace("\u2069", "")


def _model_aliases(col: Collection) -> Dict[str, str]:
    raw = col.get_config("unianki_model_aliases")
    if not isinstance(raw, dict):
        return {}
    out: Dict[str, str] = {}
    for k, v in raw.items():
        if isinstance(k, str) and v is not None:
            out[k] = str(v)
    return out


def _save_model_aliases(col: Collection, aliases: Dict[str, str]) -> None:
    col.set_config("unianki_model_aliases", aliases)


def _canonical_model_id(model: Dict[str, Any], col: Optional[Collection] = None) -> str:
    name = model.get("name", "")
    if name in BUILTIN_NAME_TO_ALIAS:
        return BUILTIN_NAME_TO_ALIAS[name]
    mid_str = str(model["id"])
    if col is not None:
        aliases = _model_aliases(col)
        for alias_id, target_mid in aliases.items():
            if target_mid == mid_str:
                return alias_id
    return mid_str


def _resolve_model(col: Collection, model_id: str) -> Dict[str, Any]:
    if not model_id or not isinstance(model_id, str):
        raise WorkerError("invalid", "`modelId` 必填")
    target_name = BUILTIN_MODEL_ALIAS_TO_NAME.get(model_id)
    if target_name:
        model = col.models.by_name(target_name)
        if model:
            return model
    aliases = _model_aliases(col)
    mapped_mid = aliases.get(model_id)
    if mapped_mid:
        try:
            by_alias = col.models.get(int(mapped_mid))
            if by_alias:
                return by_alias
        except ValueError:
            pass
    by_name = col.models.by_name(model_id)
    if by_name:
        return by_name
    try:
        mid = int(model_id)
        by_id = col.models.get(mid)
        if by_id:
            return by_id
    except ValueError:
        pass
    raise WorkerError("invalid", f"笔记类型不存在: {model_id}")


def _model_to_dict(model: Dict[str, Any], col: Optional[Collection] = None) -> Dict[str, Any]:
    cid = _canonical_model_id(model, col)
    is_cloze = int(model.get("type", 0)) == 1
    field_names = [f["name"] for f in model.get("flds", [])]
    if cid == "cloze":
        field_names = ["Extra" if f == "Back Extra" else f for f in field_names]
    templates = [
        {
            "name": t.get("name", f"Card {idx + 1}"),
            "front": t.get("qfmt", ""),
            "back": t.get("afmt", ""),
        }
        for idx, t in enumerate(model.get("tmpls", []))
    ]
    return {
        "id": cid,
        "name": model.get("name", cid),
        "type": "cloze" if is_cloze else "standard",
        "fields": field_names,
        "templates": templates,
        "css": model.get("css", ""),
    }


def _resolve_existing_deck(col: Collection, deck_id_or_name: str) -> Optional[Dict[str, Any]]:
    if not deck_id_or_name or not isinstance(deck_id_or_name, str):
        return None
    if deck_id_or_name.strip().lower() == "default":
        return col.decks.get(1, default=False)
    try:
        did = int(deck_id_or_name)
        d = col.decks.get(did, default=False)
        if d:
            return d
    except ValueError:
        pass
    did_by_name = col.decks.id_for_name(deck_id_or_name)
    if did_by_name is not None:
        d = col.decks.get(did_by_name, default=False)
        if d:
            return d
    return None


def _deck_to_dict(col: Collection, deck: Dict[str, Any]) -> Dict[str, Any]:
    did = int(deck["id"])
    dconf = col.decks.config_dict_for_deck_id(did)
    new_limit = int(dconf.get("new", {}).get("perDay", 20))
    rev_limit = int(dconf.get("rev", {}).get("perDay", 200))
    retention = float(dconf.get("desiredRetention") or 0.9)
    mod_ms = int(deck.get("mod", 0) or 0) * 1000
    created_ms = did if did > 1_000_000_000_000 else (mod_ms or _now_ms())
    updated_ms = mod_ms or created_ms
    return {
        "id": str(did),
        "name": deck["name"],
        "dailyNewLimit": new_limit,
        "dailyReviewLimit": rev_limit,
        "desiredRetention": round(retention, 4),
        "createdAt": created_ms,
        "updatedAt": updated_ms,
    }


def _card_state_str(card: Any) -> str:
    t = int(card.type)
    if t == 0:
        return "new"
    if t == 1:
        return "learning"
    if t == 2:
        return "review"
    return "relearning"


def _card_due_ms(col: Collection, card: Any) -> int:
    t = int(card.type)
    if t == 0:
        return int(card.id)
    if t in (1, 3):
        return int(card.due) * 1000
    return int((col.crt + int(card.due) * DAY_SECS) * 1000)


def _card_to_dict(col: Collection, card: Any, is_cloze: bool = False) -> Dict[str, Any]:
    ms = card.memory_state
    stability = float(ms.stability) if ms is not None else 0.0
    difficulty = float(ms.difficulty) if ms is not None else 0.0
    ord_val = int(card.ord) + 1 if is_cloze else int(card.ord)
    out: Dict[str, Any] = {
        "id": str(card.id),
        "noteId": str(card.nid),
        "deckId": str(card.did),
        "ord": ord_val,
        "state": _card_state_str(card),
        "due": _card_due_ms(col, card),
        "intervalDays": int(card.ivl) if int(card.ivl) > 0 else 0,
        "stability": round(stability, 4),
        "difficulty": round(difficulty, 4),
        "reps": int(card.reps),
        "lapses": int(card.lapses),
        "suspended": int(card.queue) == -1,
        "flag": int(card.flags) & 0b111,
        "createdAt": int(card.id),
        "updatedAt": int(card.mod) * 1000,
    }
    if int(card.reps) > 0:
        last_id = col.db.scalar(
            "SELECT id FROM revlog WHERE cid = ? ORDER BY id DESC LIMIT 1",
            int(card.id),
        )
        if last_id is not None:
            out["lastReview"] = int(last_id)
    if int(card.queue) in (-2, -3):
        out["buriedUntil"] = _today_int()
    return out


def _raw_card_row(col: Collection, cid: int) -> Optional[Dict[str, Any]]:
    row = col.db.first(
        "SELECT id, nid, did, ord, mod, usn, type, queue, due, ivl, factor, reps, lapses, left, odue, odid, flags, data FROM cards WHERE id = ?",
        cid,
    )
    if not row:
        return None
    keys = [
        "id", "nid", "did", "ord", "mod", "usn", "type", "queue",
        "due", "ivl", "factor", "reps", "lapses", "left", "odue",
        "odid", "flags", "data",
    ]
    return dict(zip(keys, row))


def _note_to_dict(col: Collection, note: Any, deck_id_override: Optional[str] = None) -> Dict[str, Any]:
    model = note.note_type()
    cid = _canonical_model_id(model, col)
    cids = note.card_ids()
    deck_id = deck_id_override
    if not deck_id and cids:
        first_did = col.db.scalar("SELECT did FROM cards WHERE id = ?", cids[0])
        deck_id = str(first_did if first_did is not None else 1)
    if not deck_id:
        deck_id = "1"
    fields: Dict[str, str] = {}
    for k, v in note.items():
        if cid == "cloze" and k == "Back Extra":
            fields["Extra"] = v
        else:
            fields[k] = v
    return {
        "id": str(note.id),
        "modelId": cid,
        "deckId": deck_id,
        "fields": fields,
        "tags": list(note.tags),
        "createdAt": int(note.id),
        "updatedAt": int(note.mod) * 1000,
    }


def _augment_cloze_html(html: str, is_cloze: bool, side: str) -> str:
    if not is_cloze:
        return html
    cls = "cloze-blank" if side == "front" else "cloze-reveal"
    return re.sub(r'class="cloze"', f'class="cloze {cls}"', html)


def _render_card_sides(card: Any, is_cloze: bool) -> Tuple[str, str]:
    ro = card.render_output()
    front = _augment_cloze_html(ro.question_text or "", is_cloze, "front")
    back = _augment_cloze_html(ro.answer_text or "", is_cloze, "back")
    return front, back


def _scheduling_state_info(col: Collection, state: Any, now_ms: int) -> Tuple[str, int]:
    kind = state.WhichOneof("kind")
    if kind == "normal":
        norm = state.normal
        nkind = norm.WhichOneof("kind")
        if nkind == "new":
            return "new", now_ms
        if nkind == "learning":
            secs = int(norm.learning.scheduled_secs)
            return "learning", now_ms + secs * 1000
        if nkind == "relearning":
            secs = int(norm.relearning.review.scheduled_days) * DAY_SECS if norm.relearning.HasField("review") else int(norm.relearning.learning.scheduled_secs)
            return "relearning", now_ms + secs * 1000
        if nkind == "review":
            days = int(norm.review.scheduled_days)
            return "review", now_ms + days * DAY_MS
    elif kind == "filtered":
        filt = state.filtered
        if filt.HasField("rescheduling"):
            return _scheduling_state_info(col, filt.rescheduling.original_state, now_ms)
    return "review", now_ms + DAY_MS


def _build_previews(col: Collection, states: Any, now_ms: int) -> Dict[str, Dict[str, Any]]:
    labels = col.sched.describe_next_states(states)
    state_objs = [states.again, states.hard, states.good, states.easy]
    previews: Dict[str, Dict[str, Any]] = {}
    for idx in range(4):
        rating_key = str(idx + 1)
        interval_text = _clean_anki_text(labels[idx]) if idx < len(labels) else ""
        next_state, next_due = _scheduling_state_info(col, state_objs[idx], now_ms)
        previews[rating_key] = {
            "intervalText": interval_text,
            "nextDue": next_due,
            "nextState": next_state,
        }
    return previews


def _normalize_deck_name(raw_name: str) -> str:
    if not isinstance(raw_name, str) or not raw_name.strip():
        raise WorkerError("invalid", "`name` 必须为非空字符串")
    segments = [seg.strip() for seg in raw_name.strip().replace("\\", "::").split("::")]
    if any(not seg for seg in segments):
        raise WorkerError("invalid", "牌组名层级段不能为空（应为 A::B 形式，不允许 A::::B / ::A / A::）")
    return "::".join(segments)


def _update_deck_config(
    col: Collection,
    did: int,
    daily_new_limit: Optional[int],
    daily_review_limit: Optional[int],
    desired_retention: Optional[float],
) -> None:
    if daily_new_limit is None and daily_review_limit is None and desired_retention is None:
        return
    deck_dict = col.decks.get(did, default=False)
    if not deck_dict:
        return
    dconf = col.decks.config_dict_for_deck_id(did)
    # Isolate preset if using Default (id == 1) or shared by multiple decks
    conf_id = int(dconf["id"])
    using_ids = col.decks.decks_using_config(dconf)
    if conf_id == 1 or len(using_ids) > 1:
        new_conf_id = col.decks.add_config_returning_id(f"Preset-{did}", clone_from=dconf)
        col.decks.set_config_id_for_deck_dict(deck_dict, new_conf_id)
        dconf = col.decks.get_config(new_conf_id)
    if daily_new_limit is not None:
        dconf["new"]["perDay"] = max(0, int(daily_new_limit))
    if daily_review_limit is not None:
        dconf["rev"]["perDay"] = max(0, int(daily_review_limit))
    if desired_retention is not None:
        dconf["desiredRetention"] = min(0.99, max(0.7, float(desired_retention)))
    col.decks.update_config(dconf)


def _flatten_due_tree(node: Any, out: Dict[int, Dict[str, int]]) -> None:
    if getattr(node, "deck_id", 0):
        out[int(node.deck_id)] = {
            "newCount": int(node.new_count),
            "learningCount": int(node.learn_count),
            "dueCount": int(node.review_count),
            "totalCount": int(node.total_including_children),
        }
    for child in getattr(node, "children", []):
        _flatten_due_tree(child, out)


def _deck_summary(col: Collection, did: int) -> Dict[str, Any]:
    deck = col.decks.get(did, default=False)
    if not deck:
        raise WorkerError("not-found", f"牌组不存在: {did}")
    tree = col.sched.deck_due_tree()
    counts_by_id: Dict[int, Dict[str, int]] = {}
    if tree is not None:
        _flatten_due_tree(tree, counts_by_id)
    base = _deck_to_dict(col, deck)
    counts = counts_by_id.get(did, {"newCount": 0, "learningCount": 0, "dueCount": 0, "totalCount": 0})
    return {**base, **counts}


def _queue_item_dict(
    col: Collection,
    card: Any,
    states: Any,
    now_ms: int,
) -> Dict[str, Any]:
    note = card.note()
    model = note.note_type()
    is_cloze = int(model.get("type", 0)) == 1
    deck = col.decks.get(int(card.did))
    front, back = _render_card_sides(card, is_cloze)
    return {
        "card": _card_to_dict(col, card, is_cloze),
        "note": _note_to_dict(col, note, str(card.did)),
        "deck": _deck_to_dict(col, deck),
        "renderedFront": front,
        "renderedBack": back,
        "previews": _build_previews(col, states, now_ms),
    }


def _apply_note_fields(col: Collection, note: Any, model: Dict[str, Any], fields: Dict[str, Any]) -> None:
    cid = _canonical_model_id(model, col)
    model_field_names = [f["name"] for f in model.get("flds", [])]
    for fname in model_field_names:
        if fname in fields and fields[fname] is not None:
            note[fname] = str(fields[fname])
        elif cid == "cloze" and fname == "Back Extra" and "Extra" in fields and fields["Extra"] is not None:
            note[fname] = str(fields["Extra"])


class AnkiWorker:
    def __init__(self, col_path: str, ephemeral: bool = False) -> None:
        self.col_path = os.path.abspath(col_path)
        self.ephemeral = ephemeral
        os.makedirs(os.path.dirname(self.col_path), exist_ok=True)
        self.col = Collection(self.col_path)
        self.col.set_config("fsrs", True)
        self._closed = False

    def close(self) -> None:
        if not self._closed:
            self._closed = True
            try:
                self.col.close()
            finally:
                if self.ephemeral:
                    shutil.rmtree(os.path.dirname(self.col_path), ignore_errors=True)

    def handle(self, method: str, params: Dict[str, Any]) -> Any:
        fn = getattr(self, f"op_{method}", None)
        if fn is None:
            raise WorkerError("invalid", f"未知 Anki worker 方法: {method}")
        return fn(params or {})

    def op_ping(self, _p: Dict[str, Any]) -> Dict[str, Any]:
        return {"ok": True}

    def op_backendInfo(self, _p: Dict[str, Any]) -> Dict[str, Any]:
        return {
            "engine": "anki-native",
            "ankiVersion": str(anki.buildinfo.version),
            "collectionPath": self.col_path,
            "fsrsEnabled": bool(self.col.get_config("fsrs")),
            "deckCount": len(self.col.decks.all_names_and_ids()),
            "noteCount": int(self.col.note_count()),
            "cardCount": int(self.col.card_count()),
        }

    def op_listDecks(self, _p: Dict[str, Any]) -> List[Dict[str, Any]]:
        tree = self.col.sched.deck_due_tree()
        counts_by_id: Dict[int, Dict[str, int]] = {}
        if tree is not None:
            _flatten_due_tree(tree, counts_by_id)
        out: List[Dict[str, Any]] = []
        for entry in self.col.decks.all_names_and_ids():
            did = int(entry.id)
            deck = self.col.decks.get(did, default=False)
            if not deck:
                continue
            counts = counts_by_id.get(did, {"newCount": 0, "learningCount": 0, "dueCount": 0, "totalCount": 0})
            out.append({**_deck_to_dict(self.col, deck), **counts})
        return out

    def op_upsertDeck(self, p: Dict[str, Any]) -> Dict[str, Any]:
        name = _normalize_deck_name(p.get("name", ""))
        raw_id = p.get("id")
        daily_new = p.get("dailyNewLimit")
        daily_rev = p.get("dailyReviewLimit")
        desired_ret = p.get("desiredRetention")

        did: Optional[int] = None
        if isinstance(raw_id, str) and raw_id.strip():
            try:
                cand_id = int(raw_id)
                existing = self.col.decks.get(cand_id, default=False)
                if existing:
                    did = cand_id
                    if existing["name"] != name:
                        self.col.decks.rename(cand_id, name)
            except ValueError:
                pass

        if did is None:
            did = int(self.col.decks.id(name))

        _update_deck_config(
            self.col,
            did,
            int(daily_new) if daily_new is not None else None,
            int(daily_rev) if daily_rev is not None else None,
            float(desired_ret) if desired_ret is not None else None,
        )
        deck = self.col.decks.get(did)
        return _deck_to_dict(self.col, deck)

    def op_deleteDeck(self, p: Dict[str, Any]) -> Dict[str, Any]:
        raw_id = str(p.get("id", ""))
        deck = _resolve_existing_deck(self.col, raw_id)
        if not deck:
            return {"id": raw_id, "deleted": False, "removedNotes": 0, "removedCards": 0}
        did = int(deck["id"])
        if did == 1:
            raise WorkerError("invalid", "不能删除 Anki 默认牌组 (id=1)")
        subtree_ids = list(self.col.decks.deck_and_child_ids(did))
        placeholders = ",".join("?" for _ in subtree_ids)
        removed_cards = int(
            self.col.db.scalar(
                f"SELECT COUNT(*) FROM cards WHERE did IN ({placeholders})", *subtree_ids
            )
            or 0
        )
        removed_notes = int(
            self.col.db.scalar(
                f"SELECT COUNT(DISTINCT nid) FROM cards WHERE did IN ({placeholders}) "
                f"AND nid NOT IN (SELECT DISTINCT nid FROM cards WHERE did NOT IN ({placeholders}))",
                *(subtree_ids + subtree_ids),
            )
            or 0
        )
        self.col.decks.remove([did])
        return {
            "id": str(did),
            "deleted": True,
            "removedNotes": removed_notes,
            "removedCards": removed_cards,
        }

    def op_listModels(self, _p: Dict[str, Any]) -> List[Dict[str, Any]]:
        return [_model_to_dict(m, self.col) for m in self.col.models.all()]

    def op_upsertModel(self, p: Dict[str, Any]) -> Dict[str, Any]:
        raw_id = p.get("id")
        if raw_id is not None and not isinstance(raw_id, str):
            raise WorkerError("invalid", "`id` 必须为字符串")
        req_id = raw_id.strip() if isinstance(raw_id, str) and raw_id.strip() else None
        if req_id in BUILTIN_MODEL_ALIAS_TO_NAME:
            raise WorkerError("invalid", f"不能修改内置笔记类型: {req_id}")

        name_raw = p.get("name")
        if not isinstance(name_raw, str) or not name_raw.strip():
            raise WorkerError("invalid", "`name` 必须为非空字符串")
        name = name_raw.strip()

        model_type_str = p.get("type") or "standard"
        if model_type_str not in ("standard", "cloze"):
            raise WorkerError("invalid", "`type` 必须为 'standard' 或 'cloze'")
        target_type = 1 if model_type_str == "cloze" else 0

        raw_fields = p.get("fields")
        if not isinstance(raw_fields, list) or len(raw_fields) == 0:
            raise WorkerError("invalid", "`fields` 必须为非空字符串数组（至少 1 个字段）")
        fields: List[str] = []
        seen_fields = set()
        for f in raw_fields:
            if not isinstance(f, str) or not f.strip():
                raise WorkerError("invalid", "`fields` 元素必须为非空字符串")
            fn = f.strip()
            if fn in seen_fields:
                raise WorkerError("invalid", f"`fields` 包含重复字段名: {fn}")
            seen_fields.add(fn)
            fields.append(fn)

        raw_templates = p.get("templates")
        if not isinstance(raw_templates, list) or len(raw_templates) == 0:
            raise WorkerError("invalid", "`templates` 必须为非空数组（至少 1 个模板）")
        templates: List[Dict[str, str]] = []
        for idx, tpl in enumerate(raw_templates):
            if not isinstance(tpl, dict):
                raise WorkerError("invalid", "`templates` 元素必须为对象")
            front = tpl.get("front")
            back = tpl.get("back")
            if not isinstance(front, str) or not isinstance(back, str):
                raise WorkerError("invalid", "`templates` 每个元素必须包含字符串 front 和 back")
            tname_raw = tpl.get("name")
            tname = tname_raw.strip() if isinstance(tname_raw, str) and tname_raw.strip() else f"Card {idx + 1}"
            templates.append({"name": tname, "front": front, "back": back})

        css = p.get("css")
        if css is not None and not isinstance(css, str):
            raise WorkerError("invalid", "`css` 必须为字符串")

        aliases = _model_aliases(self.col)
        existing: Optional[Dict[str, Any]] = None
        if req_id:
            mapped_mid = aliases.get(req_id)
            if mapped_mid:
                try:
                    existing = self.col.models.get(int(mapped_mid))
                except ValueError:
                    existing = None
            if existing is None:
                try:
                    existing = self.col.models.get(int(req_id))
                except ValueError:
                    existing = None
        if existing is None and not req_id:
            cand = self.col.models.by_name(name)
            if cand is not None:
                if _canonical_model_id(cand, self.col) in BUILTIN_MODEL_ALIAS_TO_NAME:
                    raise WorkerError("invalid", f"不能覆盖内置笔记类型: {name}")
                existing = cand

        if existing is not None:
            if _canonical_model_id(existing, self.col) in BUILTIN_MODEL_ALIAS_TO_NAME:
                raise WorkerError("invalid", f"不能修改内置笔记类型: {existing.get('name')}")
            by_name = self.col.models.by_name(name)
            if by_name is not None and int(by_name["id"]) != int(existing["id"]):
                raise WorkerError("invalid", f"笔记类型名称已存在: {name}")
            existing_type = int(existing.get("type", 0))
            if existing_type != target_type:
                if int(self.col.models.use_count(existing)) > 0:
                    raise WorkerError("invalid", "已有笔记使用该笔记类型，无法更改 type (standard/cloze)")
                existing["type"] = target_type
            existing["name"] = name
            if css is not None:
                existing["css"] = css

            for fn in fields:
                if not any(f["name"] == fn for f in existing["flds"]):
                    self.col.models.add_field(existing, self.col.models.new_field(fn))
            for f in list(existing["flds"]):
                if f["name"] not in seen_fields:
                    self.col.models.remove_field(existing, f)
            for idx, fn in enumerate(fields):
                fld = next(x for x in existing["flds"] if x["name"] == fn)
                self.col.models.reposition_field(existing, fld, idx)

            while len(existing["tmpls"]) > len(templates):
                self.col.models.remove_template(existing, existing["tmpls"][-1])
            for idx, tpl_spec in enumerate(templates):
                if idx < len(existing["tmpls"]):
                    t = existing["tmpls"][idx]
                    t["name"] = tpl_spec["name"]
                    t["qfmt"] = tpl_spec["front"]
                    t["afmt"] = tpl_spec["back"]
                else:
                    t = self.col.models.new_template(tpl_spec["name"])
                    t["qfmt"] = tpl_spec["front"]
                    t["afmt"] = tpl_spec["back"]
                    self.col.models.add_template(existing, t)

            self.col.models.update_dict(existing)
            saved = self.col.models.get(int(existing["id"])) or existing
        else:
            if name in BUILTIN_NAME_TO_ALIAS or self.col.models.by_name(name) is not None:
                raise WorkerError("invalid", f"笔记类型名称已存在: {name}")
            m = self.col.models.new(name)
            m["type"] = target_type
            for fn in fields:
                self.col.models.add_field(m, self.col.models.new_field(fn))
            for tpl_spec in templates:
                t = self.col.models.new_template(tpl_spec["name"])
                t["qfmt"] = tpl_spec["front"]
                t["afmt"] = tpl_spec["back"]
                self.col.models.add_template(m, t)
            if css is not None:
                m["css"] = css
            self.col.models.add(m)
            saved = self.col.models.by_name(name) or self.col.models.get(int(m["id"])) or m

        if req_id:
            aliases[req_id] = str(saved["id"])
            _save_model_aliases(self.col, aliases)
        return _model_to_dict(saved, self.col)

    def op_deleteModel(self, p: Dict[str, Any]) -> Dict[str, Any]:
        raw_id = p.get("id")
        if not isinstance(raw_id, str) or not raw_id.strip():
            raise WorkerError("invalid", "`id` 必须为非空字符串")
        target_id = raw_id.strip()
        if target_id in BUILTIN_MODEL_ALIAS_TO_NAME:
            raise WorkerError("invalid", f"不能删除内置笔记类型: {target_id}")

        try:
            model = _resolve_model(self.col, target_id)
        except WorkerError:
            return {"id": target_id, "deleted": False}

        cid = _canonical_model_id(model, self.col)
        if cid in BUILTIN_MODEL_ALIAS_TO_NAME:
            raise WorkerError("invalid", f"不能删除内置笔记类型: {cid}")

        use_count = int(self.col.models.use_count(model))
        if use_count > 0:
            raise WorkerError("invalid", f"笔记类型正被 {use_count} 条笔记引用，无法删除")

        mid = int(model["id"])
        self.col.models.remove(mid)
        aliases = _model_aliases(self.col)
        next_aliases = {k: v for k, v in aliases.items() if k != target_id and v != str(mid)}
        if next_aliases != aliases:
            _save_model_aliases(self.col, next_aliases)
        return {"id": cid, "deleted": True}

    def op_listNoteDeckPairs(self, _p: Dict[str, Any]) -> List[Dict[str, Any]]:
        rows = self.col.db.all(
            """SELECT n.id, COALESCE(MIN(c.did), 1), n.tags
               FROM notes n
               LEFT JOIN cards c ON c.nid = n.id
               GROUP BY n.id
               ORDER BY n.id ASC"""
        )
        out: List[Dict[str, Any]] = []
        for nid, did, tags_str in rows:
            tags = [t for t in str(tags_str or "").split(" ") if t]
            out.append({"noteId": str(nid), "deckId": str(did), "tags": tags})
        return out

    def op_listCardStates(self, _p: Dict[str, Any]) -> List[Dict[str, Any]]:
        now_ms = _now_ms()
        rows = self.col.db.all("SELECT id, nid, did, type, queue, due FROM cards")
        out: List[Dict[str, Any]] = []
        for cid, nid, did, ctype, cqueue, cdue in rows:
            t = int(ctype)
            q = int(cqueue)
            if t == 0:
                state = "new"
                due_ms = int(cid)
            elif t in (1, 3):
                state = "learning" if t == 1 else "relearning"
                due_ms = int(cdue) * 1000
            else:
                state = "review"
                due_ms = int((self.col.crt + int(cdue) * DAY_SECS) * 1000)
            out.append({
                "id": str(cid),
                "noteId": str(nid),
                "deckId": str(did),
                "state": state,
                "suspended": q == -1,
                "buried": q in (-2, -3),
                "due": due_ms,
                "nowMs": now_ms,
            })
        return out

    def op_syncNoteLectureTags(self, p: Dict[str, Any]) -> Dict[str, Any]:
        items = p.get("items")
        if not isinstance(items, list):
            raise WorkerError("invalid", "`items` 必须为数组")
        updated = 0
        for item in items:
            if not isinstance(item, dict):
                continue
            raw_nid = item.get("noteId")
            lecture_tags = item.get("lectureTags") or []
            try:
                nid = int(raw_nid)
                note = self.col.get_note(nid)
            except Exception:
                continue
            base_tags = [t for t in note.tags if not str(t).startswith("lecture::")]
            merged = list(base_tags)
            seen = set(merged)
            for lt in lecture_tags:
                if isinstance(lt, str) and lt.strip() and lt.strip() not in seen:
                    seen.add(lt.strip())
                    merged.append(lt.strip())
            note.tags = merged
            self.col.update_note(note)
            updated += 1
        return {"updated": updated}

    def op_listCards(self, p: Dict[str, Any]) -> List[Dict[str, Any]]:
        limit = max(1, min(int(p.get("limit") or 200), 2000))
        query = (p.get("query") or "").strip()
        deck_id = p.get("deckId")
        note_ids_param = p.get("noteIds")
        exclude_note_ids_param = p.get("excludeNoteIds")

        allowed_nids: Optional[set] = None
        if note_ids_param is not None:
            allowed_nids = set()
            for raw in note_ids_param:
                try:
                    allowed_nids.add(int(raw))
                except (TypeError, ValueError):
                    pass
            if len(allowed_nids) == 0:
                return []

        excluded_nids: set = set()
        if exclude_note_ids_param:
            for raw in exclude_note_ids_param:
                try:
                    excluded_nids.add(int(raw))
                except (TypeError, ValueError):
                    pass

        # Support is:leech DSL cleanly (Anki tags leeches as `leech`)
        has_positive_due = bool(re.search(r"(?<![-\w])is:due\b", query, flags=re.IGNORECASE))
        translated = re.sub(
            r"(?<![-\w])is:leech\b",
            "(tag:leech OR prop:lapses>=8)",
            query,
            flags=re.IGNORECASE,
        )

        if deck_id:
            deck = _resolve_existing_deck(self.col, str(deck_id))
            if not deck:
                return []
            escaped = deck["name"].replace('"', '\\"')
            deck_filter = f'deck:"{escaped}"'
            translated = f"{deck_filter} ({translated})" if translated else deck_filter

        try:
            cids = self.col.find_cards(translated)
        except Exception as exc:
            raise WorkerError("invalid", f"无效检索式: {exc}")

        now_ms = _now_ms()
        rows: List[Dict[str, Any]] = []
        note_cache: Dict[int, Any] = {}
        deck_name_cache: Dict[int, str] = {}

        for cid in cids:
            card = self.col.get_card(cid)
            nid = int(card.nid)
            if allowed_nids is not None and nid not in allowed_nids:
                continue
            if nid in excluded_nids:
                continue
            note = note_cache.get(nid)
            if note is None:
                note = card.note()
                note_cache[nid] = note
            model = note.note_type()
            is_cloze = int(model.get("type", 0)) == 1
            card_dict = _card_to_dict(self.col, card, is_cloze)
            if has_positive_due and (card_dict["state"] == "new" or card_dict["due"] > now_ms):
                continue
            did = int(card.did)
            deck_name = deck_name_cache.get(did)
            if deck_name is None:
                deck_obj = self.col.decks.get(did, default=False)
                deck_name = deck_obj["name"] if deck_obj else ""
                deck_name_cache[did] = deck_name
            front, back = _render_card_sides(card, is_cloze)
            rows.append({
                "card": card_dict,
                "note": _note_to_dict(self.col, note, str(did)),
                "deckName": deck_name,
                "frontPreview": front,
                "backPreview": back,
            })
            if len(rows) >= limit:
                break
        return rows

    def op_upsertNote(self, p: Dict[str, Any]) -> Dict[str, Any]:
        model_id = p.get("modelId")
        deck_id_raw = p.get("deckId")
        fields = p.get("fields")
        if not isinstance(model_id, str) or not model_id:
            raise WorkerError("invalid", "`modelId` 必填")
        if not isinstance(fields, dict):
            raise WorkerError("invalid", "`fields` 必须为对象")

        model = _resolve_model(self.col, model_id)
        is_cloze = int(model.get("type", 0)) == 1
        tags = [str(t).strip() for t in (p.get("tags") or []) if isinstance(t, str) and t.strip()]

        raw_note_id = p.get("id")
        existing_note = None
        if isinstance(raw_note_id, str) and raw_note_id.strip():
            try:
                existing_note = self.col.get_note(int(raw_note_id))
            except Exception:
                existing_note = None

        explicit_deck = isinstance(deck_id_raw, str) and deck_id_raw.strip() != ""
        if explicit_deck:
            deck = _resolve_existing_deck(self.col, deck_id_raw.strip())
            if not deck:
                raise WorkerError("invalid", f"牌组不存在: {deck_id_raw}")
            did = int(deck["id"])
        elif existing_note is not None:
            existing_cids = existing_note.card_ids()
            first_did = (
                self.col.db.scalar("SELECT did FROM cards WHERE id = ?", existing_cids[0])
                if existing_cids
                else 1
            )
            did = int(first_did if first_did is not None else 1)
        else:
            did = 1

        if existing_note is not None:
            note = existing_note
            _apply_note_fields(self.col, note, note.note_type(), fields)
            note.tags = tags
            self.col.update_note(note)
            # Reconcile removed cloze/template cards via Anki empty-cards check
            empty = self.col.get_empty_cards()
            orphan_cids: List[int] = []
            for entry in getattr(empty, "notes", []):
                if int(entry.note_id) == int(note.id):
                    orphan_cids.extend(int(c) for c in entry.card_ids)
            if orphan_cids:
                self.col.remove_cards_and_orphaned_notes(orphan_cids)
            current_cids = note.card_ids()
            if current_cids and explicit_deck:
                self.col.set_deck(current_cids, did)
        else:
            note = self.col.new_note(model)
            _apply_note_fields(self.col, note, model, fields)
            note.tags = tags
            self.col.add_note(note, did)

        fresh_note = self.col.get_note(note.id)
        note_cards = fresh_note.cards()
        return {
            "note": _note_to_dict(self.col, fresh_note, str(did)),
            "cards": [_card_to_dict(self.col, c, is_cloze) for c in note_cards],
        }

    def op_deleteNotes(self, p: Dict[str, Any]) -> Dict[str, Any]:
        note_ids = p.get("noteIds")
        if not isinstance(note_ids, list):
            raise WorkerError("invalid", "`noteIds` 必须为字符串数组")
        int_ids: List[int] = []
        for raw in note_ids:
            try:
                nid = int(raw)
                # verify existence
                if self.col.db.scalar("SELECT 1 FROM notes WHERE id = ?", nid):
                    int_ids.append(nid)
            except (TypeError, ValueError):
                pass
        if not int_ids:
            return {"deleted": 0, "removedCards": 0}
        placeholders = ",".join("?" for _ in int_ids)
        removed_cards = int(
            self.col.db.scalar(
                f"SELECT COUNT(*) FROM cards WHERE nid IN ({placeholders})", *int_ids
            )
            or 0
        )
        self.col.remove_notes(int_ids)
        return {"deleted": len(int_ids), "removedCards": removed_cards}

    def op_getQueue(self, p: Dict[str, Any]) -> List[Dict[str, Any]]:
        limit = max(1, min(int(p.get("limit") or 50), 500))
        deck_id = p.get("deckId")
        note_ids_param = p.get("noteIds")
        allowed_nids: Optional[set] = None
        if note_ids_param is not None:
            allowed_nids = set()
            for raw in note_ids_param:
                try:
                    allowed_nids.add(int(raw))
                except (TypeError, ValueError):
                    pass
            if len(allowed_nids) == 0:
                return []

        now_ms = _now_ms()
        prev_selected = self.col.decks.selected()

        fetch_limit = (
            max(limit * 20, int(self.col.card_count()) + 10, 500)
            if allowed_nids is not None
            else limit
        )

        collected: List[Any] = []
        seen_cids = set()

        try:
            if deck_id:
                deck = _resolve_existing_deck(self.col, str(deck_id))
                if not deck:
                    return []
                self.col.decks.select(int(deck["id"]))
                qc = self.col.sched.get_queued_cards(fetch_limit=fetch_limit)
                for item in qc.cards:
                    if allowed_nids is not None and int(item.card.note_id) not in allowed_nids:
                        continue
                    if item.card.id not in seen_cids:
                        seen_cids.add(item.card.id)
                        collected.append(item)
                if len(collected) > limit:
                    collected = collected[:limit]
            else:
                tree = self.col.sched.deck_due_tree()
                top_nodes = list(tree.children) if tree else []
                for node in top_nodes:
                    if (node.new_count + node.learn_count + node.review_count) <= 0:
                        continue
                    self.col.decks.select(int(node.deck_id))
                    qc = self.col.sched.get_queued_cards(fetch_limit=fetch_limit)
                    for item in qc.cards:
                        if allowed_nids is not None and int(item.card.note_id) not in allowed_nids:
                            continue
                        if item.card.id not in seen_cids:
                            seen_cids.add(item.card.id)
                            collected.append(item)
                # Sort across decks: learning/relearning -> review -> new
                def sort_key(it: Any) -> Tuple[int, int, int]:
                    t = int(it.card.ctype)
                    prio = 0 if t in (1, 3) else (1 if t == 2 else 2)
                    return (prio, int(it.card.due), int(it.card.id))

                collected.sort(key=sort_key)
                collected = collected[:limit]
        finally:
            try:
                self.col.decks.select(prev_selected)
            except Exception:
                pass

        return [_queue_item_dict(self.col, self.col.get_card(item.card.id), item.states, now_ms) for item in collected]

    def op_answer(self, p: Dict[str, Any]) -> Dict[str, Any]:
        card_id_raw = p.get("cardId")
        rating = int(p.get("rating") or 0)
        if rating not in (1, 2, 3, 4):
            raise WorkerError("invalid", "`rating` 必须为 1-4")
        if not isinstance(card_id_raw, str) or not card_id_raw.strip():
            raise WorkerError("invalid", "`cardId` 必填")
        try:
            cid = int(card_id_raw)
            card_before = self.col.get_card(cid)
        except Exception:
            raise WorkerError("not-found", f"卡片不存在: {card_id_raw}")

        note = card_before.note()
        model = note.note_type()
        is_cloze = int(model.get("type", 0)) == 1
        state_before = _card_state_str(card_before)
        ms_before = card_before.memory_state
        stab_before = float(ms_before.stability) if ms_before is not None else 0.0
        last_rev_id = (
            self.col.db.scalar("SELECT id FROM revlog WHERE cid = ? ORDER BY id DESC LIMIT 1", cid)
            if int(card_before.reps) > 0
            else None
        )
        raw_pre_card = _raw_card_row(self.col, cid)
        pre_card_dict = _card_to_dict(self.col, card_before, is_cloze)

        states = self.col._backend.get_scheduling_states(cid)
        state_map = {1: states.again, 2: states.hard, 3: states.good, 4: states.easy}
        now_ms = _now_ms()
        elapsed_ms = max(0, int(p.get("elapsedMs") or (now_ms - int(last_rev_id) if last_rev_id else 0)))
        ca = CardAnswer(
            card_id=cid,
            current_state=states.current,
            new_state=state_map[rating],
            rating=rating,
            answered_at_millis=now_ms,
            milliseconds_taken=min(elapsed_ms, 600_000),
        )
        self.col.sched.answer_card(ca)

        card_after = self.col.get_card(cid)
        after_dict = _card_to_dict(self.col, card_after, is_cloze)
        ms_after = card_after.memory_state
        stab_after = float(ms_after.stability) if ms_after is not None else 0.0
        rev_id = self.col.db.scalar("SELECT id FROM revlog WHERE cid = ? ORDER BY id DESC LIMIT 1", cid)
        log_id = str(rev_id if rev_id is not None else now_ms)

        log_dict = {
            "id": log_id,
            "cardId": str(cid),
            "noteId": str(card_after.nid),
            "deckId": str(card_after.did),
            "rating": rating,
            "ts": int(rev_id) if rev_id is not None else now_ms,
            "stateBefore": state_before,
            "stateAfter": after_dict["state"],
            "stabilityBefore": round(stab_before, 4),
            "stabilityAfter": round(stab_after, 4),
            "intervalDays": after_dict["intervalDays"],
            "elapsedMs": elapsed_ms,
        }
        deck_summary = _deck_summary(self.col, int(card_after.did))
        next_items = self.op_getQueue({"deckId": str(card_after.did), "limit": 1})
        return {
            "card": after_dict,
            "log": log_dict,
            "deck": deck_summary,
            "next": next_items[0] if next_items else None,
            "preCard": pre_card_dict,
            "rawPreCard": raw_pre_card,
        }

    def op_undo(self, p: Dict[str, Any]) -> Dict[str, Any]:
        status = self.col.undo_status()
        while getattr(status, "undo", "") == "Select Deck":
            self.col.undo()
            status = self.col.undo_status()
        if getattr(status, "undo", "") == "Answer Card":
            target_card_id = p.get("expectedCardId")
            target_log_id = p.get("expectedLogId")
            self.col.undo()
            restored_card = None
            if target_card_id:
                try:
                    c = self.col.get_card(int(target_card_id))
                    is_cloze = int(c.note().note_type().get("type", 0)) == 1
                    restored_card = _card_to_dict(self.col, c, is_cloze)
                except Exception:
                    pass
            res: Dict[str, Any] = {"restored": True}
            if restored_card is not None:
                res["card"] = restored_card
            if target_log_id is not None:
                res["removedLogId"] = str(target_log_id)
            return res
        return {"restored": False}

    def op_restoreSnapshot(self, p: Dict[str, Any]) -> Dict[str, Any]:
        raw = p.get("rawCard")
        log_id = p.get("logId")
        if not isinstance(raw, dict) or "id" not in raw:
            return {"restored": False}
        cid = int(raw["id"])
        existing = self.col.db.scalar("SELECT 1 FROM cards WHERE id = ?", cid)
        if existing:
            self.col.db.execute(
                """UPDATE cards SET
                     nid = ?, did = ?, ord = ?, mod = ?, usn = ?, type = ?, queue = ?,
                     due = ?, ivl = ?, factor = ?, reps = ?, lapses = ?, left = ?,
                     odue = ?, odid = ?, flags = ?, data = ?
                   WHERE id = ?""",
                int(raw["nid"]),
                int(raw["did"]),
                int(raw["ord"]),
                int(raw["mod"]),
                int(raw["usn"]),
                int(raw["type"]),
                int(raw["queue"]),
                int(raw["due"]),
                int(raw["ivl"]),
                int(raw["factor"]),
                int(raw["reps"]),
                int(raw["lapses"]),
                int(raw["left"]),
                int(raw["odue"]),
                int(raw["odid"]),
                int(raw["flags"]),
                str(raw["data"]),
                cid,
            )
        if log_id is not None:
            try:
                self.col.db.execute("DELETE FROM revlog WHERE id = ?", int(log_id))
            except (TypeError, ValueError):
                pass
        c = self.col.get_card(cid)
        is_cloze = int(c.note().note_type().get("type", 0)) == 1
        return {
            "restored": True,
            "card": _card_to_dict(self.col, c, is_cloze),
            "removedLogId": str(log_id) if log_id is not None else None,
        }

    def op_setCardState(self, p: Dict[str, Any]) -> Dict[str, Any]:
        raw_ids = p.get("cardIds")
        if not isinstance(raw_ids, list) or len(raw_ids) == 0:
            raise WorkerError("invalid", "`cardIds` 必须为非空字符串数组")
        flag = p.get("flag")
        if flag is not None:
            if not isinstance(flag, int) or flag < 0 or flag > 7:
                raise WorkerError("invalid", "`flag` 必须为 0-7 整数")
        target_deck_id = p.get("deckId")
        target_did: Optional[int] = None
        if target_deck_id is not None:
            deck = _resolve_existing_deck(self.col, str(target_deck_id))
            if not deck:
                raise WorkerError("invalid", f"目标牌组不存在: {target_deck_id}")
            target_did = int(deck["id"])

        cids: List[int] = []
        for raw in raw_ids:
            try:
                cid = int(raw)
                if self.col.db.scalar("SELECT 1 FROM cards WHERE id = ?", cid):
                    cids.append(cid)
            except (TypeError, ValueError):
                pass

        if not cids:
            return {"updated": 0}

        if p.get("suspended") is True:
            self.col.sched.suspend_cards(cids)
        elif p.get("suspended") is False:
            self.col.sched.unsuspend_cards(cids)

        if p.get("buried") is True:
            self.col.sched.bury_cards(cids, manual=True)
        elif p.get("buried") is False:
            self.col.sched.unbury_cards(cids)

        if flag is not None:
            self.col.set_user_flag_for_cards(int(flag), cids)

        if target_did is not None:
            self.col.set_deck(cids, target_did)

        return {"updated": len(cids)}

    def op_stats(self, p: Dict[str, Any]) -> Dict[str, Any]:
        days = max(1, min(int(p.get("days") or 30), 365))
        deck_id = p.get("deckId")
        note_ids_param = p.get("noteIds")
        start_today = _start_of_today_ms()
        window_start = start_today - (days - 1) * DAY_MS

        allowed_dids: Optional[set] = None
        if deck_id:
            deck = _resolve_existing_deck(self.col, str(deck_id))
            if not deck:
                allowed_dids = set()
            else:
                allowed_dids = set(int(x) for x in self.col.decks.deck_and_child_ids(int(deck["id"])))

        allowed_nids: Optional[set] = None
        if note_ids_param is not None:
            allowed_nids = set()
            for raw in note_ids_param:
                try:
                    allowed_nids.add(int(raw))
                except (TypeError, ValueError):
                    pass

        filtered_mode = allowed_dids is not None or allowed_nids is not None
        allowed_cids: Optional[set] = None
        if filtered_mode:
            allowed_cids = set()
            for cid, nid, did in self.col.db.all("SELECT id, nid, did FROM cards"):
                if allowed_dids is not None and int(did) not in allowed_dids:
                    continue
                if allowed_nids is not None and int(nid) not in allowed_nids:
                    continue
                allowed_cids.add(int(cid))

        rows = self.col.db.all(
            "SELECT id, cid, ease FROM revlog WHERE id >= ? ORDER BY id ASC",
            window_start,
        )
        today_reviewed = 0
        window_total = 0
        window_correct = 0
        per_day: Dict[str, int] = {}
        for rev_id, cid, ease in rows:
            if allowed_cids is not None and int(cid) not in allowed_cids:
                continue
            ts = int(rev_id)
            if ts >= start_today:
                today_reviewed += 1
            window_total += 1
            if int(ease) > 1:
                window_correct += 1
            key = _ms_to_date_str(ts)
            per_day[key] = per_day.get(key, 0) + 1

        breakdown = {
            "new": 0,
            "learning": 0,
            "review": 0,
            "suspended": 0,
            "buried": 0,
            "total": 0,
        }
        for cid, ctype, cqueue in self.col.db.all("SELECT id, type, queue FROM cards"):
            if allowed_cids is not None and int(cid) not in allowed_cids:
                continue
            breakdown["total"] += 1
            q = int(cqueue)
            t = int(ctype)
            if q == -1:
                breakdown["suspended"] += 1
            elif q in (-2, -3):
                breakdown["buried"] += 1
            elif t == 0:
                breakdown["new"] += 1
            elif t in (1, 3):
                breakdown["learning"] += 1
            else:
                breakdown["review"] += 1

        heatmap = []
        for i in range(days - 1, -1, -1):
            key = _ms_to_date_str(start_today - i * DAY_MS)
            heatmap.append({"date": key, "count": per_day.get(key, 0)})

        retention = 0.0 if window_total == 0 else round((window_correct / window_total) * 1000) / 10
        return {
            "todayReviewed": today_reviewed,
            "retention": retention,
            "breakdown": breakdown,
            "heatmap": heatmap,
        }

    def op_previewNote(self, p: Dict[str, Any]) -> Dict[str, Any]:
        model_id = p.get("modelId")
        fields = p.get("fields") or {}
        if not isinstance(model_id, str) or not model_id:
            raise WorkerError("invalid", "`modelId` 必填")
        model = _resolve_model(self.col, model_id)
        is_cloze = int(model.get("type", 0)) == 1
        note = self.col.new_note(model)
        _apply_note_fields(self.col, note, model, fields)

        if is_cloze:
            ords = sorted(set(note.cloze_numbers_in_fields()))
            if not ords:
                ords = [1]
            req_ord = int(p.get("ord") or ords[0])
            ord_idx = max(0, req_ord - 1)
        else:
            ords = list(range(len(model.get("tmpls", [])))) or [0]
            ord_idx = max(0, int(p.get("ord") or ords[0]))

        ec = note.ephemeral_card(ord_idx)
        front, back = _render_card_sides(ec, is_cloze)
        return {"front": front, "back": back, "ords": ords}

    def op_seedDemo(self, _p: Dict[str, Any]) -> Dict[str, Any]:
        if self.col.note_count() > 0:
            return {"seeded": False, "addedDecks": 0, "addedNotes": 0, "addedCards": 0}

        now_sec = int(time.time())
        now_ms = now_sec * 1000

        decks_spec = [
            ("demo-cs", "核心概念::计算机"),
            ("demo-en", "英语::高频词"),
            ("demo-math", "数学::公式推导"),
        ]
        deck_ids: Dict[str, int] = {}
        for key, name in decks_spec:
            did = int(self.col.decks.id(name))
            _update_deck_config(self.col, did, 20, 100, 0.9)
            deck_ids[key] = did

        notes_spec = [
            (
                "demo-cs",
                "basic",
                {
                    "Front": "什么是图灵测试？",
                    "Back": "由 Alan Turing 于 1950 年提出的智能判据：若人类提问者在对话中无法区分对方是人还是机器，则认为该机器具备智能。",
                },
                ["计算机", "ai"],
                None,
            ),
            (
                "demo-cs",
                "basic-reversed",
                {
                    "Front": "HTTP 与 HTTPS 的核心区别？",
                    "Back": "HTTPS = HTTP + TLS 加密层（默认端口 443），提供机密性、完整性与服务器身份认证。",
                },
                ["计算机", "网络"],
                "review_due",
            ),
            (
                "demo-cs",
                "cloze",
                {
                    "Text": "CPU 经典五级流水线：{{c1::取指 IF}}、{{c2::译码 ID}}、{{c3::执行 EX}}、{{c4::访存 MEM}}、{{c5::写回 WB}}。",
                    "Extra": "超标量与乱序执行可进一步提升指令级并行（ILP）。",
                },
                ["计算机", "体系结构"],
                "learning_due",
            ),
            (
                "demo-cs",
                "basic",
                {
                    "Front": "下面 TypeScript 代码的输出是什么？",
                    "Back": "const x = [1, 2, 3].map(n => n * 2); // [2, 4, 6]",
                },
                ["计算机", "编程"],
                "flag1",
            ),
            (
                "demo-en",
                "basic-reversed",
                {
                    "Front": "abandon",
                    "Back": "v. 放弃、抛弃；放纵",
                },
                ["英语", "词汇"],
                "review_due_0",
            ),
            (
                "demo-en",
                "cloze",
                {
                    "Text": "The manager {{c1::complimented::称赞}} her on the brilliant presentation, and the plan was {{c2::approved::批准}} unanimously.",
                    "Extra": "compliment 称赞；unanimously 全体一致地。",
                },
                ["英语", "词汇"],
                None,
            ),
            (
                "demo-math",
                "cloze",
                {
                    "Text": "欧拉恒等式 $e^{i\\pi} + 1 = 0$ 的关键是 {{c1::$e^{i\\pi} = \\cos\\pi + i\\sin\\pi = -1$::指数展开}}。",
                    "Extra": "由欧拉公式令 theta = pi 直接得出。",
                },
                ["数学", "公式"],
                None,
            ),
            (
                "demo-math",
                "basic",
                {
                    "Front": "写出 e^x 在 x=0 处的泰勒展开",
                    "Back": "e^x = sum_{n=0}^{inf} x^n / n!",
                },
                ["数学", "公式"],
                "review_due_0",
            ),
        ]

        added_notes = 0
        added_cards = 0
        for dkey, model_alias, fields, tags, sched_hint in notes_spec:
            model = _resolve_model(self.col, model_alias)
            note = self.col.new_note(model)
            _apply_note_fields(self.col, note, model, fields)
            note.tags = tags
            self.col.add_note(note, deck_ids[dkey])
            added_notes += 1
            cards = self.col.get_note(note.id).cards()
            added_cards += len(cards)
            if sched_hint == "learning_due" and cards:
                c = cards[0]
                c.type = 1
                c.queue = 1
                c.due = now_sec - 120
                c.left = 1001
                c.reps = 1
                self.col.update_card(c)
            elif sched_hint == "review_due" and len(cards) > 1:
                c = cards[1]
                c.type = 2
                c.queue = 2
                c.due = self.col.sched.today
                c.ivl = 3
                c.reps = 2
                c.factor = 2500
                self.col.update_card(c)
            elif sched_hint == "review_due_0" and cards:
                c = cards[0]
                c.type = 2
                c.queue = 2
                c.due = self.col.sched.today
                c.ivl = 4
                c.reps = 3
                c.factor = 2500
                self.col.update_card(c)
            elif sched_hint == "flag1" and cards:
                self.col.set_user_flag_for_cards(1, [cards[0].id])

        return {
            "seeded": True,
            "addedDecks": len(decks_spec),
            "addedNotes": added_notes,
            "addedCards": added_cards,
        }

    def op_importApkg(self, p: Dict[str, Any]) -> Dict[str, Any]:
        file_path = p.get("filePath")
        if not isinstance(file_path, str) or not file_path.strip():
            raise WorkerError("invalid", "`filePath` 必填")
        abs_path = os.path.abspath(file_path)
        if not os.path.exists(abs_path):
            raise WorkerError("not-found", f"apkg 文件不存在: {file_path}")
        before_notes = int(self.col.note_count())
        before_cards = int(self.col.card_count())
        res = self.col.import_anki_package(ImportAnkiPackageRequest(package_path=abs_path))
        after_notes = int(self.col.note_count())
        after_cards = int(self.col.card_count())
        log = res.log
        return {
            "filePath": abs_path,
            "notesFound": int(getattr(log, "found_notes", 0)),
            "notesAdded": max(0, after_notes - before_notes),
            "notesUpdated": len(getattr(log, "updated", [])),
            "cardsAdded": max(0, after_cards - before_cards),
            "totalNotes": after_notes,
            "totalCards": after_cards,
        }

    def op_exportApkg(self, p: Dict[str, Any]) -> Dict[str, Any]:
        out_path = p.get("outPath")
        if not isinstance(out_path, str) or not out_path.strip():
            raise WorkerError("invalid", "`outPath` 必填")
        abs_out = os.path.abspath(out_path)
        os.makedirs(os.path.dirname(abs_out), exist_ok=True)
        include_scheduling = bool(p.get("includeScheduling", True))
        include_media = bool(p.get("includeMedia", False))
        deck_id = p.get("deckId")
        limit = None
        if deck_id is not None and str(deck_id).strip():
            deck = _resolve_existing_deck(self.col, str(deck_id))
            if not deck:
                raise WorkerError("not-found", f"牌组不存在: {deck_id}")
            limit = DeckIdLimit(int(deck["id"]))
        opts = ExportAnkiPackageOptions(
            with_scheduling=include_scheduling,
            with_media=include_media,
            legacy=False,
        )
        self.col.export_anki_package(out_path=abs_out, options=opts, limit=limit)
        size_bytes = os.path.getsize(abs_out) if os.path.exists(abs_out) else 0
        return {
            "outPath": abs_out,
            "deckId": str(deck_id) if deck_id else None,
            "includeScheduling": include_scheduling,
            "includeMedia": include_media,
            "sizeBytes": int(size_bytes),
        }

    def op_optimizeFsrs(self, p: Dict[str, Any]) -> Dict[str, Any]:
        self.col.set_config("fsrs", True)
        deck_id = p.get("deckId")
        did = 1
        search = ""
        if deck_id:
            deck = _resolve_existing_deck(self.col, str(deck_id))
            if not deck:
                raise WorkerError("not-found", f"牌组不存在: {deck_id}")
            did = int(deck["id"])
            escaped = deck["name"].replace('"', '\\"')
            search = f'deck:"{escaped}"'
        dconf = self.col.decks.config_dict_for_deck_id(did)
        current_params = list(dconf.get("fsrsParams6") or dconf.get("fsrsParams5") or dconf.get("fsrsWeights") or [])
        num_relearn = len(dconf.get("lapse", {}).get("delays", [10.0]))
        try:
            resp = self.col._backend.compute_fsrs_params(
                search=search,
                current_params=current_params,
                ignore_revlogs_before_ms=0,
                num_of_relearning_steps=num_relearn,
                health_check=bool(p.get("healthCheck", False)),
            )
            params_list = [float(x) for x in getattr(resp, "params", [])]
            if params_list:
                dconf["fsrsParams6"] = params_list
                self.col.decks.update_config(dconf)
                return {
                    "ok": True,
                    "fsrsEnabled": True,
                    "optimized": True,
                    "parameters": params_list,
                    "logLoss": float(getattr(resp, "log_loss", 0.0)),
                    "rmse": float(getattr(resp, "rmse", 0.0)),
                    "message": "FSRS parameters optimized from review history.",
                }
            return {
                "ok": True,
                "fsrsEnabled": True,
                "optimized": False,
                "parameters": current_params,
                "message": "FSRS enabled; insufficient review logs to compute custom weights (using defaults).",
            }
        except Exception as exc:
            return {
                "ok": True,
                "fsrsEnabled": True,
                "optimized": False,
                "parameters": current_params,
                "message": f"FSRS enabled; optimization skipped: {exc}",
            }

    def op_migrateBatch(self, p: Dict[str, Any]) -> Dict[str, Any]:
        decks = p.get("decks") or []
        notes = p.get("notes") or []
        cards = p.get("cards") or []
        revlog = p.get("revlog") or []

        deck_id_map: Dict[str, str] = {}
        note_id_map: Dict[str, str] = {}
        card_id_map: Dict[str, str] = {}

        for d in decks:
            name = _normalize_deck_name(d.get("name") or "Imported")
            did = int(self.col.decks.id(name))
            _update_deck_config(
                self.col,
                did,
                d.get("dailyNewLimit"),
                d.get("dailyReviewLimit"),
                d.get("desiredRetention"),
            )
            deck_id_map[str(d["id"])] = str(did)

        cards_by_note: Dict[str, List[Dict[str, Any]]] = {}
        for c in cards:
            cards_by_note.setdefault(str(c.get("noteId", "")), []).append(c)

        imported_notes = 0
        imported_cards = 0
        for n in notes:
            old_nid = str(n.get("id", ""))
            model = _resolve_model(self.col, str(n.get("modelId") or "basic"))
            is_cloze = int(model.get("type", 0)) == 1
            mapped_did = deck_id_map.get(str(n.get("deckId", "")))
            did = int(mapped_did) if mapped_did else 1
            note_obj = self.col.new_note(model)
            _apply_note_fields(self.col, note_obj, model, n.get("fields") or {})
            note_obj.tags = [str(t) for t in (n.get("tags") or []) if isinstance(t, str) and t.strip()]
            self.col.add_note(note_obj, did)
            imported_notes += 1
            note_id_map[old_nid] = str(note_obj.id)

            new_cards = self.col.get_note(note_obj.id).cards()
            old_cards = cards_by_note.get(old_nid, [])
            for nc in new_cards:
                imported_cards += 1
                match_ord = int(nc.ord) + 1 if is_cloze else int(nc.ord)
                matched = next((oc for oc in old_cards if int(oc.get("ord", -1)) == match_ord), None)
                if matched:
                    card_id_map[str(matched["id"])] = str(nc.id)
                    state_str = matched.get("state", "new")
                    if state_str == "review":
                        nc.type = 2
                        nc.queue = 2
                        ivl = max(1, int(matched.get("intervalDays") or 1))
                        nc.ivl = ivl
                        due_ms = int(matched.get("due") or _now_ms())
                        nc.due = max(0, int((due_ms / 1000 - self.col.crt) // DAY_SECS))
                    elif state_str in ("learning", "relearning"):
                        nc.type = 1 if state_str == "learning" else 3
                        nc.queue = 1
                        nc.due = int(int(matched.get("due") or _now_ms()) // 1000)
                    nc.reps = int(matched.get("reps") or 0)
                    nc.lapses = int(matched.get("lapses") or 0)
                    if matched.get("suspended"):
                        nc.queue = -1
                    self.col.update_card(nc)
                    flag_val = int(matched.get("flag") or 0)
                    if flag_val > 0:
                        self.col.set_user_flag_for_cards(flag_val, [nc.id])

        imported_revlog = 0
        for r in revlog:
            new_cid_str = card_id_map.get(str(r.get("cardId", "")))
            if not new_cid_str:
                continue
            rev_id = int(r.get("ts") or _now_ms())
            while self.col.db.scalar("SELECT 1 FROM revlog WHERE id = ?", rev_id):
                rev_id += 1
            ease = max(1, min(4, int(r.get("rating") or 3)))
            ivl = int(r.get("intervalDays") or 0)
            elapsed = int(r.get("elapsedMs") or 0)
            self.col.db.execute(
                "INSERT INTO revlog (id, cid, usn, ease, ivl, lastIvl, factor, time, type) VALUES (?, ?, 0, ?, ?, 0, 2500, ?, 0)",
                rev_id,
                int(new_cid_str),
                ease,
                ivl,
                elapsed,
            )
            imported_revlog += 1

        return {
            "importedDecks": len(deck_id_map),
            "importedNotes": imported_notes,
            "importedCards": imported_cards,
            "importedRevlog": imported_revlog,
            "deckIdMap": deck_id_map,
            "noteIdMap": note_id_map,
            "cardIdMap": card_id_map,
        }


def main() -> None:
    parser = argparse.ArgumentParser(description="UniEngine Anki 26.x worker")
    parser.add_argument("--col", required=True, help="Path to collection.anki2")
    parser.add_argument("--ephemeral", action="store_true", help="Remove temp directory on shutdown")
    args = parser.parse_args()

    worker = AnkiWorker(args.col, ephemeral=args.ephemeral)

    def _handle_signal(_signum: int, _frame: Any) -> None:
        worker.close()
        sys.exit(0)

    signal.signal(signal.SIGTERM, _handle_signal)
    signal.signal(signal.SIGINT, _handle_signal)

    try:
        for raw_line in sys.stdin:
            line = raw_line.strip()
            if not line:
                continue
            req_id: Any = None
            try:
                req = json.loads(line)
                req_id = req.get("id")
                method = req.get("method", "")
                params = req.get("params") or {}
                if method == "shutdown":
                    worker.close()
                    sys.stdout.write(json.dumps({"id": req_id, "ok": True, "result": {"closed": True}}, ensure_ascii=False) + "\n")
                    sys.stdout.flush()
                    break
                result = worker.handle(method, params)
                sys.stdout.write(json.dumps({"id": req_id, "ok": True, "result": result}, ensure_ascii=False) + "\n")
                sys.stdout.flush()
            except WorkerError as we:
                sys.stdout.write(
                    json.dumps(
                        {"id": req_id, "ok": False, "error": {"kind": we.kind, "message": we.message}},
                        ensure_ascii=False,
                    )
                    + "\n"
                )
                sys.stdout.flush()
            except Exception as exc:
                sys.stdout.write(
                    json.dumps(
                        {"id": req_id, "ok": False, "error": {"kind": "internal", "message": str(exc)}},
                        ensure_ascii=False,
                    )
                    + "\n"
                )
                sys.stdout.flush()
    finally:
        worker.close()


if __name__ == "__main__":
    main()
