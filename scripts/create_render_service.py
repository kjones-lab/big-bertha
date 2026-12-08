#!/usr/bin/env python3
"""Create the big-bertha web service on Render, set env vars, trigger first deploy.
Prints a JSON summary with ids/status only — never credentials.
"""
import json, sys, urllib.request, urllib.error
sys.path.insert(0, "/opt/muse/skills/custom-connector-setup/bin")
from dynamic_credentials import add_surrogate_to_request, read_json_response

API = "https://api.render.com/v1"
OWNER = "tea-dc2us62jnfac73aopol0"

class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        raise RuntimeError("redirect refused")

def call(method, path, payload=None):
    data = json.dumps(payload).encode() if payload is not None else None
    req = urllib.request.Request(API + path, data=data, method=method)
    req.add_header("Accept", "application/json")
    if data: req.add_header("Content-Type", "application/json")
    add_surrogate_to_request(req, "custom.render", allowed_hosts=["api.render.com"])
    try:
        with urllib.request.build_opener(NoRedirect()).open(req, timeout=60) as resp:
            return resp.status, read_json_response(resp)
    except urllib.error.HTTPError as e:
        return e.code, {"error": e.read().decode("utf-8", "replace")[:600]}

# reuse existing service if present
s, lst = call("GET", "/services?limit=50")
existing = None
if s == 200 and isinstance(lst, list):
    for item in lst:
        svc0 = item.get("service", {})
        if svc0.get("name") == "big-bertha":
            existing = svc0
            break
if existing:
    print(json.dumps({"ok": True, "reused": True, "service_id": existing["id"], "url": existing.get("serviceDetails", {}).get("url", "")}))
    sys.exit(0)

payload = {
    "type": "web_service",
    "name": "big-bertha",
    "ownerId": OWNER,
    "repo": "https://github.com/kjones-lab/big-bertha",
    "branch": "main",
    "autoDeploy": "yes",
    "serviceDetails": {
        "env": "node",
        "plan": "starter",
        "region": "oregon",
        "envSpecificDetails": {"buildCommand": "npm install", "startCommand": "npm start"},
        "disk": {"name": "big-bertha-data", "mountPath": "/var/data", "sizeGB": 1},
    },
}
s, svc = call("POST", "/services", payload)
if s not in (200, 201):
    print(json.dumps({"ok": False, "step": "create", "status": s, "error": svc.get("error")})); sys.exit(1)
service_id = svc["id"]
url = svc.get("serviceDetails", {}).get("url", "")

env_vars = [
    {"key": "NODE_VERSION", "value": "24"},
    {"key": "DATA_DIR", "value": "/var/data"},
]
s, ev = call("PUT", f"/services/{service_id}/env-vars", env_vars)
if s not in (200, 201):
    print(json.dumps({"ok": False, "step": "env-vars", "status": s, "service_id": service_id, "error": ev.get("error")})); sys.exit(1)

s, dep = call("POST", f"/services/{service_id}/deploys", {"clearCache": "do_not_clear"})
deploy_id = dep.get("id") if isinstance(dep, dict) else None
deploy_status = dep.get("status") if isinstance(dep, dict) else None
print(json.dumps({"ok": True, "service_id": service_id, "url": url, "env_vars_set": len(env_vars), "deploy_http": s, "deploy_id": deploy_id, "deploy_status": deploy_status, "deploy_error": dep.get("error") if isinstance(dep, dict) else None}))
