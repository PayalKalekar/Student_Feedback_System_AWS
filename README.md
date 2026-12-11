# CoursePulse: Serverless Student Feedback Platform

Students review the courses they are enrolled in; faculty see results for their own courses; admins manage everything. Fully serverless on AWS, deployed as code, tested and redeployed on every push.

## What it does
| Role | Can do |
|---|---|
| **Student** (`@vit.edu` only, email-verified) | See their courses, rate 4 questions + comment, submit anonymously, edit or withdraw while the course's window is open |
| **Faculty** (an email listed on a course) | Results, trend, sentiment, comments and printable report for **their** courses only |
| **Admin** (Cognito group `admins`) | Everything above for all courses, plus add/edit/delete courses, set feedback windows, assign faculty, enroll students, CSV export |

## Architecture
```mermaid
flowchart LR
  U[Browser] -->|HTTPS| CF[CloudFront + security headers]
  CF -->|OAC, private| S3[(S3)]
  U -->|sign in| COG[Cognito + vit.edu pre-sign-up check]
  U -->|JWT| APIGW[API Gateway HTTP API]
  APIGW --> L[Lambda Python 3.12]
  L --> R[(Reviews + ByCourse index)]
  L --> C[(Courses)]
  L --> E[(Enrollments + ByCourse index)]
  L --> CMP[Comprehend sentiment]
  L --> SNS[SNS to admin email]
  CW[CloudWatch alarms + dashboard] -.-> SNS
```

## Checklist of the improvement plan
| # | Item | Status |
|---|---|---|
| 1 | Only the college email domain can sign up | Done |
| 2 | Forgot password, resend code, "I have a code" | Done |
| 3 | Silent session refresh | Done |
| 4 | HTTPS (CloudFront) + security headers | Built. Switch on with `USE_CLOUDFRONT=true` once AWS verifies the account |
| 5 | Data protection (Retain, backups) | Done for all 3 tables and the user pool |
| 6 | SES email sending | Built. Set `SES_IDENTITY_ARN` + `SES_FROM_ADDRESS` once SES is out of sandbox |
| 7 | Budget alert | Done |
| 8 | Courses + enrollment | Done (admin Courses tab) |
| 9 | Multi-question reviews | Done (teaching, content, pace, assignments + comment) |
| 10 | Faculty role | Done |
| 11 | Feedback windows | Done (open/close dates per course, enforced on the server) |
| 12 | Edit / withdraw | Done while the window is open |
| 13 | Index + paging | Done (`ByCourse` index, 25 per page, date filters) |
| 14 | Honest anonymity | Done: anonymous reviews store no email; the app, API and CSV never reveal it; the privacy page states the limit |
| T3 | UI polish, privacy page, contact link, favicon, link preview | Done |
| T3 | Admin search, date filters, trend chart, printable report | Done |
| T3 | Alarms: Lambda errors, API 5xx, Lambda throttles, DynamoDB throttles | Done |
| T3 | Dev + prod stacks, CI/CD, automated smoke test | Done |
| Extra | Sentiment analysis (Amazon Comprehend), custom domain parameters | Done |

## Deploy
**One-time:** deploy `github-oidc.yaml` (parameter `GitHubRepo` = `user/repo`), then add repository secrets `AWS_ROLE_ARN` and `NOTIFY_EMAIL`.

**Every release:** push to `develop` (deploys `student-feedback-dev`) or `main` (deploys `student-feedback`). The pipeline lints, runs the unit tests, deploys the stack, publishes the site and runs `scripts/e2e_smoke.py`.

**Optional repository variables (production only):** `USE_CLOUDFRONT`, `SES_IDENTITY_ARN`, `SES_FROM_ADDRESS`, `DOMAIN_NAME`, `CERTIFICATE_ARN` (ACM, us-east-1), `HOSTED_ZONE_ID`, `CONTACT_EMAIL`.

**Manual deploy:** CloudFormation > Update stack > replace template with `template.yaml`, keep the parameters, tick the IAM box. Then put `ApiUrl` and `UserPoolClientId` in `web/config.js`, replace `__SITE_URL__` and `__CONTACT_EMAIL__` in `web/index.html` and `web/privacy.html`, and upload `web/` to the bucket.

## First run after upgrading
1. Update the stack. Two new tables are created; your existing reviews stay in place (they show in the list without per-question scores).
2. Sign in as the admin, open **Courses**, click **Load sample courses** (same IDs as before, so old reviews still match), or add your own.
3. Assign faculty by email and choose "All students" or "Only students I enroll" per course.
4. Set the admin password if needed: `aws cognito-idp admin-set-user-password --user-pool-id <id> --username <email> --password '<Strong1!>' --permanent` and add the user to the `admins` group.

## Tests
`python -m unittest discover -s tests -v` runs 37 unit tests on the Lambda code and template. `scripts/e2e_smoke.py` runs against the live stack in CI.

## Known limits (be upfront about these in a demo)
- The admin "All courses" list shows the latest 25; paging works per course.
- Printing covers the feedback loaded on screen (use "Load more" first).
- Anonymous means hidden from faculty and admins, not untraceable by someone with database access.
- The deploy role has AdministratorAccess for simplicity; scope it down for a real production account.
- Cognito's built-in email is capped at about 50 a day until SES is configured.

## Clean up
Empty the S3 bucket, delete the stack. The tables and user pool are `Retain`ed on purpose; delete them by hand when truly done.
