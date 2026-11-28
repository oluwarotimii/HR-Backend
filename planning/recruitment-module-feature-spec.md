# Femtech TMS Recruitment Module

## Purpose

Build a recruitment workflow in Femtech TMS that starts with a public job link and ends with a candidate either being declined, kept for a later action, or handed into staff onboarding. HR should be able to manage openings, review applications and CVs, move applicants through defined stages, record private stage-specific interview notes, and communicate with applicants by email.

This document describes the intended user experience, operating rules, data model, access controls, and delivery sequence. The Recruitment implementation is being built against this specification on the feature/recruitment-module branch. Apply the numbered migrations before deploying the associated backend release.

## What exists today

The application already has an HR navigation item for Recruitment, but [RecruitmentView.tsx](../Frontend/src/components/RecruitmentView.tsx) is a static mock dashboard. The jobs, applicants, and monthly metrics shown there are hardcoded and its buttons do not perform recruitment actions.

The backend has initial job and application functionality:

- `job_postings` stores a title, description, department, location, compensation range, employment type, experience level, dates, and a fixed posting status.
- `job_applications` stores a few applicant fields, a resume path, cover letter, and a fixed application status enum.
- `application_comments` stores general comments, but a comment is not tied to a stage or interview.
- Public application submission exists, but public job listing and detail routes currently require authentication. The application form accepts only a small set of candidate details.
- Resume upload is stored on the server filesystem without a visible file type or size policy in the upload configuration.
- Status changes can queue shortlist, rejection, and offer notifications. The external applicant path queues using user ID `0`; its delivery behavior should be verified before this becomes a dependable email workflow.
- The application comment read endpoint allows an applicant to read comments. It must not be reused for confidential HR or interviewer notes.
- Application management includes role-ID checks in controllers in addition to route permissions. The new workflow should rely on the platform’s permission checks rather than assuming fixed numeric role IDs.

The related implementation is in `Backend/src/controllers/job-posting.controller.ts`, `Backend/src/controllers/application-submission.controller.ts`, `Backend/src/controllers/application-management.controller.ts`, the corresponding API route files, and migrations `048`–`050`.

## Product model and terminology

Keep four concepts distinct:

1. **Job opening**: the internal role HR intends to fill, including department, work location, employment type, requirements, headcount, budget/approval state, and hiring owner. It exists whether or not it is advertised.
2. **Job posting**: an optional public advertisement for a job opening. An opening may have no public posting or one or more postings/advertising campaigns.
3. **Candidate**: the person and their reusable contact/profile information. One candidate may be considered for more than one opening.
4. **Application**: one candidate’s consideration for one job opening. It may originate from a public posting, a referral, sourcing, or an HR-created candidate record. Its pipeline stage, decision, notes, communications, and outcome belong to this application.

An internal job opening is the primary recruitment record. HR can create and manage it privately without publishing a job posting. A public posting is an optional child record that controls what external applicants see and where an application originated. This lets HR recruit confidentially, source candidates directly, or wait for approval before advertising. A later release may add formal requisition approvals without changing this separation.

## Main user journeys

### HR creates an internal opening, with or without an advertisement

1. HR opens Recruitment and chooses **New job opening**.
2. HR enters the internal role details: title, department, branch/location, employment type, headcount, hiring owner, requirements, target start date, and any internal budget/approval information.
3. HR selects a pipeline template. The default template is usable without configuration; HR can adjust the stage sequence for this opening.
4. HR saves the opening as **Private / Not advertised**. It is available to authorized HR and hiring staff, but it has no public URL and does not accept public applications.
5. HR may add candidates directly or record a referral/sourced candidate against the opening. Alternatively, HR may choose **Create public posting** to prepare a candidate-facing advertisement with its own description, compensation visibility, close date, and application form.
6. HR previews and publishes the optional public posting, then copies its stable URL. Publishing an advertisement does not create a second job opening.
7. HR can pause/close an advertisement while keeping the internal opening and its candidates active. The opening itself can be put on hold, cancelled, or marked filled without erasing its history.

### Candidate applies through the public link

1. The candidate opens a public job detail page without signing into Femtech TMS.
2. The page shows only published information and whether applications are still being accepted.
3. The application form collects the candidate’s name, email, phone, location, relevant experience, education/qualifications, optional profile links, CV/resume, and optional cover letter. Job-specific screening questions may be configured for an opening.
4. The candidate confirms the privacy notice and submits. The system validates required fields, file limits, the posting’s status/deadline, and duplicate submissions for the same opening.
5. The candidate receives an application reference and confirmation email if delivery succeeds. The application enters the first configured stage with a **Pending** decision.
6. Applicants must not be able to see internal stage notes, interviewer feedback, scores, other candidates, or HR-only rejection reasons.

