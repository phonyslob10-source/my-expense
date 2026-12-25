from __future__ import annotations

import base64
import csv
import hashlib
import hmac
import io
import json
import mimetypes
import re
import time
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any, Optional
from urllib.parse import quote

from fastapi import Body, FastAPI, Header, HTTPException, Query, Request
from fastapi.responses import Response
from pydantic import BaseModel, Field
from workers import asgi

APP_VERSION = "2.0.0-cloudflare"
TOKEN_TTL_SECONDS = 30 * 24 * 60 * 60

app = FastAPI(title="我的记账", version=APP_VERSION)


class TransactionIn(BaseModel):
    id: Optional[str] = None
    project: str = Field(min_length=1, max_length=200)
    date: str
    member: str = Field(min_length=1, max_length=100)
    to_member: Optional[str] = Field(default=None, max_length=100)
    type: str = "expense"
    category1: Optional[str] = None
    category2: Optional[str] = None
    amount_cents: int = Field(ge=0)
    note: Optional[str] = Field(default=None, max_length=1000)
    created_at: Optional[str] = None
    updated_at: Optional[str] = None
    device_id: Optional[str] = None
    is_deleted: bool = False


class CategoryIn(BaseModel):
    id: Optional[str] = None
    type: str
    name: str = Field(min_length=1, max_length=100)
    sort_order: int = 0
    is_active: bool = True


class MemberIn(BaseModel):
    id: Optional[str] = None
    name: str = Field(min_length=1, max_length=100)
    sort_order: int = 0
    is_active: bool = True


class BudgetIn(BaseModel):
    id: Optional[str] = None
    scope_type: str
    scope_key: str = Field(min_length=1, max_length=100)
    amount_cents: int = Field(ge=0)
    updated_at: Optional[str] = None


class MonthNoteIn(BaseModel):
    note: str = ""


class AppSettingsIn(BaseModel):
    joint_split_jerry: int = 5
    joint_split_flora: int = 4
    pf_monthly_jerry_cents: int = 192000
    pf_monthly_flora_cents: int = 432000
    pf_start_month_jerry: str = "2026-07"
    pf_start_month_flora: str = "2026-08"
    pf_auto_enabled: bool = True


class AssetEntryIn(BaseModel):
    member: str
    kind: str = "asset"
    name: str
    month: Optional[str] = None
    amount_cents: int
    include_in_savings: bool = False


class AssetEntryPatch(BaseModel):
    member: Optional[str] = None
    name: Optional[str] = None
    amount_cents: Optional[int] = None
    include_in_savings: Optional[bool] = None


class SyncRequest(BaseModel):
    device_id: str
    changes: list[TransactionIn] = []
    budget_changes: list[BudgetIn] = []


class AdminLogin(BaseModel):
    password: str


class UserLogin(BaseModel):
    member: str
    password: str


class ApprovalDecision(BaseModel):
    note: Optional[str] = None


class BatchApprovalDecision(BaseModel):
    ids: list[str]
    decision: str
    note: Optional[str] = None


def env_of(request: Request) -> Any:
    return request.scope["env"]


def setting(request: Request, name: str, default: str = "") -> str:
    env = env_of(request)
    value = getattr(env, name, None)
    return str(value) if value is not None else default


def db_of(request: Request) -> Any:
    db = getattr(env_of(request), "DB", None)
    if db is None:
        raise HTTPException(500, "D1 数据库绑定未配置")
    return db


async def raw_rows(db: Any, sql: str, params: tuple[Any, ...] = ()) -> list[dict[str, Any]]:
    stmt = db.prepare(sql)
    if params:
        stmt = stmt.bind(*params)
    raw = await stmt.raw(columnNames=True)
    rows = list(raw)
    if not rows:
        return []
    names = [str(v) for v in list(rows[0])]
    return [dict(zip(names, list(row))) for row in rows[1:]]


async def first_row(db: Any, sql: str, params: tuple[Any, ...] = ()) -> Optional[dict[str, Any]]:
    rows = await raw_rows(db, sql, params)
    return rows[0] if rows else None


async def run_sql(db: Any, sql: str, params: tuple[Any, ...] = ()) -> Any:
    stmt = db.prepare(sql)
    if params:
        stmt = stmt.bind(*params)
    return await stmt.run()


def row_tx(row: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": row["id"],
        "project": row["project"],
        "date": row["date"],
        "member": row["member"],
        "to_member": row.get("to_member"),
        "type": row["type"],
        "category1": row.get("category1"),
        "category2": row.get("category2"),
        "amount_cents": int(row["amount_cents"]),
        "note": row.get("note"),
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
        "device_id": row["device_id"],
        "is_deleted": bool(row["is_deleted"]),
    }


def row_category(row: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": row["id"],
        "type": row["type"],
        "name": row["name"],
        "sort_order": int(row["sort_order"]),
        "is_active": bool(row["is_active"]),
        "updated_at": row["updated_at"],
    }


def row_member(row: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": row["id"],
        "name": row["name"],
        "sort_order": int(row["sort_order"]),
        "is_active": bool(row["is_active"]),
        "updated_at": row["updated_at"],
    }


def row_budget(row: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": row["id"],
        "scope_type": row["scope_type"],
        "scope_key": row["scope_key"],
        "amount_cents": int(row["amount_cents"]),
        "updated_at": row["updated_at"],
    }


def row_approval(row: dict[str, Any]) -> dict[str, Any]:
    payload = None
    before = None
    if row.get("payload_json"):
        try:
            payload = json.loads(row["payload_json"])
        except Exception:
            payload = None
    if row.get("before_json"):
        try:
            before = json.loads(row["before_json"])
        except Exception:
            before = None
    return {
        "id": row["id"],
        "action": row["action"],
        "target_tx_id": row["target_tx_id"],
        "payload": payload,
        "before": before,
        "requested_by": row["requested_by"],
        "approver": row["approver"],
        "status": row["status"],
        "reason": row.get("reason"),
        "decision_note": row.get("decision_note"),
        "created_at": row["created_at"],
        "decided_at": row.get("decided_at"),
        "decided_by": row.get("decided_by"),
    }


def is_joint_member(name: Optional[str]) -> bool:
    if not name:
        return False
    norm = name.replace(" ", "").lower()
    return norm in ("jerry&flora", "flora&jerry")


def tx_involves_joint(member: Optional[str], to_member: Optional[str]) -> bool:
    return is_joint_member(member) or is_joint_member(to_member)


def partner_of(member: str) -> str:
    return "Flora" if member == "Jerry" else "Jerry"


def configured_user_passwords(request: Request) -> dict[str, str]:
    pw_map: dict[str, str] = {}
    jerry_pw = setting(request, "JERRY_PASSWORD")
    flora_pw = setting(request, "FLORA_PASSWORD")
    if jerry_pw:
        pw_map["Jerry"] = jerry_pw
    if flora_pw:
        pw_map["Flora"] = flora_pw
    return pw_map


def user_auth_enabled(request: Request) -> bool:
    return bool(configured_user_passwords(request))


def user_token_secret(request: Request) -> str:
    secret = setting(request, "USER_TOKEN_SECRET") or setting(request, "ADMIN_TOKEN_SECRET")
    if not secret:
        raise HTTPException(503, "身份 Token 密钥尚未配置")
    return secret


def make_user_token(request: Request, member: str) -> str:
    now = int(time.time())
    body_b64 = base64.urlsafe_b64encode(json.dumps({"m": member, "t": now}).encode()).decode().rstrip("=")
    sig = hmac.new(user_token_secret(request).encode(), body_b64.encode(), hashlib.sha256).digest()
    return f"{body_b64}.{base64.urlsafe_b64encode(sig).decode().rstrip('=')}"


