// i18n.js
// Arabic support for the public flow.
//
// The dictionary is keyed by the ENGLISH SOURCE STRING, not by an invented key.
// That means:
//   - wrapping a hardcoded string is just t(lang, 'Register Now')
//   - a tenant field labelled 'Full name', or a template-seeded heading like
//     'Meet the Speakers', translates automatically with no migration and no
//     data backfill — the default content IS the key
//   - an unknown string falls through to English instead of showing a raw key
//
// Tenant-authored content that isn't a known default is translated by the
// tenant, stored alongside the source (content.i18n.ar on sections, an i18n
// jsonb column on form questions) and applied by mergeI18n/localize below.

import { GOVERNORATES } from './national-id.js';

export const LANGS = ['en', 'ar'];

export function normalizeLang(v) {
  return LANGS.includes(v) ? v : 'en';
}

export const dirFor = lang => (lang === 'ar' ? 'rtl' : 'ltr');

// Arabic-capable Google faces. Latin faces render Arabic as tofu, so a page in
// Arabic falls back to Cairo unless the tenant already picked an Arabic face.
export const ARABIC_FONTS = ['Cairo', 'Tajawal', 'Almarai', 'Noto Kufi Arabic'];
export const DEFAULT_ARABIC_FONT = 'Cairo';

export function fontFor(lang, fontFamily) {
  if (lang !== 'ar') return fontFamily;
  return ARABIC_FONTS.includes(String(fontFamily || '').trim())
    ? fontFamily
    : DEFAULT_ARABIC_FONT;
}

// Locale tag for Intl/toLocale* calls.
export const localeFor = lang => (lang === 'ar' ? 'ar' : 'en-US');

// The language an email goes out in: the recipient's own when we recorded one
// (registrants, authors, exhibitors), else the event's. An event that switched
// Arabic off never sends it.
export function emailLang(event, lang) {
  const l = lang === 'ar' || lang === 'en' ? lang : (event && event.locale === 'ar' ? 'ar' : 'en');
  return l === 'ar' && event && event.arabic_enabled === false ? 'en' : l;
}

