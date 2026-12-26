# -*- coding: utf-8 -*-
"""
年会抽奖 · 幸运翻牌后端 API
Python Flask + 本地 SQLite (lottery.db)，无需安装数据库服务。
启动: python3 backend/app.py  -> http://127.0.0.1:8003

user_list 表结构：work_no(工号) / name(姓名) / dept(部门) / is_won(是否中奖)
"""
import csv
import json
import os
import random
import sqlite3
import threading
from datetime import datetime

from flask import Flask, request, jsonify, send_file, send_from_directory

APP_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DB_PATH = os.path.join(APP_DIR, "lottery.db")
WINNERS_CSV = os.path.join(APP_DIR, "中奖名单.csv")
LOG_FILE = os.path.join(APP_DIR, "抽奖日志.log")
FILE_LOCK = threading.Lock()
DEFAULT_AWARDS = [
    {"name": "一等奖", "prize": "iPad Pro", "count": 1},
    {"name": "二等奖", "prize": "苏泊尔电饭锅", "count": 3},
    {"name": "三等奖", "prize": "电子相册", "count": 5},
]
# 幸运翻牌：每轮固定 9 张卡 —— 一等奖 1 / 二等奖 3 / 三等奖 5
CARD_TIERS = [
    {"key": "first", "name": "一等奖", "count": 1, "color": "gold"},
    {"key": "second", "name": "二等奖", "count": 3, "color": "silver"},
    {"key": "third", "name": "三等奖", "count": 5, "color": "bronze"},
]
CARD_TOTAL = 9
app = Flask(__name__, static_folder=None)


def log_event(event, detail=""):
    """把抽奖过程追加到本地日志文件，并同步打印到后端控制台。"""
    line = "[%s] [%s] %s" % (datetime.now().strftime("%Y-%m-%d %H:%M:%S"), event, detail)
    with FILE_LOCK:
        with open(LOG_FILE, "a", encoding="utf-8") as f:
            f.write(line + "\n")
    print(line, flush=True)


def sync_winners_csv():
    """以数据库为准，重新生成本地中奖名单 CSV（可直接用 Excel 打开）。"""
    conn = get_conn()
    rows = conn.execute("""
        SELECT work_no, name, dept, award, prize, round, egg, won_at
        FROM winner_list ORDER BY won_at ASC, id ASC
    """).fetchall()
    conn.close()
    tmp = WINNERS_CSV + ".tmp"
    with FILE_LOCK:
        with open(tmp, "w", encoding="utf-8-sig", newline="") as f:
            writer = csv.writer(f)
            writer.writerow(["序号", "工号", "姓名", "部门", "奖项", "奖品", "轮次", "卡号", "中奖时间"])
            for i, r in enumerate(rows, 1):
                t = datetime.fromtimestamp(r["won_at"] / 1000).strftime("%Y-%m-%d %H:%M:%S") if r["won_at"] else ""
                writer.writerow([i, r["work_no"], r["name"], r["dept"],
                                 r["award"] or "", r["prize"] or "", r["round"], r["egg"], t])
        os.replace(tmp, WINNERS_CSV)
    return len(rows)


def get_conn():
    conn = sqlite3.connect(DB_PATH, timeout=10)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    return conn


def init_db():
    """首次运行自动建表，之后沿用同一份本地数据库文件。"""
    conn = get_conn()
    conn.executescript("""
        CREATE TABLE IF NOT EXISTS user_list (
            work_no TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            dept TEXT NOT NULL DEFAULT '未分组',
            is_won INTEGER NOT NULL DEFAULT 0 CHECK (is_won IN (0,1))
        );
        CREATE TABLE IF NOT EXISTS winner_list (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            work_no TEXT NOT NULL UNIQUE REFERENCES user_list(work_no),
            name TEXT NOT NULL,
            dept TEXT,
            round INTEGER,
            egg INTEGER,
            won_at INTEGER
        );
        CREATE TABLE IF NOT EXISTS lottery_state (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL
        );
    """)
    # 兼容旧数据库：补充奖项与奖品字段
    cols = {r["name"] for r in conn.execute("PRAGMA table_info(winner_list)").fetchall()}
    if "award" not in cols:
        conn.execute("ALTER TABLE winner_list ADD COLUMN award TEXT")
    if "prize" not in cols:
        conn.execute("ALTER TABLE winner_list ADD COLUMN prize TEXT")
    # 清理旧版轮次状态键，仅保留翻牌相关状态
    conn.execute("DELETE FROM lottery_state WHERE key = 'round'")
    conn.commit()
    conn.close()