def verify_user_token(request: Request, token: Optional[str]) -> Optional[str]:
    if not token:
        return None
    try:
        body_b64, signature = token.strip().split(".", 1)
        expected = hmac.new(user_token_secret(request).encode(), body_b64.encode(), hashlib.sha256).digest()
        actual = base64.urlsafe_b64decode(signature + "=" * (-len(signature) % 4))
        if not hmac.compare_digest(actual, expected):
            return None
        data = json.loads(base64.urlsafe_b64decode(body_b64 + "=" * (-len(body_b64) % 4)).decode())
        member = str(data.get("m", ""))
        ts = int(data.get("t", 0))
    except Exception:
        return None
    if member not in ("Jerry", "Flora"):
        return None
    if ts < int(time.time()) - TOKEN_TTL_SECONDS or ts > int(time.time()) + 60:
        return None
    return member


def is_admin_authorized(request: Request, authorization: Optional[str] = None) -> bool:
    try:
        verify_admin(request, authorization)
        return True
    except HTTPException:
        return False


def build_proposed_tx_dict(payload: TransactionIn, fallback_device: str, existing: Optional[dict[str, Any]] = None) -> dict[str, Any]:
    typ = payload.type or (existing["type"] if existing else "expense")
    if typ not in ("expense", "income", "transfer"):
        raise HTTPException(400, "无效的交易类型")
    to_member = payload.to_member.strip() if payload.to_member else None
    cat1 = payload.category1
    cat2 = payload.category2
    if typ == "transfer":
        if not to_member or to_member == payload.member:
            raise HTTPException(400, "转账必须选择不同的转入账户")
        cat1 = None
        cat2 = None
    else:
        to_member = None
    now = utc_now()
    return {
        "id": payload.id or (existing["id"] if existing else str(uuid.uuid4())),
        "project": payload.project.strip(),
        "date": payload.date,
        "member": payload.member.strip(),
        "to_member": to_member,
        "type": typ,
        "category1": cat1,
        "category2": cat2,
        "amount_cents": int(payload.amount_cents),
        "note": payload.note,
        "created_at": payload.created_at or (existing["created_at"] if existing else now),
        "updated_at": payload.updated_at or now,
        "device_id": payload.device_id or (existing["device_id"] if existing else fallback_device),
        "is_deleted": bool(payload.is_deleted),
    }


async def queue_approval_request(
    db: Any,
    action: str,
    target_tx_id: str,
    payload_dict: Optional[dict[str, Any]],
    before_dict: Optional[dict[str, Any]],
    requested_by: str,
    reason: Optional[str] = None,
) -> dict[str, Any]:
    approver = partner_of(requested_by)
    now = utc_now()
    existing_pending = await first_row(
        db,
        "SELECT * FROM approval_requests WHERE target_tx_id = ? AND requested_by = ? AND status = 'pending' LIMIT 1",
        (target_tx_id, requested_by),
    )
    payload_json = json.dumps(payload_dict, ensure_ascii=False) if payload_dict is not None else None
    before_json = json.dumps(before_dict, ensure_ascii=False) if before_dict is not None else None
    if existing_pending:
        await run_sql(
            db,
            """UPDATE approval_requests
               SET action = ?, payload_json = ?, before_json = ?, reason = ?, created_at = ?
               WHERE id = ?""",
            (action, payload_json, before_json, reason, now, existing_pending["id"]),
        )
        saved = await first_row(db, "SELECT * FROM approval_requests WHERE id = ? LIMIT 1", (existing_pending["id"],))
        return row_approval(saved or existing_pending)
    aid = str(uuid.uuid4())
    await run_sql(
        db,
        """INSERT INTO approval_requests(
             id, action, target_tx_id, payload_json, before_json, requested_by, approver,
             status, reason, decision_note, created_at, decided_at, decided_by
           ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)""",
        (aid, action, target_tx_id, payload_json, before_json, requested_by, approver, "pending", reason, None, now, None, None),
    )
    saved = await first_row(db, "SELECT * FROM approval_requests WHERE id = ? LIMIT 1", (aid,))
    return row_approval(saved)


def utc_now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def token_signing_secret(request: Request) -> str:
    secret = setting(request, "ADMIN_TOKEN_SECRET")
    if not secret:
        raise HTTPException(503, "管理员 Token 密钥尚未配置")
    return secret


def make_admin_token(request: Request) -> str:
    now = int(time.time())
    payload = str(now).encode()
    sig = hmac.new(token_signing_secret(request).encode(), payload, hashlib.sha256).digest()
    return f"{now}.{base64.urlsafe_b64encode(sig).decode().rstrip('=')}"


def verify_admin(request: Request, authorization: Optional[str] = None) -> str:
    auth = authorization or request.headers.get("authorization")
    if not auth or not auth.lower().startswith("bearer "):
        raise HTTPException(401, "需要管理员权限")
    token = auth.split(" ", 1)[1].strip()
    try:
        timestamp_text, signature = token.split(".", 1)
        timestamp = int(timestamp_text)
    except Exception:
        raise HTTPException(401, "管理员凭证无效")
    if timestamp < int(time.time()) - TOKEN_TTL_SECONDS or timestamp > int(time.time()) + 60:
        raise HTTPException(401, "管理员登录已过期，请重新进入管理员模式")
    expected = hmac.new(
        token_signing_secret(request).encode(),
        timestamp_text.encode(),
        hashlib.sha256,
    ).digest()
    try:
        actual = base64.urlsafe_b64decode(signature + "=" * (-len(signature) % 4))
    except Exception:
        raise HTTPException(401, "管理员凭证无效")
    if not hmac.compare_digest(actual, expected):
        raise HTTPException(401, "管理员凭证无效")
    return token


async def upsert_budget(db: Any, payload: BudgetIn) -> dict[str, Any]:
    if payload.scope_type not in ("total", "category1", "member"):
        raise HTTPException(400, "无效的预算范围")
    scope_key = "ALL" if payload.scope_type == "total" else payload.scope_key.strip()
    if not scope_key:
        raise HTTPException(400, "预算对象不能为空")
    incoming = payload.updated_at or utc_now()
    existing = await first_row(
        db,
        "SELECT * FROM budgets WHERE scope_type = ? AND scope_key = ? LIMIT 1",
        (payload.scope_type, scope_key),
    )
    if existing and str(existing["updated_at"]) > incoming:
        return row_budget(existing)
    bid = payload.id or (existing["id"] if existing else f"budget-{payload.scope_type}-{scope_key}")
    await run_sql(
        db,
        """
        INSERT INTO budgets(id, scope_type, scope_key, amount_cents, updated_at)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(scope_type, scope_key) DO UPDATE SET
            amount_cents=excluded.amount_cents,
            updated_at=excluded.updated_at
        """,
        (bid, payload.scope_type, scope_key, int(payload.amount_cents), incoming),
    )
    saved = await first_row(
        db,
        "SELECT * FROM budgets WHERE scope_type = ? AND scope_key = ? LIMIT 1",
        (payload.scope_type, scope_key),
    )
    if not saved:
        raise HTTPException(500, "保存预算失败")
    return row_budget(saved)


