"""Unit tests for the Lambda code embedded in template.yaml (AWS calls are mocked)."""
import base64, json, os, sys, time, types, unittest
from unittest import mock
import yaml

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
NOW = int(time.time())
ENV = {"TABLE_NAME": "t", "COURSES_TABLE": "c", "ENROLL_TABLE": "e", "TOPIC_ARN": "arn:topic", "SENTIMENT": "true"}


def template():
    yaml.SafeLoader.add_multi_constructor("!", lambda loader, suffix, node: None)
    with open(os.path.join(ROOT, "template.yaml")) as f:
        return yaml.safe_load(f)


def load_handler():
    code = template()["Resources"]["FeedbackFunction"]["Properties"]["Code"]["ZipFile"]
    ns = {}
    fake = types.SimpleNamespace(resource=mock.MagicMock(), client=mock.MagicMock())
    with mock.patch.dict(sys.modules, {"boto3": fake}):
        exec(code, ns)
    return ns


def event(method, body=None, qs=None, groups="", email="a@vit.edu", sub="u1", path="/feedback"):
    claims = {"sub": sub, "email": email, "cognito:groups": groups}
    return {"requestContext": {"http": {"method": method, "path": path}, "authorizer": {"jwt": {"claims": claims}}},
            "body": json.dumps(body) if body is not None else None, "queryStringParameters": qs}


def course(cid="cloud", opens=NOW - 100, closes=NOW + 1000, faculty=(), audience="all"):
    return {"courseId": cid, "title": cid.title(), "icon": "x", "faculty": list(faculty), "audience": audience,
            "opensAt": opens, "closesAt": closes}


SCORES = {"teaching": 5, "content": 4, "pace": 3, "assignments": 4}
VALID = {"courseId": "cloud", "scores": SCORES, "comment": "Great course"}


class Base(unittest.TestCase):
    def setUp(self):
        env = mock.patch.dict(os.environ, ENV)
        env.start(); self.addCleanup(env.stop)
        self.ns = load_handler()
        self.reviews, self.courses, self.enroll = mock.MagicMock(), mock.MagicMock(), mock.MagicMock()
        self.sns, self.comp = mock.MagicMock(), mock.MagicMock()
        self.ns.update(reviews=self.reviews, courses_t=self.courses, enroll_t=self.enroll, sns=self.sns, comprehend=self.comp)
        self.courses.scan.return_value = {"Items": [course("cloud")]}
        self.enroll.query.return_value = {"Items": []}
        self.reviews.query.return_value = {"Items": []}
        self.comp.detect_sentiment.return_value = {"Sentiment": "POSITIVE"}

    def call(self, *a, **k):
        r = self.ns["handler"](event(*a, **k), None)
        return r["statusCode"], json.loads(r["body"])


