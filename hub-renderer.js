// hub-renderer.js — the pages of eventhub.<base domain> and its email shell
// (docs/ARCHITECTURE.md "EventHub"). English and Arabic, right-to-left included.
//
// Not a tenant page, so not the page editor: this is evenclo's own site, like the
// help centre. The client script is a real function (hubClient) serialised into
// the page, so `node --check` and scripts/test-inline-js.mjs both read it.

import { dirFor } from './i18n.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const json = (v) => JSON.stringify(v).replace(/</g, '\\u003c');
const PRIVACY = 'https://evenclo.com/privacy';

export const HUB_TEXT = {
  en: {
    title: 'EventHub by evenclo', brand: 'EventHub', sign_in: 'Sign in', sign_out: 'Sign out', other_lang: 'العربية', other_lang_code: 'ar',
    hero_h: 'Get hired for the events we run',
    hero_p: 'Organisers on evenclo need crews, agencies and specialists every week. List what you do once, keep your dates current, and we contact you when a job fits.',
    path_agency_h: 'I run an agency', path_agency_p: 'Company profile, team, services and rate cards. Sign up with your company email.',
    path_free_h: 'I freelance', path_free_p: 'Ushers, hosts, security, crew, technicians, photographers: your skills, rate and free dates.',
    join_agency: 'Register an agency', join_freelancer: 'Register as a freelancer',
    free_note: 'Free to list. Your contact details are never shown publicly.',
    what_h: 'What you can list',
    how_h: 'How it works', how_1: 'Register with your email and a six-digit code.', how_2: 'Add your services, prices, cities and availability.',
    how_3: 'We review the profile, usually within two working days.', how_4: 'When we need someone, we send you a request. Answer yes or no with one tap.',
    wl_h: 'Hiring for an event?', wl_p: 'EventHub opens to organisers soon. Join the waitlist and we will tell you first, with access before the public.',
    f_name: 'Your name', f_email: 'Work email', f_email_any: 'Email', f_company: 'Company', f_job: 'Job title', f_phone: 'Phone (optional)', f_country: 'Country',
    f_services: 'What will you hire for?', f_events: 'Events a year', f_note: 'Anything we should know (optional)',
    wl_send: 'Join the waitlist', wl_done: 'You are on the list. We will email you when EventHub opens to clients.',
    wl_subject: 'You are on the EventHub waitlist', wl_heading: 'You are on the list',
    wl_body: 'Thank you for joining the EventHub client waitlist. When it opens to organisers you will hear from us first, before anyone else gets access.',
    join_h_agency: 'Register your agency', join_h_freelancer: 'Register as a freelancer', join_switch_agency: 'Registering an agency instead?', join_switch_free: 'Freelancing instead?',
    join_agency_note: 'Use your company email. Addresses at Gmail, Outlook, Yahoo and similar are for the freelancer path.',
    f_full_name: 'Full name', consent: 'evenclo may keep my details and contact me about event work. I can delete my profile at any time.', privacy: 'Privacy',
    send_code: 'Email me a code', code_sent: 'We sent a six-digit code to', f_code: 'Code', verify: 'Continue', wrong_email: 'Use another email',
    signin_h: 'Sign in to EventHub', signin_note: 'We email you a code. No password.',
    code_subject: 'Your EventHub code', code_heading: 'Your sign-in code', code_body: 'Here is your EventHub sign-in code:', code_foot: 'It works for 10 minutes. If you did not ask for it, ignore this email.',
    nobody_subject: 'No EventHub profile for this address', nobody_heading: 'There is no profile for this address yet',
    nobody_body: 'Someone, probably you, tried to sign in to EventHub with this email. There is no profile for it. To create one:',
    member_subject: 'Someone wants to join your agency on EventHub', member_heading: 'A colleague wants to join',
    member_body: '{email} registered with your company domain and is waiting for an owner to approve them.', open_team: 'Open your team',
    approved_member_subject: 'You can now edit your agency on EventHub',
    err_email: 'Add a valid email address', err_work_email: 'An agency registers with a company email. Use your work address, or register as a freelancer.',
    err_consent: 'Tick the box to agree before you continue', err_code: 'That code is not right, or it has expired', err_no_profile: 'There is no profile for this email. Register first.',
    err_generic: 'Something went wrong. Try again.',
    t_profile: 'Profile', t_services: 'Services and prices', t_availability: 'Availability', t_files: 'Photos and files', t_team: 'Team', t_requests: 'Requests', t_account: 'Account',
    st_draft: 'Draft', st_pending: 'Waiting for review', st_approved: 'Approved', st_changes_requested: 'Changes requested', st_rejected: 'Not accepted', st_hidden: 'Hidden',
    complete: 'complete', submit: 'Send for review', submitted: 'Sent. We will email you when the review is done.', missing: 'Still missing:',
    note_from: 'Note from evenclo:', waiting_member: 'An owner of {name} has to approve you before you can edit the profile. We emailed them.',
    save: 'Save', saved: 'Saved', back_review: 'Saved. A change to the company name or website sends the profile back for review.',
    p_name_agency: 'Company name', p_name_ar: 'Name in Arabic', p_headline: 'Headline', p_headline_ph: 'Event photographer and videographer',
    p_bio: 'About', p_country: 'Home country', p_city: 'Home city', p_cities: 'Cities you work in', p_cities_add: 'Type a city and press Enter',
    p_languages: 'Languages', p_website: 'Website', p_phone: 'Phone', p_whatsapp: 'WhatsApp', p_years: 'Years of experience',
    p_team: 'Team size', p_founded: 'Year founded', p_min: 'Smallest project you take', p_reg: 'Commercial registration number',
    p_domain: 'Email domain', p_domain_ok: 'matches your website', p_domain_no: 'does not match the website yet',
    d_h: 'For the roles you picked', d_gender: 'Gender', d_female: 'Female', d_male: 'Male', d_height_cm: 'Height (cm)', d_uniform_size: 'Uniform size',
    d_shifts: 'Shifts you work', d_day: 'Day', d_night: 'Night', d_split: 'Split', d_security_years: 'Years in security', d_first_aid: 'First-aid certificate',
    d_height_work: 'Can work at height', d_rigging_cert: 'Rigging certificate', d_own_ppe: 'Own safety gear (PPE)', d_nationality: 'Nationality',
    d_work_status: 'Work status in the Gulf', d_citizen: 'Citizen', d_resident: 'Resident with a work permit', d_visit: 'On a visit visa', d_needs_permit: 'Would need a permit',
    d_past_events: 'Past events, one per line', d_notice_days: 'Days of notice you need',
    sv_pick: 'Pick up to 8 services. Each gets its own price.', sv_unit: 'Priced', sv_from: 'From', sv_to: 'To (optional)', sv_cur: 'Currency',
    sv_head: 'People you can field', sv_note: 'What is included', sv_none: 'Pick a service above to price it.',
    av_h: 'Can we contact you about work?', av_available: 'Available', av_busy: 'Busy until a date', av_not_taking: 'Not taking work',
    av_until: 'Free again on', av_confirmed: 'Confirmed', av_never: 'Not confirmed yet', av_still: 'Still available', av_stale: 'Confirm every two weeks to keep the badge.',
    bl_h: 'Booked dates', bl_from: 'From', bl_to: 'To', bl_note: 'Note', bl_add: 'Add', bl_none: 'No booked dates.',
    fl_photo: 'Your photo', fl_logo: 'Logo', fl_portfolio: 'Portfolio image', fl_link: 'Portfolio link', fl_cv: 'CV (only evenclo staff see it)',
    fl_licence: 'Security licence (only evenclo staff see it)', fl_certificate: 'Certificate', fl_registration: 'Company registration document',
    fl_label: 'Caption', fl_url: 'https://…', fl_upload: 'Upload', fl_addlink: 'Add link', fl_service: 'Covers', fl_licence_no: 'Licence number',
    fl_issuer: 'Issued by', fl_expires: 'Expires on', fl_view: 'View', fl_delete: 'Delete', fl_none: 'Nothing added yet.', fl_checked: 'checked by evenclo',
    fl_unchecked: 'not checked yet', fl_private: 'private', fl_hint: 'JPG, PNG or WebP up to 5 MB. Documents: PDF or a photo up to 10 MB.',
    tm_owner: 'Owner', tm_member: 'Member', tm_waiting: 'waiting for approval', tm_approve: 'Approve', tm_make_owner: 'Make owner', tm_remove: 'Remove',
    tm_note: 'Colleagues join by registering with an address at your company domain.',
    rq_none: 'No requests yet. When we need someone with your services, the request appears here and in your inbox.',
    rq_yes: "I'm available", rq_no: 'Not this time', rq_note: 'Message (optional)', rq_answered_yes: 'You said you are available', rq_answered_no: 'You said not this time',
    rq_closed: 'Closed', rq_fine: 'Saying yes is not a booking until evenclo confirms with you.',
    ac_email: 'Signed in as', ac_lang: 'Language for emails', ac_delete_h: 'Delete your profile', ac_delete_p: 'This deletes your profile, prices, dates and files. It cannot be undone.',
    ac_delete_member: 'This removes you from the agency. The agency profile stays.', ac_type: 'Type DELETE to confirm', ac_delete: 'Delete', ac_deleted: 'Deleted. You can register again any time.',
    m_name: 'name', m_headline: 'headline', m_phone: 'phone', m_city: 'home city', m_cities: 'cities you work in', m_languages: 'languages',
    m_years_experience: 'years of experience', m_services: 'at least one service', m_prices: 'a price for every service', m_portfolio: 'two portfolio items or links',
    m_past_events: 'a photo and two past events', m_website: 'website', m_team_size: 'team size', m_founded_year: 'year founded', m_licence: 'a licence with its expiry date for',
    nf_h: 'Page not found', nf_p: 'This page does not exist.', home: 'EventHub home',
    an_h: 'Request from evenclo', an_done: 'Thank you. Your answer is saved.', an_gone: 'This request is closed or the link is no longer valid.',
    by: 'by', k_agency: 'Agency', k_free: 'Freelance', skip: 'Skip to content', step: 'Step', soon: 'Opening soon', s_email: 'Email', s_code: 'Code',
    ex_tag: 'Example listing', ex_service: 'Service', ex_role: 'Hosts and hostesses', ex_cities_l: 'Cities', ex_cities: 'Cairo · Riyadh',
    ex_lang_l: 'Languages', ex_lang: 'Arabic · English', ex_rate_l: 'Priced', ex_rate: 'Per shift', ex_state_l: 'Status', ex_state: 'Available',
  },
  ar: {
    title: 'EventHub من evenclo', brand: 'EventHub', sign_in: 'تسجيل الدخول', sign_out: 'تسجيل الخروج', other_lang: 'English', other_lang_code: 'en',
    hero_h: 'احصل على فرص عمل في الفعاليات التي ننظمها',
    hero_p: 'يحتاج المنظمون على evenclo كل أسبوع إلى أطقم عمل ووكالات ومتخصصين. سجّل خدماتك مرة واحدة، وحدّث مواعيدك، وسنتواصل معك عندما تتوفر فرصة مناسبة.',
    path_agency_h: 'أدير وكالة', path_agency_p: 'ملف الشركة والفريق والخدمات وقوائم الأسعار. سجّل ببريد شركتك الإلكتروني.',
    path_free_h: 'أعمل مستقلًا', path_free_p: 'منظمو الدخول والمضيفون والأمن وطاقم التركيب والفنيون والمصورون: مهاراتك وأسعارك ومواعيدك المتاحة.',
    join_agency: 'تسجيل وكالة', join_freelancer: 'التسجيل كمستقل',
    free_note: 'التسجيل مجاني. لا تُعرض بيانات التواصل الخاصة بك للعامة.',
    what_h: 'الخدمات التي يمكنك تسجيلها',
    how_h: 'كيف يعمل', how_1: 'سجّل ببريدك الإلكتروني ورمز من ستة أرقام.', how_2: 'أضف خدماتك وأسعارك والمدن ومواعيدك المتاحة.',
    how_3: 'نراجع الملف عادةً خلال يومي عمل.', how_4: 'عندما نحتاج إلى شخص، نرسل إليك طلبًا. أجب بنعم أو لا بنقرة واحدة.',
    wl_h: 'هل تبحث عن مقدمي خدمات لفعاليتك؟', wl_p: 'ستُتاح EventHub للمنظمين قريبًا. انضم إلى قائمة الانتظار لنبلغك أولًا ونمنحك الوصول قبل الجميع.',
    f_name: 'الاسم', f_email: 'البريد الإلكتروني للعمل', f_email_any: 'البريد الإلكتروني', f_company: 'الشركة', f_job: 'المسمى الوظيفي', f_phone: 'رقم الهاتف (اختياري)', f_country: 'الدولة',
    f_services: 'ما الخدمات التي تحتاجها؟', f_events: 'عدد الفعاليات في السنة', f_note: 'هل هناك ما تود إخبارنا به؟ (اختياري)',
    wl_send: 'الانضمام إلى قائمة الانتظار', wl_done: 'تمت إضافتك إلى القائمة. سنراسلك عندما تُتاح EventHub للعملاء.',
    wl_subject: 'تمت إضافتك إلى قائمة انتظار EventHub', wl_heading: 'تمت إضافتك إلى القائمة',
    wl_body: 'شكرًا لانضمامك إلى قائمة انتظار عملاء EventHub. عندما تُتاح للمنظمين ستكون أول من يعلم، قبل أن يحصل أي شخص آخر على الوصول.',
    join_h_agency: 'سجّل وكالتك', join_h_freelancer: 'التسجيل كمستقل', join_switch_agency: 'هل تريد تسجيل وكالة؟', join_switch_free: 'هل تعمل مستقلًا؟',
    join_agency_note: 'استخدم بريد شركتك. عناوين Gmail وOutlook وYahoo وما يشبهها مخصصة لتسجيل المستقلين.',
    f_full_name: 'الاسم الكامل', consent: 'أوافق على أن تحتفظ evenclo ببياناتي وتتواصل معي بشأن أعمال الفعاليات، ويمكنني حذف ملفي في أي وقت.', privacy: 'سياسة الخصوصية',
    send_code: 'أرسل لي رمزًا', code_sent: 'أرسلنا رمزًا من ستة أرقام إلى', f_code: 'الرمز', verify: 'متابعة', wrong_email: 'استخدام بريد آخر',
    signin_h: 'تسجيل الدخول إلى EventHub', signin_note: 'نرسل إليك رمزًا بالبريد الإلكتروني، دون كلمة مرور.',
    code_subject: 'رمز EventHub الخاص بك', code_heading: 'رمز تسجيل الدخول', code_body: 'هذا رمز تسجيل الدخول إلى EventHub:', code_foot: 'الرمز صالح لمدة 10 دقائق. إن لم تطلبه فتجاهل هذه الرسالة.',
    nobody_subject: 'لا يوجد ملف في EventHub لهذا العنوان', nobody_heading: 'لا يوجد ملف لهذا العنوان بعد',
    nobody_body: 'حاول شخص، غالبًا أنت، تسجيل الدخول إلى EventHub بهذا البريد، ولا يوجد ملف مرتبط به. لإنشاء ملف:',
    member_subject: 'زميل يريد الانضمام إلى وكالتك في EventHub', member_heading: 'زميل يريد الانضمام',
    member_body: 'سجّل {email} بنطاق بريد شركتك، وينتظر موافقة أحد المالكين.', open_team: 'فتح صفحة الفريق',
    approved_member_subject: 'يمكنك الآن تعديل ملف وكالتك في EventHub',
    err_email: 'أدخل بريدًا إلكترونيًا صحيحًا', err_work_email: 'تُسجَّل الوكالة ببريد الشركة. استخدم بريد العمل، أو سجّل كمستقل.',
    err_consent: 'ضع علامة الموافقة قبل المتابعة', err_code: 'الرمز غير صحيح أو انتهت صلاحيته', err_no_profile: 'لا يوجد ملف لهذا البريد. سجّل أولًا.',
    err_generic: 'حدث خطأ. حاول مرة أخرى.',
    t_profile: 'الملف', t_services: 'الخدمات والأسعار', t_availability: 'المواعيد المتاحة', t_files: 'الصور والملفات', t_team: 'الفريق', t_requests: 'الطلبات', t_account: 'الحساب',
    st_draft: 'مسودة', st_pending: 'بانتظار المراجعة', st_approved: 'مقبول', st_changes_requested: 'مطلوب تعديلات', st_rejected: 'غير مقبول', st_hidden: 'مخفي',
    complete: 'مكتمل', submit: 'إرسال للمراجعة', submitted: 'تم الإرسال. سنراسلك عند انتهاء المراجعة.', missing: 'ما زال ناقصًا:',
    note_from: 'ملاحظة من evenclo:', waiting_member: 'يجب أن يوافق أحد مالكي {name} قبل أن تتمكن من تعديل الملف. أرسلنا إليهم رسالة.',
    save: 'حفظ', saved: 'تم الحفظ', back_review: 'تم الحفظ. تغيير اسم الشركة أو موقعها يعيد الملف إلى المراجعة.',
    p_name_agency: 'اسم الشركة', p_name_ar: 'الاسم بالعربية', p_headline: 'الوصف المختصر', p_headline_ph: 'مصور فوتوغرافي وفيديو للفعاليات',
    p_bio: 'نبذة', p_country: 'دولة الإقامة', p_city: 'مدينة الإقامة', p_cities: 'المدن التي تعمل بها', p_cities_add: 'اكتب اسم مدينة واضغط Enter',
    p_languages: 'اللغات', p_website: 'الموقع الإلكتروني', p_phone: 'رقم الهاتف', p_whatsapp: 'واتساب', p_years: 'سنوات الخبرة',
    p_team: 'حجم الفريق', p_founded: 'سنة التأسيس', p_min: 'أصغر مشروع تقبله', p_reg: 'رقم السجل التجاري',
    p_domain: 'نطاق البريد', p_domain_ok: 'يطابق موقعك الإلكتروني', p_domain_no: 'لا يطابق الموقع الإلكتروني بعد',
    d_h: 'بيانات الأدوار التي اخترتها', d_gender: 'الجنس', d_female: 'أنثى', d_male: 'ذكر', d_height_cm: 'الطول (سم)', d_uniform_size: 'مقاس الزي',
    d_shifts: 'الورديات التي تعمل بها', d_day: 'نهارية', d_night: 'ليلية', d_split: 'مقسّمة', d_security_years: 'سنوات العمل في الأمن', d_first_aid: 'شهادة إسعافات أولية',
    d_height_work: 'أستطيع العمل على ارتفاعات', d_rigging_cert: 'شهادة في التعليق والتثبيت', d_own_ppe: 'لدي معدات السلامة الشخصية', d_nationality: 'الجنسية',
    d_work_status: 'وضع العمل في الخليج', d_citizen: 'مواطن', d_resident: 'مقيم بتصريح عمل', d_visit: 'بتأشيرة زيارة', d_needs_permit: 'أحتاج إلى تصريح',
    d_past_events: 'فعاليات سابقة، فعالية في كل سطر', d_notice_days: 'عدد أيام الإشعار المسبق الذي تحتاجه',
    sv_pick: 'اختر حتى 8 خدمات، ولكل خدمة سعرها.', sv_unit: 'طريقة التسعير', sv_from: 'يبدأ من', sv_to: 'حتى (اختياري)', sv_cur: 'العملة',
    sv_head: 'عدد الأفراد المتاحين', sv_note: 'ما يشمله السعر', sv_none: 'اختر خدمة أعلاه لتحديد سعرها.',
    av_h: 'هل يمكننا التواصل معك بشأن العمل؟', av_available: 'متاح', av_busy: 'مشغول حتى تاريخ', av_not_taking: 'لا أقبل أعمالًا حاليًا',
    av_until: 'متاح مرة أخرى في', av_confirmed: 'آخر تأكيد', av_never: 'لم يُؤكَّد بعد', av_still: 'ما زلت متاحًا', av_stale: 'أكّد كل أسبوعين للاحتفاظ بشارة التوفر.',
    bl_h: 'المواعيد المحجوزة', bl_from: 'من', bl_to: 'إلى', bl_note: 'ملاحظة', bl_add: 'إضافة', bl_none: 'لا توجد مواعيد محجوزة.',
    fl_photo: 'صورتك', fl_logo: 'الشعار', fl_portfolio: 'صورة من أعمالك', fl_link: 'رابط لأعمالك', fl_cv: 'السيرة الذاتية (يراها فريق evenclo فقط)',
    fl_licence: 'رخصة الأمن (يراها فريق evenclo فقط)', fl_certificate: 'شهادة', fl_registration: 'مستند السجل التجاري',
    fl_label: 'وصف', fl_url: 'https://…', fl_upload: 'رفع', fl_addlink: 'إضافة الرابط', fl_service: 'الخدمة', fl_licence_no: 'رقم الرخصة',
    fl_issuer: 'جهة الإصدار', fl_expires: 'تاريخ الانتهاء', fl_view: 'عرض', fl_delete: 'حذف', fl_none: 'لم تُضف شيئًا بعد.', fl_checked: 'تحققت منها evenclo',
    fl_unchecked: 'لم يتم التحقق بعد', fl_private: 'خاص', fl_hint: 'صور JPG أو PNG أو WebP حتى 5 ميجابايت. المستندات: PDF أو صورة حتى 10 ميجابايت.',
    tm_owner: 'مالك', tm_member: 'عضو', tm_waiting: 'بانتظار الموافقة', tm_approve: 'موافقة', tm_make_owner: 'تعيين كمالك', tm_remove: 'إزالة',
    tm_note: 'ينضم الزملاء بالتسجيل ببريد على نطاق شركتك.',
    rq_none: 'لا توجد طلبات بعد. عندما نحتاج إلى خدماتك سيظهر الطلب هنا وفي بريدك.',
    rq_yes: 'أنا متاح', rq_no: 'ليس هذه المرة', rq_note: 'رسالة (اختياري)', rq_answered_yes: 'أجبت بأنك متاح', rq_answered_no: 'أجبت بأنك غير متاح هذه المرة',
    rq_closed: 'مغلق', rq_fine: 'الموافقة لا تعني الحجز حتى تؤكد evenclo معك.',
    ac_email: 'مسجّل الدخول باسم', ac_lang: 'لغة الرسائل', ac_delete_h: 'حذف ملفك', ac_delete_p: 'سيُحذف ملفك وأسعارك ومواعيدك وملفاتك، ولا يمكن التراجع.',
    ac_delete_member: 'ستُزال من الوكالة، ويبقى ملف الوكالة.', ac_type: 'اكتب DELETE للتأكيد', ac_delete: 'حذف', ac_deleted: 'تم الحذف. يمكنك التسجيل مجددًا في أي وقت.',
    m_name: 'الاسم', m_headline: 'الوصف المختصر', m_phone: 'رقم الهاتف', m_city: 'مدينة الإقامة', m_cities: 'المدن التي تعمل بها', m_languages: 'اللغات',
    m_years_experience: 'سنوات الخبرة', m_services: 'خدمة واحدة على الأقل', m_prices: 'سعر لكل خدمة', m_portfolio: 'عملان أو رابطان من أعمالك',
    m_past_events: 'صورة شخصية وفعاليتان سابقتان', m_website: 'الموقع الإلكتروني', m_team_size: 'حجم الفريق', m_founded_year: 'سنة التأسيس', m_licence: 'رخصة بتاريخ انتهائها لخدمة',
    nf_h: 'الصفحة غير موجودة', nf_p: 'هذه الصفحة غير موجودة.', home: 'الصفحة الرئيسية لـ EventHub',
    an_h: 'طلب من evenclo', an_done: 'شكرًا لك، تم حفظ إجابتك.', an_gone: 'هذا الطلب مغلق أو لم يعد الرابط صالحًا.',
    by: 'من', k_agency: 'وكالة', k_free: 'مستقل', skip: 'انتقل إلى المحتوى', step: 'الخطوة', soon: 'قريبًا', s_email: 'البريد', s_code: 'الرمز',
    ex_tag: 'مثال على ملف', ex_service: 'الخدمة', ex_role: 'المضيفون والمضيفات', ex_cities_l: 'المدن', ex_cities: 'القاهرة · الرياض',
    ex_lang_l: 'اللغات', ex_lang: 'العربية · الإنجليزية', ex_rate_l: 'التسعير', ex_rate: 'بالوردية', ex_state_l: 'الحالة', ex_state: 'متاح',
  },
};