async def upsert_transaction(db: Any, payload: TransactionIn, fallback_device: str) -> dict[str, Any]:
    if payload.type not in ("expense", "income", "transfer"):
        raise HTTPException(400, "无效的交易类型")
    to_member = (payload.to_member or "").strip() or None
    cat1 = payload.category1
    cat2 = payload.category2
    if payload.type == "transfer":
        if not to_member:
            raise HTTPException(400, "转账必须选择转入账户")
        if to_member == payload.member:
            raise HTTPException(400, "转出和转入账户不能相同")
        cat1 = None
        cat2 = None
    else:
        to_member = None

    txid = payload.id or str(uuid.uuid4())
    incoming = payload.updated_at or utc_now()
    existing = await first_row(db, "SELECT * FROM transactions WHERE id = ? LIMIT 1", (txid,))
    if existing and str(existing["updated_at"]) > incoming:
        return row_tx(existing)

    created = payload.created_at or (existing["created_at"] if existing else utc_now())
    device = payload.device_id or fallback_device
    await run_sql(
        db,
        """
        INSERT INTO transactions(
            id, project, date, member, to_member, type, category1, category2,
            amount_cents, note, created_at, updated_at, device_id, is_deleted
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
            project=excluded.project,
            date=excluded.date,
            member=excluded.member,
            to_member=excluded.to_member,
            type=excluded.type,
            category1=excluded.category1,
            category2=excluded.category2,
            amount_cents=excluded.amount_cents,
            note=excluded.note,
            created_at=excluded.created_at,
            updated_at=excluded.updated_at,
            device_id=excluded.device_id,
            is_deleted=excluded.is_deleted
        """,
        (
            txid, payload.project, payload.date, payload.member, to_member, payload.type,
            cat1, cat2, payload.amount_cents,
            payload.note, created, incoming, device, int(payload.is_deleted)
        ),
    )
    saved = await first_row(db, "SELECT * FROM transactions WHERE id = ? LIMIT 1", (txid,))
    if not saved:
        raise HTTPException(500, "保存记录失败")
    return row_tx(saved)


@app.get("/api/health")
async def health(request: Request):
    return {"ok": True, "app": setting(request, "APP_NAME", "我的记账"), "time": utc_now()}


@app.post("/api/admin/login")
async def admin_login(request: Request, body: AdminLogin):
    configured = setting(request, "ADMIN_PASSWORD")
    if not configured:
        raise HTTPException(503, "管理员密码尚未配置")
    if not hmac.compare_digest(body.password, configured):
        raise HTTPException(401, "管理员密码错误")
    return {"access_token": make_admin_token(request)}


@app.get("/api/auth/status")
async def auth_status(request: Request):
    return {
        "auth_enabled": user_auth_enabled(request),
        "users": ["Jerry", "Flora"],
    }


@app.post("/api/auth/login")
async def user_login(request: Request, body: UserLogin):
    if body.member not in ("Jerry", "Flora"):
        raise HTTPException(400, "无效的成员账户")
    pw_map = configured_user_passwords(request)
    if not pw_map:
        raise HTTPException(503, "成员登录密码尚未配置")
    configured = pw_map.get(body.member)
    if not configured:
        raise HTTPException(503, f"{body.member} 密码尚未配置")
    if not hmac.compare_digest(body.password, configured):
        raise HTTPException(401, "密码错误")
    return {
        "access_token": make_user_token(request, body.member),
        "member": body.member,
        "partner": partner_of(body.member),
    }


@app.get("/api/auth/me")
async def auth_me(request: Request, x_user_token: Optional[str] = Header(default=None)):
    member = verify_user_token(request, x_user_token)
    if not member:
        raise HTTPException(401, "未登录或登录已过期")
    return {"member": member, "partner": partner_of(member)}


@app.get("/api/transactions", response_model=list[dict])
async def get_transactions(
    request: Request,
    start: Optional[str] = None,
    end: Optional[str] = None,
    type: Optional[str] = None,
    category: Optional[str] = None,
    member: Optional[str] = None,
    q: Optional[str] = None,
):
    db = db_of(request)
    clauses = ["is_deleted = 0"]
    args: list[Any] = []
    if start:
        clauses.append("date >= ?")
        args.append(start)
    if end:
        clauses.append("date <= ?")
        args.append(end)
    if type:
        clauses.append("type = ?")
        args.append(type)
    if category:
        clauses.append("category1 = ?")
        args.append(category)
    if member:
        clauses.append("(member = ? OR to_member = ?)")
        args.extend([member, member])
    if q:
        clauses.append("(project LIKE ? OR note LIKE ?)")
        args.extend([f"%{q}%", f"%{q}%"])
    rows = await raw_rows(
        db,
        "SELECT * FROM transactions WHERE " + " AND ".join(clauses) + " ORDER BY date DESC, created_at DESC",
        tuple(args),
    )
    return [row_tx(r) for r in rows]


@app.post("/api/transactions", response_model=dict)
async def create_transaction(
    request: Request,
    payload: TransactionIn,
    x_device_id: Optional[str] = Header(default=None),
    authorization: Optional[str] = Header(default=None),
    x_user_token: Optional[str] = Header(default=None),
):
    db = db_of(request)
    admin = is_admin_authorized(request, authorization)
    user = verify_user_token(request, x_user_token)
    if user_auth_enabled(request) and not admin and not user:
        raise HTTPException(401, "请先登录 Jerry 或 Flora 账户")
    payload.device_id = payload.device_id or x_device_id or "unknown"
    if not admin and user:
        if tx_involves_joint(payload.member, payload.to_member):
            proposed = build_proposed_tx_dict(payload, x_device_id or "unknown")
            req = await queue_approval_request(db, "create", proposed["id"], proposed, None, user, payload.note)
            return {"pending_approval": True, "approval": req}
        if payload.member != user:
            raise HTTPException(403, f"只能记入 {user} 或共同账户")
    return await upsert_transaction(db, payload, x_device_id or "unknown")


@app.put("/api/transactions/{tx_id}", response_model=dict)
async def update_transaction(
    request: Request,
    tx_id: str,
    payload: TransactionIn,
    x_device_id: Optional[str] = Header(default=None),
    authorization: Optional[str] = Header(default=None),
    x_user_token: Optional[str] = Header(default=None),
):
    db = db_of(request)
    existing = await first_row(db, "SELECT * FROM transactions WHERE id = ? LIMIT 1", (tx_id,))
    if not existing:
        raise HTTPException(404, "记录不存在")
    admin = is_admin_authorized(request, authorization)
    user = verify_user_token(request, x_user_token)
    existing_dict = row_tx(existing)
    if user_auth_enabled(request) and not admin:
        if not user:
            raise HTTPException(401, "请先登录 Jerry 或 Flora 账户")
        if tx_involves_joint(existing_dict["member"], existing_dict.get("to_member")) or tx_involves_joint(payload.member, payload.to_member):
            payload.id = tx_id
            proposed = build_proposed_tx_dict(payload, existing["device_id"], existing_dict)
            req = await queue_approval_request(db, "update", tx_id, proposed, existing_dict, user, payload.note)
            return {"pending_approval": True, "approval": req}
        if existing_dict["member"] != user or payload.member != user:
            raise HTTPException(403, f"只能修改 {user} 或共同账户记录")
    elif not admin and existing["device_id"] != (x_device_id or ""):
        raise HTTPException(403, "只能修改自己设备创建的记录")
    payload.id = tx_id
    payload.device_id = existing["device_id"]
    return await upsert_transaction(db, payload, x_device_id or existing["device_id"])


