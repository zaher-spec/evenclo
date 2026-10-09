// vacancies.js
// The rules for a job on a career-fair booth. No pool, no DOM: the routes in
// routes/vacancies.js and the /jobs board both read these, and
// scripts/test-vacancies.mjs asserts them with no database.

// The same values the career preset's "Career level" question stores
// (routes/forms.js#CAREER_PRESET), so a candidate's level and a job's level are
// one vocabulary and a filter compares them directly.
export const LEVELS = {
  student: 'Student',
  fresh_graduate: 'Fresh graduate',
  entry: 'Entry level (1–3 years)',
  experienced: 'Experienced (3+ years)',
  manager: 'Manager',
};

export const JOB_TYPES = {
  full_time: 'Full time',
  part_time: 'Part time',
  internship: 'Internship',
  contract: 'Contract',
};

const str = (v, max) => {
  const s = String(v == null ? '' : v).trim().slice(0, max);
  return s || null;
};

// -> { value } | { error }. `partial` cleans only the keys present, for PATCH.
export function cleanVacancy(b, { partial = false } = {}) {
  const src = b && typeof b === 'object' ? b : {};
  const has = (k) => !partial || k in src;
  const v = {};
  if (has('title')) {
    v.title = str(src.title, 160);
    if (!v.title) return { error: 'Give the job a title' };
  }
  if (has('level')) {
    v.level = str(src.level, 40);
    if (v.level && !LEVELS[v.level]) return { error: 'Unknown level' };
  }
  if (has('job_type')) {
    v.job_type = str(src.job_type, 40);
    if (v.job_type && !JOB_TYPES[v.job_type]) return { error: 'Unknown job type' };
  }
  if (has('country')) {
    // Not clamped to 2 first: "Egypt" cut to "Eg" would pass as a code.
    v.country = str(src.country, 10);
    if (v.country && !/^[A-Za-z]{2}$/.test(v.country)) return { error: 'Country must be a two-letter code' };
    if (v.country) v.country = v.country.toUpperCase();
  }
  if (has('location')) v.location = str(src.location, 120);
  if (has('description')) v.description = str(src.description, 4000);
  if (has('salary')) v.salary = str(src.salary, 80);
  if (has('interest_id')) v.interest_id = str(src.interest_id, 36);
  if (has('openings')) {
    if (src.openings === '' || src.openings == null) v.openings = null;
    else {
      const n = Number(src.openings);
      if (!Number.isInteger(n) || n < 1 || n > 100000) return { error: 'Openings must be a whole number' };
      v.openings = n;
    }
  }
  if (partial && 'active' in src) v.active = !!src.active;
  return { value: v };
}

// The employer's careers page. Clamped, never refused: a long benefits list is
// trimmed rather than losing everything else the employer typed.
export function cleanCareers(b) {
  const src = b && typeof b === 'object' ? b : {};
  const list = (a, n, max) => (Array.isArray(a) ? a : [])
    .map(x => str(x, max)).filter(Boolean).slice(0, n);
  const out = {
    why_join: str(src.why_join, 1500),
    benefits: list(src.benefits, 12, 120),
    levels: [...new Set(list(src.levels, 10, 40).filter(l => LEVELS[l]))],
  };
  return out.why_join || out.benefits.length || out.levels.length ? out : null;
}

// Whether applications are being taken right now. Only a career fair takes
// them, from the moment the event exists until `applications_open_days` after
// it ends — employers keep reviewing for a week or two, and a board that shut
// at 6pm on the last day loses the candidates who went home to apply.
export function applicationsOpen(event, now = new Date()) {
  if (!event || !event.career_fair) return false;
  if (!event.ends_at) return true;
  const end = new Date(event.ends_at).getTime() + (Number(event.applications_open_days) || 0) * 86400000;
  return now.getTime() <= end;
}

// The sentence a booth's lead notes carry, because a CRM reading the webhook
// has one text field and this is what a recruiter needs to read first.
export function applicationNote(vacancy, note) {
  const head = vacancy ? `Applied for ${vacancy.title}` : 'Left their CV';
  const extra = str(note, 1000);
  return extra ? `${head}\n${extra}` : head;
}
