# UpcharDesk — Database Architecture, Tenant Isolation & Security Documentation

## 1. Entity Relationship Diagram (Cloudflare D1 / SQLite)

```mermaid
erDiagram
    clinics ||--o{ clinic_domains : "maps hostnames"
    clinics ||--|| clinic_settings : "white-label config"
    clinics ||--o{ staff_memberships : "employs"
    clinics ||--o{ doctor_profiles : "credentials"
    clinics ||--o{ patients : "owns"
    clinics ||--o{ appointments : "schedules"
    clinics ||--o{ encounters : "consultations"
    clinics ||--o{ prescriptions : "issues"
    clinics ||--o{ medicine_schedules : "tracks"
    clinics ||--o{ notification_jobs : "queues"
    clinics ||--o{ integration_accounts : "WhatsApp/Email"
    clinics ||--|| tenant_subscriptions : "subscribes"
    clinics ||--o{ support_access_grants : "break-glass"

    users ||--o{ user_sessions : "Bearer sessions"
    users ||--o{ staff_memberships : "clinic roles"
    users ||--o| doctor_profiles : "doctor info"
    users ||--o{ patients : "patient portal"

    roles ||--o{ role_permissions : "grants"
    permissions ||--o{ role_permissions : "assigned"

    patients ||--o{ patient_consents : "DPDP consent"
    patients ||--o{ appointments : "books"
    patients ||--o{ encounters : "visits"
    patients ||--o{ prescriptions : "receives"
    patients ||--o{ medicine_schedules : "reminders"
    patients ||--o{ clinic_documents : "doc metadata"

    encounters ||--o{ clinical_notes : "append-only amendments"
    encounters ||--o{ diagnoses : "assessments"
    prescriptions ||--o{ prescription_items : "medicines"
    medicine_schedules ||--o{ dose_events : "self-reported logs"
    subscription_plans ||--o{ plan_entitlements : "feature limits"
    subscription_plans ||--o{ tenant_subscriptions : "active plan"
    tenant_subscriptions ||--o{ invoices : "billing"
```

## 2. Tenant Isolation Architecture (Application vs. Database Enforcement)

Cloudflare D1 (SQLite) does not provide PostgreSQL Row-Level Security (RLS). UpcharDesk enforces equivalent multi-tenant isolation through two cooperating layers:

### Enforced by the Database (D1 / SQLite)
- **Tenant Foreign Key Scoping**: All clinic-owned tables include `clinic_id NOT NULL` with composite `UNIQUE (clinic_id, id)` keys on `patients`, `doctor_profiles`, `appointments`, `encounters`, `prescriptions`, and `medicine_schedules`.
- **Cross-Tenant Relationship Prevention**: Child tables use composite foreign keys such as `FOREIGN KEY (clinic_id, patient_id) REFERENCES patients(clinic_id, id)` so the SQLite engine itself rejects linking a Clinic A patient to a Clinic B appointment or prescription.
- **Double-Booking Safeguard**: Partial unique index `idx_appointments_no_double_book ON appointments(clinic_id, doctor_id, appointment_date, start_time) WHERE status NOT IN ('cancelled', 'no_show')`.
- **Duplicate Notification Prevention**: `UNIQUE` constraint on `notification_jobs.idempotency_key`.

### Enforced by the Server-Side Worker Application
- **Session-Verified Tenant Scope**: Every protected endpoint calls `requireClinicPermission()` which verifies the Bearer session token in `user_sessions`, checks `staff_memberships` / `patients` in D1, and rejects any spoofed `X-Clinic-Id` header with `403 Forbidden` + a denied entry in `audit_logs`.
- **Parameterized Queries**: Every SQL statement uses `.bind(...)` placeholders; zero string interpolation of untrusted inputs.
- **Suspended Tenant Guard**: Suspended/deactivated tenants are blocked from operational access while preserving 100% of clinical data.
- **Super-Admin Privacy Boundary**: Super administrators cannot read clinic clinical data unless the clinic owner issues a time-limited, purpose-limited `support_access_grants` record.

## 3. Role & Permission Matrix

| Capability | Super Admin | Clinic Owner | Clinic Admin (Configurable) | Doctor (BAMS) | Receptionist | Patient |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: |
| Platform tenants, plans, pricing | Yes | No | No | No | No | No |
| Clinic settings, branding, billing, exports | No | Yes | Settings Only | View Only | View Only | No |
| Manage doctors & staff | No | Yes | Yes | View Only | View Only | No |
| Register/search patients (demographics) | No | Yes | Yes | Yes | Yes | Self Only |
| View clinical history & allergies | Grant Only | Yes | Configurable | Yes | No | Own Summary |
| Book/check-in/cancel appointments | No | Yes | Yes | Yes | Yes | Self Book/Cancel |
| Create/finalize/amend consultations | No | Yes | No | Yes | No | No |
| Create/sign/share prescriptions | No | Yes | No | Yes | No | View Shared Only |
| Configure medicine schedules | No | Yes | No | Yes | No | Log Self-Report |
| Configure per-clinic WhatsApp API | No | Yes | No | No | No | Consent Opt-In/Out |

## 4. Security, Privacy & Indian DPDP Considerations

- **Password Security**: Pure Web Crypto PBKDF2-SHA256 (`100,000` iterations, 16-byte random salt, constant-time comparison).
- **Session Handling**: Opaque 256-bit random tokens hashed with SHA-256 before storage in `user_sessions`; held strictly in client memory (`Authorization: Bearer`), never `localStorage`.
- **Immutable Clinical Records**: Finalized encounters cannot be overwritten (`409 Conflict`); corrections append to `clinical_notes` with author, reason, and timestamp. Finalized prescriptions store an HMAC-SHA256 approval hash; revisions create `version + 1` and flag linked medicine schedules as `needs_review`.
- **Audit Logging Hygiene**: `audit_logs` records actor, role, clinic, entity, and outcome while stripping raw clinical text and credentials.
- **Compliance Disclaimer**: UpcharDesk provides technical safeguards (consent logging per purpose, data minimization, portability exports, access controls) aligned with India's Digital Personal Data Protection (DPDP) framework and BAMS professional recordkeeping expectations. **This does not constitute legal certification; clinic operators must obtain qualified legal and healthcare compliance review before live clinical deployment.**

## 5. Database Backup, Export & Recovery Strategy

Cloudflare D1 Free Tier does not guarantee enterprise-grade point-in-time recovery suitable as a sole healthcare backup. Operators should implement:
1. **Manual / Scheduled D1 SQL Exports**:
   ```bash
   npx wrangler d1 export upchardesk-db --remote --output=backups/upchardesk-$(date +%F).sql
   ```
   Encrypt exported SQL files before storing them in an off-platform encrypted archive.
2. **Per-Clinic Portable JSON Export**: Clinic owners can export their isolated tenant dataset anytime via `GET /api/clinic/export` (available in Clinic Reports) for clinic offboarding or portability.
3. **Restoration Procedure**:
   ```bash
   npx wrangler d1 execute upchardesk-db --remote --file=backups/upchardesk-YYYY-MM-DD.sql
   ```
   Test restoration monthly into a staging D1 database (`upchardesk-staging-db`) and verify record counts before relying on backups.