init_db()
sync_winners_csv()
log_event("服务启动", "数据库=%s，中奖名单=%s，抽奖日志=%s" % (DB_PATH, WINNERS_CSV, LOG_FILE))


@app.after_request
def cors(resp):
    resp.headers["Access-Control-Allow-Origin"] = "*"
    resp.headers["Access-Control-Allow-Headers"] = "Content-Type"
    resp.headers["Access-Control-Allow-Methods"] = "GET, POST, OPTIONS"
    return resp


@app.before_request
def preflight():
    if request.method == "OPTIONS":
        return jsonify({"ok": True}), 200


def fail(msg, code=400):
    return jsonify({"ok": False, "error": msg}), code


def get_state(conn, key, default=None):
    row = conn.execute("SELECT value FROM lottery_state WHERE key = ?", (key,)).fetchone()
    if not row:
        return default
    try:
        return json.loads(row["value"])
    except (ValueError, TypeError):
        return default


def set_state(conn, key, value):
    conn.execute(
        "INSERT INTO lottery_state (key, value) VALUES (?, ?) "
        "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        (key, json.dumps(value, ensure_ascii=False)),
    )


def get_awards(conn):
    awards = get_state(conn, "awards")
    if not isinstance(awards, list) or not awards:
        awards = [dict(a) for a in DEFAULT_AWARDS]
        set_state(conn, "awards", awards)
        conn.commit()
    return awards


def ensure_history(conn):
    """首次使用时，把已中奖人员与当前轮已抽到的人纳入历史，避免重复参与。"""
    history = get_state(conn, "drawn_history")
    if isinstance(history, list):
        return set(str(x) for x in history)
    rows = conn.execute("SELECT work_no FROM winner_list").fetchall()
    history = set(r["work_no"] for r in rows)
    current = get_state(conn, "card_round") or {}
    history.update(str(x) for x in current.get("assigned", []))
    set_state(conn, "drawn_history", sorted(history))
    conn.commit()
    return history


# ---------- 健康检查 ----------
@app.route("/api/health")
def health():
    try:
        conn = get_conn()
        conn.execute("SELECT 1").fetchone()
        conn.close()
        return jsonify({"ok": True, "database": "lottery.db", "file": DB_PATH})
    except Exception as e:
        return fail("数据库不可用: " + str(e), 503)


# ---------- 当前状态 ----------
@app.route("/api/state")
def state():
    conn = get_conn()
    total = conn.execute("SELECT COUNT(*) AS c FROM user_list").fetchone()["c"]
    won = conn.execute("SELECT COUNT(*) AS c FROM user_list WHERE is_won = 1").fetchone()["c"]
    demo = get_state(conn, "demo", False)
    awards = get_awards(conn)
    history = ensure_history(conn)
    conn.close()
    return jsonify({
        "ok": True,
        "total": total,
        "won": won,
        "left": max(0, total - won),
        "remaining": max(0, total - len(history)),
        "demo": bool(demo),
        "awards": awards,
    })


@app.route("/api/winners")
def winners():
    conn = get_conn()
    rows = conn.execute("""
        SELECT id, work_no AS "workNo", name, dept, award, prize, round, egg AS "card", won_at AS "wonAt"
        FROM winner_list ORDER BY won_at DESC, id DESC
    """).fetchall()
    conn.close()
    result = [dict(r) for r in rows]
    for r in result:
        r["wonAt"] = int(r["wonAt"]) if r["wonAt"] else 0
    return jsonify({"ok": True, "winners": result})


# ---------- 幸运翻牌（每轮 9 张：一等奖 1 / 二等奖 3 / 三等奖 5） ----------
def get_card_round(conn):
    data = get_state(conn, "card_round")
    return data if isinstance(data, dict) and data.get("assigned") else None


def card_tier_by_key(key):
    return next((t for t in CARD_TIERS if t["key"] == key), CARD_TIERS[-1])


def card_prize_for(conn, tier_name):
    """奖品沿用「奖项设置」里同名奖项的奖品，未填写则留空。"""
    for a in get_awards(conn):
        if a.get("name") == tier_name:
            return str(a.get("prize", "") or "")
    return ""