### HR reviews and advances an application

1. HR opens the candidate pipeline for an opening, or searches across openings with appropriate permission.
2. The pipeline can be shown as a stage board and as a filterable list. Each card shows candidate name, applied role, applied date, current stage, decision, assigned reviewer, next action date, and an indicator for unread/new notes.
3. HR opens the application profile to review candidate details, the securely served CV, screening answers, stage history, messages sent, and internal notes.
4. At each stage, the reviewer records one of the available outcomes:
   - **Pending**: no decision yet; the candidate remains at this stage. The reviewer can set an owner and a next-action date.
   - **Passed**: the candidate passed this stage and moves to the next configured stage. The transition is recorded. If it is the final stage, HR can select **Hired** or keep the candidate pending an offer decision.
   - **Rejected**: the application closes as rejected. A reason may be recorded internally; HR chooses separately whether to send a candidate-facing email.
   - **On hold** (recommended): temporarily pause action while retaining the current stage, owner, and a follow-up date. This is distinct from Pending, which remains in the normal review queue.
5. Every transition records who acted, when, the old and new stage, the decision, and an optional internal explanation. HR can correct an accidental move only through an auditable action.

### Interviewers add stage-specific notes

1. The hiring owner schedules or records an interview for a candidate at the applicable interview stage.
2. An authorized interviewer opens that application and adds a note to the current stage. The note records its author, timestamp, stage, and optional interview date/type.
3. Interview notes are internal by default and are never sent to the candidate. They appear chronologically in the application history and remain attached to the stage where they were written, even if the candidate advances.
4. A structured scorecard can capture agreed criteria, a rating, evidence, and a recommendation. The hiring team should agree criteria before interviews to support consistent decisions.
5. Notes should be append-only for ordinary users. Corrections should create an audit event instead of silently replacing historical interview feedback.

### HR sends email

HR can send an email from an application using a reviewed template or an edited message. Initial templates should cover application receipt, interview invitation, stage update, request for more information, hold/update, rejection, and offer. The sender sees the recipient, subject, and final message before sending.

The communication history stores recipient, template or message type, sender, time, delivery/queue status, and a safe summary. It must not store or expose CV contents or internal notes in email metadata. Candidate-facing email is a deliberate action or an explicitly configured transition action; moving a card must not silently send a message unless that behavior is visible and confirmed.

### HR completes a hire

When HR marks an application **Hired**, the system offers an authorized handoff into the existing staff invitation/onboarding flow. HR reviews the candidate’s name, email, phone, department, position, branch, employment type, start date, and reporting manager before creating the staff record or invitation. The operation must be idempotent and detect an existing user/staff record so a repeated click cannot create duplicate staff accounts. The hired application and candidate remain linked to the resulting staff record for audit and reporting.

## Recruitment screens

### Recruitment overview

- Summary counts sourced from the API: open openings, new/pending applications, interviews due, applications on hold, offers awaiting action, and hires in the selected period.
- Opening list with title, department, hiring owner, posting status, closing date, applicant count, and actions to preview, copy public link, edit, close, or mark filled.
- Recent recruitment activity, such as applications received and candidates moved between stages.
- Filters for opening, department, owner, status, and date range. Metrics must never use mock or hardcoded values.

### Opening workspace

- Candidate pipeline by configured stage, with stage counts and list/board views.
- Search by candidate name/email and filters by decision, stage, owner, date, and source.
- Bulk actions should be limited to safe operations; bulk rejection or stage changes require a review/confirmation step and an audit record per application.
- Stage columns show pending workload and stale applications based on configurable time-in-stage targets.

### Candidate application profile

- Candidate identity and contact details, applied-for opening, source, application date, and current owner/stage/decision.
- CV download/view action with permission checks and a private file-serving route.
- Screening answers and profile details.
- Stage timeline with transitions, interview scheduling/scorecards, internal notes, and outbound communication history.
- Clear visual distinction between **Internal note** and **Email candidate** actions.
- Candidate’s other applications are visible only to users with cross-opening candidate access.

### Pipeline settings

- Create/edit reusable stage templates and the stage sequence for an opening.
- Stage fields: name, order, type (review, interview, assessment, reference, offer, custom), optional default owner, expected time-in-stage, and whether a structured scorecard is required.
- Published openings use a snapshot of their active stage definitions. Editing a template later must not rewrite existing application history.
- Deleting a stage with applications is disallowed; HR must first move those applications or archive the stage.

