# KM100 Integration API (v1)

Read/write HTTP API that lets a partner system (e.g. another school or gate system)
connect to KM100: look up students, read attendance history, and push gate taps.

- Base URL: `{APP_URL}/api/v1/integration` (older `/api/integration` paths also work)
- Content type: `application/json`
- Auth: every request needs the shared key, sent either way:

```
X-API-Key: <INTEGRATION_API_KEY>
Authorization: Bearer <INTEGRATION_API_KEY>
```

The key lives in the Laravel server's `.env` as `INTEGRATION_API_KEY`. Generate one with
`php -r "echo bin2hex(random_bytes(24));"`. Requests without a valid key get `401`.

CORS is already open to any `https://*.vercel.app` origin, `localhost:3000` and
`127.0.0.1:3000`, so a browser-based partner app can call this API directly.

## Endpoints

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/ping` | Connection/key check |
| GET | `/students` | Paginated student directory |
| GET | `/students/{identifier}` | One student by school ID or RFID UID |
| GET | `/attendance` | Paginated attendance log history |
| POST | `/attendance` | Record an IN or OUT tap |
| GET | `/stats` | Today's summary, per course |

### GET /ping

```json
{ "service": "KM100 Attendance Integration API", "version": "v1", "status": "ok", "time": "2026-12-02T08:00:00+08:00" }
```

### GET /students

Query params: `search`, `course_strand`, `status` (`ENROLLED`, `NOT_ENROLLED`,
`DECLINED`, or the raw stored value), `page`, `per_page` (max 500).

```bash
curl -H "X-API-Key: $KEY" \
  "http://localhost:8000/api/v1/integration/students?course_strand=Computer%20System%20Servicing%20(NC%20II)&per_page=20"
```

```json
{
  "data": [
    {
      "id": "3f0c...",
      "school_id": "2026-00001",
      "rfid_uid": "RFID-2026-00001",
      "full_name": "Juan Dela Cruz",
      "first_name": "Juan",
      "middle_name": null,
      "last_name": "Dela Cruz",
      "course_strand": "Computer System Servicing (NC II)",
      "grade_level": "Grade 11",
      "section": "A",
      "gender": "Male",
      "email": "juan@example.com",
      "contact_number": "09171234567",
      "photo_url": null,
      "blood_type": "O+",
      "status": "ENROLLED",
      "updated_at": "2026-12-02T07:40:00+08:00"
    }
  ],
  "current_page": 1,
  "last_page": 1,
  "per_page": 20,
  "total": 1
}
```

`status` is normalized: enrolled states (`ENROLLED`, `ACTIVE`, `APPROVED`) become
`ENROLLED`; `DECLINED`/`REJECTED` become `DECLINED`; anything else `NOT_ENROLLED`.

### GET /students/{identifier}

`identifier` may be the school ID (`2026-00001`) or the RFID UID (`RFID-2026-00001`).
Returns the same object as one item above; `404` when not found.

### GET /attendance

Query params: `date` (YYYY-MM-DD), `date_from`, `date_to`, `school_id`, `log_type`
(`IN`/`OUT`), `person_type` (`STUDENT`/`EMPLOYEE`), `page`, `per_page`.

```json
{
  "data": [
    {
      "id": "9c2a...",
      "person_type": "STUDENT",
      "school_id": "2026-00001",
      "log_type": "IN",
      "log_date": "2026-12-02",
      "timestamp": "2026-12-02T07:12:03+08:00",
      "gate_station": "Main Gate Kiosk",
      "remarks": "Normal",
      "student": {
        "id": "3f0c...",
        "school_id": "2026-00001",
        "full_name": "Juan Dela Cruz",
        "course_strand": "Computer System Servicing (NC II)"
      }
    }
  ],
  "current_page": 1,
  "last_page": 1,
  "per_page": 100,
  "total": 1
}
```

### POST /attendance

Records a tap coming from the partner system's own scanner. The person is resolved by
`school_id` against students first, then employees.

```bash
curl -X POST "http://localhost:8000/api/v1/integration/attendance" \
  -H "X-API-Key: $KEY" -H "Content-Type: application/json" \
  -d '{"school_id":"2026-00001","log_type":"IN","gate_station":"Partner Gate"}'