def public_card_round(data):
    """未翻开的卡片不暴露奖项，只在翻开后回传标记，避免提前看到结果。"""
    if not data:
        return None
    flipped = list(data.get("flipped", []))
    revealed_all = data.get("revealed") or []
    revealed = [revealed_all[i] if i < len(revealed_all) and f else None
                for i, f in enumerate(flipped)]
    return {
        "roundNo": data.get("roundNo", 0),
        "assigned": list(data.get("assigned", [])),
        "flipped": flipped,
        "revealed": revealed,
        "createdAt": data.get("createdAt", 0),
    }


@app.route("/api/cards/state")
def cards_state():
    conn = get_conn()
    data = get_card_round(conn)
    people = []
    if data:
        nos = data["assigned"]
        placeholders = ",".join("?" for _ in nos)
        rows = conn.execute(
            "SELECT work_no, name, dept FROM user_list WHERE work_no IN (%s)" % placeholders,
            nos,
        ).fetchall()
        by_no = {r["work_no"]: r for r in rows}
        for no in nos:
            r = by_no.get(no)
            people.append({"workNo": no, "name": r["name"], "dept": r["dept"]} if r else None)
    conn.close()
    return jsonify({
        "ok": True,
        "round": public_card_round(data),
        "people": people,
        "tiers": CARD_TIERS,
        "total": CARD_TOTAL,
    })


@app.route("/api/cards/draw", methods=["POST"])
def cards_draw():
    """洗牌：从尚未参与过的人中抽 9 位，并随机排列 1/3/5 奖等（不写中奖表）。"""
    conn = get_conn()
    prev = get_card_round(conn)
    pending = sum(1 for v in (prev.get("flipped", []) if prev else []) if not v)
    if pending > 0:
        conn.close()
        return fail("请先翻完当前轮次剩余的 %d 张卡片，再开始新一轮" % pending)

    history = ensure_history(conn)
    rows = conn.execute("SELECT work_no, name, dept FROM user_list WHERE is_won = 0").fetchall()
    pool = [dict(r) for r in rows if r["work_no"] not in history]
    if len(pool) < CARD_TOTAL:
        conn.close()
        log_event("卡牌抽取失败", "可抽人数不足 %d 人（剩余 %d）" % (CARD_TOTAL, len(pool)))
        return fail("可抽人数不足 %d 人，请导入新名单或清空记录" % CARD_TOTAL)

    picked = random.sample(pool, CARD_TOTAL)
    tiers = []
    for t in CARD_TIERS:
        tiers.extend([t["key"]] * t["count"])
    random.shuffle(tiers)
    round_data = {
        "roundNo": int((prev or {}).get("roundNo", 0)) + 1,
        "assigned": [p["work_no"] for p in picked],
        "tiers": tiers,
        "flipped": [False] * CARD_TOTAL,
        "revealed": [None] * CARD_TOTAL,
        "createdAt": int(datetime.now().timestamp() * 1000),
    }
    set_state(conn, "card_round", round_data)
    history.update(p["work_no"] for p in picked)
    set_state(conn, "drawn_history", sorted(history))
    conn.commit()
    conn.close()
    detail = "幸运翻牌第 %d 轮洗牌 %d 张（一等奖1/二等奖3/三等奖5）：" % (
        round_data["roundNo"], CARD_TOTAL)
    detail += "、".join("%s %s（%s）" % (p["work_no"], p["name"], p["dept"]) for p in picked)
    log_event("卡牌洗牌", detail)
    return jsonify({
        "ok": True,
        "round": public_card_round(round_data),
        "people": [{"workNo": p["work_no"], "name": p["name"], "dept": p["dept"]} for p in picked],
        "remaining": max(0, len(pool) - CARD_TOTAL),
    })


def reveal_card(conn, round_data, index):
    """翻开第 index 张卡：写中奖表、置 is_won，返回 winner/tier。"""
    work_no = round_data["assigned"][index]
    person = conn.execute(
        "SELECT work_no, name, dept FROM user_list WHERE work_no = ?", (work_no,)
    ).fetchone()
    if not person:
        return None, "名单已变更，请重新洗牌"
    tier = card_tier_by_key(round_data["tiers"][index])
    prize = card_prize_for(conn, tier["name"])
    won_at = int(datetime.now().timestamp() * 1000)
    cur = conn.execute("""
        INSERT OR IGNORE INTO winner_list (work_no, name, dept, award, prize, round, egg, won_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    """, (person["work_no"], person["name"], person["dept"], tier["name"], prize,
          round_data["roundNo"], index + 1, won_at))
    if cur.rowcount == 0:
        return None, "%s %s 已中过奖" % (person["work_no"], person["name"])
    conn.execute("UPDATE user_list SET is_won = 1 WHERE work_no = ?", (work_no,))
    round_data["flipped"][index] = True
    revealed = round_data.get("revealed") or [None] * CARD_TOTAL
    while len(revealed) <= index:
        revealed.append(None)
    revealed[index] = {"tier": tier["key"], "name": tier["name"],
                       "color": tier["color"], "prize": prize}
    round_data["revealed"] = revealed
    winner = {
        "workNo": person["work_no"], "name": person["name"], "dept": person["dept"],
        "award": tier["name"], "prize": prize, "round": round_data["roundNo"],
        "card": index + 1, "wonAt": won_at, "tier": tier,
    }
    return winner, ""