## Status and stage rules

Posting status is separate from application state:

| Entity | Values | Meaning |
| --- | --- | --- |
| Internal job opening | Draft, Pending approval (optional), Open, On hold, Filled, Cancelled, Archived | Controls internal recruiting work and whether HR is actively filling the role. It does not imply public visibility. |
| Public job posting | Draft, Published, Paused, Closed, Expired, Archived | Controls whether a specific advertisement is visible and accepting public applications. An opening may have none. |
| Application lifecycle | Active, On hold, Rejected, Withdrawn, Hired | Overall disposition of this application. |
| Current stage | Configured stage ID | The step currently being worked. |
| Stage decision | Pending, Passed, Rejected | Decision made at the current stage. Rejected ends the application; Passed advances it. |

The current fixed enum (`applied`, `under_review`, `shortlisted`, `interviewed`, `offered`, `rejected`, `withdrawn`) should be migrated carefully. Preserve legacy values in history and map them to the new concepts; do not silently discard or reinterpret old applications. Suggested mapping: `applied` → first stage/Pending; `under_review` → review stage/Pending; `shortlisted` → next stage/Pending; `interviewed` → current interview stage/Pending; `offered` → offer stage/Active; `rejected` → Rejected; `withdrawn` → Withdrawn. HR should review any ambiguous legacy records before migration.

## Data and API direction

Recommended logical records (names can follow the existing database naming convention):

- **job_openings**: the primary internal role/requisition record, with title, department, location/branch, employment type, headcount, internal requirements, hiring owner, internal status, budget/approval fields if required, and target start date.
- **job_postings**: make this an optional child of `job_openings`; add a unique public slug/token, publication timestamp, public description/compensation visibility, source tracking, close date, and application settings. No posting row is required for private recruitment.
- **candidates**: canonical person/contact profile, with normalized email and consent/retention metadata. Do not use email alone as an unrestricted public lookup key.
- **job_applications**: candidate ID and required job opening ID, optional source posting ID, applied/entered timestamp, source/referral, screening answers, current stage, lifecycle status, stage decision, assigned owner, next-action date, and final outcome/reason. A manually sourced application has no public posting ID. Add a unique constraint for candidate + opening if the product rule is one application per opening.
- **recruitment_stages / stage templates**: reusable stage definitions and ordered per-opening stage snapshots.
- **application_stage_history**: append-only transition records with from/to stage, decision, actor, timestamp, reason, and optional due date.
- **application_notes**: internal candidate/application notes with stage ID, author, timestamp, note type, and optional interview/scorecard fields. Private notes are not readable through candidate-facing endpoints.
- **application_documents**: file metadata and private storage key; avoid treating a public filesystem path as the document security boundary.
- **application_communications**: outbound email record with recipient, template, sender, delivery state, and timestamp.

Use the existing application tables as the migration starting point. Migrate current `job_postings` into internal openings plus linked public posting records, preserving IDs where practical. Before introducing a separate candidate table, backfill one candidate per normalized email and link existing applications while preserving every application ID and comment. Link each legacy application to its opening and source posting. Keep one application per candidate + opening so a candidate considered for two roles has two independent stage histories.

API capabilities should be separated by audience:

- Public: list published postings, get a published posting by public slug, submit an application, and receive a safe submission receipt. Add rate limiting and spam protection to submission. Internal openings are never returned by public endpoints.
- Authenticated HR: create/update/private-manage openings; optionally create/publish/pause/close public postings; add sourced candidates; list/search applications; read candidate profile and internal notes; move stages; add notes/scorecards; send email; initiate hire handoff; view metrics.
- Candidate self-service: if application tracking is provided, use a signed expiring link or email one-time verification. Do not expose status lookup by sequential application ID or email-only query.

All list APIs need pagination, stable ordering, and server-side filtering. Validate status transitions server-side and write the stage history in the same database transaction as the application update.

## Permissions and privacy

The platform already defines `job_posting:*` and `job_application:*` permission families. Keep using the permission-based authorization model and add narrowly scoped permissions where needed, for example `recruitment:stage_manage`, `job_application:note_read`, `job_application:note_create`, `job_application:email`, `job_application:document_read`, `job_application:hire`, and `recruitment:reports_read`. Configure which roles receive them; do not hardcode role IDs in controllers.