```

| Field | Required | Notes |
| --- | --- | --- |
| `school_id` | yes | Student school ID or employee ID |
| `log_type` | yes | `IN` or `OUT` |
| `timestamp` | no | ISO 8601; defaults to now (Asia/Manila) |
| `gate_station` | no | Defaults to `External System` |
| `remarks` | no | Defaults to `Synced from partner system` |

Returns `201` with the created log (same shape as above). `404` when no student or
employee matches; `422` on validation errors.

### GET /stats

Optional `date=YYYY-MM-DD` (defaults to today).

```json
{
  "date": "2026-12-02",
  "students": { "total": 120, "enrolled": 96, "present_today": 41, "inside_campus": 12 },
  "logs_today": { "in": 53, "out": 12 },
  "by_course": [
    { "course_strand": "Computer System Servicing (NC II)", "enrolled": 30, "total_records": 32, "present_today": 18 }
  ]
}
```

## Webhooks: KM100 pushes taps to the partner system

When a student or employee taps at a KM100 gate (kiosk, scanner or API), KM100
POSTs the tap to the partner's webhook URL right after it answers the scan — no
queue worker needed.

Server settings (`.env`):

```
INTEGRATION_WEBHOOK_ENABLED=true
INTEGRATION_WEBHOOK_URL=https://partner.example.com/km100/attendance
INTEGRATION_WEBHOOK_SECRET=<shared signing secret>
INTEGRATION_WEBHOOK_TIMEOUT=5
```

`INTEGRATION_WEBHOOK_SECRET` signs the body; if blank it falls back to
`INTEGRATION_API_KEY`.

### Request

```
POST https://partner.example.com/km100/attendance
Content-Type: application/json
X-KM100-Event: attendance.tap
X-KM100-Delivery: 9abe6e75-7dd6-42ad-8918-312820ff5156
X-KM100-Signature: sha256=<hex HMAC-SHA256 of the raw body>
User-Agent: KM100-Webhook/1.0
```

```json
{
  "event": "attendance.tap",
  "delivery_id": "9abe6e75-7dd6-42ad-8918-312820ff5156",
  "delivered_at": "2026-12-02T07:12:04+08:00",
  "data": {
    "log_id": "ece86861-ea88-4f23-b838-d1220cf8c285",
    "person_type": "STUDENT",
    "school_id": "2026-00001",
    "log_type": "IN",
    "log_date": "2026-12-02",
    "timestamp": "2026-12-02T07:12:03+08:00",
    "gate_station": "Main Gate Kiosk",
    "remarks": "Normal",
    "name": "Juan Dela Cruz",
    "course_strand": "Computer System Servicing (NC II)",
    "department": null
  }
}
```

The receiver should reply with any `2xx` within the timeout. Non-2xx responses
and network errors are logged in `storage/logs/laravel.log`; the tap itself is
never rolled back.

Taps that arrive over `POST /attendance` (from the partner itself) are not
echoed back as webhooks, so a partner that both pushes and listens will not
see its own taps return.

### Verify the signature

Always check the signature against the **raw** body before trusting it, and use
`delivery_id` to drop duplicates (deliveries are at-least-once).

PHP:

```php
$body = file_get_contents('php://input');
$expected = 'sha256=' . hash_hmac('sha256', $body, $secret);
if (!hash_equals($expected, $_SERVER['HTTP_X_KM100_SIGNATURE'] ?? '')) {
    http_response_code(401);
    exit;
}
```

Node/Express:

```js
const app = express();
app.post('/km100/attendance', express.raw({ type: 'application/json' }), (req, res) => {
  const expected = 'sha256=' + crypto
    .createHmac('sha256', process.env.KM100_WEBHOOK_SECRET)
    .update(req.body)
    .digest('hex');
  if (req.get('X-KM100-Signature') !== expected) return res.sendStatus(401);

  const event = JSON.parse(req.body.toString());
  // ...store the tap, dedupe on event.delivery_id...
  res.json({ ok: true });
});
```

### Test the webhook

`POST /integration/webhooks/test` sends a signed sample event
(`attendance.tap.test`, with the latest log as data) to the configured URL and
reports what happened:

```bash
curl -X POST -H "X-API-Key: $KEY" \
  http://localhost:8000/api/v1/integration/webhooks/test
```

```json
{ "url": "https://partner.example.com/km100/attendance", "sent": true, "status": 200, "error": null }
```

## JavaScript example (partner app)

```js
const API = 'https://your-km100-host/api/v1/integration';
const KEY = process.env.KM100_API_KEY;

const res = await fetch(`${API}/students?search=2026-00001`, {
  headers: { 'X-API-Key': KEY },
});
if (!res.ok) throw new Error(`KM100 API ${res.status}`);
const { data } = await res.json();
```

## Errors

| Status | Meaning |
| --- | --- |
| 401 | Missing/invalid key |
| 404 | Student or person not found |
| 422 | Validation failed (Laravel `errors` object) |
| 502 | Webhook test endpoint could not deliver to the partner URL |
| 503 | Server has no `INTEGRATION_API_KEY` configured |