@app.delete("/api/transactions/{tx_id}", response_model=dict)
async def delete_transaction(
    request: Request,
    tx_id: str,
    x_device_id: Optional[str] = Header(default=None),
    authorization: Optional[str] = Header(default=None),
    x_user_token: Optional[str] = Header(default=None),
):
    db = db_of(request)
    existing = await first_row(db, "SELECT * FROM transactions WHERE id = ? LIMIT 1", (tx_id,))
    if not existing:
        raise HTTPException(404, "记录不存在")
    admin = is_admin_authorized(request, authorization)
    user = verify_user_token(request, x_user_token)
    existing_dict = row_tx(existing)
    if user_auth_enabled(request) and not admin:
        if not user:
            raise HTTPException(401, "请先登录 Jerry 或 Flora 账户")
        if tx_involves_joint(existing_dict["member"], existing_dict.get("to_member")):
            req = await queue_approval_request(db, "delete", tx_id, None, existing_dict, user, existing_dict.get("note"))
            return {"pending_approval": True, "approval": req}
        if existing_dict["member"] != user:
            raise HTTPException(403, f"只能删除 {user} 或共同账户记录")
    elif not admin and existing["device_id"] != (x_device_id or ""):
        raise HTTPException(403, "只能删除自己设备创建的记录")
    await run_sql(db, "UPDATE transactions SET is_deleted = 1, updated_at = ? WHERE id = ?", (utc_now(), tx_id))
    saved = await first_row(db, "SELECT * FROM transactions WHERE id = ? LIMIT 1", (tx_id,))
    return row_tx(saved or existing)


def current_cn_month() -> str:
    return (datetime.now(timezone.utc) + timedelta(hours=8)).strftime("%Y-%m")


def iter_months(start_ym: str, end_ym: str, max_count: int = 120) -> list[str]:
    if not re.fullmatch(r"\d{4}-(0[1-9]|1[0-2])", start_ym) or not re.fullmatch(r"\d{4}-(0[1-9]|1[0-2])", end_ym):
        return []
    sy, sm = int(start_ym[:4]), int(start_ym[5:7])
    ey, em = int(end_ym[:4]), int(end_ym[5:7])
    out: list[str] = []
    y, m = sy, sm
    while (y, m) <= (ey, em) and len(out) < max_count:
        out.append(f"{y:04d}-{m:02d}")
        m += 1
        if m > 12:
            m = 1
            y += 1
    return out


def row_asset(row: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": row["id"],
        "member": row["member"],
        "kind": row["kind"],
        "name": row["name"],
        "month": row.get("month"),
        "amount_cents": int(row["amount_cents"]),
        "include_in_savings": bool(row["include_in_savings"]),
        "updated_at": row["updated_at"],
    }


async def get_app_settings_dict(db: Any) -> dict[str, Any]:
    rows = await raw_rows(db, "SELECT key, value FROM app_meta")
    meta = {str(r["key"]): str(r["value"]) for r in rows}

    def as_int(key: str, default: int, min_val: int = 0) -> int:
        try:
            v = int(meta.get(key, default))
            return v if v >= min_val else default
        except (TypeError, ValueError):
            return default

    sj = meta.get("pf_start_month_jerry", "2026-07")
    sf = meta.get("pf_start_month_flora", "2026-08")
    return {
        "joint_split_jerry": as_int("joint_split_jerry", 5, 1),
        "joint_split_flora": as_int("joint_split_flora", 4, 1),
        "pf_monthly_jerry_cents": as_int("pf_monthly_jerry_cents", 192000, 0),
        "pf_monthly_flora_cents": as_int("pf_monthly_flora_cents", 432000, 0),
        "pf_start_month_jerry": sj if re.fullmatch(r"\d{4}-(0[1-9]|1[0-2])", sj) else "2026-07",
        "pf_start_month_flora": sf if re.fullmatch(r"\d{4}-(0[1-9]|1[0-2])", sf) else "2026-08",
        "pf_auto_enabled": meta.get("pf_auto_enabled", "1") != "0",
    }


async def ensure_provident_fund_accruals(db: Any, settings: dict[str, Any]) -> None:
    if not settings.get("pf_auto_enabled"):
        return
    end_ym = current_cn_month()
    now = utc_now()
    for member, start_key, rate_key in (
        ("Jerry", "pf_start_month_jerry", "pf_monthly_jerry_cents"),
        ("Flora", "pf_start_month_flora", "pf_monthly_flora_cents"),
    ):
        rate = int(settings[rate_key])
        if rate <= 0:
            continue
        for ym in iter_months(str(settings[start_key]), end_ym):
            aid = f"pf-{member.lower()}-{ym}"
            await run_sql(
                db,
                "INSERT OR IGNORE INTO asset_entries(id, member, kind, name, month, amount_cents, include_in_savings, updated_at) VALUES (?, ?, 'provident_fund', '公积金', ?, ?, 1, ?)",
                (aid, member, ym, rate, now),
            )


@app.get("/api/summary")
async def summary(
    request: Request,
    period: str = Query("month"),
    date_value: str = Query(..., alias="date"),
    start: Optional[str] = None,
    end: Optional[str] = None,
):
    if period == "custom":
        if not start or not end:
            raise HTTPException(400, "自定义区间需要 start/end")
        s, e = start, end
    elif period == "day":
        s = e = date_value
    elif period == "prevMonth":
        first_cur = datetime.strptime(f"{date_value[:7]}-01", "%Y-%m-%d").date()
        prev_end = first_cur - timedelta(days=1)
        s = prev_end.replace(day=1).isoformat()
        e = prev_end.isoformat()
    elif period == "week":
        d = datetime.strptime(date_value, "%Y-%m-%d").date()
        s = (d - timedelta(days=d.weekday())).isoformat()
        e = (d + timedelta(days=6 - d.weekday())).isoformat()
    elif period == "year":
        s, e = f"{date_value[:4]}-01-01", f"{date_value[:4]}-12-31"
    else:
        s = f"{date_value[:7]}-01"
        d = datetime.strptime(s, "%Y-%m-%d").date()
        n = (d.replace(day=28) + timedelta(days=4)).replace(day=1)
        e = (n - timedelta(days=1)).isoformat()

    rows = await raw_rows(
        db_of(request),
        "SELECT * FROM transactions WHERE is_deleted = 0 AND date BETWEEN ? AND ? ORDER BY date",
        (s, e),
    )
    totals = {"expense": 0, "income": 0}
    by_category1: dict[str, int] = {}
    by_category2: dict[str, int] = {}
    by_income_category: dict[str, int] = {}
    by_member: dict[str, dict[str, int]] = {}
    trend: dict[str, dict[str, int]] = {}

    for row in rows:
        typ = str(row["type"])
        if typ == "transfer":
            continue
        amount = int(row["amount_cents"])
        totals[typ] += amount
        if typ == "expense":
            k = row["category1"] or "未分类"
            by_category1[k] = by_category1.get(k, 0) + amount
            k = row["category2"] or "未分类"
            by_category2[k] = by_category2.get(k, 0) + amount
        else:
            k = row["category1"] or "未分类"
            by_income_category[k] = by_income_category.get(k, 0) + amount
        member = row["member"]
        by_member.setdefault(member, {"expense": 0, "income": 0})[typ] += amount
        bucket = row["date"] if period in ("day", "custom", "week") else str(row["date"])[:7]
        trend.setdefault(bucket, {"expense": 0, "income": 0})[typ] += amount

    settings = await get_app_settings_dict(db_of(request))
    wj = int(settings["joint_split_jerry"])
    wf = int(settings["joint_split_flora"])
    wtot = wj + wf
    joint_exp = sum(v.get("expense", 0) for k, v in by_member.items() if k.replace(" ", "") == "Jerry&Flora")
    j_share = round(joint_exp * wj / wtot) if wtot > 0 else 0
    f_share = joint_exp - j_share
    attributed: dict[str, dict[str, Any]] = {}
    for mname, share in (("Jerry", j_share), ("Flora", f_share)):
        m_inc = by_member.get(mname, {}).get("income", 0)
        m_exp = by_member.get(mname, {}).get("expense", 0) + share
        m_net = m_inc - m_exp
        attributed[mname] = {
            "income": m_inc,
            "expense": m_exp,
            "joint_share_expense": share,
            "net": m_net,
            "savings_rate_pct": round(m_net / m_inc * 100, 1) if m_inc > 0 else None,
        }
    return {
        "range": {"start": s, "end": e},
        "totals": totals,
        "net": totals["income"] - totals["expense"],
        "joint_split": {"Jerry": wj, "Flora": wf},
        "attributed_by_member": attributed,
        "by_category1": by_category1,
        "by_category2": by_category2,
        "by_income_category": by_income_category,
        "by_member": by_member,
        "trend": trend,
    }


