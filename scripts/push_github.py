#!/usr/bin/env python3
"""Create kjones-lab/big-bertha if missing, then push ~/workspace/big-bertha-hosted/
to main via the GitHub Git Data API using the custom.github surrogate credential.
Prints a JSON summary only — never file contents or credentials.
"""
import base64, json, os, sys, urllib.request, urllib.error
from concurrent.futures import ThreadPoolExecutor
sys.path.insert(0, "/opt/muse/skills/custom-connector-setup/bin")
from dynamic_credentials import add_surrogate_to_request, read_json_response

REPO = "kjones-lab/big-bertha"
ROOT = os.path.expanduser("~/workspace/big-bertha-hosted")
BASE = "https://api.github.com/repos/" + REPO

class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        raise RuntimeError("redirect refused")

def call(method, path, payload=None, base=BASE):
    data = json.dumps(payload).encode() if payload is not None else None
    req = urllib.request.Request(base + path, data=data, method=method)
    req.add_header("Accept", "application/vnd.github+json")
    req.add_header("X-GitHub-Api-Version", "2022-11-28")
    if data: req.add_header("Content-Type", "application/json")
    add_surrogate_to_request(req, "custom.github", allowed_hosts=["api.github.com"])
    try:
        with urllib.request.build_opener(NoRedirect()).open(req, timeout=120) as resp:
            return resp.status, read_json_response(resp)
    except urllib.error.HTTPError as e:
        return e.code, {"error": e.read().decode("utf-8", "replace")[:300]}

# 1) create repo if it does not exist
s, d = call("GET", "")
created = False
if s == 404:
    s, d = call("POST", "", {"name": "big-bertha", "description": "Big Bertha — 4-player family card game (single player, multiplayer rooms, records, ranking). Installable PWA.", "private": False, "auto_init": False}, base="https://api.github.com/user/repos")
    if s not in (200, 201):
        print(json.dumps({"ok": False, "step": "create_repo", "status": s, "error": d.get("error")})); sys.exit(1)
    created = True
elif s != 200:
    print(json.dumps({"ok": False, "step": "get_repo", "status": s, "error": d.get("error")})); sys.exit(1)

def skip(rel):
    parts = rel.split("/")
    if ".git" in parts or "node_modules" in parts: return True
    if parts[-1] == ".DS_Store" or parts[-1].endswith(".log"): return True
    if parts[0] == "data": return True
    return False

files = []
for dirpath, dirnames, filenames in os.walk(ROOT):
    dirnames[:] = [x for x in dirnames if x not in (".git", "node_modules", "data")]
    for fn in filenames:
        full = os.path.join(dirpath, fn)
        rel = os.path.relpath(full, ROOT)
        if not skip(rel):
            files.append((rel, full))
files.sort()

def call_contents_put(path, payload):
    data = json.dumps(payload).encode()
    req = urllib.request.Request(BASE + "/contents/" + path, data=data, method="PUT")
    req.add_header("Accept", "application/vnd.github+json")
    req.add_header("X-GitHub-Api-Version", "2022-11-28")
    req.add_header("Content-Type", "application/json")
    add_surrogate_to_request(req, "custom.github", allowed_hosts=["api.github.com"])
    try:
        with urllib.request.build_opener(NoRedirect()).open(req, timeout=60) as resp:
            return resp.status, read_json_response(resp)
    except urllib.error.HTTPError as e:
        return e.code, {"error": e.read().decode("utf-8", "replace")[:300]}

s_chk, _ = call("GET", "/git/ref/heads/main")
if s_chk != 200:
    s_init, d_init = call_contents_put("INIT", {"message": "init", "content": base64.b64encode(b"init\n").decode()})
    if s_init not in (200, 201):
        print(json.dumps({"ok": False, "step": "init_commit", "status": s_init, "error": d_init.get("error")})); sys.exit(1)

def make_blob(item):
    rel, full = item
    with open(full, "rb") as f:
        content = base64.b64encode(f.read()).decode()
    s, d = call("POST", "/git/blobs", {"content": content, "encoding": "base64"})
    if s not in (200, 201):
        raise RuntimeError(f"blob failed for {rel}: {s} {d}")
    return {"path": rel, "mode": "100644", "type": "blob", "sha": d["sha"]}

with ThreadPoolExecutor(max_workers=6) as ex:
    tree_entries = list(ex.map(make_blob, files))

s, ref = call("GET", "/git/ref/heads/main")
parent = ref["object"]["sha"] if s == 200 else None

s, tree = call("POST", "/git/trees", {"tree": tree_entries})
if s not in (200, 201): raise RuntimeError(f"tree failed: {s} {tree}")

commit_payload = {"message": "Big Bertha — hosted multiplayer build (accounts, records, ranking, rooms, PWA)", "tree": tree["sha"]}
if parent: commit_payload["parents"] = [parent]
s, commit = call("POST", "/git/commits", commit_payload)
if s not in (200, 201): raise RuntimeError(f"commit failed: {s} {commit}")

if parent:
    s, d = call("PATCH", "/git/refs/heads/main", {"sha": commit["sha"]})
else:
    s, d = call("POST", "/git/refs", {"ref": "refs/heads/main", "sha": commit["sha"]})
if s not in (200, 201): raise RuntimeError(f"ref failed: {s} {d}")

total = sum(os.path.getsize(f) for _, f in files)
print(json.dumps({"ok": True, "repo_created": created, "files_pushed": len(files), "bytes": total, "commit": commit["sha"][:12]}))