class StudentTests(Base):
    def test_student_sees_only_visible_courses_and_own_items(self):
        self.courses.scan.return_value = {"Items": [course("cloud"), course("secret", audience="list")]}
        self.reviews.query.return_value = {"Items": [{"userId": "u1", "courseId": "cloud", "createdAt": 1, "who": "a@vit.edu"}]}
        code, res = self.call("GET")
        self.assertEqual(res["role"], "student")
        self.assertEqual([c["id"] for c in res["courses"]], ["cloud"])
        self.assertNotIn("userId", res["items"][0]); self.assertNotIn("who", res["items"][0])

    def test_enrolled_student_sees_list_course(self):
        self.courses.scan.return_value = {"Items": [course("secret", audience="list")]}
        self.enroll.query.return_value = {"Items": [{"email": "a@vit.edu", "courseId": "secret"}]}
        self.assertEqual(self.call("GET")[1]["courses"][0]["id"], "secret")

    def test_not_enrolled_cannot_review(self):
        self.courses.scan.return_value = {"Items": [course("cloud", audience="list")]}
        self.assertEqual(self.call("POST", VALID)[0], 403)
        self.reviews.put_item.assert_not_called()

    def test_valid_post_saves_scores_and_sentiment(self):
        self.reviews.query.return_value = {"Items": []}
        self.assertEqual(self.call("POST", VALID)[0], 201)
        item = self.reviews.put_item.call_args.kwargs["Item"]
        self.assertEqual(item["scores"], SCORES); self.assertEqual(float(item["rating"]), 4.0)
        self.assertEqual(item["sentiment"], "positive"); self.assertEqual(item["who"], "a@vit.edu")
        self.sns.publish.assert_not_called()

    def test_anonymous_review_stores_no_email(self):
        self.call("POST", {**VALID, "anonymous": True})
        item = self.reviews.put_item.call_args.kwargs["Item"]
        self.assertNotIn("who", item); self.assertTrue(item["anonymous"])
        self.assertNotIn("a@vit.edu", json.dumps(item, default=str))

    def test_sentiment_failure_does_not_block_review(self):
        self.comp.detect_sentiment.side_effect = Exception("down")
        self.assertEqual(self.call("POST", VALID)[0], 201)
        self.assertNotIn("sentiment", self.reviews.put_item.call_args.kwargs["Item"])

    def test_one_email_when_last_course_is_reviewed(self):
        self.reviews.query.return_value = {"Items": [{"courseId": "cloud"}]}
        self.call("POST", VALID)
        self.sns.publish.assert_called_once()
        self.assertNotIn("Great course", self.sns.publish.call_args.kwargs["Message"])

    def test_no_email_while_courses_remain(self):
        self.courses.scan.return_value = {"Items": [course("cloud"), course("dsa")]}
        self.reviews.query.return_value = {"Items": [{"courseId": "cloud"}]}
        self.call("POST", VALID)
        self.sns.publish.assert_not_called()

    def test_email_failure_does_not_lose_feedback(self):
        self.reviews.query.return_value = {"Items": [{"courseId": "cloud"}]}
        self.sns.publish.side_effect = Exception("boom")
        self.assertEqual(self.call("POST", VALID)[0], 201)

    def test_duplicate_course_rejected(self):
        self.reviews.put_item.side_effect = Exception("ConditionalCheckFailedException")
        self.assertEqual(self.call("POST", VALID)[0], 409)

    def test_bad_input_rejected(self):
        bad = [{**VALID, "scores": {**SCORES, "pace": 6}}, {**VALID, "scores": {"teaching": 5}}, {**VALID, "scores": None},
               {**VALID, "comment": ""}, {**VALID, "courseId": ""}, {**VALID, "scores": {**SCORES, "pace": "x"}}]
        for b in bad:
            self.assertEqual(self.call("POST", b)[0], 400, b)
        self.assertEqual(self.call("POST", {**VALID, "courseId": "nope"})[0], 400)
        self.reviews.put_item.assert_not_called()

    def test_faculty_cannot_review_own_course(self):
        self.courses.scan.return_value = {"Items": [course("cloud", faculty=["a@vit.edu"])]}
        self.assertEqual(self.call("POST", VALID)[0], 403)

    def test_window_enforced_for_post_put_delete(self):
        for c, word in ((course(opens=NOW + 500, closes=NOW + 900), "not open yet"), (course(opens=NOW - 900, closes=NOW - 5), "closed")):
            self.courses.scan.return_value = {"Items": [c]}
            for call in (lambda: self.call("POST", VALID), lambda: self.call("PUT", VALID), lambda: self.call("DELETE", qs={"courseId": "cloud"})):
                code, res = call()
                self.assertEqual(code, 403); self.assertIn(word, res["error"])
        self.reviews.put_item.assert_not_called(); self.reviews.delete_item.assert_not_called()

    def test_edit_keeps_created_at(self):
        self.reviews.get_item.return_value = {"Item": {"createdAt": 123, "comment": "Great course", "sentiment": "positive"}}
        self.assertEqual(self.call("PUT", {**VALID, "scores": {**SCORES, "pace": 5}})[0], 200)
        item = self.reviews.put_item.call_args.kwargs["Item"]
        self.assertEqual(item["createdAt"], 123); self.assertIn("updatedAt", item)
        self.comp.detect_sentiment.assert_not_called()       # comment unchanged, no new analysis

    def test_edit_missing_review_is_404(self):
        self.reviews.get_item.return_value = {}
        self.assertEqual(self.call("PUT", VALID)[0], 404)

    def test_withdraw(self):
        self.assertEqual(self.call("DELETE", qs={"courseId": "cloud"})[0], 200)
        self.reviews.delete_item.side_effect = Exception("ConditionalCheckFailedException")
        self.assertEqual(self.call("DELETE", qs={"courseId": "cloud"})[0], 404)