@app.get("/api/categories", response_model=list[dict])
async def categories(request: Request):
    rows = await raw_rows(
        db_of(request),
        "SELECT * FROM categories WHERE is_active = 1 ORDER BY type, sort_order, name",
    )
    return [row_category(r) for r in rows]


@app.post("/api/categories", response_model=dict)
async def add_category(request: Request, body: CategoryIn, authorization: Optional[str] = Header(default=None)):
    verify_admin(request, authorization)
    cid = body.id or str(uuid.uuid4())
    await run_sql(
        db_of(request),
        "INSERT INTO categories(id,type,name,sort_order,is_active,updated_at) VALUES (?,?,?,?,?,?)",
        (cid, body.type, body.name, body.sort_order, int(body.is_active), utc_now()),
    )
    row = await first_row(db_of(request), "SELECT * FROM categories WHERE id = ?", (cid,))
    return row_category(row)


@app.put("/api/categories/{cid}", response_model=dict)
async def update_category(request: Request, cid: str, body: CategoryIn, authorization: Optional[str] = Header(default=None)):
    verify_admin(request, authorization)
    db = db_of(request)
    if not await first_row(db, "SELECT 1 AS ok FROM categories WHERE id = ?", (cid,)):
        raise HTTPException(404, "分类不存在")
    await run_sql(
        db,
        "UPDATE categories SET type=?,name=?,sort_order=?,is_active=?,updated_at=? WHERE id=?",
        (body.type, body.name, body.sort_order, int(body.is_active), utc_now(), cid),
    )
    return row_category(await first_row(db, "SELECT * FROM categories WHERE id = ?", (cid,)))


@app.delete("/api/categories/{cid}")
async def delete_category(request: Request, cid: str, authorization: Optional[str] = Header(default=None)):
    verify_admin(request, authorization)
    db = db_of(request)
    row = await first_row(db, "SELECT * FROM categories WHERE id = ?", (cid,))
    if not row:
        raise HTTPException(404, "分类不存在")
    usage = await first_row(
        db,
        "SELECT COUNT(*) AS count FROM transactions WHERE is_deleted=0 AND (category1=? OR category2=?)",
        (row["name"], row["name"]),
    )
    if int(usage["count"]) > 0:
        raise HTTPException(409, f"该分类已被 {usage['count']} 条记录使用，请先迁移后再删除")
    await run_sql(db, "UPDATE categories SET is_active=0,updated_at=? WHERE id=?", (utc_now(), cid))
    return {"ok": True}


@app.get("/api/members", response_model=list[dict])
async def members(request: Request):
    rows = await raw_rows(db_of(request), "SELECT * FROM members WHERE is_active=1 ORDER BY sort_order,name")
    return [row_member(r) for r in rows]


@app.post("/api/members", response_model=dict)
async def add_member(request: Request, body: MemberIn, authorization: Optional[str] = Header(default=None)):
    verify_admin(request, authorization)
    db = db_of(request)
    count_row = await first_row(db, "SELECT COUNT(*) AS count FROM members WHERE is_active=1")
    if int(count_row["count"]) >= 5:
        raise HTTPException(400, "最多 5 名成员")
    mid = body.id or str(uuid.uuid4())
    await run_sql(
        db,
        "INSERT INTO members(id,name,sort_order,is_active,updated_at) VALUES (?,?,?,?,?)",
        (mid, body.name, body.sort_order, 1, utc_now()),
    )
    return row_member(await first_row(db, "SELECT * FROM members WHERE id=?", (mid,)))


@app.put("/api/members/{mid}", response_model=dict)
async def update_member(request: Request, mid: str, body: MemberIn, authorization: Optional[str] = Header(default=None)):
    verify_admin(request, authorization)
    db = db_of(request)
    if not await first_row(db, "SELECT 1 AS ok FROM members WHERE id=?", (mid,)):
        raise HTTPException(404, "成员不存在")
    await run_sql(
        db,
        "UPDATE members SET name=?,sort_order=?,is_active=?,updated_at=? WHERE id=?",
        (body.name, body.sort_order, int(body.is_active), utc_now(), mid),
    )
    return row_member(await first_row(db, "SELECT * FROM members WHERE id=?", (mid,)))


@app.delete("/api/members/{mid}")
async def delete_member(request: Request, mid: str, authorization: Optional[str] = Header(default=None)):
    verify_admin(request, authorization)
    db = db_of(request)
    row = await first_row(db, "SELECT * FROM members WHERE id=?", (mid,))
    if not row:
        raise HTTPException(404, "成员不存在")
    usage = await first_row(db, "SELECT COUNT(*) AS count FROM transactions WHERE is_deleted=0 AND (member=? OR to_member=?)", (row["name"], row["name"]))
    if int(usage["count"]) > 0:
        raise HTTPException(409, f"该成员已被 {usage['count']} 条记录使用，不能直接删除")
    await run_sql(db, "UPDATE members SET is_active=0,updated_at=? WHERE id=?", (utc_now(), mid))
    return {"ok": True}


@app.get("/api/budgets", response_model=list[dict])
async def get_budgets(request: Request):
    rows = await raw_rows(db_of(request), "SELECT * FROM budgets ORDER BY scope_type, scope_key")
    return [row_budget(r) for r in rows]


@app.put("/api/budgets", response_model=list[dict])
async def save_budgets(
    request: Request,
    body: list[BudgetIn],
    authorization: Optional[str] = Header(default=None),
):
    verify_admin(request, authorization)
    db = db_of(request)
    for item in body:
        await upsert_budget(db, item)
    rows = await raw_rows(db, "SELECT * FROM budgets ORDER BY scope_type, scope_key")
    return [row_budget(r) for r in rows]


@app.get("/api/month-notes", response_model=list[dict])
async def get_month_notes(request: Request):
    rows = await raw_rows(
        db_of(request),
        "SELECT month, note, updated_at FROM month_notes ORDER BY month DESC",
    )
    return [{"month": r["month"], "note": r["note"], "updated_at": r["updated_at"]} for r in rows]


@app.put("/api/month-notes/{month}", response_model=dict)
async def save_month_note(
    month: str,
    request: Request,
    body: MonthNoteIn,
    authorization: Optional[str] = Header(default=None),
):
    verify_admin(request, authorization)
    if not re.fullmatch(r"\d{4}-(0[1-9]|1[0-2])", month):
        raise HTTPException(400, "月份格式无效，应为 YYYY-MM")
    note = (body.note or "").strip()
    if len(note) > 200:
        raise HTTPException(400, "原因备注最多 200 个字")
    now = utc_now()
    db = db_of(request)
    if not note:
        await run_sql(db, "DELETE FROM month_notes WHERE month = ?", (month,))
        return {"month": month, "note": "", "updated_at": now}
    await run_sql(
        db,
        """
        INSERT INTO month_notes(month, note, updated_at)
        VALUES (?, ?, ?)
        ON CONFLICT(month) DO UPDATE SET
            note=excluded.note,
            updated_at=excluded.updated_at
        """,
        (month, note, now),
    )
    saved = await first_row(db, "SELECT month, note, updated_at FROM month_notes WHERE month = ? LIMIT 1", (month,))
    if not saved:
        raise HTTPException(500, "保存月度备注失败")
    return {"month": saved["month"], "note": saved["note"], "updated_at": saved["updated_at"]}