const AR = {
  // ── navigation / chrome ────────────────────────────────────────────
  'About': 'عن الحدث',
  'Speakers': 'المتحدثون',
  'Schedule': 'البرنامج',
  'Program': 'البرنامج',
  'Agenda': 'جدول الأعمال',
  'Sponsors': 'الرعاة',
  'Exhibitors': 'العارضون',
  'Gallery': 'معرض الصور',
  'Trivia': 'المسابقة',
  'Venue': 'المكان',
  'Contact': 'تواصل معنا',
  'Home': 'الرئيسية',
  'Event': 'الحدث',
  'Info': 'معلومات',
  'Main navigation': 'التنقل الرئيسي',
  'Open menu': 'فتح القائمة',
  'More': 'المزيد',
  'English': 'English',
  'Arabic': 'العربية',

  // ── calls to action ────────────────────────────────────────────────
  'Register': 'سجل',
  'Register Now': 'سجل الآن',
  'Register now': 'سجل الآن',
  'Get Ticket': 'احجز تذكرتك',
  'Get ticket': 'احجز تذكرتك',
  'Book Now': 'احجز الآن',
  'Learn More': 'اعرف المزيد',
  'Learn more': 'اعرف المزيد',
  'Apply Now': 'قدّم الآن',
  'Apply now': 'قدّم الآن',
  'Submit': 'إرسال',
  'Continue': 'متابعة',
  'Continue →': 'متابعة ←',
  'Back': 'رجوع',
  '← Back': '→ رجوع',
  'Next': 'التالي',
  // Directional arrows are mirrored: in RTL, "forward" points left.
  'Next →': '← التالي',
  'Cancel': 'إلغاء',
  'Close': 'إغلاق',
  'Apply': 'تطبيق',
  'Remove': 'إزالة',
  'Download': 'تحميل',
  'Retry payment': 'إعادة محاولة الدفع',
  'Try again': 'حاول مرة أخرى',
  'Back to event': 'العودة إلى الحدث',
  'Tell your network you are going': 'أخبر شبكتك بأنك ستحضر',
  'Share on': 'شارك على',
  'Sharing is not available for this registration.': 'المشاركة غير متاحة لهذا التسجيل.',

  // ── countdown ──────────────────────────────────────────────────────
  'Days': 'أيام',
  'Hours': 'ساعات',
  'Minutes': 'دقائق',
  'Seconds': 'ثوانٍ',
  'Day': 'يوم',

  // ── program layout variants ────────────────────────────────────────
  'View profile': 'عرض الملف',
  'sessions': 'جلسة',
  'Previous': 'السابق',
  'Next': 'التالي',

  // ── sections ───────────────────────────────────────────────────────
  'Meet the Speakers': 'تعرّف على المتحدثين',
  'Schedule & Agenda': 'البرنامج وجدول الأعمال',
  'Event Highlights': 'أبرز فعاليات الحدث',
  'About the Event': 'عن الحدث',
  'Why Attend?': 'لماذا تحضر؟',
  'Event starts in': 'يبدأ الحدث خلال',
  'The event is live!': 'الحدث مباشر الآن!',
  'Supported By': 'بدعم من',
  'Our Sponsors': 'رعاتنا',
  'What Attendees Say': 'ماذا يقول المشاركون',
  'Testimonials': 'آراء المشاركين',
  'FAQ': 'الأسئلة الشائعة',
  'Frequently Asked Questions': 'الأسئلة الشائعة',
  'Tickets': 'التذاكر',
  'Tickets & Pricing': 'التذاكر والأسعار',
  'Pricing': 'الأسعار',
  'Registration': 'التسجيل',
  'Most Popular': 'الأكثر رواجاً',
  'Location': 'الموقع',
  'Event Venue': 'مكان الحدث',
  'Get Directions': 'الحصول على الاتجاهات',
  'Secure Your Spot': 'احجز مقعدك',
  'Limited seats available — register now.': 'المقاعد محدودة — سجل الآن.',
  'Drag to explore · tap to shake': 'اسحب للاستكشاف · انقر للتحريك',
  'Get started': 'ابدأ الآن',
  'Registration form': 'استمارة التسجيل',
  'Floor plan': 'مخطط القاعة',
  'Exhibitor application': 'طلب المشاركة كعارض',

  // ── seating plan ───────────────────────────────────────────────────
  // 'Vacant' rather than reusing 'Free' — that one already means "no charge".
  'Seating plan': 'مخطط الجلوس',
  'No seating has been laid out yet.': 'لم يتم إعداد مخطط الجلوس بعد.',
  'Vacant': 'فارغ',
  'Occupied': 'محجوز',
  'Your seat': 'مقعدك',
  'Your seat is': 'مقعدك هو',
  'Not placed on the plan': 'غير موضوع على المخطط',
  'Seat': 'مقعد',
  'Reserved for': 'مخصص لفئة',
  'Find a name': 'ابحث عن اسم',
  'No match': 'لا نتائج',
  '3D compound explorer': 'مستكشف المشروع ثلاثي الأبعاد',

  // ── pricing / money ────────────────────────────────────────────────
  'Free': 'مجاناً',
  'Total': 'الإجمالي',
  'Discount': 'خصم',
  'Payment': 'الدفع',
  'Quantity': 'الكمية',
  'Promo code': 'كود الخصم',
  // Pricing steps, group rate and offer codes on the pay step (payments/pricing.js).
  'until {date}': 'حتى {date}',
  '{n} left at this price': 'تبقّى {n} بهذا السعر',
  'Groups of {n}+: {price} each': 'للمجموعات من {n} أشخاص فأكثر: {price} للشخص',
  'Current price': 'السعر الحالي',
  'Group rate for {n}+ people (instead of {price} each)': 'سعر المجموعات لـ {n} أشخاص فأكثر (بدلًا من {price} للشخص)',
  'Code {code}': 'الكود {code}',
  'Registering colleagues? Groups of {n}+ pay {price} each on “{ticket}”.': 'هل تسجّل زملاءك؟ تدفع المجموعات من {n} أشخاص فأكثر {price} للشخص على «{ticket}».',
  'Register a group': 'سجّل مجموعة',
  // The consent banner (personalize.js).
  'Can we remember which parts of this site you look at? It is used only to suggest the sessions and stands that suit you at this event, and needs one cookie.':
    'هل تسمح لنا بتذكّر أجزاء الموقع التي تطّلع عليها؟ نستخدم ذلك فقط لاقتراح الجلسات والأجنحة المناسبة لك في هذه الفعالية، ويتطلب ملف تعريف ارتباط واحدًا.',
  'Allow': 'أسمح',
  "Don't allow": 'لا أسمح',
  'Privacy': 'الخصوصية',
  'Privacy choices': 'خيارات الخصوصية',
  // Abandoned-registration recovery (recovery.js).
  'Email me a link to finish this if I stop halfway': 'أرسل لي رابطًا لإكمال التسجيل إن توقفت في منتصفه',
  'Finish registering for {event}': 'أكمل تسجيلك في {event}',
  'You started registering for {event} and asked us to send you a link to finish.': 'بدأت التسجيل في {event} وطلبت منا إرسال رابط لإكماله.',
  'What you typed is kept, so it takes a minute.': 'احتفظنا بما كتبته، فلن يستغرق الأمر سوى دقيقة.',
  'Finish registering': 'أكمل التسجيل',
  'This is the last reminder. We delete what you typed in 14 days.': 'هذا آخر تذكير. سنحذف ما كتبته بعد 14 يومًا.',
  'One more reminder tomorrow, then none. We delete what you typed in 14 days.': 'سنرسل تذكيرًا واحدًا آخر غدًا ثم نتوقف. سنحذف ما كتبته بعد 14 يومًا.',
  'Welcome back. What you typed before is filled in.': 'مرحبًا بعودتك. ملأنا ما كتبته سابقًا.',
  'Sold out': 'نفدت الكمية',
  '(incl.)': '(شامل)',
  'Free cancellation': 'إلغاء مجاني',
  'Instant confirmation': 'تأكيد فوري',
  'QR ticket by email': 'تذكرة QR عبر البريد الإلكتروني',

  // ── form: default field labels (auto-translation of built-ins) ──────
  'Full name': 'الاسم الكامل',
  'Name': 'الاسم',
  'Your name': 'اسمك',
  'Email': 'البريد الإلكتروني',
  'Email address': 'البريد الإلكتروني',
  'Phone': 'رقم الهاتف',
  'Phone number': 'رقم الهاتف',
  'Company': 'الشركة',
  'Company name': 'اسم الشركة',
  'Job title': 'المسمى الوظيفي',
  'Country': 'الدولة',
  'City': 'المدينة',
  'Notes': 'ملاحظات',
  'Rating': 'التقييم',
  'Interested unit': 'الوحدة المهتم بها',
  'Additional information': 'معلومات إضافية',

  // ── form: chrome ───────────────────────────────────────────────────
  'Select…': 'اختر…',
  'Select country…': 'اختر الدولة…',
  'Select your ticket': 'اختر تذكرتك',
  'Select your registration type': 'اختر نوع التسجيل',
  'Loading tickets…': 'جاري تحميل التذاكر…',
  'From': 'من',
  'To': 'إلى',
  'I agree': 'أوافق',
  'I agree to the terms and conditions.': 'أوافق على الشروط والأحكام.',
  'You can opt out at any time by replying STOP.': 'يمكنك إلغاء الاشتراك في أي وقت بالرد بكلمة STOP.',
  'No fields in this step yet.': 'لا توجد حقول في هذه الخطوة بعد.',
  'Submitting…': 'جاري الإرسال…',
  'Starting payment…': 'جاري بدء عملية الدفع…',
  'Confirming your payment…': 'جاري تأكيد عملية الدفع…',
  "You're registered!": 'تم تسجيلك بنجاح!',
  "You're registered! Check your email for your QR ticket.": 'تم تسجيلك بنجاح! تحقق من بريدك الإلكتروني للحصول على تذكرة QR.',
  'Still processing': 'لا تزال قيد المعالجة',
  'Dates': 'التواريخ',
  'Pass': 'التصريح',
  'Thanks — unfortunately this event is not a match for your answers.': 'شكرًا لك. لا تتوافق هذه الفعالية مع إجاباتك للأسف.',
  'Person': 'الشخص',
  'Who else are you registering?': 'من غيرك تسجّل؟',
  'Each person needs their own email address — it is where their ticket and QR code go.': 'يحتاج كل شخص إلى بريد إلكتروني خاص به، فإليه تُرسل تذكرته ورمز QR الخاص به.',
  'enter a name and an email address.': 'أدخل الاسم والبريد الإلكتروني.',
  'That code isn’t valid.': 'هذا الرمز غير صالح.',
  'that is not a valid email address.': 'هذا ليس عنوان بريد إلكتروني صالحًا.',
  'this address is already used by someone else in this group.': 'هذا العنوان مستخدم بالفعل لشخص آخر في هذه المجموعة.',
  '{n} places left': 'متبقٍ {n} من الأماكن',
  'For email addresses at {domains}': 'لعناوين البريد الإلكتروني على النطاقات: {domains}',
  'Registration is full.': 'اكتمل التسجيل.',
  '{type} needs an email address at {domains}.': 'يتطلب نوع التسجيل «{type}» بريدًا إلكترونيًا من النطاقات: {domains}.',
  'Only {n} places are left for this registration type.': 'لم يتبقَّ سوى {n} من الأماكن لنوع التسجيل هذا.',
  'This registration type is full.': 'اكتمل العدد في نوع التسجيل هذا.',
  'Order reference': 'الرقم المرجعي للطلب',
  'This can take up to a minute. You can close this page: your ticket will be emailed once payment is confirmed.': 'قد يستغرق ذلك دقيقة واحدة. يمكنك إغلاق هذه الصفحة، وستصلك التذكرة بالبريد الإلكتروني فور تأكيد الدفع.',
  'Company website': 'موقع الشركة',
  'Pay': 'ادفع',
  'Invoice': 'فاتورة',
  '{n} of {max}': '{n} من {max}',
  'Please wait a moment while we confirm your ticket.': 'يرجى الانتظار قليلاً حتى نؤكد تذكرتك.',
  'Payment received. Your QR ticket has been emailed to you.': 'تم استلام الدفعة. تم إرسال تذكرة QR إلى بريدك الإلكتروني.',
  "Your payment wasn't completed and you have not been charged for a confirmed ticket. Please try again.": 'لم تكتمل عملية الدفع ولم يتم خصم أي مبلغ مقابل تذكرة مؤكدة. يرجى المحاولة مرة أخرى.',
  'This is taking longer than usual. If you completed payment, your ticket will arrive by email shortly.': 'يستغرق هذا وقتاً أطول من المعتاد. إذا أكملت الدفع، ستصلك التذكرة بالبريد الإلكتروني قريباً.',
  'Please try again.': 'يرجى المحاولة مرة أخرى.',
  'Preview: codes are checked at checkout.': 'معاينة: يتم التحقق من الأكواد عند الدفع.',
  'Preview: this is where the payment gateway opens. No order is created.': 'معاينة: هنا تُفتح بوابة الدفع. لا يتم إنشاء أي طلب.',
  'Send my ticket and event updates to me on WhatsApp': 'أرسل لي تذكرتي وتحديثات الحدث على واتساب',

  // ── form: validation messages (templates, see tf()) ────────────────
  '{field} is required': '{field} مطلوب',
  '{field} must be at least {n} characters': '{field} يجب أن يحتوي على {n} حرفاً على الأقل',
  '{field} must be at most {n} characters': '{field} يجب ألا يتجاوز {n} حرفاً',
  '{field} must be ≥ {n}': '{field} يجب أن يكون {n} أو أكثر',
  '{field} must be ≤ {n}': '{field} يجب أن يكون {n} أو أقل',
  'Select at least {n} option(s)': 'اختر {n} خياراً على الأقل',
  'Select at most {n} option(s)': 'اختر {n} خياراً على الأكثر',

  // ── form: errors ───────────────────────────────────────────────────
  'Validation failed': 'فشل التحقق من البيانات',
  'email and full_name are required': 'البريد الإلكتروني والاسم الكامل مطلوبان',
  'Invalid attendee type': 'نوع التسجيل غير صالح',
  'Registration failed': 'فشل التسجيل',
  'Please select a ticket.': 'يرجى اختيار تذكرة.',
  'No payment method is available. Please contact the organizer.': 'لا توجد وسيلة دفع متاحة. يرجى التواصل مع المنظم.',
  'Could not start payment': 'تعذر بدء عملية الدفع',
  "Payment didn't go through": 'لم تتم عملية الدفع',
  "That code isn't valid.": 'هذا الكود غير صالح.',
  'Could not check that code.': 'تعذر التحقق من الكود.',
  'This email is already registered': 'هذا البريد الإلكتروني مسجل بالفعل',
  'A payment for this email is still in progress. Finish it, or try again once it has expired.': 'لا تزال عملية دفع لهذا البريد الإلكتروني قيد التنفيذ. أكملها، أو حاول مرة أخرى بعد انتهاء صلاحيتها.',
  'Please enter a valid email address': 'يرجى إدخال بريد إلكتروني صحيح',
  'Please enter a valid URL (include https://)': 'يرجى إدخال رابط صحيح (مع https://)',

  // ── career fair: uploads, national ID, the preset fields ───────────
  'Uploading…': 'جارٍ الرفع…',
  'Upload failed': 'تعذر رفع الملف',
  'File too large': 'حجم الملف كبير جدًا',
  'This file type is not accepted': 'نوع الملف غير مقبول',
  'Please upload {field} again': 'يرجى رفع {field} مرة أخرى',
  'Please upload this file again': 'يرجى رفع هذا الملف مرة أخرى',
  'Please enter a valid 14-digit national ID': 'يرجى إدخال رقم قومي صحيح مكون من 14 رقمًا',
  'This national ID is already registered': 'هذا الرقم القومي مسجل بالفعل',
  'Gender': 'النوع',
  'Male': 'ذكر',
  'Female': 'أنثى',
  'Military status': 'الموقف من التجنيد',
  'Service completed': 'أدى الخدمة',
  'Exempted': 'معفى',
  'Postponed': 'مؤجل',
  'Not yet required': 'لم يحن موعده بعد',
  'Governorate': 'المحافظة',
  'National ID': 'الرقم القومي',
  'Optional. Used only by the organizer to verify your registration.': 'اختياري. يستخدمه المنظم فقط للتحقق من تسجيلك.',
  'University': 'الجامعة',
  'Faculty': 'الكلية',
  'Graduation year': 'سنة التخرج',
  'Career level': 'المستوى المهني',
  'Student': 'طالب',
  'Fresh graduate': 'حديث التخرج',
  'Entry level (1–3 years)': 'مبتدئ (1–3 سنوات)',
  'Experienced (3+ years)': 'خبرة (أكثر من 3 سنوات)',
  'Manager': 'مدير',
  'CV': 'السيرة الذاتية',
  'PDF, up to 5 MB.': 'ملف PDF، بحد أقصى 5 ميجابايت.',
  'Share my CV with employers': 'مشاركة سيرتي الذاتية مع جهات التوظيف',
  'Employers who scan your badge or receive your application at this fair may open your CV. Without this, only the organizer can see it.':
    'يمكن لجهات التوظيف التي تمسح بطاقتك أو تتلقى طلبك في هذا المعرض الاطلاع على سيرتك الذاتية. بدون هذه الموافقة، لا يطلع عليها سوى المنظم.',
  ...Object.fromEntries(Object.values(GOVERNORATES).map(g => [g.en, g.ar])),
  // ── career fair: candidate wording ──
  'Scan candidates': 'مسح بطاقات المرشحين',
  'Open the candidate scanner': 'افتح ماسح بطاقات المرشحين',
  'total candidates': 'إجمالي المرشحين',
  'candidates scanned': 'مرشح تم مسح بطاقته',
  'Scan candidate badges at your stand — see their profile and CV, rate them, set where they are in your hiring and add notes. Works on your phone, even offline.': 'امسح بطاقات المرشحين في جناحكم — اطلع على بياناتهم وسيرتهم الذاتية، وقيّمهم، وحدد مرحلتهم في التوظيف، وأضف ملاحظاتك. يعمل على هاتفك حتى دون اتصال بالإنترنت.',
  // ── career fair: interview tables ──
  'Meetings at the same time': 'عدد الاجتماعات في الوقت نفسه',
  'How many tables your stand runs. At a career fair, set it to your interview tables: each slot stays open until every table is booked.': 'عدد الطاولات في جناحكم. في معرض التوظيف، اجعله عدد طاولات المقابلات: يظل كل موعد متاحًا حتى تُحجز جميع الطاولات.',
  'Tables must be a whole number between 1 and 50': 'يجب أن يكون عدد الطاولات رقمًا صحيحًا بين 1 و50',
  'That time has been taken since it was suggested. Suggest another one.': 'تم حجز هذا الموعد بعد اقتراحه. يرجى اقتراح موعد آخر.',

  // ── career fair: the job board and the booth's jobs card ──────────
  'Jobs': 'الوظائف',
  'Who is hiring': 'جهات التوظيف',
  'Search jobs or companies': 'ابحث عن وظيفة أو شركة',
  'All categories': 'كل المجالات',
  'All levels': 'كل المستويات',
  'All job types': 'كل أنواع الوظائف',
  'Applied': 'تم التقديم',
  'Leave my CV': 'اترك سيرتي الذاتية',
  'CV left': 'تم ترك السيرة الذاتية',
  'Details': 'التفاصيل',
  'jobs': 'وظيفة',
  'openings': 'شواغر',
  'No jobs match these filters.': 'لا توجد وظائف تطابق هذه الخيارات.',
  'Anything you want them to know? (optional)': 'هل تود إضافة ملاحظة لجهة التوظيف؟ (اختياري)',
  'That did not go through. Try again.': 'لم يكتمل الطلب. حاول مرة أخرى.',
  'Applications for this fair are closed.': 'انتهى التقديم في هذا المعرض.',
  'To apply, open the personal link from your registration email. Your profile and CV go with every application.': 'للتقديم، افتح الرابط الشخصي الموجود في بريد تأكيد التسجيل. تُرسل بياناتك وسيرتك الذاتية مع كل طلب.',
  'Open the personal link from your email to apply.': 'افتح الرابط الشخصي من بريدك الإلكتروني للتقديم.',
  'That employer is not at this fair.': 'جهة التوظيف هذه غير مشاركة في المعرض.',
  'That job is no longer open.': 'هذه الوظيفة لم تعد متاحة.',
  'Full time': 'دوام كامل',
  'Part time': 'دوام جزئي',
  'Internship': 'تدريب',
  'Contract': 'عقد مؤقت',
  'Jobs you are hiring for': 'الوظائف المتاحة لديكم',
  'Add a job': 'إضافة وظيفة',
  'Category': 'المجال',
  'Level': 'المستوى',
  'Job type': 'نوع الوظيفة',
  'Country code': 'رمز الدولة',
  'Salary': 'الراتب',
  'Openings': 'عدد الشواغر',
  'No jobs yet.': 'لا توجد وظائف بعد.',
  'Remove this job?': 'حذف هذه الوظيفة؟',
  'applicants': 'متقدم',
  'CVs left without a job in mind': 'سيرة ذاتية تُركت دون تحديد وظيفة',
  'Hidden from the board': 'مخفية من لوحة الوظائف',
  'Candidates see these on the job board and apply with their profile and CV. Every applicant becomes a lead — in your lead list, your export and your CRM.': 'يرى المرشحون هذه الوظائف في لوحة الوظائف ويتقدمون ببياناتهم وسيرتهم الذاتية. يُضاف كل متقدم إلى قائمة العملاء المحتملين لديكم وإلى ملف التصدير ونظام إدارة العملاء.',
  'Your careers page': 'صفحة التوظيف الخاصة بكم',
  'Why join us': 'لماذا تنضم إلينا',
  'Benefits': 'المزايا',
  'one per line': 'عنصر في كل سطر',
  'Levels you hire': 'المستويات التي توظفونها',
  'Shown to candidates next to your jobs.': 'تظهر للمرشحين بجانب وظائفكم.',
  'Show on the board': 'إظهار في لوحة الوظائف',
  'Any': 'الكل',

  // ── floor plan ─────────────────────────────────────────────────────
  'Available': 'متاح',
  'Reserved': 'محجوز',
  'Taken': 'محجوز بالكامل',
  'Blocked': 'مغلق',
  'Not placed on the plan': 'غير موضوع على المخطط',
  'No booths have been laid out yet.': 'لم يتم توزيع أي أجنحة بعد.',
  'Choose this booth': 'اختر هذا الجناح',
  'Part of a different package': 'ضمن باقة أخرى',
  'Already taken': 'محجوز بالفعل',
  'Unassigned': 'غير مخصص',
  'No floor plan is published for this event': 'لم يتم نشر مخطط قاعة لهذا الحدث',

  // ── real estate ────────────────────────────────────────────────────
  'Explore': 'استكشف',
  'the compound': 'المشروع',
  // Common unit-spec labels. These are display-only: unit.specs_override is
  // keyed by the English label, so the key must never be translated.
  'Bedrooms': 'غرف النوم',
  'Bathrooms': 'دورات المياه',
  'Area': 'المساحة',
  'Size': 'الحجم',
  'Built-up area': 'المساحة المبنية',
  'Garden': 'حديقة',
  'Parking': 'مواقف سيارات',
  'Delivery date': 'تاريخ التسليم',
  'Loading 3D model…': 'جاري تحميل النموذج ثلاثي الأبعاد…',
  'Nothing to explore here yet.': 'لا يوجد ما يمكن استكشافه بعد.',
  'Floor': 'الطابق',
  'Sold': 'مباع',
  "I'm interested — Register": 'أنا مهتم — سجل الآن',
  "This unit's 3D model isn't ready yet.": 'النموذج ثلاثي الأبعاد لهذه الوحدة غير جاهز بعد.',
  "This compound's 3D model isn't ready yet.": 'النموذج ثلاثي الأبعاد لهذا المشروع غير جاهز بعد.',
  "3D viewing isn't configured yet.": 'لم يتم إعداد العرض ثلاثي الأبعاد بعد.',

  // ── exhibit: entitlements (singular / plural pairs, see entitlementLine) ──
  'of floor space': 'من مساحة العرض',
  'Floor space': 'مساحة عرض',
  'staff badge': 'شارة موظف', 'staff badges': 'شارات موظفين',
  'speaking slot': 'فرصة تحدث', 'speaking slots': 'فرص تحدث',
  'attendee pass': 'تصريح حضور', 'attendee passes': 'تصاريح حضور',
  'lead-retrieval licence': 'ترخيص جمع بيانات العملاء',
  'lead-retrieval licences': 'تراخيص جمع بيانات العملاء',
  'bag insert': 'إدخال في الحقيبة', 'bag inserts': 'إدخالات في الحقيبة',
  'Logo placement': 'إدراج الشعار',
  'Advertising placement': 'مساحة إعلانية',

  // ── exhibit: packages/spec.js vocabularies ─────────────────────────
  // These reach the public through describeSpec()/requirement labels, which the
  // exhibit renderer already passes through t(). spec.js itself stays pure and
  // dependency-free — no import needed there.
  'Staff badges': 'شارات الموظفين',
  'Speaking slot': 'فرصة تحدث',
  'Attendee passes': 'تصاريح حضور',
  'Lead retrieval licences': 'تراخيص جمع بيانات العملاء',
  'Advertising': 'إعلانات',
  'Print graphic': 'تصميم للطباعة',
  'Screen graphic': 'تصميم للشاشات',
  'Video': 'فيديو',
  'Document': 'مستند',
  'Text': 'نص',
  'Link': 'رابط',
  'Acknowledgement': 'إقرار',

  // ── exhibit: apply widget ──────────────────────────────────────────
  'Exhibit at': 'اعرض في',
  'our event': 'حدثنا',
  'Pick your stand on the floor plan.': 'اختر جناحك من مخطط القاعة.',
  'Choose a package to get started.': 'اختر باقة للبدء.',
  'Tap an available stand to apply for it.': 'انقر على جناح متاح للتقديم عليه.',
  'Other packages': 'باقات أخرى',
  "Exhibiting isn't open for this event yet.": 'لم يُفتح باب العرض لهذا الحدث بعد.',
  "What you'll need to send us": 'ما ستحتاج إلى إرساله لنا',
  '(optional)': '(اختياري)',
  '+ tax': '+ الضريبة',
  'Only': 'بقي فقط',
  'left': 'متاح',
  'Apply for this': 'قدّم على هذه',
  'Not available': 'غير متاح',
  "That stand isn't on sale right now. Please pick another one.": 'هذا الجناح غير متاح للبيع حالياً. يرجى اختيار جناح آخر.',
  'Choose…': 'اختر…',
  'Pick your booth': 'اختر جناحك',
  'available': 'متاح',
  'Apply for': 'التقديم على',
  'Buy': 'شراء',
  'Booth': 'جناح',
  'Tax ID': 'الرقم الضريبي',
  'Commercial register': 'السجل التجاري',
  'How would you like to pay?': 'كيف تريد الدفع؟',
  'No payment method is available for this event yet — please contact the organizer.': 'لا توجد وسيلة دفع متاحة لهذا الحدث بعد — يرجى التواصل مع المنظم.',
  'No payment method is available for this event yet.': 'لا توجد وسيلة دفع متاحة لهذا الحدث بعد.',
  'I have read and accept the exhibitor terms and conditions.': 'لقد قرأت وأوافق على شروط وأحكام العارضين.',
  'Submit application': 'إرسال الطلب',
  'Continue to payment': 'المتابعة إلى الدفع',
  'Working…': 'جاري التنفيذ…',
  "The organizer reviews applications and will email you if you're approved. Nothing is charged now and no space is held yet.": 'يراجع المنظم الطلبات وسيرسل لك بريدًا إلكترونيًا في حال الموافقة. لن يتم خصم أي مبلغ الآن ولم يتم حجز أي مساحة بعد.',
  'Could not submit': 'تعذر الإرسال',
  'Application received': 'تم استلام الطلب',
  "We've sent a copy to": 'أرسلنا نسخة إلى',
  'The organizer will review it and email you either way.': 'سيراجعه المنظم ويرسل لك بريدًا إلكترونيًا في الحالتين.',
  'Please accept the terms to continue.': 'يرجى الموافقة على الشروط للمتابعة.',
  'Preview: applications are not submitted from the editor.': 'معاينة: لا تُرسل الطلبات من المحرر.',
  'Preview: this is where the payment starts. No order is created.': 'معاينة: هنا تبدأ عملية الدفع. لا يتم إنشاء أي طلب.',

  // ── exhibitor portal: the sign-in gate ─────────────────────────────
  'Sign in with the email address the organizer has for your company.': 'سجّل الدخول بالبريد الإلكتروني المسجّل لدى المنظم لشركتك.',
  'Your email': 'بريدك الإلكتروني',
  // 'Continue' and 'Sign in' are already in this table above — one entry each.
  'Password': 'كلمة المرور',
  '6-digit code': 'الرمز المكوّن من 6 أرقام',
  'Email me a sign-in link instead': 'أرسل لي رابط تسجيل دخول بدلاً من ذلك',
  'Enter your email address.': 'أدخل بريدك الإلكتروني.',
  'Something went wrong. Try again.': 'حدث خطأ ما. حاول مرة أخرى.',
  'If that address is on a booth here, a sign-in link is on its way. It works for 30 days.': 'إذا كان هذا البريد مسجّلاً على جناح هنا، فرابط تسجيل الدخول في طريقه إليك. يعمل الرابط لمدة 30 يومًا.',
  'We emailed you a code. It expires in a few minutes.': 'أرسلنا لك رمزًا بالبريد الإلكتروني. تنتهي صلاحيته خلال دقائق.',
  'Use the password from your booth confirmation email.': 'استخدم كلمة المرور الواردة في بريد تأكيد الجناح.',
  'Your deadlines appear here as soon as your booking is confirmed.': 'ستظهر مواعيدك النهائية هنا فور تأكيد حجزك.',
  'You can add stand staff once your booking is confirmed.': 'يمكنك إضافة طاقم الجناح بعد تأكيد حجزك.',

  // ── exhibit: bank transfer ─────────────────────────────────────────
  'Almost there': 'أوشكت على الانتهاء',
  'Payment instructions': 'تعليمات الدفع',
  'Transfer the amount below, then send us the receipt.': 'حوّل المبلغ أدناه، ثم أرسل لنا الإيصال.',
  'Your booth is held until': 'جناحك محجوز حتى',
  'the deadline': 'الموعد النهائي',
  'Bank': 'البنك',
  'Account name': 'اسم الحساب',
  'Account number': 'رقم الحساب',
  'IBAN': 'رقم الآيبان',
  'SWIFT': 'سويفت',
  'Amount': 'المبلغ',
  'Reference': 'الرقم المرجعي',
  'Quote the reference': 'اذكر الرقم المرجعي',
  "on the transfer. Without it we can't match your payment to your booth, and confirmation will be delayed.": 'في التحويل. بدونه لا يمكننا مطابقة دفعتك بجناحك، وسيتأخر التأكيد.',
  "Once the transfer has cleared we'll confirm your booth by email and send you a link to upload your artwork and staff details.": 'بمجرد وصول التحويل سنؤكد جناحك بالبريد الإلكتروني ونرسل لك رابطاً لتحميل التصاميم وبيانات الموظفين.',

  // ── exhibitor portal ───────────────────────────────────────────────
  'Exhibitor portal': 'بوابة العارضين',
  "This link didn't work": 'هذا الرابط لم ينجح',
  'Open the personal link the organizer emailed you to sign in. There is no password.': 'افتح الرابط الشخصي الذي أرسله المنظم إلى بريدك الإلكتروني لتسجيل الدخول. لا توجد كلمة مرور.',
  'Sign out': 'تسجيل الخروج',
  'Loading…': 'جاري التحميل…',
  'Save': 'حفظ',
  'Send': 'إرسال',
  'Add': 'إضافة',
  'Edit': 'تعديل',
  'approved': 'مقبول',
  'in review': 'قيد المراجعة',
  'needs changes': 'يحتاج تعديلات',
  'optional': 'اختياري',
  'to do': 'مطلوب',
  'confirmed': 'مؤكد',
  'awaiting payment': 'بانتظار الدفع',
  'What you have': 'ما لديك',
  'Your booking for': 'حجزك في',
  'Send transfer receipt': 'إرسال إيصال التحويل',
  'Nothing yet.': 'لا يوجد شيء بعد.',
  'Capture leads': 'جمع بيانات العملاء',
  'Open lead capture': 'افتح جمع البيانات',
  'Scan attendee badges at your booth — rate each lead, add notes and answer the qualifying questions. Works on your phone, even offline.': 'امسح شارات الحضور في جناحك — قيّم كل عميل، أضف ملاحظات وأجب على أسئلة التصنيف. يعمل على هاتفك، حتى بدون اتصال.',
  'Your stand listing': 'بيانات جناحك',
  'Shown to attendees when they tap your booth on the floor plan.': 'تُعرض للحضور عند النقر على جناحك في مخطط القاعة.',
  'No description yet.': 'لا يوجد وصف بعد.',
  'link(s)': 'رابط',
  'No links': 'لا توجد روابط',
  'handout(s)': 'مرفق',
  'No handouts': 'لا توجد مرفقات',
  'What we need from you': 'ما نحتاجه منك',
  'Deadlines are set by the organizer.': 'المواعيد النهائية يحددها المنظم.',
  'Overdue by': 'متأخر بـ',
  'Due in': 'مستحق بعد',
  'days': 'يوم',
  'Upload': 'تحميل',
  'Replace': 'استبدال',
  'Nothing outstanding.': 'لا يوجد شيء معلّق.',
  'Stand staff': 'موظفو الجناح',
  '{used} of {total} badges used': 'تم استخدام {used} من {total} شارة',
  '(no photo)': '(بدون صورة)',
  'No staff added yet.': 'لم تتم إضافة موظفين بعد.',
  'Add staff member': 'إضافة موظف',
  "You've used all your badges. Ask the organizer if you need more.": 'لقد استخدمت جميع شاراتك. اطلب من المنظم إن احتجت المزيد.',
  'Remove this staff member?': 'إزالة هذا الموظف؟',
  'Download the template': 'تحميل القالب',
  'it has the trim, bleed and safe zone already marked. Design into it and your artwork will be the right size.': 'القالب يحدد حدود القص والهوامش والمنطقة الآمنة. صمّم داخله ليكون عملك بالمقاس الصحيح.',
  'File': 'الملف',
  "Large print files can take a while. Don't close this tab until it finishes.": 'ملفات الطباعة الكبيرة تستغرق وقتاً. لا تغلق هذه الصفحة حتى ينتهي التحميل.',
  'Your answer': 'إجابتك',
  'Choose a file first.': 'اختر ملفاً أولاً.',
  'Enter something first.': 'أدخل شيئاً أولاً.',
  'They get a badge and can scan in at the door.': 'يحصل على شارة ويمكنه الدخول بالمسح عند البوابة.',
  'Edit staff badge': 'تعديل شارة الموظف',
  'Badge photo': 'صورة الشارة',
  'This is public — attendees see it on the floor plan.': 'هذه معلومات عامة — يراها الحضور في مخطط القاعة.',
  'Logo': 'الشعار',
  'About your company': 'عن شركتك',
  'Links': 'الروابط',
  'one per line: Label | https://…': 'واحد في كل سطر: الاسم | https://…',
  'Handouts': 'المرفقات',
  'brochures attendees can download': 'كتيبات يمكن للحضور تحميلها',
  'Categories': 'الفئات',
  'Cover image': 'صورة الغلاف',
  'the wide photo at the top of your card on the map': 'الصورة العريضة أعلى بطاقتكم على الخريطة',
  'Photos': 'الصور',
  'up to 8': 'حتى 8 صور',
  'Remove all photos': 'حذف جميع الصور',
  'Video link': 'رابط الفيديو',
  'YouTube or Vimeo': 'يوتيوب أو فيميو',
  'How attendees reach you': 'كيف يتواصل معكم الزوار',
  'See it on the venue map': 'عرض جناحكم على مخطط المكان',
  'Shown on your card on the map. Leave a field empty to hide it.': 'تظهر في بطاقتكم على الخريطة. اتركوا أي حقل فارغًا لإخفائه.',
  'Public email': 'البريد الإلكتروني للتواصل',
  'Public phone': 'رقم الهاتف للتواصل',
  'Website': 'الموقع الإلكتروني',
  'Address': 'العنوان',
  'Send your transfer receipt': 'أرسل إيصال التحويل',
  'Receipt': 'الإيصال',
  'Amount sent': 'المبلغ المُحوَّل',
  'Transfer date': 'تاريخ التحويل',
  'Reference you quoted': 'الرقم المرجعي الذي ذكرته',
  'Attach the receipt.': 'أرفق الإيصال.',
  "We'll check it against our bank statement and confirm by email. Your space stays held meanwhile.": 'سنطابقه مع كشف حسابنا البنكي ونؤكد بالبريد الإلكتروني. تبقى مساحتك محجوزة في الأثناء.',

  // ── confirmation email ─────────────────────────────────────────────
  'there': 'صديقنا',
  "You're registered for": 'تم تسجيلك في',
  "You're registered,": 'تم تسجيلك،',
  'Thanks for registering for': 'شكراً لتسجيلك في',
  'at': 'في',
  'on': 'بتاريخ',
  'Your check-in code': 'رمز تسجيل الحضور',
  'QR code': 'رمز QR',
  'Show this code at check-in. You can also keep this email on your phone — no need to print it.': 'اعرض هذا الرمز عند تسجيل الحضور. يمكنك أيضاً الاحتفاظ بهذا البريد على هاتفك — لا حاجة لطباعته.',
  'You registered {n} people.': 'عدد الأشخاص الذين سجّلتهم: {n}.',
  'Manage your group': 'إدارة مجموعتك',

  // ── surveys (survey-renderer.js, routes/surveys.js) ────────────────
  'Survey': 'استبيان',
  'Survey not found': 'الاستبيان غير موجود',
  'Answering as': 'تجيب بصفتك',
  'Yes': 'نعم',
  'No': 'لا',
  // The ends of a 1–5 scale. Not 'Bad'/'Good' — these label a rating, not a verdict.
  'Poor': 'ضعيف',
  'Excellent': 'ممتاز',
  // The ends of the NPS 0–10 scale, whose wording is fixed by the method.
  'Not at all likely': 'غير محتمل إطلاقاً',
  'Extremely likely': 'محتمل جداً',
  'Your answers are anonymous.': 'إجاباتك مجهولة الهوية.',
  'This question is required': 'هذا السؤال مطلوب',
  'Please check your answers': 'يرجى مراجعة إجاباتك',
  'Sending…': 'جارٍ الإرسال…',
  'Could not send your answers. Please try again.': 'تعذّر إرسال إجاباتك. يرجى المحاولة مرة أخرى.',
  'Submitting is disabled in preview.': 'الإرسال معطّل في وضع المعاينة.',
  'Answer received': 'تم استلام إجابتك',
  'Thank you for your feedback.': 'شكراً لملاحظاتك.',
  'You have already answered this survey.': 'لقد أجبت على هذا الاستبيان بالفعل.',
  'This survey has no questions yet.': 'لا توجد أسئلة في هذا الاستبيان بعد.',
  'This survey is no longer available.': 'لم يعد هذا الاستبيان متاحاً.',
  'This survey is not open yet.': 'لم يُفتح هذا الاستبيان بعد.',
  'This survey has closed.': 'أُغلق هذا الاستبيان.',
  'Open the personal link from your email to answer this survey.': 'افتح الرابط الخاص بك من بريدك الإلكتروني للإجابة على هذا الاستبيان.',
  'That link is not valid for this event.': 'هذا الرابط غير صالح لهذه الفعالية.',

  // ── certificates (certificate-renderer.js, routes/certificates.js) ──
  'Your certificates': 'شهاداتك',
  'Answer it now': 'أجب عليه الآن',
  'Open the personal link from your email': 'افتح الرابط الخاص بك من بريدك الإلكتروني',
  'Your certificate is issued to you by name, so it needs the link we emailed you.': 'شهادتك صادرة باسمك، لذا تحتاج إلى الرابط الذي أرسلناه إلى بريدك.',
  'No certificates for this event yet': 'لا توجد شهادات لهذه الفعالية بعد',
  'If one is issued later, this page is where you will find it.': 'إذا صدرت شهادة لاحقاً، فستجدها في هذه الصفحة.',
  'Your registration is not confirmed yet.': 'لم يتم تأكيد تسجيلك بعد.',
  'This certificate is issued on attendance, and you were not checked in at the event.': 'تُمنح هذه الشهادة بناءً على الحضور، ولم يتم تسجيل حضورك في الفعالية.',
  'Answer the feedback survey to unlock this certificate.': 'أجب على استبيان الملاحظات لفتح هذه الشهادة.',

  // ── my agenda (agenda-renderer.js, routes/agenda.js) ───────────────
  'My agenda': 'جدولي',
  'Everything': 'كل الجلسات',
  'Save': 'حفظ',
  'Saved': 'محفوظة',
  'Full': 'مكتملة',
  'Add to calendar': 'أضف إلى التقويم',
  'Time to be announced': 'الموعد يُعلن لاحقاً',
  'Nothing saved yet': 'لم تحفظ أي جلسة بعد',
  'Tap the star on a session and it lands here, ready to add to your calendar.': 'اضغط على النجمة بجانب أي جلسة لتظهر هنا، جاهزة للإضافة إلى تقويمك.',
  'The programme has not been published yet.': 'لم يُنشر البرنامج بعد.',
  'When the organizer publishes the programme, this is where it appears.': 'عندما ينشر المنظم البرنامج، سيظهر هنا.',
  'That did not save. Check your connection and try again.': 'لم يتم الحفظ. تحقق من اتصالك وحاول مرة أخرى.',
  'Open the personal link from your email to save sessions to your own agenda.': 'افتح الرابط الخاص بك من بريدك الإلكتروني لحفظ الجلسات في جدولك.',
  'Open the personal link from your email to save sessions.': 'افتح الرابط الخاص بك من بريدك الإلكتروني لحفظ الجلسات.',
  'Session not found': 'الجلسة غير موجودة',
  'Poll & Q&A': 'تصويت وأسئلة',

  // ── live polls + Q&A (live-renderer.js, routes/live.js) ────────────
  'Live now': 'مباشر الآن',
  'Poll': 'تصويت',
  'Results': 'النتائج',
  'votes': 'صوت',
  'responses': 'مشاركة',
  'Top questions': 'الأكثر تصويتاً',
  'Most recent': 'الأحدث',
  'No questions yet — ask the first one.': 'لا توجد أسئلة بعد — كن أول من يسأل.',
  'Questions are closed for this session.': 'الأسئلة مغلقة في هذه الجلسة.',
  'Ask': 'أرسل',
  'Ask a question…': 'اكتب سؤالك…',
  'Do not show my name on screen': 'لا تعرض اسمي على الشاشة',
  'The organizer can still see who asked.': 'يظل بإمكان المنظم معرفة صاحب السؤال.',
  'Sending…': 'جارٍ الإرسال…',
  'Sent. A moderator will let it through before the room sees it.': 'تم الإرسال. سيراجعه المنظم قبل عرضه على الحضور.',
  'Your question is on the wall.': 'سؤالك معروض الآن.',
  'Open the personal link from your email to ask a question or vote.': 'افتح الرابط الخاص بك من بريدك الإلكتروني لطرح سؤال أو التصويت.',
  'Open the personal link from your email to ask a question.': 'افتح الرابط الخاص بك من بريدك الإلكتروني لطرح سؤال.',
  'Open the personal link from your email to vote.': 'افتح الرابط الخاص بك من بريدك الإلكتروني للتصويت.',
  'That did not go through. Check your connection and try again.': 'لم يتم الإرسال. تحقق من اتصالك وحاول مرة أخرى.',
  'Answered': 'تمت الإجابة',
  'Answer the poll to see how the room voted.': 'شارك في التصويت لترى نتائج الحضور.',
  'Write your question first.': 'اكتب سؤالك أولاً.',
  'Question not found': 'السؤال غير موجود',
  'Poll not found': 'التصويت غير موجود',
  'Live': 'مباشر',

  // ── footer ─────────────────────────────────────────────────────────
  'All rights reserved.': 'جميع الحقوق محفوظة.',
  'Powered by evenclo': 'مدعوم من evenclo',

  // ── knowledge base chrome (knowledge.evenclo.com) ──────────────────
  // Only the site's own furniture lives here. Article bodies are NOT dictionary
  // entries — they are kb/ar/*.md files, following the two-tier model at the top
  // of this file: dictionary for built-in strings, translation stored beside the
  // source for authored content.
  'Help center': 'مركز المساعدة',
  'evenclo help center': 'مركز مساعدة evenclo',
  'Search the guides': 'ابحث في الأدلة',
  'Search above, or browse the categories below.': 'ابحث بالأعلى، أو تصفح الأقسام بالأسفل.',
  'every event, handled': 'كل فعالية، بين يديك',
  'every event, handled. Registration, ticketing, badging and check-in in one place.': 'كل فعالية، بين يديك. التسجيل والتذاكر والشارات وتسجيل الحضور في مكان واحد.',
  'evenclo is how teams run events on the ground — registration, ticketing, badging and check-in, floor plans and live analytics, in one place. These guides walk through every part of it, step by step.': 'evenclo هي الطريقة التي تدير بها الفرق فعالياتها على الأرض — التسجيل والتذاكر والشارات وتسجيل الحضور ومخططات القاعات والتحليلات الحية، في مكان واحد. هذه الأدلة تشرح كل جزء منها، خطوة بخطوة.',
  'Step-by-step guides for running your event on evenclo — registration, tickets, attendees, badges, check-in, exhibitors and reports.': 'أدلة خطوة بخطوة لإدارة فعاليتك على evenclo — التسجيل والتذاكر والحضور والشارات وتسجيل الدخول والعارضون والتقارير.',
  'browse by category': 'تصفح حسب القسم',
  'For organizers': 'للمنظمين',
  'For your exhibitors': 'لعارضيك',
  'share these with your booth teams': 'شارك هذه مع فرق الأجنحة',
  'All guides': 'كل الأدلة',
  'Browse all guides': 'تصفح كل الأدلة',
  'Who can do this': 'من يمكنه ذلك',
  'In this guide': 'في هذا الدليل',
  'more in': 'المزيد في',
  'Screenshot coming soon': 'صورة الشاشة قريباً',
  'This guide has not been translated yet, so it is shown in English.': 'لم يُترجم هذا الدليل بعد، لذا يظهر بالإنجليزية.',
  'We could not find that guide': 'لم نتمكن من العثور على هذا الدليل',
  'It may have been renamed. Search for it above, or browse all the categories.': 'ربما تغيّر اسمه. ابحث عنه بالأعلى، أو تصفح كل الأقسام.',
  'Guide not found': 'الدليل غير موجود',
  'No guides match "%s". Try a different word.': 'لا توجد أدلة تطابق "%s". جرّب كلمة أخرى.',
  'Sign in': 'تسجيل الدخول',
  'Contact support': 'تواصل مع الدعم',

  // ── For You and Your day (routes/steering.js) ──
  'Open the personal link from your email to see this.': 'افتح الرابط الشخصي الذي وصلك في البريد الإلكتروني لترى هذا.',
  'Pick at least one session.': 'اختر جلسة واحدة على الأقل.',
  'That is not something we suggested.': 'هذا ليس من الاقتراحات المعروضة لك.',
  'suggested visits from interested attendees': 'زيارة مقترحة من زوار مهتمين',
  'Your visit boost': 'دعم الزيارات',
  'visits budgeted': 'زيارة في الباقة',
  'Steering can bring about {n} extra visits to your stand at this event, so part of this budget may go unused.': 'يمكن أن يضيف التوجيه نحو {n} زيارة إلى جناحك في هذه الفعالية، لذا قد يبقى جزء من هذه الباقة دون استخدام.',
  'visits added so far': 'زيارة إضافية حتى الآن',
  'people shown your stand': 'زائر رأى جناحك في اقتراحاته',
  'Too early to say how many visits the boost added. The number appears once enough people have been shown your stand.': 'من المبكر معرفة عدد الزيارات التي أضافها الدعم. يظهر الرقم عندما يرى عدد كافٍ من الزوار جناحك.',
  'Who came': 'من زارك',
  'Rate a lead 4 or 5 stars and the boost looks for more people like them.': 'قيّم العميل المحتمل بأربع أو خمس نجوم، وسيبحث الدعم عن زوار يشبهونه.',
  // ── emails (exhibitor, meeting, submission, speaker, networking, invitation) ──
  "Or paste this into your browser:": "أو الصق هذا العنوان في المتصفح:",
  "Your sign-in code": "رمز الدخول",
  "The code expires in {n} minutes and works once. Didn't ask for it? Ignore this email — nobody can sign in without it.": "تنتهي صلاحية الرمز خلال {n} دقيقة ويُستخدم مرة واحدة. إذا لم تطلبه، فتجاهل هذا البريد، فلا يمكن لأحد تسجيل الدخول دونه.",
  "This link works until {when}. ": "يعمل هذا الرابط حتى {when}. ",
  "Open in the app": "افتحه في التطبيق",
  " — booth {code}": " — الجناح {code}",
  "This event signs you in with a code emailed at the time, so you don't need this password today — keep it in case the organizer switches the app to passwords.": "تسجّل هذه الفعالية دخولك برمز يُرسل إليك بالبريد عند الحاجة، لذا لا تحتاج إلى كلمة المرور هذه الآن. احتفظ بها في حال غيّر المنظّم طريقة الدخول إلى كلمة مرور.",
  "Sign in with these two — the app never asks for an event address. You can change the password from the app any time.": "سجّل الدخول بهاتين البيانتين، فالتطبيق لا يطلب عنوان الفعالية. يمكنك تغيير كلمة المرور من التطبيق في أي وقت.",
  "Your <strong>evenclo</strong> app sign-in": "بيانات الدخول إلى تطبيق <strong>evenclo</strong>",
  "Email:": "البريد الإلكتروني:",
  "Password:": "كلمة المرور:",
  "Keep this email — the password is not stored anywhere and we can't read it back to you.": "احتفظ بهذا البريد، فكلمة المرور غير محفوظة في أي مكان ولا يمكننا استرجاعها لك.",
  "Applied as {company}.": "قُدّم الطلب باسم {company}.",
  "You're confirmed": "تم تأكيد مشاركتك",
  "Open your exhibitor portal": "افتح بوابة العارض",
  "About your application": "بشأن طلبك",
  "The booth you asked for has been allocated to another exhibitor.": "خُصّص الجناح الذي طلبته لعارض آخر.",
  "a previous event": "فعالية سابقة",
  "Exhibit with us again": "شاركوا معنا من جديد",
  "See this year’s packages": "اطّلع على باقات هذا العام",
  "Not the right person any more? Forward this on — whoever applies becomes the contact.": "إذا لم تعد الشخص المعني، فأعد توجيه هذه الرسالة، ومن يقدّم الطلب يصبح جهة التواصل.",
  "Overdue": "متأخر",
  "Due soon": "موعده قريب",
  "{requirement} was due on {when} and we haven't had it yet.": "كان موعد تسليم {requirement} في {when} ولم نستلمه بعد.",
  "{requirement} is due on {when}.": "موعد تسليم {requirement} هو {when}.",
  "This one is late": "هذا البند متأخر",
  "Coming up": "موعد قريب",
  "What needs changing:": "المطلوب تعديله:",
  "Approved": "تمت الموافقة",
  "Needs changes": "مطلوب تعديل",
  "Your first deadline is {when}.": "أول موعد نهائي لديك هو {when}.",
  "Invoice {n}. ": "الفاتورة {n}. ",
  "This link is personal to you — anyone with it can manage your booth, so don't forward it.": "هذا الرابط خاص بك، ويستطيع أي شخص يملكه إدارة جناحك، لذا لا تُعِد توجيهه.",
  " for reference {ref}": " بالمرجع {ref}",
  "Receipt received": "استلمنا الإيصال",
  "Scan badges, capture leads": "امسح البطاقات وسجّل العملاء المحتملين",
  "This link is personal to {company} — don't forward it. You'll also find <strong>Capture leads</strong> any time inside your exhibitor portal.": "هذا الرابط خاص بـ{company}، لذا لا تُعِد توجيهه. تجد أيضاً <strong>تسجيل العملاء المحتملين</strong> في أي وقت داخل بوابة العارض.",
  "Your badge is ready": "بطاقتك جاهزة",
  "Choose your own password": "اختر كلمة المرور",
  "On your phone with the <strong>evenclo</strong> app installed? {link}.": "هل تطبيق <strong>evenclo</strong> مثبّت على هاتفك؟ {link}.",
  "Sign in to your exhibitor portal": "سجّل الدخول إلى بوابة العارض",
  "It's personal to you — anyone with it can manage your booth, so don't forward it. Didn't request it? Ignore this email.": "الرابط خاص بك، ويستطيع أي شخص يملكه إدارة جناحك، لذا لا تُعِد توجيهه. إذا لم تطلبه، فتجاهل هذا البريد.",
  "tap here to set it in the app": "اضغط هنا لتعيينها في التطبيق",
  "Set your exhibitor password": "عيّن كلمة مرور العارض",
  "This link works until {when} and can only be used once. ": "يعمل هذا الرابط حتى {when} ويُستخدم مرة واحدة فقط. ",
  "This link can only be used once. ": "يُستخدم هذا الرابط مرة واحدة فقط. ",
  "Anyone with it can manage your booth, so don't forward it. Didn't ask for it? Ignore this email — your current password stays unchanged.": "يستطيع أي شخص يملكه إدارة جناحك، لذا لا تُعِد توجيهه. إذا لم تطلبه، فتجاهل هذا البريد، وستبقى كلمة مرورك الحالية كما هي.",
  "New meeting request": "طلب اجتماع جديد",
  "A meeting has been booked with you": "حُجز اجتماع معك",
  "The organizer has scheduled a meeting for you": "حدّد المنظّم اجتماعاً لك",
  "Your meeting is confirmed": "تم تأكيد اجتماعك",
  "Meeting declined": "رُفض الاجتماع",
  "A different time was suggested": "اقتُرح وقت آخر",
  "Meeting cancelled": "أُلغي الاجتماع",
  "Where: {place}": "المكان: {place}",
  "Suggested instead: {when}": "الوقت المقترح بدلاً منه: {when}",
  "Open my meetings": "افتح اجتماعاتي",
  "the event": "الفعالية",
  "Confirmed": "مؤكد",
  "Awaiting reply": "بانتظار الرد",
  "These are the meetings you picked while registering:": "هذه الاجتماعات التي اخترتها أثناء التسجيل:",
  "The ones marked <em>awaiting reply</em> are with the exhibitor now — you'll get an email when they confirm, and they may suggest a different time.": "الاجتماعات المعلّمة <em>بانتظار الرد</em> لدى العارض الآن، وسيصلك بريد عند تأكيدها، وقد يقترح العارض وقتاً آخر.",
  "We could not hold one slot:": "تعذّر حجز موعد واحد:",
  "We could not hold {n} slots:": "تعذّر حجز عدد من المواعيد ({n}):",
  "Pick another time from your meetings screen.": "اختر وقتاً آخر من شاشة اجتماعاتك.",
  "Your meetings are requested": "أُرسلت طلبات اجتماعاتك",
  "About your meeting picks": "بشأن الاجتماعات التي اخترتها",
  "Cancel or rebook any of these from your meetings screen — the exhibitor is told either way.": "يمكنك إلغاء أيٍّ منها أو إعادة حجزه من شاشة اجتماعاتك، وسيُبلَّغ العارض في الحالتين.",
  "Your submission page": "صفحة مشاركاتك",
  "Open my submission page": "افتح صفحة مشاركاتي",
  "It's personal to you — anyone with it can edit your submissions, so don't forward it.": "الرابط خاص بك، ويستطيع أي شخص يملكه تعديل مشاركاتك، لذا لا تُعِد توجيهه.",
  "reviewer": "المراجعين",
  "author": "المؤلفين",
  "If you did not ask for this, ignore it — nobody can sign in without the code.": "إذا لم تطلب هذا الرمز، فتجاهله، فلا يمكن لأحد تسجيل الدخول دونه.",
  "Your submission": "مشاركتك",
  "It was received in the late-breaking window and is marked as such for the committee.": "وصلت المشاركة خلال فترة التقديم المتأخر، وهي معلّمة بذلك لدى اللجنة.",
  "You can still edit it until {when}.": "يمكنك تعديلها حتى {when}.",
  "We have your submission": "استلمنا مشاركتك",
  "Open my submission": "افتح مشاركتي",
  "You will hear from the committee once review is complete.": "ستتواصل معك اللجنة بعد اكتمال المراجعة.",
  "Decision — {ref}": "القرار — {ref}",
  "The committee has decided": "أصدرت اللجنة قرارها",
  "If the committee offered a presentation format, please accept or decline it on your submission page.": "إذا عرضت اللجنة صيغة للعرض، فيُرجى قبولها أو الاعتذار عنها من صفحة مشاركاتك.",
  "{n} submission": "مشاركة واحدة",
  "{n} submissions": "{n} من المشاركات",
  "for this congress": "مشاركات هذا المؤتمر",
  "Reviews are due by {when}.": "موعد تسليم المراجعات {when}.",
  "You have been invited to review": "دعوة للمراجعة",
  "Open my reviewer page": "افتح صفحة المراجعة",
  "It's personal to you — don't forward it.": "الرابط خاص بك، لذا لا تُعِد توجيهه.",
  "Overdue: {n} review": "مراجعة متأخرة",
  "Overdue: {n} reviews": "مراجعات متأخرة: {n}",
  "{n} review waiting": "مراجعة بانتظارك",
  "{n} reviews waiting": "مراجعات بانتظارك: {n}",
  "You have {n} submission still to score for {event}": "لديك مشاركة واحدة لم تقيّمها بعد في {event}",
  "You have {n} submissions still to score for {event}": "عدد المشاركات التي لم تقيّمها بعد في {event}: {n}",
  ", due {when}": "، وموعد التسليم {when}",
  "Your reviews are overdue": "تأخرت مراجعاتك",
  "A reminder about your reviews": "تذكير بمراجعاتك",
  "You are getting this because you are on the scientific review panel for this event.": "تصلك هذه الرسالة لأنك عضو في لجنة المراجعة العلمية لهذه الفعالية.",
  "your session": "جلستك",
  "your {n} sessions": "جلساتك",
  "your sessions": "جلساتك",
  "Your speaker page": "صفحة المتحدث",
  "Open my speaker page": "افتح صفحة المتحدث",
  "It's personal to you — anyone with it can edit your profile, so don't forward it. Times shown are the venue's local time.": "الرابط خاص بك، ويستطيع أي شخص يملكه تعديل ملفك، لذا لا تُعِد توجيهه. المواعيد المعروضة بالتوقيت المحلي لمكان الفعالية.",
  "Someone wants to connect": "طلب تواصل جديد",
  "Open networking": "افتح التواصل",
  "You are visible to other attendees because networking is on for this event. You can hide yourself from your profile at any time.": "يظهر ملفك للزوار الآخرين لأن خاصية التواصل مفعّلة في هذه الفعالية. يمكنك إخفاء نفسك من ملفك الشخصي في أي وقت.",
  "Accept": "قبول",
  "Decline": "اعتذار",
  "Sent via evenclo": "أُرسلت عبر evenclo",
  // Offers: buying after registration (offer-renderer.js, routes/tickets.js).
  'Open the personal link from your email to see this offer.': 'افتح الرابط الشخصي المرسل إلى بريدك الإلكتروني لعرض هذا العرض.',
  'Gives access to': 'يتيح الدخول إلى',
  'You have this': 'لديك هذا بالفعل',
  '{n} left': 'متبقٍ {n}',
  'per guest': 'لكل ضيف',
  'Fewer guests': 'ضيوف أقل',
  'More guests': 'ضيوف أكثر',
  'Buying as': 'الشراء باسم',
  'Guest name': 'اسم الضيف',
  'Phone (optional)': 'الهاتف (اختياري)',
  'Could not start the purchase. Please try again.': 'تعذّر بدء عملية الشراء. يُرجى المحاولة مرة أخرى.',
  'One moment…': 'لحظة من فضلك…',
  'Enter a name and email for each guest.': 'أدخل اسم كل ضيف وبريده الإلكتروني.',
  'No guests': 'لا ضيوف',
  '1 guest': 'ضيف واحد',
  '{n} guests': '{n} ضيوف',
  'This offer has ended.': 'انتهى هذا العرض.',
  'This offer is for confirmed attendees.': 'هذا العرض متاح للزوار المؤكَّد تسجيلهم فقط.',
  'This offer was not sent to you.': 'لم يُرسَل هذا العرض إليك.',
  'Not on sale right now.': 'غير متاح للبيع حالياً.',
  'Sold out.': 'نفدت الكمية.',
  'You already have this.': 'لديك هذا بالفعل.',
  'Not available for your registration type.': 'غير متاح لفئة تسجيلك.',
  'Offer not found': 'العرض غير موجود',
  'Open the personal link from your email to buy from this offer.': 'افتح الرابط الشخصي المرسل إلى بريدك الإلكتروني للشراء من هذا العرض.',
  'Choose something to buy.': 'اختر ما تريد شراءه.',
  'That ticket is not part of this offer.': 'هذه التذكرة ليست ضمن هذا العرض.',
  'Choose one ticket for your guests.': 'اختر تذكرة واحدة لضيوفك.',
  'Add the name and email of each guest.': 'أضف اسم كل ضيف وبريده الإلكتروني.',
  'A payment for these guests is still in progress. Try again in a few minutes.': 'لا تزال عملية دفع لهؤلاء الضيوف قيد التنفيذ. حاول مرة أخرى بعد بضع دقائق.',
  '{email} is already registered for this event.': '{email} مسجَّل بالفعل في هذه الفعالية.',
  'Selected payment method is not available': 'طريقة الدفع المختارة غير متاحة',
  '“{name}” is sold out.': 'نفدت تذاكر «{name}».',
  'You already have “{name}”.': 'لديك «{name}» بالفعل.',
  'This survey must be answered.': 'يجب الإجابة عن هذا الاستبيان.',
  'Purchase complete': 'تمت عملية الشراء',
  'Payment received. It is now on your registration, and any guests have their tickets by email.': 'تم استلام الدفع. أُضيف ما اشتريته إلى تسجيلك، وأُرسلت تذاكر ضيوفك إلى بريدهم الإلكتروني.',
  'Nothing was charged. Open the offer from your email or the app to try again.': 'لم يُخصم أي مبلغ. افتح العرض من بريدك الإلكتروني أو من التطبيق للمحاولة مرة أخرى.',
  // ── competitions (120) ──
  'Competitions': 'المنافسات',
  'Competition not found': 'المنافسة غير موجودة',
  'You are not a judge in this competition': 'لست ضمن لجنة التحكيم في هذه المنافسة',
  'Judging for this round is not open': 'التحكيم في هذه الجولة غير متاح حالياً',
  'This participant is not in this round': 'هذا المشارك ليس ضمن هذه الجولة',
  'Pick one of the two': 'اختر أحد الطرفين',
  'Results are out': 'أُعلنت النتائج',
  'See who goes through in {name}.': 'تعرّف على المتأهلين في {name}.',
  'You are through': 'تأهلت',
  'You go through to the next round of {name}.': 'تأهلت إلى الجولة التالية في {name}.',
  'You won {name}.': 'فزت في {name}.',
};

