---
title: محتوى الويب هوك وتوقيعاته
category: developers
order: 20
summary: المرجع لمن يبني الجهة المستقبلة — الترويسات، والتحقق من التوقيع، وصيغة JSON الدقيقة لكل موضوع.
keywords: محتوى الويب هوك, توقيع, hmac, التحقق من الويب هوك, json, ترويسات, موضوعات, مطوّر, واجهة برمجية, webhook payload, signature, verify
roles: owner, admin
page: webhooks.html
---

هذا هو النصف الموجّه للمطوّرين من [أرسل بيانات فعاليتك إلى نظام آخر](webhooks). اضبط الويب هوك من تلك الصفحة أولاً؛ وكل ما يلي يصف ما يصل إلى عنوانك.

## الطلب

كل حدث طلب `POST` واحد بمحتوى JSON.

```
POST /your-endpoint HTTP/1.1
Content-Type: application/json
User-Agent: evenclo-webhooks/1
X-Evenclo-Topic: registration.created
X-Evenclo-Timestamp: 1754812462
X-Evenclo-Signature: sha256=a3f1c0…

{
  "id": "0f5b6a2e-9c31-4a77-9d5e-2c3f1b8e4a90",
  "topic": "registration.created",
  "sent_at": "2026-08-10T09:14:22.104Z",
  "data": { }
}
```

`id` فريد لكل تسليم. و`topic` مكرر في الترويسة لتوجّه الطلب قبل تحليله. و`data` هو الجزء الذي يختلف حسب الموضوع.

أجب بأي رمز `2xx`. أي شيء آخر، وأي شيء أبطأ من **خمس ثوانٍ**، يُسجَّل فشلاً على الويب هوك و**لا يُعاد**.

> warning: لا نتبع عمليات إعادة التوجيه. الرمز `301` أو `302` يُعدّ فشلاً — فالفحوص التي أجريناها على عنوانك عند حفظه لا معنى لها إذا تبعناه بعد ذلك إلى مكان آخر. أعطنا العنوان النهائي.

## التحقق من التوقيع

العنوان هو الشيء الوحيد الذي يمنع الغرباء، فتحقق من التوقيع قبل أن تثق بأي محتوى.

`X-Evenclo-Signature` هو `sha256=` متبوعاً بقيمة HMAC-SHA256 بالنظام الست عشري لـ **الطابع الزمني، ثم نقطة، ثم محتوى الطلب الخام**، بمفتاح سر التوقيع الذي ظهر عند إنشاء الويب هوك.

```js
import { createHmac, timingSafeEqual } from 'crypto';

// `raw` must be the body EXACTLY as it arrived — a Buffer or string, not an
// object you re-serialized. In Express: express.raw({ type: 'application/json' })
export function verify(raw, headers, secret) {
  const ts = headers['x-evenclo-timestamp'];
  const sig = headers['x-evenclo-signature'] || '';

  // Reject anything older than five minutes, so a delivery someone captured
  // cannot be replayed at you next week.
  if (!ts || Math.abs(Date.now() / 1000 - Number(ts)) > 300) return false;

  const mine = 'sha256=' + createHmac('sha256', secret).update(`${ts}.${raw}`).digest('hex');
  const a = Buffer.from(mine), b = Buffer.from(sig);
  return a.length === b.length && timingSafeEqual(a, b);   // not ===
}
```

الأسطر الثلاثة نفسها بلغة Python:

```python
import hmac, hashlib, time

def verify(raw: bytes, headers, secret: str) -> bool:
    ts = headers.get("X-Evenclo-Timestamp", "")
    if not ts or abs(time.time() - int(ts)) > 300:
        return False
    mine = "sha256=" + hmac.new(
        secret.encode(), f"{ts}.".encode() + raw, hashlib.sha256
    ).hexdigest()
    return hmac.compare_digest(mine, headers.get("X-Evenclo-Signature", ""))
```

> إذا كنت تستقبل عبر Zapier أو Make، فالتحقق صعب — فهما يعطيانك كائناً محللاً لا البايتات الخام. عملياً تعتمد على أن العنوان لا يمكن تخمينه بدلاً من ذلك. هذه مقايضة حقيقية، فاتخذها عن علم لا مصادفة، ولا تعامل أبداً محتوى لم يُتحقق منه كتفويض لأي شيء.

## كائن الزائر