@app.route("/api/cards/flip", methods=["POST"])
def cards_flip():
    data = request.get_json(silent=True) or {}
    try:
        index = int(data.get("index", -1))
    except (TypeError, ValueError):
        return fail("index 无效")
    conn = get_conn()
    round_data = get_card_round(conn)
    if not round_data or index < 0 or index >= len(round_data["assigned"]):
        conn.close()
        return fail("当前没有可翻开的卡片")
    if round_data["flipped"][index]:
        conn.close()
        return fail("该卡片已翻开")
    winner, err = reveal_card(conn, round_data, index)
    if err:
        conn.rollback()
        conn.close()
        return fail(err)
    set_state(conn, "card_round", round_data)
    conn.commit()
    conn.close()
    sync_winners_csv()
    log_event("卡牌翻牌", "第 %d 轮第 %d 张卡 → %s %s（%s），%s %s，奖品=%s，名单已同步到 CSV" % (
        round_data["roundNo"], index + 1, winner["workNo"], winner["name"], winner["dept"],
        winner["award"], winner["prize"] or "奖品未填写", winner["prize"] or "未填写"))
    return jsonify({
        "ok": True,
        "winner": winner,
        "tier": winner["tier"],
        "flipped": round_data["flipped"],
        "round": public_card_round(round_data),
    })


@app.route("/api/cards/prizes", methods=["POST"])
def cards_prizes():
    """只修改翻牌三个奖等的礼品，保留其他奖项配置与当前奖项不变。"""
    data = request.get_json(silent=True) or {}
    prizes = data.get("prizes")
    if not isinstance(prizes, dict):
        return fail("奖品格式错误")
    tier_names = {t["name"] for t in CARD_TIERS}
    conn = get_conn()
    awards = get_awards(conn)
    updated = []
    for a in awards:
        if a.get("name") in tier_names and a["name"] in prizes:
            a["prize"] = str(prizes[a["name"]] or "").strip()[:100]
            updated.append(a["name"])
    set_state(conn, "awards", awards)
    conn.commit()
    conn.close()
    log_event("卡牌礼品设置", "更新：" + ("、".join(
        "%s=%s" % (n, prizes[n]) for n in updated) if updated else "无变更"))
    return jsonify({"ok": True, "awards": awards, "updated": updated})


# ---------- 清空中奖记录 ----------
@app.route("/api/clear", methods=["POST"])
def clear():
    conn = get_conn()
    conn.execute("DELETE FROM winner_list")
    conn.execute("UPDATE user_list SET is_won = 0")
    conn.execute("DELETE FROM lottery_state WHERE key IN ('card_round', 'drawn_history')")
    conn.commit()
    conn.close()
    sync_winners_csv()
    log_event("清空记录", "中奖记录、中奖标记与抽奖状态已重置，本地 CSV 已同步")
    return jsonify({"ok": True})


# ---------- 导入名单 ----------
def replace_roster(people, demo=False, label="导入名单"):
    """people: (work_no, name, dept) 三元组"""
    conn = get_conn()
    conn.execute("DELETE FROM winner_list")
    conn.execute("DELETE FROM user_list")
    if people:
        conn.executemany(
            "INSERT INTO user_list (work_no, name, dept, is_won) VALUES (?, ?, ?, 0)",
            people,
        )
    conn.execute("DELETE FROM lottery_state WHERE key NOT IN ('awards')")
    set_state(conn, "demo", demo)
    conn.commit()
    conn.close()
    sync_winners_csv()
    log_event(label, "名单人数=%d，中奖记录与抽奖状态已重置，本地 CSV 已同步" % len(people))


