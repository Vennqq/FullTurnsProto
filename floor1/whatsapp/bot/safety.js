// Final safety filter: the SAME code as in apps-script/Code.gs (a test checks they are identical).
// The bot runs it again right before every send.
export const DRIVE_LINK = /https:\/\/drive\.google\.com\/drive\/(?:u\/\d+\/)?folders\/[A-Za-z0-9_-]{10,}/g;
export const STREET_OK = /^\d{1,6}\s+[A-Za-z][A-Za-z .'-]{1,60}$/;

/** [] if the text is safe to post, else the reasons. `allowed` = WO #, house number, a plain street, SAFE_PHRASES. */
export function unsafeReasons(text, allowed) {
  const reasons = [];
  let t = ' ' + String(text || '').replace(DRIVE_LINK, ' ') + ' ';
  (allowed || []).map(a => String(a || '').trim()).filter(Boolean)
    .sort((a, b) => b.length - a.length)
    .forEach(a => {
      const esc = a.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      if (/^\d{1,6}(-\d{1,3})?$/.test(a)) t = t.replace(new RegExp('([^0-9])' + esc + '(?![0-9])', 'g'), '$1 ');
      else if (STREET_OK.test(a) || /^[A-Za-z][A-Za-z .'-]{1,60}$/.test(a)) t = t.replace(new RegExp('([^A-Za-z0-9])' + esc + '(?![A-Za-z0-9])', 'gi'), '$1 ');
    });
  if (/https?:\/\/|www\./i.test(t)) reasons.push('link that is not a Drive folder');
  if (/\b(lock\s?box(es)?|codes?|gates?|alarms?|keys?|passwords?|passcodes?|pins?)\b[\s:#=\-]*(is\s+)?[A-Za-z0-9]/i.test(t)) reasons.push('lockbox/code/gate/alarm/key/password/pin');
  if (/\(\d{3}\)\s*\d{3}[\s.-]?\d{4}/.test(t) || /(?:\d[\s().-]*){7,}/.test(t)) reasons.push('phone number');
  if (/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+/.test(t)) reasons.push('email address');
  if (/\$\s*\d/.test(t) || /\b(price|prices|total|paid|payment|payments|amount|cost)\b[^0-9\n]{0,15}\d/i.test(t)) reasons.push('price or payment amount');
  if (/(^|[^0-9-])\d{4,6}(?![0-9])/.test(t)) reasons.push('4-6 digit number that is not the WO # or house number');
  return reasons;
}