// One stroke icon set, drawn for this site (24 grid, 1.75 stroke). The client gets it through ctx.
const ICONS = {
  arrow: '<path d="M4 12h15M13 6l6 6-6 6"/>',
  check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
  profile: '<circle cx="12" cy="8" r="4"/><path d="M4 21c0-4 3.6-6.5 8-6.5s8 2.5 8 6.5"/>',
  services: '<path d="M3 11.5V4a1 1 0 0 1 1-1h7.5l9.5 9.5-8.5 8.5z"/><circle cx="8" cy="8" r="1.6"/>',
  availability: '<rect x="3" y="5" width="18" height="16" rx="1"/><path d="M3 10h18M8 3v4M16 3v4M7.5 14.5h3"/>',
  files: '<rect x="3" y="4" width="18" height="16" rx="1"/><circle cx="9" cy="10" r="2"/><path d="m21 16.5-5-5L7 20"/>',
  team: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c0-3.6 2.9-5.6 6.5-5.6s6.5 2 6.5 5.6M16 4.6a3.5 3.5 0 0 1 0 6.8M18 14.6c2.3.6 3.5 2.4 3.5 5.4"/>',
  requests: '<path d="M3 13.5 6 5h12l3 8.5V19a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z"/><path d="M3 13.5h5l1.2 2.5h5.6l1.2-2.5h5"/>',
  account: '<path d="M4 6h9M19 6h1M4 12h3M13 12h7M4 18h11M21 18h-1"/><circle cx="16" cy="6" r="2.2"/><circle cx="10" cy="12" r="2.2"/><circle cx="17.5" cy="18" r="2.2"/>',
};
const icon = (k, cls = '') => `<svg class="ic ${cls}" viewBox="0 0 24 24" aria-hidden="true">${ICONS[k]}</svg>`;