@app.get("/api/app-settings", response_model=dict)
async def get_app_settings(request: Request):
    return await get_app_settings_dict(db_of(request))


@app.put("/api/app-settings", response_model=dict)
async def update_app_settings(
    request: Request,
    body: AppSettingsIn,
    authorization: Optional[str] = Header(default=None),
):
    verify_admin(request, authorization)
    if body.joint_split_jerry < 1 or body.joint_split_flora < 1 or body.joint_split_jerry > 100 or body.joint_split_flora > 100:
        raise HTTPException(400, "分摊权重需在 1 到 100 之间")
    if body.pf_monthly_jerry_cents < 0 or body.pf_monthly_flora_cents < 0:
        raise HTTPException(400, "月公积金不能为负数")
    for ym in (body.pf_start_month_jerry, body.pf_start_month_flora):
        if not re.fullmatch(r"\d{4}-(0[1-9]|1[0-2])", ym):
            raise HTTPException(400, "起始月份格式应为 YYYY-MM")
    db = db_of(request)
    pairs = {
        "joint_split_jerry": str(int(body.joint_split_jerry)),
        "joint_split_flora": str(int(body.joint_split_flora)),
        "pf_monthly_jerry_cents": str(int(body.pf_monthly_jerry_cents)),
        "pf_monthly_flora_cents": str(int(body.pf_monthly_flora_cents)),
        "pf_start_month_jerry": body.pf_start_month_jerry,
        "pf_start_month_flora": body.pf_start_month_flora,
        "pf_auto_enabled": "1" if body.pf_auto_enabled else "0",
    }
    for k, v in pairs.items():
        await run_sql(
            db,
            "INSERT INTO app_meta(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
            (k, v),
        )
    settings = await get_app_settings_dict(db)
    await ensure_provident_fund_accruals(db, settings)
    return settings


@app.get("/api/assets", response_model=dict)
async def list_assets(request: Request):
    db = db_of(request)
    settings = await get_app_settings_dict(db)
    await ensure_provident_fund_accruals(db, settings)
    rows = await raw_rows(
        db,
        "SELECT * FROM asset_entries ORDER BY CASE WHEN kind='provident_fund' THEN 0 ELSE 1 END, COALESCE(month, '') DESC, member ASC, name ASC",
    )
    return {"settings": settings, "entries": [row_asset(r) for r in rows]}


@app.post("/api/assets", response_model=dict)
async def create_asset(
    request: Request,
    body: AssetEntryIn,
    authorization: Optional[str] = Header(default=None),
):
    verify_admin(request, authorization)
    if body.kind not in ("asset", "liability"):
        raise HTTPException(400, "手动新增仅支持资产(asset)或负债(liability)")
    name = (body.name or "").strip()
    if not name or len(name) > 60:
        raise HTTPException(400, "资产名称不能为空且不超过 60 字")
    member = (body.member or "").strip()
    if member not in ("Jerry", "Flora", "Jerry&Flora"):
        raise HTTPException(400, "无效的归属账户")
    amt = int(body.amount_cents)
    if body.kind == "liability" and amt > 0:
        amt = -amt
    aid = f"asset-{uuid.uuid4().hex}"
    now = utc_now()
    month = body.month if (body.month and re.fullmatch(r"\d{4}-(0[1-9]|1[0-2])", body.month)) else None
    db = db_of(request)
    await run_sql(
        db,
        "INSERT INTO asset_entries(id, member, kind, name, month, amount_cents, include_in_savings, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        (aid, member, body.kind, name, month, amt, 1 if body.include_in_savings else 0, now),
    )
    saved = await first_row(db, "SELECT * FROM asset_entries WHERE id = ? LIMIT 1", (aid,))
    return row_asset(saved)


@app.put("/api/assets/{entry_id}", response_model=dict)
async def update_asset(
    entry_id: str,
    request: Request,
    body: AssetEntryPatch,
    authorization: Optional[str] = Header(default=None),
):
    verify_admin(request, authorization)
    db = db_of(request)
    existing = await first_row(db, "SELECT * FROM asset_entries WHERE id = ? LIMIT 1", (entry_id,))
    if not existing:
        raise HTTPException(404, "资产记录不存在")
    name = existing["name"] if body.name is None else body.name.strip()
    if not name or len(name) > 60:
        raise HTTPException(400, "资产名称无效")
    member = existing["member"] if body.member is None else body.member.strip()
    if member not in ("Jerry", "Flora", "Jerry&Flora"):
        raise HTTPException(400, "无效的归属账户")
    amt = int(existing["amount_cents"]) if body.amount_cents is None else int(body.amount_cents)
    if existing["kind"] == "liability" and amt > 0:
        amt = -amt
    inc = int(existing["include_in_savings"]) if body.include_in_savings is None else (1 if body.include_in_savings else 0)
    now = utc_now()
    await run_sql(
        db,
        "UPDATE asset_entries SET member=?, name=?, amount_cents=?, include_in_savings=?, updated_at=? WHERE id=?",
        (member, name, amt, inc, now, entry_id),
    )
    saved = await first_row(db, "SELECT * FROM asset_entries WHERE id = ? LIMIT 1", (entry_id,))
    return row_asset(saved)


@app.delete("/api/assets/{entry_id}", response_model=dict)
async def delete_asset(
    entry_id: str,
    request: Request,
    authorization: Optional[str] = Header(default=None),
):
    verify_admin(request, authorization)
    db = db_of(request)
    existing = await first_row(db, "SELECT * FROM asset_entries WHERE id = ? LIMIT 1", (entry_id,))
    if not existing:
        raise HTTPException(404, "资产记录不存在")
    if existing["kind"] == "provident_fund":
        raise HTTPException(400, "公积金月度记录不支持删除，如需忽略请将金额改为 0")
    await run_sql(db, "DELETE FROM asset_entries WHERE id = ?", (entry_id,))
    return {"ok": True}


@app.get("/api/approvals", response_model=list[dict])
async def list_approvals(request: Request):
    rows = await raw_rows(
        db_of(request),
        "SELECT * FROM approval_requests ORDER BY CASE WHEN status='pending' THEN 0 ELSE 1 END, created_at DESC LIMIT 200",
    )
    return [row_approval(r) for r in rows]


@app.post("/api/approvals/batch", response_model=dict)
async def batch_decide_approvals(
    request: Request,
    body: BatchApprovalDecision,
    authorization: Optional[str] = Header(default=None),
    x_user_token: Optional[str] = Header(default=None),
):
    if body.decision not in ("approve", "reject"):
        raise HTTPException(400, "无效的批量审批操作")
    db = db_of(request)
    admin = is_admin_authorized(request, authorization)
    user = verify_user_token(request, x_user_token)
    if not admin and not user:
        raise HTTPException(401, "请先登录 Jerry 或 Flora 账户")
    now = utc_now()
    decided_by = user or "管理员"
    note = body.note.strip() if body.note else None
    processed: list[dict[str, Any]] = []
    skipped: list[dict[str, str]] = []

    for aid in body.ids:
        req_row = await first_row(db, "SELECT * FROM approval_requests WHERE id = ? LIMIT 1", (aid,))
        if not req_row:
            skipped.append({"id": aid, "reason": "审批单不存在"})
            continue
        if req_row["status"] != "pending":
            skipped.append({"id": aid, "reason": "已处理"})
            continue
        if not admin and user != req_row["approver"]:
            skipped.append({"id": aid, "reason": f"需由 {req_row['approver']} 审批"})
            continue
        if body.decision == "approve":
            if req_row["action"] == "delete":
                await run_sql(db, "UPDATE transactions SET is_deleted = 1, updated_at = ? WHERE id = ?", (now, req_row["target_tx_id"]))
            else:
                payload = json.loads(req_row["payload_json"] or "{}")
                payload["id"] = req_row["target_tx_id"]
                payload["updated_at"] = now
                await upsert_transaction(db, TransactionIn(**payload), payload.get("device_id") or "approved")
            status = "approved"
        else:
            status = "rejected"
        await run_sql(
            db,
            "UPDATE approval_requests SET status=?, decided_at=?, decided_by=?, decision_note=? WHERE id=?",
            (status, now, decided_by, note, aid),
        )
        saved = await first_row(db, "SELECT * FROM approval_requests WHERE id = ? LIMIT 1", (aid,))
        processed.append(row_approval(saved or req_row))

    return {"processed": processed, "skipped": skipped}