@app.route("/api/roster/import", methods=["POST"])
def import_roster():
    data = request.get_json(silent=True) or {}
    people = data.get("people")
    if not isinstance(people, list) or not people:
        return fail("人员列表为空或格式错误")
    clean = []
    seen = set()
    auto_no = 1
    for p in people:
        if not isinstance(p, dict):
            continue
        work_no = str(p.get("workNo", "")).strip()
        name = str(p.get("name", "")).strip()
        dept = str(p.get("dept", "")).strip() or "未分组"
        if not work_no:
            while 'A%05d' % auto_no in seen:
                auto_no += 1
            work_no = 'A%05d' % auto_no
        if not name or work_no in seen:
            continue
        seen.add(work_no)
        clean.append((work_no, name, dept))
        auto_no += 1
    if not clean:
        return fail("未解析到有效人员")
    if len(clean) > 20000:
        return fail("单次最多导入 20000 人")
    replace_roster(clean, False, "名单导入")
    return jsonify({"ok": True, "count": len(clean)})


def demo_rows(n=2000):
    surnames = list('王李张刘陈杨黄赵周吴徐孙马朱胡郭何高林罗郑梁谢宋唐许韩冯邓曹')
    given1 = ['伟','芳','娜','敏','静','丽','强','磊','军','洋','勇','艳','杰','娟','涛','明','超','霞','平','刚','文','辉','俊','峰','晨','宇','轩','欣怡','浩然','子墨']
    given2 = ['华','建','国','秀','志','小','嘉','一','思','雨','梓','子']
    depts = ['产品研发中心','市场营销部','人力资源部','财务管理部','客户成功部','供应链中心','设计中心','数据中台','总裁办','行政部']
    out = []
    for i in range(n):
        s = surnames[(i * 7 + i // 13) % len(surnames)]
        g = given1[(i * 11 + i // 29) % len(given1)] + (given2[(i * 5) % len(given2)] if i % 3 == 0 else '')
        out.append(('E%05d' % (i + 1), s + g, depts[(i * 3 + i // 17) % len(depts)]))
    return out


@app.route("/api/roster/demo", methods=["POST"])
def demo_roster():
    replace_roster(demo_rows(2000), True, "演示名单生成")
    return jsonify({"ok": True, "count": 2000})


# ---------- 奖项设置 ----------
@app.route("/api/awards")
def awards_api():
    conn = get_conn()
    awards = get_awards(conn)
    conn.close()
    return jsonify({"ok": True, "awards": awards})


# ---------- 本地文件 ----------
@app.route("/api/local-files")
def local_files():
    conn = get_conn()
    winners_count = conn.execute("SELECT COUNT(*) AS c FROM winner_list").fetchone()["c"]
    conn.close()
    return jsonify({
        "ok": True,
        "winnersCsv": os.path.basename(WINNERS_CSV),
        "logFile": os.path.basename(LOG_FILE),
        "winners": winners_count,
        "logLines": sum(1 for _ in open(LOG_FILE, encoding="utf-8")) if os.path.exists(LOG_FILE) else 0,
    })


@app.route("/api/download/winners")
def download_winners():
    sync_winners_csv()
    return send_file(WINNERS_CSV, as_attachment=True, download_name="中奖名单.csv",
                     mimetype="text/csv; charset=utf-8")


@app.route("/api/download/log")
def download_log():
    if not os.path.exists(LOG_FILE):
        log_event("日志下载", "日志文件尚未生成")
    return send_file(LOG_FILE, as_attachment=True, download_name="抽奖日志.log",
                     mimetype="text/plain; charset=utf-8")


# ---------- 静态页面 ----------
CARDS_DIR = os.path.join(APP_DIR, "cards")
STATIC_ASSETS = {"favicon.ico", "favicon.png", "Bingo.mp3", "demo.csv"}


@app.route("/")
@app.route("/cards")
@app.route("/card")
def cards_index():
    return send_from_directory(CARDS_DIR, "index.html")


@app.route("/cards/<path:filename>")
def cards_assets(filename):
    return send_from_directory(CARDS_DIR, filename)


@app.route("/<path:filename>")
def assets(filename):
    if filename not in STATIC_ASSETS:
        return fail("资源不存在", 404)
    return send_from_directory(APP_DIR, filename)


if __name__ == "__main__":
    print("幸运翻牌抽奖后端已启动: http://127.0.0.1:8003")
    print("SQLite 数据库: " + DB_PATH)
    app.run(host="127.0.0.1", port=8003, debug=False, threaded=True)