/* THESIS: EventHub is a stockroom where your work is the inventory: every listing is a labelled item evenclo can pull off the shelf. It refuses the marketplace hero with a gradient and three icon cards.
   OWN-WORLD: stockroom white and label gray, ink black plates with corner rivets, 45° black/white hazard stripes for structure and anything not yet ready, evenclo orange as the zip-tie tag on whatever is active. Condensed industrial caps inside quotation marks; mono for codes and labels.
   STORY: crew and agencies see that one listing gets them pulled for real jobs, pick their path, and register; organisers join the waitlist.
   FIRST VIEWPORT: quoted headline at full width-left, two riveted path plates under it; to the right a hazard-striped bay with an orange example tag hanging from a rail.
   FORM: stockroom hazard-label grammar (challenger textiles-weave-drape-fashion-industrial-quote-grammar), seed b2838c74.
   FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, and DESIGN.md */
const CSS = `
:root{--paper:#f1f1ee;--white:#fff;--ink:#0b0b0c;--nylon:#19191b;--label:#e3e3df;--mute:#4f4e4a;--hair:rgba(11,11,12,.28);
--tag:#ffa345;--tag-d:#c96f12;--violet:#624185;--ok:#16693f;--bad:#b3261e;
--display:"Big Shoulders Display","Reem Kufi",Impact,sans-serif;--body:"Readex Pro",system-ui,sans-serif;--mono:"Martian Mono","Readex Pro",ui-monospace,monospace;
--r:5px;--rivet:var(--ink);quotes:'"' '"' "'" "'"}
[lang=ar]{--display:"Reem Kufi","Readex Pro",sans-serif;quotes:'«' '»' '‹' '›'}
*{box-sizing:border-box;min-width:0}
html{-webkit-text-size-adjust:100%}
body{margin:0;background:var(--paper);color:var(--ink);font:16px/1.55 var(--body)}
a{color:inherit;text-decoration-thickness:1.5px;text-underline-offset:3px}
.q::before{content:open-quote}.q::after{content:close-quote}
h1,h2,h3{font-family:var(--display);font-weight:900;text-transform:uppercase;line-height:.9;letter-spacing:.005em;margin:0 0 .4em;text-wrap:balance}
[lang=ar] h1,[lang=ar] h2,[lang=ar] h3{font-weight:700;line-height:1.25;text-transform:none}
h1{font-size:clamp(52px,6.4vw,96px)}h2{font-size:clamp(34px,4.6vw,60px)}h3{font-size:24px;line-height:1}
.lbl,label{font:500 11.5px/1.4 var(--mono);text-transform:uppercase;letter-spacing:.06em}
[lang=ar] .lbl,[lang=ar] label{font:600 13px/1.5 var(--body);letter-spacing:0}
.ic{width:20px;height:20px;flex:none;fill:none;stroke:currentColor;stroke-width:1.75;stroke-linecap:round;stroke-linejoin:round}
[dir=rtl] .ic.flip{transform:scaleX(-1)}
.skip{position:absolute;inset-inline-start:8px;top:-60px;background:var(--ink);color:#fff;padding:10px 14px;z-index:9}.skip:focus{top:8px}
.wrap{max-width:1240px;margin:0 auto;padding:0 clamp(16px,3.4vw,40px)}
.hz{background:repeating-linear-gradient(-45deg,var(--ink) 0 13px,var(--white) 13px 26px)}
/* riveted plate: four screw heads drawn in the corners */
.plate{position:relative;background:
radial-gradient(circle,var(--rivet) 0 1.8px,transparent 2.3px) top 5px left 5px/9px 9px no-repeat,
radial-gradient(circle,var(--rivet) 0 1.8px,transparent 2.3px) top 5px right 5px/9px 9px no-repeat,
radial-gradient(circle,var(--rivet) 0 1.8px,transparent 2.3px) bottom 5px left 5px/9px 9px no-repeat,
radial-gradient(circle,var(--rivet) 0 1.8px,transparent 2.3px) bottom 5px right 5px/9px 9px no-repeat,var(--white);
border:2px solid var(--ink);border-radius:var(--r)}
/* header */
header.top{display:flex;justify-content:space-between;align-items:center;gap:12px;padding:14px clamp(16px,3.4vw,40px);border-bottom:2px solid var(--ink);background:var(--paper)}
.logo{display:flex;align-items:center;gap:10px;text-decoration:none}
.logo .plate{font:900 22px/1 "Big Shoulders Display",sans-serif;letter-spacing:.03em;text-transform:uppercase;padding:9px 20px 8px}
.logo small{font:500 11px var(--mono);text-transform:uppercase;letter-spacing:.06em;color:var(--mute)}
.logo small b{color:var(--violet);text-transform:none;font:700 15px var(--body);letter-spacing:0}
.top nav{display:flex;gap:8px;align-items:center}
.top nav a{display:inline-flex;align-items:center;min-height:44px;padding:0 14px;border:2px solid var(--ink);border-radius:var(--r);text-decoration:none;font:500 12px var(--mono);text-transform:uppercase;letter-spacing:.05em;background:var(--white)}
.top nav a[lang=ar]{font:600 15px var(--body);letter-spacing:0;text-transform:none}
.top nav a:hover{background:var(--ink);color:#fff}
/* buttons: riveted plates; the hazard stripe slides in on hover */
.btn{--bg:var(--tag);--fg:var(--ink);--rivet:var(--ink);position:relative;overflow:hidden;display:inline-flex;align-items:center;justify-content:center;gap:12px;min-height:52px;padding:0 22px;
background:radial-gradient(circle,var(--rivet) 0 1.6px,transparent 2.1px) top 4px left 4px/8px 8px no-repeat,radial-gradient(circle,var(--rivet) 0 1.6px,transparent 2.1px) top 4px right 4px/8px 8px no-repeat,radial-gradient(circle,var(--rivet) 0 1.6px,transparent 2.1px) bottom 4px left 4px/8px 8px no-repeat,radial-gradient(circle,var(--rivet) 0 1.6px,transparent 2.1px) bottom 4px right 4px/8px 8px no-repeat,var(--bg);
color:var(--fg);border:2px solid var(--ink);border-radius:var(--r);font:800 19px/1 "Big Shoulders Display","Reem Kufi",sans-serif;text-transform:uppercase;letter-spacing:.03em;text-decoration:none;cursor:pointer;white-space:nowrap}
[lang=ar] .btn{font:700 16px/1.2 "Reem Kufi",sans-serif}
.btn::after{content:"";position:absolute;inset-block:0;inset-inline-end:0;width:14px;background:repeating-linear-gradient(-45deg,currentColor 0 4px,transparent 4px 8px);transform:scaleX(0);transform-origin:right;transition:transform .25s cubic-bezier(.16,1,.3,1)}[dir=rtl] .btn::after{transform-origin:left}
.btn:hover::after{transform:none}
.btn.g{--bg:var(--white)}.btn.k{--bg:var(--ink);--fg:#fff;--rivet:#fff}.btn.bad{--bg:var(--bad);--fg:#fff;--rivet:#fff}
.btn.sm{min-height:44px;padding:0 18px;font-size:16px}
.btn[disabled]{cursor:not-allowed;--fg:#55544f;background:repeating-linear-gradient(-45deg,var(--label) 0 8px,var(--white) 8px 16px);border-color:#8d8c86}
.btn[disabled]::after{display:none}
.btn:focus-visible,a:focus-visible,input:focus-visible,select:focus-visible,textarea:focus-visible,.chip:focus-visible{outline:3px solid var(--tag);outline-offset:2px}
/* the zip-tie tag */
.tag{display:inline-flex;align-items:center;gap:8px;background:var(--tag);color:var(--ink);font:500 11.5px/1 var(--mono);text-transform:uppercase;letter-spacing:.06em;padding:7px 12px 7px 22px;border-radius:3px;clip-path:polygon(9px 0,100% 0,100% 100%,9px 100%,0 50%);position:relative;white-space:nowrap}
.tag::before{content:"";position:absolute;inset-inline-start:9px;top:50%;width:6px;height:6px;margin-top:-3px;border-radius:50%;background:var(--paper);box-shadow:inset 0 0 0 1.5px var(--tag-d)}
[dir=rtl] .tag{padding:7px 22px 7px 12px;clip-path:polygon(0 0,calc(100% - 9px) 0,100% 50%,calc(100% - 9px) 100%,0 100%)}
[lang=ar] .tag{font:600 13px/1.1 var(--body);letter-spacing:0}
/* home: hero */
.hero{border-bottom:2px solid var(--ink)}
.hero .wrap{display:grid;grid-template-columns:minmax(0,1.3fr) minmax(0,.7fr);gap:0;padding:0;max-width:none}
.hero-l{padding:clamp(28px,4vw,52px) clamp(16px,3.4vw,40px);border-inline-end:2px solid var(--ink)}
.hero-l>p{font-size:clamp(17px,1.6vw,19px);max-width:52ch;margin:0 0 28px}
.paths{display:grid;grid-template-columns:1fr 1fr;gap:16px}
.path{padding:20px 20px 22px;display:flex;flex-direction:column;align-items:flex-start;gap:10px}
.path h3{font-size:34px;margin:0}
.path p{margin:0 0 6px;font-size:15px;color:var(--mute);flex:1}
.free{display:flex;align-items:center;flex-wrap:wrap;gap:10px;margin-top:18px;font-size:14.5px;color:var(--mute)}.free .tag{flex:none}
.bay{position:relative;min-height:440px;overflow:hidden;background:repeating-linear-gradient(-45deg,var(--ink) 0 22px,var(--paper) 22px 44px)}
.rail{position:absolute;top:28px;inset-inline:0;height:14px;background:var(--ink);box-shadow:0 6px 10px rgba(0,0,0,.25)}
.cord{position:absolute;top:34px;left:50%;width:60px;height:70px;margin-left:-30px;fill:none;stroke:var(--tag-d);stroke-width:2.5}
.hang{position:absolute;top:96px;left:50%;width:min(290px,78%);transform-origin:50% 0;transform:translateX(-50%) rotate(-6deg);
background:var(--tag);border-radius:6px;padding:46px 22px 22px;clip-path:polygon(22% 0,78% 0,100% 9%,100% 100%,0 100%,0 9%);box-shadow:0 18px 28px -10px rgba(0,0,0,.45)}
.hang::before{content:"";position:absolute;top:14px;left:50%;width:16px;height:16px;margin-left:-8px;border-radius:50%;background:var(--paper);box-shadow:inset 0 0 0 3px var(--tag-d)}
.hang .lbl{display:block;text-align:center;margin-bottom:14px}
.hang dl{margin:0;display:grid;gap:9px}
.hang dt{font:500 10.5px var(--mono);text-transform:uppercase;letter-spacing:.07em;opacity:.8}
.hang dd{margin:0;font:800 23px/1 "Big Shoulders Display","Reem Kufi",sans-serif;text-transform:uppercase}
[lang=ar] .hang dd{font:700 19px/1.3 "Reem Kufi",sans-serif}[lang=ar] .hang dt{font:600 12px var(--body)}
.code{height:34px;margin-top:16px;background:repeating-linear-gradient(90deg,var(--ink) 0 2px,transparent 2px 4px,var(--ink) 4px 5px,transparent 5px 8px,var(--ink) 8px 11px,transparent 11px 12px,var(--ink) 12px 13px,transparent 13px 17px)}
@media(prefers-reduced-motion:no-preference){.hang{animation:swing 2.4s cubic-bezier(.16,1,.3,1) .2s both}
@keyframes swing{0%{transform:translateX(-50%) rotate(-19deg)}35%{transform:translateX(-50%) rotate(4deg)}65%{transform:translateX(-50%) rotate(-9deg)}100%{transform:translateX(-50%) rotate(-6deg)}}}
/* home: manifest of services */
section.band{padding:clamp(40px,6vw,88px) 0}
.manifest{border-top:2px solid var(--ink);margin-top:20px}
.mrow{display:grid;grid-template-columns:minmax(0,280px) minmax(0,1fr);gap:8px 32px;padding:18px 0;border-bottom:1.5px dashed var(--hair);align-items:baseline}
.mrow h3{font-size:30px;margin:0}
.mrow ul{list-style:none;margin:0;padding:0;display:flex;flex-wrap:wrap;gap:8px}
.mrow li{border:1.5px solid var(--ink);border-radius:3px;padding:5px 10px;font-size:14.5px;background:var(--white)}
/* home: how it works */
.how{background:var(--white);border-block:2px solid var(--ink)}
ol.steps{list-style:none;margin:24px 0 0;padding:0;display:grid;grid-template-columns:repeat(4,1fr);border:2px solid var(--ink);border-radius:var(--r)}
ol.steps li{padding:20px 20px 24px;font-size:16px}
ol.steps li+li{border-inline-start:2px solid var(--ink)}
ol.steps .lbl{display:block;margin-bottom:28px;color:var(--mute)}
ol.steps li:last-child{background:var(--paper)}
.mini{margin-top:16px;display:flex;gap:6px;flex-wrap:wrap}
.mini span{font:800 14px/1 "Big Shoulders Display","Reem Kufi",sans-serif;text-transform:uppercase;border:2px solid var(--ink);border-radius:3px;padding:8px 10px;background:var(--white)}
.mini span:first-child{background:var(--tag)}
/* home: client waitlist on black nylon */
.dark{background:var(--nylon);color:#f4f4f1}
.dark .wrap{display:grid;grid-template-columns:minmax(0,.8fr) minmax(0,1.2fr);gap:clamp(24px,5vw,72px);align-items:start}
.dark h2{color:#fff}.dark p{color:#c9c8c2;max-width:44ch}
.dark .plate{color:var(--ink);padding:clamp(18px,3vw,30px)}
/* forms */
label{display:block;margin:16px 0 6px;color:var(--ink)}
input,select,textarea{width:100%;font:16px var(--body);color:var(--ink);background:var(--white);border:2px solid var(--ink);border-radius:var(--r);padding:11px 13px;min-height:50px}
input::placeholder,textarea::placeholder{color:#6a6964}
input:hover,select:hover,textarea:hover{border-color:var(--tag-d)}
select{appearance:none;background:var(--white) url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%230b0b0c' stroke-width='2'%3E%3Cpath d='m6 9 6 6 6-6'/%3E%3C/svg%3E") no-repeat right 12px center/18px;padding-inline-end:38px}
[dir=rtl] select{background-position:left 12px center}
textarea{min-height:110px;resize:vertical}
input[type=checkbox],input[type=radio]{width:22px;height:22px;min-height:0;accent-color:var(--ink);margin:1px 0 0;flex:none}
.check{display:flex;gap:10px;align-items:flex-start;font:15px/1.45 var(--body);text-transform:none;letter-spacing:0;margin:14px 0}
.grid2{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,230px),1fr));gap:0 18px}
.chips{display:flex;flex-wrap:wrap;gap:8px}
.chip{position:relative;display:inline-flex;align-items:center;gap:6px;border:2px solid var(--ink);border-radius:3px;padding:8px 13px;font:500 14.5px var(--body);color:var(--ink);background:var(--white);cursor:pointer;min-height:44px}
.chip:hover{background:var(--label)}
.chip.on{background:var(--ink);color:#fff;padding-inline-end:30px}
.chip.on::after{content:"";position:absolute;inset-inline-end:9px;top:50%;width:12px;height:12px;margin-top:-6px;background:var(--tag);border-radius:2px;transform:rotate(45deg)}
.chip button{background:none;border:0;color:inherit;font-size:20px;line-height:1;cursor:pointer;padding:0 2px;min-width:24px;min-height:24px}
span.chip.on{padding-inline-end:10px}span.chip.on::after{display:none}
.msg{margin-top:14px;font-size:15px;font-weight:500}.msg:empty{display:none}.msg.err{color:var(--bad)}.msg.ok{color:var(--ok)}
.small{font-size:14px;color:var(--mute)}
.hidden{display:none!important}
fieldset{border:0;padding:0;margin:0}
/* join and sign in */
.door{display:grid;grid-template-columns:minmax(0,.9fr) minmax(0,1.1fr);min-height:calc(100vh - 76px);border-bottom:2px solid var(--ink)}
.door-side{border-inline-end:2px solid var(--ink);padding:clamp(24px,4vw,56px);display:flex;flex-direction:column;justify-content:flex-end;gap:18px;background:repeating-linear-gradient(-45deg,var(--ink) 0 22px,var(--paper) 22px 44px)}
.door-side .plate{padding:20px 22px;max-width:420px}
.door-side h1{font-size:clamp(46px,6vw,84px);margin:0}
.door-main{padding:clamp(24px,5vw,72px) clamp(16px,4vw,56px);max-width:620px}
.stepper{display:flex;gap:8px;margin-bottom:26px}
.stepper span{display:inline-flex;align-items:center;gap:8px;border:2px solid var(--ink);border-radius:3px;padding:7px 12px;background:var(--white)}
.stepper span.on{background:var(--ink);color:#fff}
#j-code{font:500 26px var(--mono);letter-spacing:.5em;text-align:center;padding-inline-start:calc(13px + .5em)}
.row{display:flex;flex-wrap:wrap;gap:10px;align-items:center}
#p-min_project_currency{flex:none;width:104px!important}
/* the provider's workspace */
.ws{display:grid;grid-template-columns:300px minmax(0,1fr);min-height:calc(100vh - 76px)}
.ws>aside{border-inline-end:2px solid var(--ink);background:var(--white);padding:24px 20px;position:sticky;top:0;align-self:start;max-height:100vh;overflow:auto;scrollbar-width:thin}
.ws-main{padding:clamp(20px,3.4vw,44px);padding-bottom:120px;max-width:980px;width:100%}
.who h1{font-size:40px;margin:14px 0 6px;word-break:break-word}
.gauge{margin:18px 0 6px;height:16px;border:2px solid var(--ink);border-radius:3px;background:repeating-linear-gradient(-45deg,var(--ink) 0 5px,var(--white) 5px 10px);overflow:hidden}
.gauge i{display:block;height:100%;background:var(--tag);border-inline-end:2px solid var(--ink)}
.gauge i[style*="100%"]{border:0}
.missing{list-style:none;margin:8px 0 0;padding:0;font-size:14px}
.missing li{padding:5px 0;border-bottom:1.5px dashed var(--hair)}
.missing li::before{content:"— ";color:var(--mute)}
.who .btn{width:100%;margin-top:16px}
.note{margin-top:16px;padding:14px 16px;background:var(--paper);border:2px solid var(--ink);border-radius:var(--r);font-size:14.5px}
.note .tag{margin-bottom:8px}
.status{display:inline-flex;align-items:center;gap:6px;border:2px solid var(--ink);border-radius:3px;padding:5px 10px;font:500 11.5px/1 var(--mono);text-transform:uppercase;letter-spacing:.06em;background:var(--white)}
[lang=ar] .status{font:600 13px/1.1 var(--body);letter-spacing:0}
.status.pending{background:var(--tag)}
.status.approved{background:var(--ink);color:#fff}.status.approved .ic{width:15px;height:15px;color:var(--tag)}
.status.changes_requested,.status.rejected{background:var(--bad);border-color:var(--bad);color:#fff}
.status.hidden{display:inline-flex!important;background:var(--label)}
.tabs{display:flex;flex-direction:column;gap:4px;margin-top:22px;padding-top:18px;border-top:2px solid var(--ink)}
.tabs a{position:relative;display:flex;align-items:center;gap:12px;min-height:46px;padding:0 12px;border-radius:3px;text-decoration:none;font:500 12px var(--mono);text-transform:uppercase;letter-spacing:.05em}
[lang=ar] .tabs a{font:600 15px var(--body);letter-spacing:0}
.tabs a:hover{background:var(--label)}
.tabs a[aria-current=page]{background:var(--ink);color:#fff}
.tabs a[aria-current=page]::after{content:"";margin-inline-start:auto;width:10px;height:10px;background:var(--tag);border-radius:2px;transform:rotate(45deg)}
#vtitle{font-size:clamp(38px,5vw,64px);margin-bottom:22px;padding-bottom:14px;border-bottom:2px solid var(--ink)}
.box{background:var(--white);border:2px solid var(--ink);border-radius:var(--r);padding:clamp(16px,2.6vw,26px);margin-bottom:18px}
.box>h3:first-child{margin-top:0}
.svc{border:2px solid var(--ink);border-radius:var(--r);margin:14px 0;background:var(--white);overflow:hidden}
.svc>b{display:flex;justify-content:space-between;align-items:center;gap:10px;background:var(--ink);color:#fff;padding:10px 16px;font:800 20px/1 "Big Shoulders Display","Reem Kufi",sans-serif;text-transform:uppercase}
[lang=ar] .svc>b{font:700 17px/1.3 "Reem Kufi",sans-serif}
.svc .grid2{padding:2px 16px 16px}
.gh{font-size:26px;margin:24px 0 10px}
.list>div{display:flex;justify-content:space-between;gap:12px;flex-wrap:wrap;align-items:center;border-bottom:1.5px dashed var(--hair);padding:12px 0}
.list>div:last-child{border-bottom:0}
.thumb{width:56px;height:56px;object-fit:cover;border-radius:3px;border:2px solid var(--ink);vertical-align:middle}
.req{background:var(--white);border:2px solid var(--ink);border-radius:var(--r);margin-bottom:16px;overflow:hidden}
.req>header{display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;padding:14px 18px;border-bottom:2px solid var(--ink);background:var(--paper)}
.req>header h3{margin:0}
.req>div{padding:16px 18px}
.req.closed>header{background:repeating-linear-gradient(-45deg,var(--label) 0 8px,var(--white) 8px 16px)}
.danger{border-color:var(--bad)}.danger>h3{color:var(--bad)}
#msg{position:fixed;z-index:20;bottom:20px;left:50%;transform:translateX(-50%);margin:0;width:max-content;max-width:min(560px,calc(100% - 32px));padding:14px 18px;border-radius:var(--r);border:2px solid var(--ink);background:var(--ink);color:#fff;box-shadow:0 12px 24px -8px rgba(0,0,0,.4)}
#msg.err{background:var(--bad);border-color:var(--bad);color:#fff}#msg.ok::before{content:"";display:inline-block;width:10px;height:10px;margin-inline-end:10px;background:var(--tag);transform:rotate(45deg)}
footer{display:flex;justify-content:space-between;gap:12px;flex-wrap:wrap;border-top:2px solid var(--ink);padding:34px clamp(16px,3.4vw,40px) 22px;font:500 12px var(--mono);text-transform:uppercase;letter-spacing:.05em;background:repeating-linear-gradient(-45deg,var(--ink) 0 9px,var(--tag) 9px 18px) top/100% 12px no-repeat,var(--paper)}
[lang=ar] footer{font:600 14px var(--body);letter-spacing:0}
.lost{padding:clamp(48px,9vw,120px) 0}
@media(max-width:900px){
.hero .wrap{grid-template-columns:1fr}.hero-l{border-inline-end:0}
.bay{min-height:330px;border-top:2px solid var(--ink)}.hang{top:80px;width:250px;padding:40px 18px 18px}.hang dd{font-size:20px}
.dark .wrap{grid-template-columns:1fr}
ol.steps{grid-template-columns:1fr 1fr}ol.steps li:nth-child(3){border-inline-start:0}ol.steps li:nth-child(n+3){border-top:2px solid var(--ink)}
.door{grid-template-columns:1fr;min-height:0}.door-side{border-inline-end:0;border-bottom:2px solid var(--ink);padding-block:28px}
.ws{grid-template-columns:1fr}.ws>aside{position:static;max-height:none;border-inline-end:0;border-bottom:2px solid var(--ink);padding:18px 16px 0}
.who h1{font-size:34px}.tabs{flex-direction:row;overflow-x:auto;margin:16px -16px 0;padding:10px 16px;gap:6px;scrollbar-width:none}
.tabs a{flex:none;min-height:44px}.tabs a[aria-current=page]::after{display:none}
.mrow{grid-template-columns:1fr}}
@media(max-width:560px){
h1{font-size:clamp(46px,14vw,64px)}
.paths{grid-template-columns:1fr}.path h3{font-size:30px}
ol.steps{grid-template-columns:1fr}ol.steps li+li{border-inline-start:0;border-top:2px solid var(--ink)}ol.steps .lbl{margin-bottom:10px}
.logo small{display:none}.top nav a{padding:0 10px}
.btn{white-space:normal;text-align:center}}
@media(prefers-reduced-motion:reduce){.btn::after{transition:none}}
`;