@app.post("/api/approvals/{aid}/approve", response_model=dict)
async def approve_request(
    request: Request,
    aid: str,
    body: Optional[ApprovalDecision] = None,
    authorization: Optional[str] = Header(default=None),
    x_user_token: Optional[str] = Header(default=None),
):
    db = db_of(request)
    req_row = await first_row(db, "SELECT * FROM approval_requests WHERE id = ? LIMIT 1", (aid,))
    if not req_row:
        raise HTTPException(404, "审批单不存在")
    if req_row["status"] != "pending":
        raise HTTPException(409, "该审批单已处理")
    admin = is_admin_authorized(request, authorization)
    user = verify_user_token(request, x_user_token)
    if not admin and user != req_row["approver"]:
        raise HTTPException(403, f"需要 {req_row['approver']} 登录审批")

    action = req_row["action"]
    now = utc_now()
    if action == "delete":
        await run_sql(db, "UPDATE transactions SET is_deleted = 1, updated_at = ? WHERE id = ?", (now, req_row["target_tx_id"]))
    else:
        payload = json.loads(req_row["payload_json"] or "{}")
        payload["id"] = req_row["target_tx_id"]
        payload["updated_at"] = now
        await upsert_transaction(db, TransactionIn(**payload), payload.get("device_id") or "approved")

    decided_by = user or "管理员"
    note = body.note.strip() if body and body.note else None
    await run_sql(
        db,
        "UPDATE approval_requests SET status='approved', decided_at=?, decided_by=?, decision_note=? WHERE id=?",
        (now, decided_by, note, aid),
    )
    saved = await first_row(db, "SELECT * FROM approval_requests WHERE id = ? LIMIT 1", (aid,))
    return row_approval(saved or req_row)


@app.post("/api/approvals/{aid}/reject", response_model=dict)
async def reject_request(
    request: Request,
    aid: str,
    body: Optional[ApprovalDecision] = None,
    authorization: Optional[str] = Header(default=None),
    x_user_token: Optional[str] = Header(default=None),
):
    db = db_of(request)
    req_row = await first_row(db, "SELECT * FROM approval_requests WHERE id = ? LIMIT 1", (aid,))
    if not req_row:
        raise HTTPException(404, "审批单不存在")
    if req_row["status"] != "pending":
        raise HTTPException(409, "该审批单已处理")
    admin = is_admin_authorized(request, authorization)
    user = verify_user_token(request, x_user_token)
    if not admin and user != req_row["approver"]:
        raise HTTPException(403, f"需要 {req_row['approver']} 登录处理")
    now = utc_now()
    decided_by = user or "管理员"
    note = body.note.strip() if body and body.note else None
    await run_sql(
        db,
        "UPDATE approval_requests SET status='rejected', decided_at=?, decided_by=?, decision_note=? WHERE id=?",
        (now, decided_by, note, aid),
    )
    saved = await first_row(db, "SELECT * FROM approval_requests WHERE id = ? LIMIT 1", (aid,))
    return row_approval(saved or req_row)


@app.post("/api/approvals/{aid}/cancel", response_model=dict)
async def cancel_request(
    request: Request,
    aid: str,
    authorization: Optional[str] = Header(default=None),
    x_user_token: Optional[str] = Header(default=None),
):
    db = db_of(request)
    req_row = await first_row(db, "SELECT * FROM approval_requests WHERE id = ? LIMIT 1", (aid,))
    if not req_row:
        raise HTTPException(404, "审批单不存在")
    if req_row["status"] != "pending":
        raise HTTPException(409, "该审批单已处理")
    admin = is_admin_authorized(request, authorization)
    user = verify_user_token(request, x_user_token)
    if not admin and user != req_row["requested_by"]:
        raise HTTPException(403, "只能撤回自己发起的审批")
    now = utc_now()
    decided_by = user or "管理员"
    await run_sql(
        db,
        "UPDATE approval_requests SET status='cancelled', decided_at=?, decided_by=? WHERE id=?",
        (now, decided_by, aid),
    )
    saved = await first_row(db, "SELECT * FROM approval_requests WHERE id = ? LIMIT 1", (aid,))
    return row_approval(saved or req_row)


@app.post("/api/sync")
async def sync(
    request: Request,
    body: SyncRequest,
    authorization: Optional[str] = Header(default=None),
    x_user_token: Optional[str] = Header(default=None),
):
    db = db_of(request)
    auth_on = user_auth_enabled(request)
    admin = is_admin_authorized(request, authorization)
    user = verify_user_token(request, x_user_token)

    accepted: list[dict[str, Any]] = []
    queued_approvals: list[dict[str, Any]] = []
    rejected: list[dict[str, Any]] = []

    if body.changes and auth_on and not admin and not user:
        raise HTTPException(401, "请先登录 Jerry 或 Flora 账户后再同步改动")
    if body.budget_changes and not admin:
        raise HTTPException(403, "所有人的预算仅限管理员修改")

    for tx in body.changes:
        existing = await first_row(db, "SELECT * FROM transactions WHERE id = ? LIMIT 1", (tx.id,)) if tx.id else None
        existing_dict = row_tx(existing) if existing else None

        if not admin and user:
            involves_joint = tx_involves_joint(tx.member, tx.to_member) or (
                existing_dict is not None and tx_involves_joint(existing_dict["member"], existing_dict.get("to_member"))
            )
            if involves_joint:
                action = "delete" if tx.is_deleted and existing_dict else ("update" if existing_dict else "create")
                proposed = None if action == "delete" else build_proposed_tx_dict(tx, body.device_id, existing_dict)
                queued = await queue_approval_request(
                    db,
                    action=action,
                    target_tx_id=(proposed["id"] if proposed else tx.id),
                    payload_dict=proposed,
                    before_dict=existing_dict,
                    requested_by=user,
                    reason=tx.note,
                )
                queued_approvals.append(queued)
                continue
            if existing_dict and existing_dict["member"] != user:
                rejected.append({"id": tx.id, "reason": f"只能修改 {user} 或共同账户记录"})
                continue
            if tx.member != user:
                rejected.append({"id": tx.id, "reason": f"只能记入 {user} 或共同账户"})
                continue

        saved = await upsert_transaction(db, tx, body.device_id)
        accepted.append(saved)

    for item in body.budget_changes:
        if not admin:
            rejected.append({"id": item.id or f"{item.scope_type}:{item.scope_key}", "reason": "所有人的预算仅限管理员修改"})
            continue
        await upsert_budget(db, item)

    transactions = await raw_rows(db, "SELECT * FROM transactions ORDER BY date DESC, created_at DESC")
    cats = await raw_rows(db, "SELECT * FROM categories WHERE is_active=1 ORDER BY type,sort_order,name")
    mems = await raw_rows(db, "SELECT * FROM members WHERE is_active=1 ORDER BY sort_order,name")
    budgets = await raw_rows(db, "SELECT * FROM budgets ORDER BY scope_type, scope_key")
    approvals = await raw_rows(
        db,
        "SELECT * FROM approval_requests ORDER BY CASE WHEN status='pending' THEN 0 ELSE 1 END, created_at DESC LIMIT 200",
    )
    return {
        "server_time": utc_now(),
        "auth_enabled": auth_on,
        "accepted": accepted,
        "queued_approvals": queued_approvals,
        "rejected": rejected,
        "transactions": [row_tx(r) for r in transactions],
        "categories": [row_category(r) for r in cats],
        "members": [row_member(r) for r in mems],
        "budgets": [row_budget(r) for r in budgets],
        "approvals": [row_approval(r) for r in approvals],
    }