class StaffTests(Base):
    def test_faculty_only_sees_own_courses(self):
        self.courses.scan.return_value = {"Items": [course("cloud", faculty=["a@vit.edu"]), course("dsa")]}
        code, res = self.call("GET")
        self.assertEqual(res["role"], "faculty"); self.assertEqual([c["id"] for c in res["courses"]], ["cloud"])
        self.assertEqual(self.call("GET", qs={"view": "list", "courseId": "dsa"})[0], 403)
        self.assertEqual(self.call("GET", qs={"view": "list", "courseId": "cloud"})[0], 200)

    def test_admin_sees_all_courses(self):
        self.courses.scan.return_value = {"Items": [course("cloud"), course("dsa")]}
        res = self.call("GET", groups="[admins]")[1]
        self.assertEqual(res["role"], "admin"); self.assertEqual(len(res["courses"]), 2)

    def test_groups_must_match_exactly(self):
        self.assertEqual(self.call("GET", groups="[superadmins]")[1]["role"], "student")

    def test_list_pages_and_hides_anonymous_identity(self):
        self.reviews.query.return_value = {"Items": [
            {"userId": "u9", "courseId": "cloud", "createdAt": 5, "anonymous": True, "comment": "x"},
            {"userId": "u8", "courseId": "cloud", "createdAt": 4, "who": "b@vit.edu", "comment": "y"}],
            "LastEvaluatedKey": {"userId": "u8", "courseId": "cloud", "createdAt": 4}}
        code, res = self.call("GET", groups="[admins]", qs={"view": "list", "courseId": "cloud", "limit": "2"})
        self.assertEqual([i["who"] for i in res["items"]], ["Anonymous", "b@vit.edu"])
        self.assertNotIn("userId", json.dumps(res))
        kw = self.reviews.query.call_args.kwargs
        self.assertEqual(kw["IndexName"], "ByCourse"); self.assertFalse(kw["ScanIndexForward"]); self.assertEqual(kw["Limit"], 2)
        self.reviews.query.reset_mock()
        self.call("GET", groups="[admins]", qs={"view": "list", "courseId": "cloud", "next": res["next"], "from": "10", "to": "20"})
        kw = self.reviews.query.call_args.kwargs
        self.assertEqual(kw["ExclusiveStartKey"]["userId"], "u8")
        self.assertEqual((kw["ExpressionAttributeValues"][":a"], kw["ExpressionAttributeValues"][":b"]), (10, 20))

    def test_bad_page_token_and_numbers_rejected(self):
        for qs in ({"next": "%%%"}, {"limit": "abc"}, {"from": "x"}):
            self.assertEqual(self.call("GET", groups="[admins]", qs={"view": "list", "courseId": "cloud", **qs})[0], 400)

    def test_stats(self):
        self.reviews.query.return_value = {"Items": [
            {"courseId": "cloud", "rating": 5, "scores": SCORES, "sentiment": "positive", "createdAt": NOW},
            {"courseId": "cloud", "rating": 2, "scores": {k: 2 for k in SCORES}, "sentiment": "negative", "createdAt": NOW}]}
        res = self.call("GET", groups="[admins]", qs={"view": "stats"})[1]
        self.assertEqual((res["total"], res["avg"], res["satisfied"]), (2, 3.5, 50))
        self.assertEqual(res["sentiment"], {"positive": 1, "negative": 1})
        self.assertEqual(res["perCourse"]["cloud"]["questions"]["teaching"], 3.5)
        self.assertEqual(len(res["trend"]), 1)

    def test_stats_without_reviews(self):
        res = self.call("GET", groups="[admins]", qs={"view": "stats"})[1]
        self.assertEqual((res["total"], res["avg"], res["satisfied"]), (0, None, 0))