function shell(lang, title, body, page, extra = {}) {
  const T = HUB_TEXT[lang];
  const robots = page === 'home' ? '' : '<meta name="robots" content="noindex">';
  return `<!DOCTYPE html>
<html lang="${lang}" dir="${dirFor(lang)}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
${robots}
<meta name="description" content="${esc(T.hero_p)}">
<meta name="theme-color" content="#f1f1ee">
<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Big+Shoulders+Display:wght@800;900&family=Martian+Mono:wght@500&family=Readex+Pro:wght@400;500;600&family=Reem+Kufi:wght@600;700&display=swap" rel="stylesheet">
<style>${CSS}</style>
</head>
<body>
<a class="skip" href="#main">${T.skip}</a>
<header class="top">
  <a class="logo" href="/" aria-label="${esc(T.title)}"><span class="plate q">EventHub</span><small>${T.by} <b>evenclo</b></small></a>
  <nav><a href="?lang=${T.other_lang_code}" lang="${T.other_lang_code}">${T.other_lang}</a>${page === 'me' ? `<a href="#" id="signout">${T.sign_out}</a>` : `<a href="/signin">${T.sign_in}</a>`}</nav>
</header>
<main id="main">
${body}
</main>
<footer><span>evenclo · EventHub</span><a href="${PRIVACY}">${T.privacy}</a></footer>
<script>(${hubClient.toString()})(${json({ page, lang, T, I: ICONS, ...extra })});</script>
</body>
</html>`;
}