const TABLES = { ar: AR };

// Translate a default/built-in English string. Unknown strings pass through, so
// this is always safe to wrap around tenant-authored content too.
export function t(lang, s) {
  if (s == null) return s;
  const table = TABLES[lang];
  return (table && table[s]) || s;
}

// Some strings only exist as `'Floor ' + n` style concatenations. Keeping the
// number out of the dictionary means one entry covers every value.
export function tCount(lang, s, n) {
  return lang === 'ar' ? `${t(lang, s)} ${n}` : `${s} ${n}`;
}

// Translate a template and fill its {placeholders}. Arabic word order differs
// from English, so the placeholders have to be named and reorderable rather
// than positional — "{field} is required" becomes "{field} مطلوب", but other
// messages move the value to the front.
//   tf('ar', '{field} is required', { field: 'الاسم' })
export function tf(lang, template, vars) {
  return String(t(lang, template)).replace(/\{(\w+)\}/g, (m, k) =>
    (vars && vars[k] != null ? String(vars[k]) : m));
}

function isBlank(v) {
  return v == null || v === '' || (Array.isArray(v) && v.length === 0);
}

// Deep-merge a translation object over its English source.
//   - objects recurse
//   - arrays merge by index (so translating item 0 of 3 leaves 1 and 2 English)
//   - blank/missing translations fall through to English
// Handles every page-editor field type: scalars, `lines` string arrays, and
// nested `list` repeaters.
function deepMerge(src, over) {
  if (isBlank(over)) return src;
  if (Array.isArray(src)) {
    if (!Array.isArray(over)) return src;
    // Length is driven by the source: translations annotate, never extend.
    return src.map((item, i) => deepMerge(item, over[i]));
  }
  if (src && typeof src === 'object') {
    if (!over || typeof over !== 'object' || Array.isArray(over)) return src;
    const out = { ...src };
    for (const k of Object.keys(over)) out[k] = deepMerge(src[k], over[k]);
    return out;
  }
  return over;
}

// Apply a section's stored translations. Translations live at content.i18n[lang]
// mirroring the content shape, so they ride along with the wholesale `content`
// PATCH, the published snapshot, export/import and revision history for free.
export function mergeI18n(content, lang) {
  const c = content || {};
  if (lang === 'en' || !c.i18n || !c.i18n[lang]) return c;
  const merged = deepMerge(c, c.i18n[lang]);
  merged.i18n = c.i18n;
  return merged;
}

// Localize a DB row carrying an `i18n` jsonb column (form fields, attendee
// types, form steps, flat questions). Falls back through the dictionary so
// built-in labels are translated even with no stored translation.
//   localize(field, 'ar', ['label', 'placeholder', 'helper_text'])
export function localize(row, lang, keys) {
  if (!row) return row;
  const tr = (lang !== 'en' && row.i18n && row.i18n[lang]) || null;
  const out = { ...row };
  for (const k of keys) {
    const v = tr && tr[k];
    out[k] = isBlank(v) ? t(lang, row[k]) : v;
  }
  return out;
}