`registration.created` و`checkin.created` يحملان كائن `registrant` نفسه، فيتعلمه المستقبل مرة واحدة. والموضوعات الأخرى تحمل نسخة أقصر منه.

```json
{
  "id": "b1e7…",
  "email": "sara@example.com",
  "full_name": "Sara Halim",
  "phone": "+20XXXXXXXXXX",
  "status": "confirmed",
  "attendee_type_id": "5c2a…",
  "qr_code": "9f31…",
  "checked_in_at": null,
  "created_at": "2026-08-10T09:14:21.880Z"
}
```

`status` واحدة من `confirmed` أو `pending` أو `waitlisted` أو `cancelled` أو `rejected`. و`qr_code` بيان اعتماد شارة الزائر — هو ما يقرؤه الماسح، فعامله ككلمة مرور ولا تضعه أبداً في عنوان تسجّله.

الحقول غير المذكورة أعلاه لا تُرسل أبداً، مهما كان في السجل.

## `registration.created`

يُطلق حين يصبح التسجيل حقيقياً. لا حين تبدأ عملية دفع — التذكرة المدفوعة تُطلق حين تُسوّى الدفعة، فلا تستلم أبداً تسجيلاً يتبخر لاحقاً.

```json
{
  "registrant": { },
  "order_id": "77c1…",
  "source": "organizer"
}
```

`order_id` موجود للتسجيل المدفوع فقط. و`source` موجود فقط حين لا يأتي التسجيل من النموذج العام: `organizer` (أُضيف يدوياً من لوحة التحكم) أو `invitation` (قبل ضيف دعوة). التسجيل الذاتي العادي لا يحمل أياً من المفتاحين.

> استيراد CSV لا يُطلق هذا. استيراد 500 صف يعني 500 تسليم في بضع ثوانٍ.

## `checkin.created`

يُطلق عند الوصول فقط — لا عند تسجيل الخروج، ولا لمسح أُلغي، ولا لمسح مرفوض.

```json
{
  "registrant": { },
  "reentry": false,
  "gate": "North entrance",
  "method": "scan"
}
```

`method` هو `scan` (رمز QR للشارة)، أو `manual` (عُثر عليه بالاسم عند المكتب)، أو `sync` (مسح تم والجهاز دون اتصال، ثم أُعيد عند عودة الاتصال — فقد يأتي `sent_at` بعد دخول الشخص بوقت طويل؛ ويحمل `registrant.checked_in_at` وقت الوصول الحقيقي).

`reentry` قيمته `true` حين يكون هذا الشخص قد سجّل حضوره وخروجه من قبل. و`gate` هو اسم الباب كما سُمّي، أو `null`.

## `lead.created`

يُطلق لكل عميل محتمل يجمعه أي عارض في فعاليتك.

```json
{
  "exhibitor": { "id": "3a9f…", "company_name": "Northwind Systems" },
  "lead": {
    "id": "aa41…",
    "registrant_id": "b1e7…",
    "rating": 4,
    "temperature": "hot",
    "notes": "Wants a quote for 40 units.",
    "contact": { "full_name": "Sara Halim", "email": "sara@example.com" },
    "answers": { "Budget": "50k+", "Timeline": "This quarter" },
    "captured_at": "2026-08-10T11:02:04.510Z",
    "updated_at": "2026-08-10T11:06:12.221Z"
  }
}
```

`contact` لا يحمل إلا الحقول التي وافق الزائر على مشاركتها. و`answers` مفاتيحه نصوص أسئلة التصنيف لديك. و`temperature` هي `hot` أو `warm` أو `cold`.

يُجمع العميل عند المسح ثم يُعدَّل أثناء ملء موظف الجناح للنموذج، فقد تستلم العميل نفسه أكثر من مرة — طابق على `lead.id` وخذ أحدث `updated_at`.

## `survey.response`

```json
{
  "response_id": "d02c…",
  "survey": { "id": "e77a…", "title": "Day one feedback", "kind": "survey", "anonymous": false },
  "registrant": { "id": "b1e7…", "full_name": "Sara Halim" },
  "answers": [
    { "question_id": "1a2b…", "value": "Very useful" },
    { "question_id": "3c4d…", "value": 5 }
  ]
}
```

`registrant` قيمته `null` كلما كان الاستبيان مجهول الهوية — ويبقى كذلك، فلا شيء تحتاط له من جهتك. ولا يحمل بريداً حتى في الاستبيان المسمّى: طابقه مع الشخص عبر `id` مقابل `registration.created` الذي استلمته من قبل.