export function renderHubPage(name, lang, { kind } = {}) {
  const T = HUB_TEXT[lang] || HUB_TEXT.en;
  lang = HUB_TEXT[lang] ? lang : 'en';
  if (name === 'home') {
    return shell(lang, T.title, `
<section class="hero"><div class="wrap">
  <div class="hero-l">
    <h1 class="q">${T.hero_h}</h1>
    <p>${T.hero_p}</p>
    <div class="paths">
      <div class="path plate"><h3 class="q">${T.k_agency}</h3><p>${T.path_agency_p}</p><a class="btn" href="/join?kind=agency">${T.join_agency}${icon('arrow', 'flip')}</a></div>
      <div class="path plate"><h3 class="q">${T.k_free}</h3><p>${T.path_free_p}</p><a class="btn" href="/join?kind=freelancer">${T.join_freelancer}${icon('arrow', 'flip')}</a></div>
    </div>
    <p class="free"><span class="tag">${T.free_note.split('.')[0]}</span><span>${T.free_note.split('.').slice(1).join('.').trim()}</span></p>
  </div>
  <div class="bay" aria-label="${esc(T.ex_tag)}" role="img">
    <div class="rail"></div>
    <svg class="cord" viewBox="0 0 60 70" aria-hidden="true"><path d="M30 0c-14 22 12 40 0 66"/></svg>
    <div class="hang" aria-hidden="true">
      <span class="lbl">${T.ex_tag}</span>
      <dl><div><dt>${T.ex_service}</dt><dd>${T.ex_role}</dd></div><div><dt>${T.ex_cities_l}</dt><dd>${T.ex_cities}</dd></div>
      <div><dt>${T.ex_lang_l}</dt><dd>${T.ex_lang}</dd></div><div><dt>${T.ex_rate_l}</dt><dd>${T.ex_rate}</dd></div><div><dt>${T.ex_state_l}</dt><dd>${T.ex_state}</dd></div></dl>
      <div class="code"></div>
    </div>
  </div>
</div></section>
<section class="band"><div class="wrap"><h2 class="q">${T.what_h}</h2><div class="manifest" id="groups"></div></div></section>
<section class="band how"><div class="wrap"><h2 class="q">${T.how_h}</h2>
  <ol class="steps">${[T.how_1, T.how_2, T.how_3, T.how_4].map((s, i) => `<li><span class="lbl">${T.step} ${i + 1} / 4</span>${s}${i === 3 ? `<div class="mini" aria-hidden="true"><span>${T.rq_yes}</span><span>${T.rq_no}</span></div>` : ''}</li>`).join('')}</ol>
</div></section>
<section class="band dark" id="waitlist"><div class="wrap">
  <div><span class="tag">${T.soon}</span><h2 class="q" style="margin-top:18px">${T.wl_h}</h2><p>${T.wl_p}</p></div>
  <div class="plate">
    <form id="wl" novalidate>
      <div class="grid2">
        <div><label for="wl-name">${T.f_name}</label><input id="wl-name" name="name" autocomplete="name" required></div>
        <div><label for="wl-email">${T.f_email}</label><input id="wl-email" name="email" type="email" autocomplete="email" dir="ltr" required></div>
        <div><label for="wl-company">${T.f_company}</label><input id="wl-company" name="company" autocomplete="organization"></div>
        <div><label for="wl-job">${T.f_job}</label><input id="wl-job" name="job_title" autocomplete="organization-title"></div>
        <div><label for="wl-phone">${T.f_phone}</label><input id="wl-phone" name="phone" type="tel" autocomplete="tel" dir="ltr"></div>
        <div><label for="wl-country">${T.f_country}</label><select id="wl-country" name="country"></select></div>
        <div><label for="wl-events">${T.f_events}</label><select id="wl-events" name="events_per_year"><option value=""></option><option>1</option><option>2-5</option><option>6-20</option><option>20+</option></select></div>
      </div>
      <label>${T.f_services}</label><div class="chips" id="wl-services"></div>
      <label for="wl-note">${T.f_note}</label><textarea id="wl-note" name="note"></textarea>
      <p style="margin:20px 0 0"><button class="btn k" type="submit">${T.wl_send}${icon('arrow', 'flip')}</button></p>
      <div class="msg" id="wl-msg" role="status"></div>
    </form>
  </div>
</div></section>`, 'home');
  }
  if (name === 'join' || name === 'signin') {
    const k = kind === 'agency' ? 'agency' : 'freelancer';
    const head = name === 'signin' ? T.signin_h : k === 'agency' ? T.join_h_agency : T.join_h_freelancer;
    const word = name === 'signin' ? T.sign_in : k === 'agency' ? T.k_agency : T.k_free;
    return shell(lang, head, `
<div class="door">
  <div class="door-side"><div class="plate"><span class="lbl">EventHub</span><h1 class="q">${word}</h1></div></div>
  <div class="door-main">
    <div class="stepper lbl" aria-hidden="true"><span class="on" id="s1">1 · ${T.s_email}</span><span id="s2">2 · ${T.s_code}</span></div>
    <h2>${head}</h2>
    ${name === 'signin' ? `<p class="small">${T.signin_note}</p>` : `<p class="small"><a href="/join?kind=${k === 'agency' ? 'freelancer' : 'agency'}">${k === 'agency' ? T.join_switch_free : T.join_switch_agency}</a></p>`}
    ${name === 'join' && k === 'agency' ? `<p class="small">${T.join_agency_note}</p>` : ''}
    <form id="step1" novalidate>
      ${name === 'join' ? `<label for="j-name">${T.f_full_name}</label><input id="j-name" autocomplete="name">` : ''}
      <label for="j-email">${name === 'join' && k === 'agency' ? T.f_email : T.f_email_any}</label><input id="j-email" type="email" autocomplete="email" dir="ltr" required>
      ${name === 'join' ? `<label class="check" for="j-consent"><input type="checkbox" id="j-consent"><span>${T.consent} <a href="${PRIVACY}">${T.privacy}</a></span></label>` : ''}
      <p style="margin-top:22px"><button class="btn" type="submit">${T.send_code}${icon('arrow', 'flip')}</button></p>
    </form>
    <form id="step2" class="hidden" novalidate>
      <p>${T.code_sent} <b id="j-to" dir="ltr"></b></p>
      <label for="j-code">${T.f_code}</label><input id="j-code" inputmode="numeric" autocomplete="one-time-code" maxlength="6" dir="ltr">
      <p class="row" style="margin-top:22px"><button class="btn" type="submit">${T.verify}${icon('arrow', 'flip')}</button><button class="btn g" type="button" id="j-back">${T.wrong_email}</button></p>
    </form>
    <div class="msg" id="j-msg" role="status"></div>
  </div>
</div>`, name, { kind: name === 'join' ? k : null });
  }
  if (name === 'me') {
    return shell(lang, T.title, `
<div class="ws">
  <aside><div id="head" class="who"></div><nav class="tabs" id="tabs" aria-label="Sections"></nav></aside>
  <div><div class="ws-main"><h2 id="vtitle" class="q"></h2><div id="view"></div></div></div>
</div>
<div class="msg" id="msg" role="status"></div>`, 'me');
  }
  if (name === 'answer') {
    return shell(lang, T.an_h, `
<section class="band"><div class="wrap" style="max-width:720px"><h1 class="q" style="font-size:clamp(44px,7vw,76px)">${T.an_h}</h1><div id="answer"></div><div class="msg" id="a-msg" role="status"></div></div></section>`, 'answer');
  }
  return shell(lang, T.nf_h, `<section class="lost"><div class="wrap"><span class="tag">404</span><h1 class="q" style="margin-top:20px">${T.nf_h}</h1><p>${T.nf_p}</p><p><a class="btn g" href="/">${T.home}${icon('arrow', 'flip')}</a></p></div></section>`, 'notfound');
}

// The email around every EventHub message. `body` is trusted HTML built by the caller.
export function hubEmail({ lang = 'en', heading, body }) {
  const dir = dirFor(lang);
  const q = lang === 'ar' ? ['«', '»'] : ['"', '"'];
  return `<!DOCTYPE html><html lang="${lang}" dir="${dir}"><body style="margin:0;background:#f1f1ee;font-family:Arial,Tahoma,sans-serif;color:#0b0b0c">
<div style="max-width:560px;margin:0 auto;padding:24px 16px">
<div style="margin-bottom:14px"><span style="display:inline-block;border:2px solid #0b0b0c;border-radius:4px;background:#fff;padding:6px 12px;font:900 17px Arial,sans-serif;letter-spacing:1px">${q[0]}EVENTHUB${q[1]}</span> <span style="font:12px Arial,sans-serif;color:#4f4e4a">${lang === 'ar' ? 'من' : 'by'} <b style="color:#624185">evenclo</b></span></div>
<div style="background:#fff;border:2px solid #0b0b0c;border-radius:5px;text-align:${dir === 'rtl' ? 'right' : 'left'};font-size:15px;line-height:1.6">
<div style="height:10px;background:#ffa345;border-bottom:2px solid #0b0b0c;border-radius:3px 3px 0 0"></div>
<div style="padding:24px"><h1 style="font:900 22px/1.2 Arial,sans-serif;margin:0 0 12px;${lang === 'ar' ? '' : 'text-transform:uppercase;'}">${esc(heading)}</h1>${body}</div></div>
<p style="font-size:12px;color:#4f4e4a;margin-top:14px">evenclo · <a href="${PRIVACY}" style="color:#4f4e4a">${lang === 'ar' ? 'سياسة الخصوصية' : 'Privacy'}</a></p>
</div></body></html>`;
}