Hiring managers/interviewers can be restricted to applications for openings assigned to them. HR administrators can have cross-opening access. Internal notes and CVs require explicit permissions. Audit publication changes, CV access where feasible, stage decisions, note edits, emails, bulk actions, and conversion into staff onboarding.

For CV and attachment handling:

- Accept only explicitly supported document formats (initially PDF and DOCX; include DOC only if it can be safely parsed/scanned).
- Enforce file size limits, extension/MIME checks plus content signature validation, safe randomized names, and malware scanning where available.
- Store files privately (object storage or a non-public server directory) and serve them through authenticated, permission-checked download endpoints or short-lived signed URLs.
- Do not put original filenames, applicant PII, or file paths in public URLs or logs.
- Define retention and deletion behavior, record applicant consent/privacy notice version, and support authorized data removal requests without breaking required audit records.

## Email and notification behavior

- Use an email delivery interface that accepts an external email address directly; public candidates are not Femtech users and must not depend on a synthetic user ID such as `0`.
- Queue messages reliably, store provider/queue status, and allow retry without duplicate emails.
- Keep internal notes, scorecards, rejection rationale marked internal, and other applicants’ information out of candidate emails.
- Use editable, approved templates with company branding and a preview of rendered variables.
- Record whether an email was sent, queued, failed, or bounced. A failed email must not roll back an otherwise valid stage decision.

## Reporting

Initial metrics: applications by opening/source, count in each stage, pending and overdue workload, stage conversion rate, rejection reasons, time in stage, time to hire, and hires by department. Define date range and denominator clearly. Exclude drafts and withdrawn applications from conversion rates unless the report explicitly includes them. All figures come from stored records, not static frontend arrays.

## Delivery plan

### Phase 1 — Safe, useful recruitment MVP

1. Replace the RecruitmentView mock dashboard with API-backed internal openings and application lists.
2. Allow HR to create a private opening without a posting and add sourced/referral candidates directly.
3. Add optional public posting creation plus public posting list/detail pages using a stable public slug and a public application form.
4. Improve candidate details, CV upload validation/private retrieval, application receipt, and deduplication.
5. Add configurable per-opening stages, pending/pass/reject decisions, stage history, assignment, and next-action dates.
6. Add private stage-linked notes and an application timeline. Keep candidate-visible messages separate from internal notes.
7. Add template-backed outbound email and a communication log.
8. Enforce permission-based access and audit key actions.

### Phase 2 — Interview and onboarding workflow

Add interview scheduling, interviewer assignments, scorecards, reminders, offer tracking, and a reviewed one-click handoff to the staff invitation/onboarding process.

### Phase 3 — Recruitment operations

Add source attribution, configurable time-in-stage targets, dashboards, exports with permission controls, candidate pool/talent rediscovery, and integrations with external job boards if needed.

## Acceptance criteria for Phase 1

- Recruitment displays no mock candidates, jobs, or metrics.
- HR can create and manage a private internal opening without creating any public posting; authorized staff can add sourced/referral candidates to it.
- HR can optionally create a public posting for an opening, preview it, publish it, copy a stable public link, pause/close it, and still access historical applications.
- A logged-out candidate can view a published opening and submit a validated application with a CV; a closed, draft, or expired posting rejects submission with a clear message.
- Duplicate application behavior is deterministic and does not lose a candidate’s other applications for different openings.
- HR can configure/reorder stages for an opening; existing applications retain accurate stage history if the template later changes.
- Pending leaves a candidate at the current stage; Passed advances exactly once; Rejected closes the application; On hold retains owner and follow-up date.
- Authorized users can add a private note linked to a stage/interview. The candidate cannot read it from any public or candidate-self-service endpoint.
- Stage changes, notes, emails, file access, and hire handoff have actor and timestamp history.
- Email failure does not lose an application or undo a stage transition, and retries do not create duplicate messages.
- CVs cannot be fetched through a public static URL; only authorized users can retrieve them.
- An authorized HR user can convert a hired application into the existing onboarding flow without creating duplicate user/staff records.
- Search, filters, pagination, loading/error/empty states, and permission-denied states work on desktop and mobile layouts.

## Decisions to confirm before implementation

This spec recommends separate internal openings and optional public postings, a public slug per posting, a global candidate record linked to one application per opening, private append-only stage notes, an explicit On hold state, and a reviewed hire-to-onboarding handoff. Confirm these product rules before database migrations and API implementation, especially whether interviewers may see all notes or only notes they authored, whether candidate tracking links are required for the first release, whether salary ranges are public by default, and whether an opening needs a formal approval step before HR can advertise it.
