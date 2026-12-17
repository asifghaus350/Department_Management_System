import Setting from '../models/Setting.js';

export async function getSettings() {
  const doc = await Setting.findOne({ key: 'global' }).lean();
  if (doc) return doc;
  // First requests can arrive together. Wait for the unique index and
  // initialise defaults only on insert, preserving any concurrent edits.
  await Setting.init();
  const now = new Date();
  const initial = { key: 'global', createdAt: now, updatedAt: now };
  return Setting.findOneAndUpdate({ key: 'global' }, { $setOnInsert: initial }, {
    new: true, upsert: true, setDefaultsOnInsert: true, timestamps: false
  }).lean();
}

const EDITABLE = [
  'minAttendance', 'attendanceLockDays', 'odCountsAsPresent', 'leaveExcludedFromAttendance', 'admitRequireFees', 'admitRequireAttendance',
  'admitReleaseDate', 'examTitle', 'institutionName', 'feePaymentInfo', 'examRegistrationEnabled', 'services'
];
export { EDITABLE };

export async function updateSettings(body) {
  const patch = Object.fromEntries(Object.entries(body).filter(([k]) => EDITABLE.includes(k)));
  if (patch.admitReleaseDate === '') patch.admitReleaseDate = null;
  return Setting.findOneAndUpdate({ key: 'global' }, { $set: patch }, {
    new: true, upsert: true, runValidators: true, setDefaultsOnInsert: true
  }).lean();
}