// ─── the browser side ────────────────────────────────────────
// Runs in the page. Self-contained: it closes over nothing in this module.
function hubClient(ctx) {
  var T = ctx.T, L = ctx.lang;
  var $ = function (s, r) { return (r || document).querySelector(s); };
  var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  var lab = function (o) { return o ? (o[L] || o.en) : ''; };
  var tx = null;
  function api(path, opts) {
    opts = opts || {};
    var o = { method: opts.method || 'GET', credentials: 'same-origin', headers: {} };
    if (opts.form) o.body = opts.form;
    else if (opts.body !== undefined) { o.headers['Content-Type'] = 'application/json'; o.body = JSON.stringify(opts.body); }
    return fetch('/hub/api' + path, o).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) {
        if (r.status === 401 && ctx.page === 'me') { location.href = '/signin'; throw new Error(''); }
        if (!r.ok) { var e = new Error(j.error || T.err_generic); e.data = j; throw e; }
        return j;
      });
    });
  }
  function say(el, text, ok) { el = typeof el === 'string' ? $(el) : el; if (!el) return; el.textContent = text || ''; el.className = 'msg ' + (ok ? 'ok' : 'err');
    if (ok && text && el.id === 'msg') setTimeout(function () { if (el.textContent === text) el.textContent = ''; }, 4000); }
  function ico(k) { return '<svg class="ic" viewBox="0 0 24 24" aria-hidden="true">' + ctx.I[k] + '</svg>'; }
  function taxonomy() { return tx ? Promise.resolve(tx) : api('/taxonomy').then(function (t) { tx = t; return t; }); }
  function opt(v, text, sel) { return '<option value="' + esc(v) + '"' + (sel ? ' selected' : '') + '>' + esc(text) + '</option>'; }

  var so = $('#signout');
  if (so) so.addEventListener('click', function (e) { e.preventDefault(); api('/auth/signout', { method: 'POST', body: {} }).then(function () { location.href = '/'; }); });

  // ── home: service groups and the client waitlist
  if (ctx.page === 'home') {
    var started = Date.now(), picked = [];
    taxonomy().then(function (t) {
      $('#groups').innerHTML = t.GROUPS.map(function (g) {
        return '<div class="mrow"><h3 class="q">' + esc(lab(g)) + '</h3><ul>' + t.SERVICES.filter(function (s) { return s.group === g.key; }).map(function (s) { return '<li>' + esc(lab(s)) + '</li>'; }).join('') + '</ul></div>';
      }).join('');
      $('#wl-country').innerHTML = opt('', '') + t.COUNTRIES.map(function (c) { return opt(c.key, lab(c)); }).join('') + opt('other', L === 'ar' ? 'دولة أخرى' : 'Other');
      $('#wl-services').innerHTML = t.GROUPS.map(function (g) { return '<button type="button" class="chip" data-k="' + g.key + '" aria-pressed="false">' + esc(lab(g)) + '</button>'; }).join('');
    });
    $('#wl-services').addEventListener('click', function (e) {
      var b = e.target.closest('.chip'); if (!b) return;
      var k = b.dataset.k, i = picked.indexOf(k);
      if (i < 0) picked.push(k); else picked.splice(i, 1);
      b.classList.toggle('on', i < 0); b.setAttribute('aria-pressed', String(i < 0));
    });
    $('#wl').addEventListener('submit', function (e) {
      e.preventDefault();
      var f = e.target, body = { services: picked, lang: L, form_elapsed_ms: Date.now() - started };
      ['name', 'email', 'company', 'job_title', 'phone', 'country', 'events_per_year', 'note'].forEach(function (k) { body[k] = f.elements[k].value; });
      var btn = f.querySelector('button[type=submit]'); btn.disabled = true;
      api('/waitlist', { method: 'POST', body: body }).then(function () { f.reset(); picked = []; f.querySelectorAll('.chip').forEach(function (c) { c.classList.remove('on'); c.setAttribute('aria-pressed', 'false'); }); say('#wl-msg', T.wl_done, true); })
        .catch(function (err) { say('#wl-msg', err.message); }).then(function () { btn.disabled = false; });
    });
  }

  // ── join and sign in: email, then code
  if (ctx.page === 'join' || ctx.page === 'signin') {
    var email = '';
    $('#step1').addEventListener('submit', function (e) {
      e.preventDefault();
      email = $('#j-email').value.trim();
      var c = $('#j-consent');
      if (c && !c.checked) return say('#j-msg', T.err_consent);
      api('/auth/start', { method: 'POST', body: { email: email, kind: ctx.kind, lang: L } }).then(function () {
        $('#step1').classList.add('hidden'); $('#step2').classList.remove('hidden'); $('#s1').classList.remove('on'); $('#s2').classList.add('on'); $('#j-to').textContent = email; say('#j-msg', '', true); $('#j-code').focus();
      }).catch(function (err) { say('#j-msg', err.message); });
    });
    $('#j-back').addEventListener('click', function () { $('#step2').classList.add('hidden'); $('#step1').classList.remove('hidden'); $('#s2').classList.remove('on'); $('#s1').classList.add('on'); say('#j-msg', '', true); });
    $('#step2').addEventListener('submit', function (e) {
      e.preventDefault();
      var n = $('#j-name'), c = $('#j-consent');
      api('/auth/verify', { method: 'POST', body: { email: email, code: $('#j-code').value, kind: ctx.kind, name: n ? n.value : '', consent: c ? c.checked : undefined, lang: L } })
        .then(function () { location.href = '/me'; }).catch(function (err) { say('#j-msg', err.message); });
    });
  }

  // ── one request, answered from the email link
  if (ctx.page === 'answer') {
    var token = location.pathname.split('/').pop();
    var draw = function (r) {
      var done = r.answer ? '<p class="msg ok">' + esc(r.answer === 'yes' ? T.rq_answered_yes : T.rq_answered_no) + '</p>' : '';
      $('#answer').innerHTML = '<article class="req' + (r.closed ? ' closed' : '') + '"><header><h3 class="q">' + esc(r.title) + '</h3><span class="lbl">' + esc([r.city, [r.starts_on, r.ends_on].filter(Boolean).join(' – ')].filter(Boolean).join(' · ')) + '</span></header><div>'
        + '<p style="white-space:pre-wrap;margin-top:0">' + esc(r.body || '') + '</p>' + done
        + (r.closed ? '<p><span class="status">' + T.rq_closed + '</span></p>' : '<label for="a-note">' + T.rq_note + '</label><textarea id="a-note"></textarea><p class="row" style="margin-top:18px"><button class="btn" data-a="yes">' + T.rq_yes + '</button><button class="btn g" data-a="no">' + T.rq_no + '</button></p><p class="small">' + T.rq_fine + '</p>')
        + '</div></article>';
    };
    api('/r/' + encodeURIComponent(token)).then(draw).catch(function () { say('#a-msg', T.an_gone); });
    $('#answer').addEventListener('click', function (e) {
      var b = e.target.closest('[data-a]'); if (!b) return;
      api('/r/' + encodeURIComponent(token), { method: 'POST', body: { answer: b.dataset.a, note: $('#a-note').value } })
        .then(function () { return api('/r/' + encodeURIComponent(token)); }).then(function (r) { draw(r); say('#a-msg', T.an_done, true); })
        .catch(function (err) { say('#a-msg', err.message); });
    });
  }

  if (ctx.page !== 'me') return;

  // ── the provider's workspace
  var S = null;
  var PEOPLE = ['staff', 'security', 'crew'];
  function svc(k) { for (var i = 0; i < tx.SERVICES.length; i++) if (tx.SERVICES[i].key === k) return tx.SERVICES[i]; return null; }
  function load() { return Promise.all([taxonomy(), api('/me')]).then(function (r) { S = r[1]; draw(); }); }
  function tabsFor() {
    var t = ['profile', 'services', 'availability', 'files'];
    if (S.provider.kind === 'agency') t.push('team');
    t.push('requests', 'account');
    return t;
  }
  function current() { var h = location.hash.slice(1); return tabsFor().indexOf(h) >= 0 ? h : 'profile'; }
  function missingText(k) {
    if (k.indexOf('licence:') === 0) { var s = svc(k.slice(8)); return T.m_licence + ' ' + lab(s); }
    return T['m_' + k] || k;
  }
  function head() {
    var p = S.provider, c = S.completeness, st = p.status;
    var canSubmit = ['draft', 'changes_requested', 'rejected'].indexOf(st) >= 0;
    var name = p.name || S.person.email;
    $('#head').innerHTML = '<span class="status ' + st + '">' + (st === 'approved' ? ico('check') : '') + esc(T['st_' + st]) + '</span>'
      + '<h1>' + esc(name) + '</h1>'
      + '<div class="gauge" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="' + c.pct + '" aria-label="' + esc(T.complete) + '"><i style="width:' + c.pct + '%"></i></div>'
      + '<div class="lbl">' + c.pct + '% ' + T.complete + '</div>'
      + (c.missing.length ? '<div class="small" style="margin-top:12px">' + T.missing + '</div><ul class="missing">' + c.missing.map(function (m) { return '<li>' + esc(missingText(m)) + '</li>'; }).join('') + '</ul>' : '')
      + (p.review_note && (st === 'changes_requested' || st === 'rejected') ? '<div class="note"><span class="tag">' + T.note_from + '</span><div>' + esc(p.review_note) + '</div></div>' : '')
      + (canSubmit ? '<button class="btn" id="submit"' + (c.ready ? '' : ' disabled') + '>' + T.submit + '</button>' : '');
    var b = $('#submit');
    if (b) b.addEventListener('click', function () {
      api('/me/submit', { method: 'POST', body: {} }).then(function () { say('#msg', T.submitted, true); return load(); }).catch(function (err) { say('#msg', err.message); });
    });
  }
  function draw() {
    if (!S.person.approved) {
      $('#head').innerHTML = '<div class="note"><span class="tag">' + T.tm_waiting + '</span><div>' + esc(T.waiting_member.replace('{name}', S.waiting_for || '')) + '</div></div>';
      $('#tabs').innerHTML = ''; $('#vtitle').textContent = T.t_account; $('#view').innerHTML = accountHtml(); bindAccount(); return;
    }
    head();
    var cur = current();
    $('#tabs').innerHTML = tabsFor().map(function (k) { return '<a href="#' + k + '"' + (k === cur ? ' aria-current="page"' : '') + '>' + ico(k) + '<span>' + T['t_' + k] + '</span></a>'; }).join('');
    $('#vtitle').textContent = T['t_' + cur];
    var on = $('#tabs [aria-current]'); if (on && on.scrollIntoView) on.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    ({ profile: drawProfile, services: drawServices, availability: drawAvailability, files: drawFiles, team: drawTeam, requests: drawRequests, account: function () { $('#view').innerHTML = accountHtml(); bindAccount(); } })[cur]();
  }
  window.addEventListener('hashchange', function () { if (S) { say('#msg', '', true); draw(); } });

  function field(id, label, value, attrs) {
    return '<div><label for="' + id + '">' + label + '</label><input id="' + id + '" value="' + esc(value == null ? '' : value) + '" ' + (attrs || '') + '></div>';
  }
  function drawProfile() {
    var p = S.provider, d = p.details || {}, ag = p.kind === 'agency';
    var cities = (p.cities || []).slice();
    var h = '<form id="pf" novalidate><div class="box"><div class="grid2">'
      + field('p-name', ag ? T.p_name_agency : T.f_full_name, p.name, 'autocomplete="' + (ag ? 'organization' : 'name') + '"')
      + field('p-name_ar', T.p_name_ar, p.name_ar, 'dir="rtl"')
      + field('p-headline', T.p_headline, p.headline, 'placeholder="' + esc(ag ? '' : T.p_headline_ph) + '"')
      + '<div><label for="p-country">' + T.p_country + '</label><select id="p-country">' + opt('', '') + tx.COUNTRIES.map(function (c) { return opt(c.key, lab(c), p.country === c.key); }).join('') + '</select></div>'
      + '<div><label for="p-city">' + T.p_city + '</label><input id="p-city" list="citylist" value="' + esc(p.city || '') + '"></div>'
      + field('p-phone', T.p_phone, p.phone, 'type="tel" autocomplete="tel" dir="ltr"')
      + field('p-whatsapp', T.p_whatsapp, p.whatsapp, 'type="tel" dir="ltr"')
      + (ag ? field('p-website', T.p_website, p.website, 'type="url" dir="ltr" placeholder="https://"') : field('p-website', T.p_website, p.website, 'type="url" dir="ltr"'))
      + (ag ? '' : field('p-years_experience', T.p_years, p.years_experience, 'type="number" min="0" max="60" inputmode="numeric"'))
      + (ag ? '<div><label for="p-team_size">' + T.p_team + '</label><select id="p-team_size">' + opt('', '') + tx.TEAM_SIZES.map(function (s) { return opt(s, s, p.team_size === s); }).join('') + '</select></div>'
        + field('p-founded_year', T.p_founded, p.founded_year, 'type="number" min="1900" max="2100" inputmode="numeric"')
        + '<div><label for="p-min_project">' + T.p_min + '</label><div class="row" style="flex-wrap:nowrap"><input id="p-min_project" type="number" min="0" value="' + esc(p.min_project == null ? '' : p.min_project) + '"><select id="p-min_project_currency" style="width:auto">' + tx.CURRENCIES.map(function (c) { return opt(c, c, p.min_project_currency === c); }).join('') + '</select></div></div>'
        + field('p-registration_no', T.p_reg, p.registration_no, 'dir="ltr"') : '')
      + '</div>'
      + (ag ? '<p class="small">' + T.p_domain + ': <b dir="ltr">' + esc(p.domain || '') + '</b> ' + (p.domain_verified ? '✓ ' + T.p_domain_ok : T.p_domain_no) + '</p>' : '')
      + '<datalist id="citylist">' + tx.CITIES.map(function (c) { return '<option value="' + esc(c.en) + '">' + esc(lab(c)) + '</option>'; }).join('') + '</datalist>'
      + '<label for="p-cityadd">' + T.p_cities + '</label><div class="chips" id="p-cities"></div><input id="p-cityadd" list="citylist" placeholder="' + esc(T.p_cities_add) + '" style="margin-top:6px">'
      + '<label>' + T.p_languages + '</label><div class="chips" id="p-langs">' + tx.LANGUAGES.map(function (l) { var on = (p.languages || []).indexOf(l.key) >= 0; return '<button type="button" class="chip' + (on ? ' on' : '') + '" data-k="' + l.key + '" aria-pressed="' + on + '">' + esc(lab(l)) + '</button>'; }).join('') + '</div>'
      + '<label for="p-bio">' + T.p_bio + '</label><textarea id="p-bio">' + esc(p.bio || '') + '</textarea></div>';
    var df = S.detail_fields || [];
    var known = tx.DETAIL_FIELDS.filter(function (f) { return df.indexOf(f.key) >= 0; });
    if (!ag && known.length) {
      h += '<div class="box"><h3>' + T.d_h + '</h3><div class="grid2">' + known.map(function (f) {
        var id = 'd-' + f.key, v = d[f.key], lbl = T['d_' + f.key] || f.key;
        if (f.type === 'choice') return '<div><label for="' + id + '">' + lbl + '</label><select id="' + id + '">' + opt('', '') + f.options.map(function (o) { return opt(o, T['d_' + o] || o, v === o); }).join('') + '</select></div>';
        if (f.type === 'int') return field(id, lbl, v, 'type="number" min="' + f.min + '" max="' + f.max + '" inputmode="numeric"');
        if (f.type === 'text') return field(id, lbl, v, '');
        if (f.type === 'bool') return '<div><label class="check" for="' + id + '" style="margin-top:40px"><input type="checkbox" id="' + id + '"' + (v ? ' checked' : '') + '><span>' + lbl + '</span></label></div>';
        if (f.type === 'multi') return '<div><label>' + lbl + '</label><div class="row">' + f.options.map(function (o) { return '<label class="check" style="margin:0"><input type="checkbox" data-multi="' + f.key + '" value="' + o + '"' + ((v || []).indexOf(o) >= 0 ? ' checked' : '') + '><span>' + (T['d_' + o] || o) + '</span></label>'; }).join('') + '</div></div>';
        if (f.type === 'list') return '<div style="grid-column:1/-1"><label for="' + id + '">' + lbl + '</label><textarea id="' + id + '">' + esc((v || []).join('\n')) + '</textarea></div>';
        return '';
      }).join('') + '</div></div>';
    }
    h += '<p><button class="btn k" type="submit">' + T.save + '</button></p></form>';
    $('#view').innerHTML = h;
    var drawCities = function () { $('#p-cities').innerHTML = cities.map(function (c, i) { return '<span class="chip on">' + esc(c) + '<button type="button" data-i="' + i + '" aria-label="remove">×</button></span>'; }).join(''); };
    drawCities();
    $('#p-cities').addEventListener('click', function (e) { var b = e.target.closest('button'); if (b) { cities.splice(+b.dataset.i, 1); drawCities(); } });
    var addCity = function () { var v = $('#p-cityadd').value.trim(); if (v && cities.indexOf(v) < 0 && cities.length < 30) { cities.push(v); drawCities(); } $('#p-cityadd').value = ''; };
    $('#p-cityadd').addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); addCity(); } });
    $('#p-cityadd').addEventListener('change', addCity);
    $('#p-langs').addEventListener('click', function (e) { var b = e.target.closest('.chip'); if (b) { b.classList.toggle('on'); b.setAttribute('aria-pressed', String(b.classList.contains('on'))); } });
    $('#pf').addEventListener('submit', function (e) {
      e.preventDefault();
      var v = function (k) { var el = $('#p-' + k); return el ? el.value : undefined; };
      var body = { lang: p.lang, cities: cities, languages: [].map.call(document.querySelectorAll('#p-langs .chip.on'), function (b) { return b.dataset.k; }), details: {} };
      ['name', 'name_ar', 'headline', 'country', 'city', 'phone', 'whatsapp', 'website', 'years_experience', 'team_size', 'founded_year', 'min_project', 'min_project_currency', 'registration_no', 'bio'].forEach(function (k) { if (v(k) !== undefined) body[k] = v(k); });
      known.forEach(function (f) {
        var el = $('#d-' + f.key);
        if (f.type === 'bool') body.details[f.key] = el.checked;
        else if (f.type === 'multi') body.details[f.key] = [].map.call(document.querySelectorAll('[data-multi="' + f.key + '"]:checked'), function (x) { return x.value; });
        else if (f.type === 'list') body.details[f.key] = el.value.split('\n');
        else if (el) body.details[f.key] = el.value;
      });
      api('/me/profile', { method: 'PUT', body: body }).then(function (r) { return load().then(function () { say('#msg', r.back_to_review ? T.back_review : T.saved, true); }); })
        .catch(function (err) { say('#msg', err.message); });
    });
  }

  function drawServices() {
    var ag = S.provider.kind === 'agency';
    var rows = S.services.map(function (s) { return Object.assign({}, s); });
    var render = function () {
      var keys = rows.map(function (r) { return r.service_key; });
      var h = '<div class="box"><p class="small" style="margin-top:0">' + T.sv_pick + ' <b class="lbl">' + rows.length + ' / ' + tx.MAX_SERVICES + '</b></p>' + tx.GROUPS.map(function (g) {
        return '<h3 class="gh">' + esc(lab(g)) + '</h3><div class="chips">' + tx.SERVICES.filter(function (s) { return s.group === g.key; }).map(function (s) {
          var on = keys.indexOf(s.key) >= 0;
          return '<button type="button" class="chip' + (on ? ' on' : '') + '" data-k="' + s.key + '" aria-pressed="' + on + '">' + esc(lab(s)) + '</button>';
        }).join('') + '</div>';
      }).join('') + '</div>';
      h += '<div id="sv-rows" style="margin-top:20px">' + (rows.length ? rows.map(function (r, i) {
        var s = svc(r.service_key), people = ag && PEOPLE.indexOf(s.group) >= 0;
        return '<div class="svc" data-i="' + i + '"><b><span class="q">' + esc(lab(s)) + '</span></b><div class="grid2">'
          + '<div><label for="u' + i + '">' + T.sv_unit + '</label><select id="u' + i + '" data-f="unit">' + tx.UNITS.map(function (u) { return opt(u.key, lab(u), r.unit === u.key); }).join('') + '</select></div>'
          + '<div><label for="f' + i + '">' + T.sv_from + '</label><input id="f' + i + '" data-f="price_from" type="number" min="0" inputmode="decimal" value="' + esc(r.price_from == null ? '' : r.price_from) + '"></div>'
          + '<div><label for="t' + i + '">' + T.sv_to + '</label><input id="t' + i + '" data-f="price_to" type="number" min="0" inputmode="decimal" value="' + esc(r.price_to == null ? '' : r.price_to) + '"></div>'
          + '<div><label for="c' + i + '">' + T.sv_cur + '</label><select id="c' + i + '" data-f="currency">' + tx.CURRENCIES.map(function (c) { return opt(c, c, r.currency === c); }).join('') + '</select></div>'
          + (people ? '<div><label for="h' + i + '">' + T.sv_head + '</label><input id="h' + i + '" data-f="headcount" type="number" min="1" inputmode="numeric" value="' + esc(r.headcount == null ? '' : r.headcount) + '"></div>' : '')
          + '<div style="grid-column:1/-1"><label for="n' + i + '">' + T.sv_note + '</label><input id="n' + i + '" data-f="note" value="' + esc(r.note || '') + '"></div>'
          + '</div></div>';
      }).join('') : '<p class="small">' + T.sv_none + '</p>') + '</div><p><button class="btn k" id="sv-save">' + T.save + '</button></p>';
      $('#view').innerHTML = h;
    };
    render();
    $('#view').onclick = function (e) {
      var b = e.target.closest('.chip');
      if (b) {
        var k = b.dataset.k, i = -1;
        rows.forEach(function (r, j) { if (r.service_key === k) i = j; });
        if (i >= 0) rows.splice(i, 1);
        else if (rows.length < tx.MAX_SERVICES) rows.push({ service_key: k, unit: PEOPLE.indexOf(svc(k).group) >= 0 ? (ag ? 'person_day' : 'shift') : 'day', currency: rows[0] ? rows[0].currency : 'EGP' });
        render(); return;
      }
      if (e.target.id === 'sv-save') {
        api('/me/services', { method: 'PUT', body: { services: rows } }).then(function () { return load(); }).then(function () { say('#msg', T.saved, true); })
          .catch(function (err) { say('#msg', err.message); });
      }
    };
    $('#view').oninput = function (e) {
      var box = e.target.closest('.svc'), f = e.target.dataset.f;
      if (box && f) rows[+box.dataset.i][f] = e.target.value;
    };
  }

  function drawAvailability() {
    var p = S.provider;
    var h = '<div class="box"><h3>' + T.av_h + '</h3><fieldset>' + tx.AVAILABILITY.map(function (a) {
      return '<label class="check"><input type="radio" name="av" value="' + a + '"' + (p.availability === a ? ' checked' : '') + '><span>' + T['av_' + a] + '</span></label>';
    }).join('') + '</fieldset>'
      + '<div id="av-until-box"' + (p.availability === 'busy' ? '' : ' class="hidden"') + '><label for="av-until">' + T.av_until + '</label><input type="date" id="av-until" value="' + esc(p.busy_until || '') + '" style="max-width:220px"></div>'
      + '<p class="row"><button class="btn k" id="av-save">' + T.save + '</button><button class="btn" id="av-still">' + T.av_still + '</button></p>'
      + '<p class="small">' + T.av_confirmed + ': ' + (p.availability_confirmed_at ? esc(new Date(p.availability_confirmed_at).toLocaleDateString(L === 'ar' ? 'ar-EG' : 'en-GB')) : T.av_never) + '. ' + T.av_stale + '</p></div>'
      + '<div class="box"><h3>' + T.bl_h + '</h3><div class="list">' + (S.blocked.length ? S.blocked.map(function (b) {
        return '<div><span dir="ltr">' + esc(b.from_date) + ' – ' + esc(b.to_date) + '</span><span class="small">' + esc(b.note || '') + '</span><button class="btn g sm" data-del="' + b.id + '">' + T.fl_delete + '</button></div>';
      }).join('') : '<p class="small">' + T.bl_none + '</p>') + '</div>'
      + '<form id="bl" class="grid2" novalidate><div><label for="bl-from">' + T.bl_from + '</label><input type="date" id="bl-from"></div><div><label for="bl-to">' + T.bl_to + '</label><input type="date" id="bl-to"></div>'
      + '<div><label for="bl-note">' + T.bl_note + '</label><input id="bl-note"></div><div><label aria-hidden="true">&nbsp;</label><button class="btn g" type="submit" style="width:100%">' + T.bl_add + '</button></div></form></div>';
    $('#view').innerHTML = h;
    $('#view').onchange = function (e) { if (e.target.name === 'av') $('#av-until-box').classList.toggle('hidden', e.target.value !== 'busy'); };
    $('#view').onclick = function (e) {
      if (e.target.id === 'av-save') {
        var a = document.querySelector('input[name=av]:checked');
        api('/me/availability', { method: 'PUT', body: { availability: a ? a.value : '', busy_until: $('#av-until').value } }).then(load).then(function () { say('#msg', T.saved, true); }).catch(function (err) { say('#msg', err.message); });
      } else if (e.target.id === 'av-still') {
        api('/me/availability/confirm', { method: 'POST', body: {} }).then(load).then(function () { say('#msg', T.saved, true); }).catch(function (err) { say('#msg', err.message); });
      } else if (e.target.dataset.del) {
        api('/me/blocked/' + e.target.dataset.del, { method: 'DELETE' }).then(load).catch(function (err) { say('#msg', err.message); });
      }
    };
    $('#bl').addEventListener('submit', function (e) {
      e.preventDefault();
      api('/me/blocked', { method: 'POST', body: { from_date: $('#bl-from').value, to_date: $('#bl-to').value, note: $('#bl-note').value } }).then(load).catch(function (err) { say('#msg', err.message); });
    });
  }

  function drawFiles() {
    var p = S.provider, ag = p.kind === 'agency';
    var security = S.services.filter(function (s) { var x = svc(s.service_key); return x && x.licence; });
    var kinds = ag ? ['logo', 'portfolio', 'link', 'registration', 'certificate'] : ['photo', 'portfolio', 'link', 'cv', 'certificate'];
    if (security.length) kinds.push('licence');
    var list = '<div class="box list">' + (S.media.length ? S.media.map(function (m) {
      var name = m.kind === 'link' ? '<a href="' + esc(m.url) + '" rel="noopener" target="_blank" dir="ltr">' + esc(m.url) + '</a>'
        : (m.url && !m.private ? '<img class="thumb" src="' + esc(m.url) + '" alt=""> ' : '') + esc(m.label || m.file_name || '');
      var extra = m.kind === 'licence' ? ' · ' + esc(lab(svc(m.service_key))) + ' · ' + esc(m.licence_no || '') + ' · ' + T.fl_expires + ' <span dir="ltr">' + esc(m.expires_on || '') + '</span> · ' + (m.checked_at ? T.fl_checked : T.fl_unchecked) : '';
      return '<div><span><b>' + esc(T['fl_' + m.kind] || m.kind) + '</b> ' + name + (m.private ? ' <span class="small">(' + T.fl_private + ')</span>' : '') + '<span class="small">' + extra + '</span></span><span class="row">'
        + (m.private ? '<a class="btn g sm" href="/hub/api/me/media/' + m.id + '/file" target="_blank" rel="noopener">' + T.fl_view + '</a>' : '')
        + '<button class="btn g sm" data-del="' + m.id + '">' + T.fl_delete + '</button></span></div>';
    }).join('') : '<p class="small">' + T.fl_none + '</p>') + '</div>';
    var forms = kinds.map(function (k) {
      if (k === 'link') return '<form class="box up" data-kind="link" novalidate><h3>' + T.fl_link + '</h3><div class="grid2"><div><label for="lk-url">URL</label><input id="lk-url" name="url" type="url" dir="ltr" placeholder="' + T.fl_url + '"></div><div><label for="lk-label">' + T.fl_label + '</label><input id="lk-label" name="label"></div></div><p><button class="btn g" type="submit">' + T.fl_addlink + '</button></p></form>';
      var img = ['logo', 'photo', 'portfolio'].indexOf(k) >= 0;
      return '<form class="box up" data-kind="' + k + '" novalidate><h3>' + T['fl_' + k] + '</h3><div class="grid2">'
        + '<div><label for="up-' + k + '">' + T.fl_upload + '</label><input id="up-' + k + '" name="file" type="file" accept="' + (img ? 'image/jpeg,image/png,image/webp' : 'application/pdf,image/jpeg,image/png,image/webp') + '"></div>'
        + (k === 'licence' ? '<div><label for="ls-' + k + '">' + T.fl_service + '</label><select id="ls-' + k + '" name="service_key">' + security.map(function (s) { return opt(s.service_key, lab(svc(s.service_key))); }).join('') + '</select></div>'
          + '<div><label for="ln-' + k + '">' + T.fl_licence_no + '</label><input id="ln-' + k + '" name="licence_no" dir="ltr"></div><div><label for="li-' + k + '">' + T.fl_issuer + '</label><input id="li-' + k + '" name="issuer"></div>' : '')
        + (k === 'licence' || k === 'certificate' ? '<div><label for="le-' + k + '">' + T.fl_expires + '</label><input id="le-' + k + '" name="expires_on" type="date"></div>' : '')
        + (k === 'logo' || k === 'photo' ? '' : '<div><label for="lb-' + k + '">' + T.fl_label + '</label><input id="lb-' + k + '" name="label"></div>')
        + '</div><p><button class="btn g" type="submit">' + T.fl_upload + '</button></p></form>';
    }).join('');
    $('#view').innerHTML = list + '<p class="small">' + T.fl_hint + '</p>' + forms;
    $('#view').onclick = function (e) {
      if (e.target.dataset.del) api('/me/media/' + e.target.dataset.del, { method: 'DELETE' }).then(load).catch(function (err) { say('#msg', err.message); });
    };
    [].forEach.call(document.querySelectorAll('form.up'), function (f) {
      f.addEventListener('submit', function (e) {
        e.preventDefault();
        var kind = f.dataset.kind, req;
        if (kind === 'link') req = api('/me/media', { method: 'POST', body: { kind: 'link', url: f.elements.url.value, label: f.elements.label.value } });
        else { var fd = new FormData(f); fd.append('kind', kind); req = api('/me/media', { method: 'POST', form: fd }); }
        var b = f.querySelector('button[type=submit]'); b.disabled = true;
        req.then(load).then(function () { say('#msg', T.saved, true); }).catch(function (err) { b.disabled = false; say('#msg', err.message); });
      });
    });
  }

  function drawTeam() {
    var mine = S.person;
    $('#view').innerHTML = '<p class="small">' + T.tm_note + '</p><div class="box list">' + S.team.map(function (m) {
      var acts = '';
      if (mine.role === 'owner' && m.id !== mine.id) {
        if (!m.approved) acts += '<button class="btn sm" data-act="approve" data-id="' + m.id + '">' + T.tm_approve + '</button>';
        else if (m.role !== 'owner') acts += '<button class="btn g sm" data-act="owner" data-id="' + m.id + '">' + T.tm_make_owner + '</button>';
        acts += '<button class="btn g sm" data-act="remove" data-id="' + m.id + '">' + T.tm_remove + '</button>';
      }
      return '<div><span><b dir="ltr">' + esc(m.email) + '</b> ' + esc(m.name || '') + ' <span class="small">' + (m.role === 'owner' ? T.tm_owner : T.tm_member) + (m.approved ? '' : ' · ' + T.tm_waiting) + '</span></span><span class="row">' + acts + '</span></div>';
    }).join('') + '</div>';
    $('#view').onclick = function (e) {
      var b = e.target.closest('[data-act]'); if (!b) return;
      var a = b.dataset.act;
      api('/me/team/' + b.dataset.id + (a === 'remove' ? '' : '/' + a), { method: a === 'remove' ? 'DELETE' : 'POST', body: a === 'remove' ? undefined : {} }).then(load).catch(function (err) { say('#msg', err.message); });
    };
  }

  function drawRequests() {
    $('#view').innerHTML = S.requests.length ? S.requests.map(function (r) {
      var state = r.answer ? '<p class="msg ok">' + (r.answer === 'yes' ? T.rq_answered_yes : T.rq_answered_no) + '</p>' : '';
      return '<article class="req' + (r.closed_at ? ' closed' : '') + '"><header><h3 class="q">' + esc(r.title) + '</h3><span class="lbl">' + esc([r.city, [r.starts_on, r.ends_on].filter(Boolean).join(' – ')].filter(Boolean).join(' · ')) + '</span></header><div>'
        + '<p style="white-space:pre-wrap;margin-top:0">' + esc(r.body || '') + '</p>' + state
        + (r.closed_at ? '<p><span class="status">' + T.rq_closed + '</span></p>' : '<p class="row"><button class="btn" data-a="yes" data-id="' + r.id + '">' + T.rq_yes + '</button><button class="btn g" data-a="no" data-id="' + r.id + '">' + T.rq_no + '</button></p><p class="small">' + T.rq_fine + '</p>')
        + '</div></article>';
    }).join('') : '<div class="box"><p class="small" style="margin:0">' + T.rq_none + '</p></div>';
    $('#view').onclick = function (e) {
      var b = e.target.closest('[data-a]'); if (!b) return;
      api('/me/requests/' + b.dataset.id + '/answer', { method: 'POST', body: { answer: b.dataset.a } }).then(load).catch(function (err) { say('#msg', err.message); });
    };
  }

  function accountHtml() {
    var p = S.provider, lone = S.person.role === 'owner' && (!S.team || S.team.filter(function (m) { return m.role === 'owner'; }).length <= 1);
    return '<div class="box"><p style="margin-top:0">' + T.ac_email + ' <b dir="ltr">' + esc(S.person.email) + '</b></p>'
      + (p ? '<label for="ac-lang">' + T.ac_lang + '</label><select id="ac-lang" style="max-width:220px">' + opt('en', 'English', p.lang === 'en') + opt('ar', 'العربية', p.lang === 'ar') + '</select>' : '')
      + '</div><div class="box danger"><h3>' + T.ac_delete_h + '</h3><p class="small">' + (lone ? T.ac_delete_p : T.ac_delete_member) + '</p>'
      + '<label for="ac-confirm">' + T.ac_type + '</label><input id="ac-confirm" dir="ltr" style="max-width:220px" autocomplete="off"><p><button class="btn bad" id="ac-delete">' + T.ac_delete + '</button></p></div>';
  }
  function bindAccount() {
    var l = $('#ac-lang');
    if (l) l.addEventListener('change', function () {
      var p = S.provider, body = { lang: l.value, details: p.details, cities: p.cities, languages: p.languages };
      ['name', 'name_ar', 'headline', 'country', 'city', 'phone', 'whatsapp', 'website', 'years_experience', 'team_size', 'founded_year', 'min_project', 'min_project_currency', 'registration_no', 'bio'].forEach(function (k) { body[k] = p[k]; });
      api('/me/profile', { method: 'PUT', body: body }).then(function () { say('#msg', T.saved, true); }).catch(function (err) { say('#msg', err.message); });
    });
    $('#ac-delete').addEventListener('click', function () {
      if ($('#ac-confirm').value.trim() !== 'DELETE') return say('#msg', T.ac_type);
      api('/me', { method: 'DELETE' }).then(function () { $('#view').innerHTML = '<div class="box"><p style="margin:0">' + T.ac_deleted + '</p></div>'; $('#head').innerHTML = ''; $('#tabs').innerHTML = ''; });
    });
  }

  load().catch(function (err) { if (err.message) say('#msg', err.message); });
}