`kind` هو `survey` أو `poll`. و`value` نص، أو رقم، أو مصفوفة للاختيار المتعدد.

## `meeting.booked`

يُطلق حين يُحجز اجتماع ثنائي، سواء حجزه زائر أو عارض أو أنت.

```json
{
  "meeting": {
    "id": "6d0e…",
    "status": "pending",
    "starts_at": "2026-08-11T13:00:00.000Z",
    "ends_at": "2026-08-11T13:30:00.000Z",
    "location": "Stand A-12",
    "from": { "kind": "attendee", "name": "Sara Halim" },
    "to": { "kind": "exhibitor", "name": "Northwind Systems" }
  }
}
```

`status` قيمته `pending` حين يوافق العارض على الطلبات، وإلا فهي `confirmed`. و`kind` هو `attendee` أو `exhibitor`.

## `session.checkin`

يُطلق عند أول مسح في جلسة فقط؛ والعودة إليها لا تُطلقه مرة أخرى.

```json
{
  "session": { "id": "71c2…", "title": "Cold chain in practice" },
  "registrant": { "id": "b1e7…", "full_name": "Sara Halim", "email": "sara@example.com" },
  "checked_in_at": "2026-08-10T14:00:00.000Z"
}
```

## `exhibitor.confirmed`

يُطلق حين يُدفع طلب جناح وحين يُوافق على طلب عارض.

```json
{
  "exhibitor": { "id": "3a9f…", "company_name": "Northwind Systems" },
  "package": { "name": "Gold Sponsor", "booth": "A-12" }
}
```

## موضوعات المقدَّمات

أربعة موضوعات تتبع دعوة الملخصات أو الحالات. كل منها يحمل `id` المقدَّم و`reference_code` و`title` (باستثناء `submission.author_responded`).

**`submission.received`** — قدّم مؤلف. يحمل `call` (`id` و`name` و`slug`)، و`is_late`، و`submitted_at`، و`eligibility_passed`، و`deident_status`، و`authors` (`full_name` و`email` و`affiliation` و`is_presenting` و`is_corresponding`).

> warning: في الدعوة المزدوجة الإخفاء، يسمّي هذا المحتوى المؤلفين. لا ترسله إلا إلى نظام لا تستطيع لجنة التحكيم قراءته.

**`submission.withdrawn`** — سحب المؤلف المقدَّم. يحمل `reason` الذي ذكره.

**`submission.decided`** — خرج خطاب القرار (لا حين سُجّل القرار). يحمل `outcome` و`presentation_format` و`round` و`mean_score` و`decided_at`.

**`submission.author_responded`** — رد المؤلف على الصيغة المعروضة. `response` هو `accepted` أو `declined`، مع `presentation_format` التي عُرضت عليه.

```json
{
  "id": "c88e…",
  "reference_code": "ABS-014",
  "title": "A rare presentation of a common condition",
  "outcome": "accept",
  "presentation_format": "oral",
  "round": 1,
  "mean_score": 8.4,
  "decided_at": "2026-01-15T10:00:00.000Z"
}
```

تستطيع أداة التكامل جلب عينة لأي موضوع من `GET /api/v1/samples/<topic>` — راجع [اربط Zapier أو Make أو سكربتاتك](api-keys).

## إعادة المحاولة والترتيب والتكرار

لا يوجد الأول، ولا ضمان للثاني، ويجب أن تتوقع الثالث.

**لا يُعاد شيء.** دقيقة تعطّل تعني دقيقة من الأحداث الضائعة. عامل التغذية كوسيلة حية مريحة، وطابق من ملف CSV مصدّر أو من التقارير إذا احتجت إلى اليقين.

**الترتيب غير مضمون.** شخصان يسجلان في الثانية نفسها قد يصلان بأي ترتيب.

**قد يتكرر التسليم** — العميل نفسه أثناء تعديله، أو تسجيل حضور أُعيد من قائمة انتظار دون اتصال. اجعل معالجك غير متأثر بالتكرار: للعملاء استخدم `lead.id`، ولكل ما عداه `id` التسليم.

**عناوين IP لدينا غير ثابتة.** تعمل evenclo على Cloud Run، فقائمة عناوين IP مسموح بها من جهتك ستنكسر دون إنذار. تحقق من التوقيع بدلاً من ذلك.