class AdminActionTests(Base):
    def admin(self, body, **k):
        return self.call("POST", body, groups="[admins]", path="/admin", **k)

    def test_only_admins(self):
        self.assertEqual(self.call("POST", {"action": "seed"}, path="/admin")[0], 403)
        self.courses.put_item.assert_not_called()

    def test_seed_only_when_empty(self):
        self.assertEqual(self.admin({"action": "seed"})[0], 409)
        self.courses.scan.return_value = {"Items": []}
        self.assertEqual(self.admin({"action": "seed"})[0], 200)
        self.assertEqual(self.courses.put_item.call_count, 5)

    def test_save_course_validation(self):
        ok = {"action": "saveCourse", "id": "ml-101", "title": "ML", "icon": "x", "faculty": ["T@vit.edu"],
              "opensAt": 10, "closesAt": 20, "audience": "list"}
        self.assertEqual(self.admin(ok)[0], 200)
        self.assertEqual(self.courses.put_item.call_args.kwargs["Item"]["faculty"], ["t@vit.edu"])
        for bad in ({"id": "Bad Id"}, {"title": ""}, {"closesAt": 5}, {"audience": "x"}, {"faculty": ["nope"]}, {"opensAt": "x"}):
            self.assertEqual(self.admin({**ok, **bad})[0], 400, bad)

    def test_delete_course_blocked_when_reviews_exist(self):
        self.reviews.query.return_value = {"Items": [{"courseId": "cloud"}]}
        self.assertEqual(self.admin({"action": "deleteCourse", "id": "cloud"})[0], 409)
        self.reviews.query.return_value = {"Items": []}
        self.assertEqual(self.admin({"action": "deleteCourse", "id": "cloud"})[0], 200)

    def test_enroll_and_unenroll(self):
        self.assertEqual(self.admin({"action": "enroll", "courseId": "cloud", "emails": ["A@vit.edu", "b@vit.edu"]})[0], 200)
        self.assertEqual(self.enroll.put_item.call_count, 2)
        self.assertEqual(self.admin({"action": "unenroll", "courseId": "cloud", "emails": ["a@vit.edu"]})[0], 200)
        self.assertEqual(self.admin({"action": "enroll", "courseId": "nope", "emails": ["a@vit.edu"]})[0], 400)
        self.assertEqual(self.admin({"action": "enroll", "courseId": "cloud", "emails": ["bad"]})[0], 400)

    def test_unknown_action_and_bad_json(self):
        self.assertEqual(self.admin({"action": "x"})[0], 400)
        r = self.ns["handler"]({**event("POST", path="/admin", groups="[admins]"), "body": "{not json"}, None)
        self.assertEqual(r["statusCode"], 400)


class TemplateTests(unittest.TestCase):
    def setUp(self): self.t = template()

    def test_fits_cloudformation_direct_upload_limit(self):
        # `aws cloudformation deploy` sends the template inline, which allows 51,200 bytes
        self.assertLess(os.path.getsize(os.path.join(ROOT, "template.yaml")), 50000)

    def test_data_is_protected(self):
        for name in ("FeedbackTable", "CoursesTable", "EnrollmentsTable", "UserPool"):
            r = self.t["Resources"][name]
            self.assertEqual((r["DeletionPolicy"], r["UpdateReplacePolicy"]), ("Retain", "Retain"), name)

    def test_every_route_needs_jwt(self):
        routes = [r for r in self.t["Resources"].values() if r["Type"] == "AWS::ApiGatewayV2::Route"]
        self.assertGreaterEqual(len(routes), 5)
        for r in routes: self.assertEqual(r["Properties"]["AuthorizationType"], "JWT")

    def test_lambda_env_covers_code(self):
        props = self.t["Resources"]["FeedbackFunction"]["Properties"]
        for k in ("TABLE_NAME", "COURSES_TABLE", "ENROLL_TABLE", "TOPIC_ARN", "SENTIMENT"):
            self.assertIn(k, props["Environment"]["Variables"])
        self.assertIn("os.environ[\"ENROLL_TABLE\"]", props["Code"]["ZipFile"])

    def test_alarms_exist(self):
        alarms = [n for n, r in self.t["Resources"].items() if r["Type"] == "AWS::CloudWatch::Alarm"]
        self.assertGreaterEqual(len(alarms), 5)


def load_presignup():
    code = template()["Resources"]["PreSignUpFunction"]["Properties"]["Code"]["ZipFile"]
    ns = {}; exec(code, ns); return ns["handler"]


class PreSignUpTests(unittest.TestCase):
    def setUp(self):
        env = mock.patch.dict(os.environ, {"ALLOWED_DOMAIN": "vit.edu"}); env.start(); self.addCleanup(env.stop)
        self.h = load_presignup()
    def call(self, email): return self.h({"request": {"userAttributes": {"email": email}}}, None)
    def test_allowed_domain_passes(self): self.assertTrue(self.call("a.b@vit.edu"))
    def test_case_insensitive(self): self.assertTrue(self.call("A.B@VIT.EDU"))
    def test_other_domains_rejected(self):
        for bad in ("a@gmail.com", "a@evil-vit.edu", "a@vit.edu.evil.com", "a@evil.com@vit.edu", ""):
            with self.assertRaises(Exception): self.call(bad)


if __name__ == "__main__":
    unittest.main()