CN_HEADERS = ["项目", "分类", "分类2", "年份函数", "日期", "月份函数", "账户", "金额"]


def clean_import_value(value: str) -> str:
    return re.sub(r"\s*\(https?://[^)]*\)", "", (value or "").strip()).strip()


def parse_amount(value: str) -> int:
    cleaned = (value or "").strip().replace(",", "").replace("¥", "").replace("￥", "")
    return int(round(float(cleaned) * 100))


def parse_import_date(value: str) -> Optional[str]:
    value = (value or "").strip()
    for fmt in ("%Y-%m-%d", "%Y/%m/%d", "%Y.%m.%d", "%Y-%m-%d %H:%M:%S"):
        try:
            return datetime.strptime(value, fmt).date().isoformat()
        except ValueError:
            continue
    return None


async def infer_type(db: Any, category: str) -> str:
    row = await first_row(
        db,
        "SELECT type FROM categories WHERE is_active=1 AND name=? ORDER BY CASE type WHEN 'income_category' THEN 0 ELSE 1 END LIMIT 1",
        (category,),
    )
    return "income" if row and row["type"] == "income_category" else "expense"


async def import_rows(text: str, db: Any) -> tuple[int, list[str]]:
    reader = csv.DictReader(text.lstrip("\ufeff").splitlines())
    headers = {h.strip(): h for h in (reader.fieldnames or []) if h}
    is_cn = "项目" in headers and "日期" in headers and "账户" in headers
    required = ["项目", "日期", "账户", "金额"] if is_cn else ["project", "date", "member", "amount"]
    missing = [h for h in required if h not in headers]
    if missing:
        raise HTTPException(400, "缺少列：" + ", ".join(missing))

    count = 0
    errors: list[str] = []
    for line_no, row in enumerate(reader, 2):
        get = lambda key: row.get(headers.get(key, key), "") or ""
        project = clean_import_value(get("项目" if is_cn else "project"))
        member = clean_import_value(get("账户" if is_cn else "member"))
        cat1 = clean_import_value(get("分类" if is_cn else "category1"))
        cat2 = clean_import_value(get("分类2" if is_cn else "category2"))
        dt = parse_import_date(get("日期" if is_cn else "date"))
        if not project or not member or not dt:
            errors.append(f"第{line_no}行：项目、账户或日期无效")
            continue
        try:
            amount = parse_amount(get("金额" if is_cn else "amount"))
        except Exception:
            errors.append(f"第{line_no}行：金额无效")
            continue
        typ = get("type") if not is_cn else await infer_type(db, cat1)
        if typ not in ("expense", "income"):
            typ = await infer_type(db, cat1)
        txid = clean_import_value(get("id")) or str(uuid.uuid4())
        now = utc_now()
        created = clean_import_value(get("created_at")) or now
        await run_sql(
            db,
            """
            INSERT INTO transactions(
                id,project,date,member,type,category1,category2,amount_cents,note,
                created_at,updated_at,device_id,is_deleted
            )
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?,0)
            ON CONFLICT(id) DO UPDATE SET
                project=excluded.project,date=excluded.date,member=excluded.member,
                type=excluded.type,category1=excluded.category1,category2=excluded.category2,
                amount_cents=excluded.amount_cents,note=excluded.note,updated_at=excluded.updated_at
            """,
            (
                txid, project, dt, member, typ, cat1 or None, cat2 or None, amount,
                clean_import_value(get("note")), created, now, "import"
            ),
        )
        count += 1
    return count, errors


def export_rows(rows: list[dict[str, Any]]) -> list[list[Any]]:
    output = [CN_HEADERS]
    for row in rows:
        d = str(row["date"])
        output.append([
            row["project"],
            row.get("category1") or "",
            row.get("category2") or "",
            f"{d[:4]}年",
            d,
            d[:7],
            row["member"],
            f"¥{int(row['amount_cents']) / 100:.2f}",
        ])
    return output


@app.get("/api/export/csv")
async def export_csv(request: Request, start: Optional[str] = None, end: Optional[str] = None, authorization: Optional[str] = Header(default=None)):
    verify_admin(request, authorization)
    db = db_of(request)
    rows = await raw_rows(
        db,
        """
        SELECT * FROM transactions
        WHERE is_deleted=0
          AND (? IS NULL OR date>=?)
          AND (? IS NULL OR date<=?)
        ORDER BY date,created_at
        """,
        (start, start, end, end),
    )
    out = io.StringIO(newline="")
    csv.writer(out).writerows(export_rows(rows))
    return Response(
        content=out.getvalue().encode("utf-8-sig"),
        media_type="text/csv",
        headers={"Content-Disposition": "attachment; filename=expense_export.csv"},
    )


@app.post("/api/import/csv")
async def import_csv(
    request: Request,
    body: str = Body(..., media_type="text/csv"),
    authorization: Optional[str] = Header(default=None),
):
    verify_admin(request, authorization)
    count, errors = await import_rows(body, db_of(request))
    return {"imported": count, "errors": errors}


@app.get("/api/backup")
async def backup(request: Request, authorization: Optional[str] = Header(default=None)):
    verify_admin(request, authorization)
    db = db_of(request)
    transactions = await raw_rows(db, "SELECT * FROM transactions ORDER BY date,created_at")
    categories = await raw_rows(db, "SELECT * FROM categories ORDER BY type,sort_order,name")
    members = await raw_rows(db, "SELECT * FROM members ORDER BY sort_order,name")
    budgets = await raw_rows(db, "SELECT * FROM budgets ORDER BY scope_type,scope_key")
    payload = json.dumps(
        {"version": 2, "exported_at": utc_now(), "transactions": transactions, "categories": categories, "members": members, "budgets": budgets},
        ensure_ascii=False,
        indent=2,
    ).encode("utf-8")
    return Response(
        content=payload,
        media_type="application/json",
        headers={"Content-Disposition": "attachment; filename=expense_backup.json"},
    )


@app.get("/{path:path}")
async def frontend(path: str, request: Request):
    assets = getattr(env_of(request), "ASSETS", None)
    if assets is None:
        raise HTTPException(500, "静态资源绑定未配置")
    normalized = path or "index.html"
    url = "https://assets.local/" + quote(normalized, safe="/._-")
    asset_response = await assets.fetch(url)
    if asset_response.status == 404 and not normalized.startswith("api/"):
        asset_response = await assets.fetch("https://assets.local/index.html")
    body = await asset_response.bytes()
    content_type, _ = mimetypes.guess_type(normalized)
    if not content_type:
        content_type = asset_response.headers.get("content-type", "application/octet-stream")
    return Response(content=body, status_code=asset_response.status, media_type=content_type)


Default = asgi.entrypoint(app)
