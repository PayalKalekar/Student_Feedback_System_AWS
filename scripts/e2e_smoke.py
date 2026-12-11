"""Post-deploy smoke test against the live stack. Creates a throwaway @vit.edu user, signs in, calls the API, deletes the user.
Env: STACK (stack name), SITE (website url), AWS_REGION. Needs AWS credentials (the pipeline already has them)."""
import json, os, sys, time, urllib.error, urllib.request, uuid
import boto3

STACK, SITE, REGION = os.environ["STACK"], os.environ["SITE"].rstrip("/"), os.environ.get("AWS_REGION", "ap-southeast-2")
DOMAIN = os.environ.get("ALLOWED_DOMAIN", "vit.edu")
cf = boto3.client("cloudformation", region_name=REGION)
out = {o["OutputKey"]: o["OutputValue"] for o in cf.describe_stacks(StackName=STACK)["Stacks"][0]["Outputs"]}
idp = boto3.client("cognito-idp", region_name=REGION)

def http(url, method="GET", body=None, token=None):
    h = {"Content-Type": "application/json"}
    if token: h["Authorization"] = "Bearer " + token
    req = urllib.request.Request(url, method=method, headers=h, data=json.dumps(body).encode() if body is not None else None)
    try:
        with urllib.request.urlopen(req, timeout=20) as r: return r.status, r.read().decode()
    except urllib.error.HTTPError as e: return e.code, e.read().decode()

def check(name, ok, detail=""):
    print(("PASS " if ok else "FAIL ") + name, detail if not ok else ""); 
    if not ok: check.failed = True
check.failed = False

# 1. website is up and serves the app
code, body = http(SITE + "/")
check("website serves index.html", code == 200 and "CoursePulse" in body, code)
code, body = http(SITE + "/privacy.html"); check("privacy page exists", code == 200, code)
check("no unreplaced placeholders", "__SITE_URL__" not in http(SITE + "/")[1] and "__CONTACT_EMAIL__" not in http(SITE + "/privacy.html")[1])

# 2. API rejects anonymous callers
for m in ("GET", "POST", "PUT", "DELETE"):
    check(f"{m} /feedback without token is 401", http(out["ApiUrl"], m, {} if m != "GET" else None)[0] == 401)
check("POST /admin without token is 401", http(out["ApiUrl"].replace("/feedback", "/admin"), "POST", {})[0] == 401)

# 3. real sign-in as a throwaway student
email, pw = f"ci-{uuid.uuid4().hex[:10]}@{DOMAIN}", "Ci-" + uuid.uuid4().hex + "aA1!"
pool, client = out["UserPoolId"], out["UserPoolClientId"]
try:
    idp.admin_create_user(UserPoolId=pool, Username=email, MessageAction="SUPPRESS",
                          UserAttributes=[{"Name": "email", "Value": email}, {"Name": "email_verified", "Value": "true"}])
    idp.admin_set_user_password(UserPoolId=pool, Username=email, Password=pw, Permanent=True)
    tok = idp.initiate_auth(ClientId=client, AuthFlow="USER_PASSWORD_AUTH", AuthParameters={"USERNAME": email, "PASSWORD": pw})["AuthenticationResult"]["IdToken"]
    code, body = http(out["ApiUrl"], token=tok); data = json.loads(body)
    check("student can load their dashboard", code == 200 and data.get("role") == "student" and "courses" in data, (code, body[:200]))
    check("student cannot use admin actions", http(out["ApiUrl"].replace("/feedback", "/admin"), "POST", {"action": "seed"}, tok)[0] == 403)
    check("student asking for staff views still only gets student data", http(out["ApiUrl"] + "?view=stats", token=tok)[0] == 200 and json.loads(http(out["ApiUrl"] + "?view=stats", token=tok)[1]).get("role") == "student")
    check("invalid review is rejected", http(out["ApiUrl"], "POST", {"courseId": "nope", "scores": {}, "comment": "x"}, tok)[0] == 400)
finally:
    try: idp.admin_delete_user(UserPoolId=pool, Username=email)
    except Exception as e: print("cleanup warning:", e)
sys.exit(1 if check.failed else 0)
